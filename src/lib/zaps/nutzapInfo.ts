// ABOUTME: Fetches and cryptographically verifies a recipient's NIP-61 kind 10019 nutzap info
// ABOUTME: Uses Funnelcake REST (no-store) first and falls back to EOSE-complete primary relay WebSocket reads

import { verifyEvent, type Event as NostrToolsEvent } from 'nostr-tools/pure';
import type { NostrEvent } from '@nostrify/nostrify';

import { PRIMARY_RELAY } from '@/config/relays';
import { KIND_NUTZAP_INFO } from '@/lib/cashu/nip60';
import { parseNutzapInfo, type NutzapInfo } from '@/lib/cashu/nip61';
import type { NormalizeMintUrlOptions } from '@/lib/cashu/mintUrl';
import { readUntilEose, type RelaySource } from '@/lib/cashu/relayRead';
import { fetchUserNutzapInfo } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';

const NUTZAP_INFO_WS_TIMEOUT_MS = 5000;

export interface NutzapInfoRelayClient extends Partial<RelaySource> {
  query: (
    filters: Array<{ kinds: number[]; authors: string[]; limit?: number }>,
    options: { signal?: AbortSignal; relays?: string[] },
  ) => Promise<NostrEvent[]>;
}

export function isNostrEventExpired(
  event: Pick<NostrEvent, 'tags'>,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  const expirationTag = event.tags.find((tag) => tag[0] === 'expiration')?.[1];
  if (typeof expirationTag !== 'string' || !/^\d+$/.test(expirationTag)) {
    return false;
  }
  const expiresAt = Number(expirationTag);
  return Number.isSafeInteger(expiresAt) && nowSec >= expiresAt;
}

export function verifyNutzapInfoEvent(
  event: NostrEvent,
  expectedPubkey: string,
  options?: NormalizeMintUrlOptions & { nowSec?: number },
): { valid: true; info: NutzapInfo | null } | { valid: false } {
  if (event.kind !== KIND_NUTZAP_INFO || event.pubkey !== expectedPubkey) {
    return { valid: false };
  }
  if (isNostrEventExpired(event, options?.nowSec)) {
    return { valid: false };
  }
  try {
    // Strip any Symbol(verified) cache attached by nostr-tools and avoid mutating the caller's object.
    const cleanEvent: NostrToolsEvent = {
      id: event.id,
      pubkey: event.pubkey,
      created_at: event.created_at,
      kind: event.kind,
      tags: event.tags,
      content: event.content,
      sig: event.sig,
    };
    if (!verifyEvent(cleanEvent)) {
      return { valid: false };
    }
  } catch {
    return { valid: false };
  }
  return {
    valid: true,
    info: parseNutzapInfo(event, { allowInsecureLocal: options?.allowInsecureLocal }),
  };
}

function selectReplaceableWinner(events: NostrEvent[]): NostrEvent | undefined {
  return events.reduce<NostrEvent | undefined>((winner, candidate) => {
    if (!winner) return candidate;
    if (candidate.created_at !== winner.created_at) {
      return candidate.created_at > winner.created_at ? candidate : winner;
    }
    return candidate.id < winner.id ? candidate : winner;
  }, undefined);
}

export async function fetchVerifiedNutzapInfo(params: {
  apiUrl: string;
  nostr: NutzapInfoRelayClient;
  pubkey: string;
  signal?: AbortSignal;
  allowInsecureLocal?: boolean;
  nowSec?: number;
  /**
   * When true (payment send path), WebSocket fallback MUST complete to EOSE via
   * `readUntilEose`; an incomplete, timed-out, or unstreamed relay read throws
   * rather than accepting a potentially stale partial event.
   */
  requireComplete?: boolean;
}): Promise<NutzapInfo | null> {
  const { apiUrl, nostr, pubkey, signal, allowInsecureLocal, nowSec, requireComplete = false } = params;

  if (isFunnelcakeAvailable(apiUrl)) {
    const restResult = await fetchUserNutzapInfo(apiUrl, pubkey, signal);
    if (restResult.status === 'found') {
      const verified = verifyNutzapInfoEvent(restResult.event, pubkey, { allowInsecureLocal, nowSec });
      if (verified.valid) {
        return verified.info;
      }
    } else if (restResult.status === 'not_found') {
      return null;
    }
  }

  const wsSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(NUTZAP_INFO_WS_TIMEOUT_MS)])
    : AbortSignal.timeout(NUTZAP_INFO_WS_TIMEOUT_MS);

  const filters = [{ kinds: [KIND_NUTZAP_INFO], authors: [pubkey], limit: 5 }];
  let events: NostrEvent[];
  if (typeof nostr.relay === 'function') {
    events = await readUntilEose(nostr as RelaySource, PRIMARY_RELAY.url, filters, wsSignal);
  } else if (requireComplete) {
    throw new Error('Complete EOSE relay read is required for nutzap send routing');
  } else {
    events = await nostr.query(filters, { signal: wsSignal, relays: [PRIMARY_RELAY.url] });
  }

  const matching = events.filter((event) => event.kind === KIND_NUTZAP_INFO && event.pubkey === pubkey);
  const winner = selectReplaceableWinner(matching);
  if (!winner) return null;

  const verified = verifyNutzapInfoEvent(winner, pubkey, { allowInsecureLocal, nowSec });
  return verified.valid ? verified.info : null;
}
