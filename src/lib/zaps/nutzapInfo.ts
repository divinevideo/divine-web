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

const NUTZAP_INFO_REST_TIMEOUT_MS = 2500;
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

export type VerifyNutzapInfoResult =
  | { valid: true; expired: false; info: NutzapInfo | null }
  | { valid: true; expired: true; info: null }
  | { valid: false; expired: false; info: null };

export function verifyNutzapInfoEvent(
  event: NostrEvent,
  expectedPubkey: string,
  options?: NormalizeMintUrlOptions & { nowSec?: number },
): VerifyNutzapInfoResult {
  if (event.kind !== KIND_NUTZAP_INFO || event.pubkey !== expectedPubkey) {
    return { valid: false, expired: false, info: null };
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
      return { valid: false, expired: false, info: null };
    }
  } catch {
    return { valid: false, expired: false, info: null };
  }
  if (isNostrEventExpired(event, options?.nowSec)) {
    return { valid: true, expired: true, info: null };
  }
  return {
    valid: true,
    expired: false,
    info: parseNutzapInfo(event, { allowInsecureLocal: options?.allowInsecureLocal }),
  };
}

function selectReplaceableWinner<T extends { event: NostrEvent }>(items: T[]): T | undefined {
  return items.reduce<T | undefined>((winner, candidate) => {
    if (!winner) return candidate;
    if (candidate.event.created_at !== winner.event.created_at) {
      return candidate.event.created_at > winner.event.created_at ? candidate : winner;
    }
    return candidate.event.id < winner.event.id ? candidate : winner;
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
   * Maximum time spent on Funnelcake REST before falling back to the primary
   * relay, leaving the remaining outer signal budget for an EOSE-complete read.
   */
  restTimeoutMs?: number;
  /**
   * When true (payment send path), WebSocket fallback MUST complete to EOSE via
   * `readUntilEose`; an incomplete, timed-out, or unstreamed relay read throws
   * rather than accepting a potentially stale partial event.
   */
  requireComplete?: boolean;
}): Promise<NutzapInfo | null> {
  const {
    apiUrl,
    nostr,
    pubkey,
    signal,
    allowInsecureLocal,
    nowSec,
    restTimeoutMs = NUTZAP_INFO_REST_TIMEOUT_MS,
    requireComplete = false,
  } = params;

  if (isFunnelcakeAvailable(apiUrl)) {
    const restSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(restTimeoutMs)])
      : AbortSignal.timeout(restTimeoutMs);
    const restResult = await fetchUserNutzapInfo(apiUrl, pubkey, restSignal);
    if (restResult.status === 'found') {
      const verified = verifyNutzapInfoEvent(restResult.event, pubkey, { allowInsecureLocal, nowSec });
      // Treat any authentically signed winner (active, expired, or withdrawn/empty) as terminal:
      // never fall back to a relay that might still hold an older superseded kind 10019.
      if (verified.valid) {
        return verified.info;
      }
    } else if (restResult.status === 'not_found') {
      return null;
    }
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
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

  const verifiedCandidates: Array<{ event: NostrEvent; info: NutzapInfo | null }> = [];
  for (const event of events) {
    const verified = verifyNutzapInfoEvent(event, pubkey, { allowInsecureLocal, nowSec });
    if (verified.valid) {
      verifiedCandidates.push({ event, info: verified.info });
    }
  }
  const winner = selectReplaceableWinner(verifiedCandidates);
  return winner ? winner.info : null;
}
