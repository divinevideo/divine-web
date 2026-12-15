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

const NUTZAP_INFO_REST_TIMEOUT_MS = 2500;
const NUTZAP_INFO_WS_TIMEOUT_MS = 5000;

export interface NutzapInfoRelayClient extends Partial<RelaySource> {
  query: (
    filters: Array<{ kinds: number[]; authors: string[]; limit?: number }>,
    options: { signal?: AbortSignal; relays?: string[] },
  ) => Promise<NostrEvent[]>;
}

export interface NutzapInfoRevision {
  /** Signed kind-10019 created_at timestamp (Unix seconds). */
  createdAt: number;
  /** Signed kind-10019 event ID. */
  eventId: string;
}

/** An event is active if it supplies live routing, even when the caller requests expired history. */
export type VerifiedNutzapInfoOutcome =
  | { source: 'rest'; kind: 'event'; revision: NutzapInfoRevision; active: boolean }
  | { source: 'rest'; kind: 'not_found' }
  | { source: 'ws'; kind: 'event'; revision: NutzapInfoRevision; active: boolean }
  | { source: 'ws'; kind: 'empty' };

export interface VerifiedNutzapInfo extends NutzapInfo {
  /** Signed kind-10019 event ID for NIP-01 replaceable revision ordering. */
  eventId?: string;
  /** Signed kind-10019 created_at timestamp (Unix seconds) for monotonic revision checks. */
  createdAt?: number;
  /** NIP-40 expiration timestamp (Unix seconds) when present on the signed kind-10019 event. */
  expiresAt?: number;
}

/**
 * Returns true when `candidate` is strictly older than `baseline` under NIP-01
 * replaceable-event ordering (higher `createdAt` wins; on equal `createdAt`,
 * lexicographically lower `eventId` wins), or when `baseline` carries revision
 * metadata and `candidate` omits it.
 */
export function isRegressedNutzapInfo(
  candidate: Partial<NutzapInfoRevision>,
  baseline: Partial<NutzapInfoRevision>,
): boolean {
  if (baseline.createdAt === undefined || baseline.eventId === undefined) {
    return false;
  }
  if (candidate.createdAt === undefined || candidate.eventId === undefined) {
    return true;
  }
  if (candidate.createdAt !== baseline.createdAt) {
    return candidate.createdAt < baseline.createdAt;
  }
  return candidate.eventId > baseline.eventId;
}

export function getNostrEventExpiration(event: Pick<NostrEvent, 'tags'>): number | null {
  const expirationTag = event.tags.find((tag) => tag[0] === 'expiration')?.[1];
  if (typeof expirationTag !== 'string' || !/^\d+$/.test(expirationTag)) {
    return null;
  }
  const expiresAt = Number(expirationTag);
  return Number.isSafeInteger(expiresAt) ? expiresAt : null;
}

export function isNostrEventExpired(
  event: Pick<NostrEvent, 'tags'>,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  const expiresAt = getNostrEventExpiration(event);
  return expiresAt !== null && nowSec >= expiresAt;
}

export type VerifyNutzapInfoResult =
  | { valid: true; expired: false; expiresAt: number | null; info: VerifiedNutzapInfo | null }
  | { valid: true; expired: true; expiresAt: number; info: null; historicalInfo: VerifiedNutzapInfo | null }
  | { valid: false; expired: false; expiresAt: null; info: null };

export function verifyNutzapInfoEvent(
  event: NostrEvent,
  expectedPubkey: string,
  options?: NormalizeMintUrlOptions & { nowSec?: number },
): VerifyNutzapInfoResult {
  if (event.kind !== KIND_NUTZAP_INFO || event.pubkey !== expectedPubkey) {
    return { valid: false, expired: false, expiresAt: null, info: null };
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
      return { valid: false, expired: false, expiresAt: null, info: null };
    }
  } catch {
    return { valid: false, expired: false, expiresAt: null, info: null };
  }
  const parsed = parseNutzapInfo(event, { allowInsecureLocal: options?.allowInsecureLocal });
  const expiresAt = getNostrEventExpiration(event);
  const annotated: VerifiedNutzapInfo | null = parsed
    ? {
        ...parsed,
        eventId: event.id,
        createdAt: event.created_at,
        ...(expiresAt !== null ? { expiresAt } : {}),
      }
    : null;
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  if (expiresAt !== null && nowSec >= expiresAt) {
    return { valid: true, expired: true, expiresAt, info: null, historicalInfo: annotated };
  }
  return {
    valid: true,
    expired: false,
    expiresAt,
    info: annotated,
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
  /**
   * Observer-only option: when true, an authentically signed NIP-40 expired
   * kind 10019 is returned with its `expiresAt` timestamp so historical 9321
   * receipts created before `expiresAt` can still be verified. Never enable
   * for sending payments.
   */
  includeExpired?: boolean;
  /**
   * Optional callback reporting whether the final verified outcome came from
   * Funnelcake REST (`'rest'`) or the WebSocket relay fallback (`'ws'`).
   */
  onSource?: (source: 'rest' | 'ws') => void;
  /**
   * Optional callback receiving the winning verified kind-10019 revision
   * metadata (including expired or withdrawn/empty signed winners) so callers
   * can enforce monotonic revision ordering across REST/relay fallbacks.
   */
  onVerifiedRevision?: (revision: NutzapInfoRevision) => void;
  /**
   * Optional callback reporting the authoritative outcome (`rest` event,
   * `rest` 404/403 `not_found`, `ws` event, or `ws` empty EOSE) so callers
   * can preserve both monotonic revision floors and REST withdrawals/denials.
   */
  onOutcome?: (outcome: VerifiedNutzapInfoOutcome) => void;
}): Promise<VerifiedNutzapInfo | null> {
  const {
    apiUrl,
    nostr,
    pubkey,
    signal,
    allowInsecureLocal,
    nowSec,
    restTimeoutMs = NUTZAP_INFO_REST_TIMEOUT_MS,
    requireComplete = false,
    includeExpired = false,
    onSource,
    onVerifiedRevision,
    onOutcome,
  } = params;

  const extractVerified = (verified: VerifyNutzapInfoResult): VerifiedNutzapInfo | null => {
    if (!verified.valid) return null;
    if (verified.expired) return includeExpired ? verified.historicalInfo : null;
    return verified.info;
  };

  // Always give the uncached kind-10019 REST endpoint a bounded attempt
  // independent of the shared feed circuit breaker (and without writing to it)
  // so a withdrawn or rotated route is honored during send revalidation even
  // when unrelated feed requests tripped the breaker, while falling back to
  // EOSE-complete primary relay reads if REST is actually unavailable.
  const restSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(restTimeoutMs)])
    : AbortSignal.timeout(restTimeoutMs);
  const restResult = await fetchUserNutzapInfo(apiUrl, pubkey, restSignal, { recordHealth: false });
  if (restResult.status === 'found') {
    const verified = verifyNutzapInfoEvent(restResult.event, pubkey, { allowInsecureLocal, nowSec });
    // Treat any authentically signed winner (active, expired, or withdrawn/empty) as terminal:
    // never fall back to a relay that might still hold an older superseded kind 10019.
    if (verified.valid) {
      const info = extractVerified(verified);
      const revision = { createdAt: restResult.event.created_at, eventId: restResult.event.id };
      onVerifiedRevision?.(revision);
      onOutcome?.({ source: 'rest', kind: 'event', revision, active: !verified.expired && verified.info !== null });
      onSource?.('rest');
      return info;
    }
  } else if (restResult.status === 'not_found') {
    onOutcome?.({ source: 'rest', kind: 'not_found' });
    onSource?.('rest');
    return null;
  }
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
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

  const verifiedCandidates: Array<{ event: NostrEvent; info: VerifiedNutzapInfo | null; active: boolean }> = [];
  for (const event of events) {
    const verified = verifyNutzapInfoEvent(event, pubkey, { allowInsecureLocal, nowSec });
    if (verified.valid) {
      verifiedCandidates.push({
        event,
        info: extractVerified(verified),
        active: !verified.expired && verified.info !== null,
      });
    }
  }
  const winner = selectReplaceableWinner(verifiedCandidates);
  if (winner) {
    const revision = { createdAt: winner.event.created_at, eventId: winner.event.id };
    onVerifiedRevision?.(revision);
    onOutcome?.({ source: 'ws', kind: 'event', revision, active: winner.active });
  } else {
    onOutcome?.({ source: 'ws', kind: 'empty' });
  }
  onSource?.('ws');
  return winner ? winner.info : null;
}
