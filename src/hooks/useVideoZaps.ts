// ABOUTME: Fetches and client-side verifies raw 9321/9735 zap receipts for a video
// ABOUTME: Uses Funnelcake GET /api/videos/{id}/zaps with keyset pagination, revision confirmation, and WS fallback

import { useMemo, useRef } from 'react';
import { useInfiniteQuery, useQueries, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

import { API_CONFIG } from '@/config/api';
import { PRIMARY_RELAY } from '@/config/relays';
import { getDefaultCashuMints, isCashuWalletEnabled } from '@/config/wallet';
import { useAuthor } from '@/hooks/useAuthor';
import { useCashuWallet } from '@/hooks/useCashuWallet';
import { isHex64 } from '@/lib/cashu/keys';
import { tryNormalizeMintUrl } from '@/lib/cashu/mintUrl';
import { KIND_NUTZAP, type WireProof } from '@/lib/cashu/nip60';
import { readUntilEose, type RelaySource } from '@/lib/cashu/relayRead';
import { fetchEventById, fetchVideoZaps } from '@/lib/funnelcakeClient';
import { isAbortError } from '@/lib/funnelcakeFallbackReporting';
import type { NutzapInfoRelayClient, VerifiedNutzapInfo } from '@/lib/zaps/nutzapInfo';
import { fetchTrackedNutzapInfo } from '@/lib/zaps/nutzapRoutingFloor';
import {
  isVerifiedHistoricalVideoRevision,
  KIND_ZAP_RECEIPT,
  verifyVideoZaps,
  type VerifiedZapEntry,
  type VerifyDleqFn,
  type VerifyVideoZapsResult,
} from '@/lib/zaps/verifyVideoZaps';
import { resolveZapReceiptAuthorizer } from '@/lib/zaps/zapRequest';
import { zapTargetCoordinate, type ZapTarget } from '@/lib/zaps/zapTarget';

const VIDEO_ZAPS_PAGE_SIZE = 50;
const VIDEO_ZAPS_REST_TIMEOUT_MS = 2500;
const VIDEO_ZAPS_WS_TIMEOUT_MS = 8000;
const ZAP_VERIFICATION_RETRY_INTERVAL_MS = 30_000;

interface ObserverNutzapInfo {
  info: VerifiedNutzapInfo | null;
  source: 'rest' | 'ws';
  /** The lookup answered behind the shared kind-10019 revision floor, so history keeps polling. */
  behindFloor: boolean;
}

const MAX_CONCURRENT_REVISION_LOOKUPS = 4;
const EMPTY_ALLOWED_MINTS: ReadonlySet<string> = new Set();
const UNUSED_VERIFY_DLEQ: VerifyDleqFn = async () => false;

/** Bounds concurrent historical revision lookups across loaded pages without dropping later candidates. */
export function createConcurrencyLimiter(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];

  return async function runLimited<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
    }
    if (active < limit) {
      active += 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = waiting.indexOf(onGrant);
          if (idx !== -1) waiting.splice(idx, 1);
          reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
        };
        const onGrant = () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        waiting.push(onGrant);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      // Slot was transferred directly from the releasing task; `active` stays unchanged.
    }
    try {
      if (signal.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
      }
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        active -= 1;
      }
    }
  };
}

const runRevisionLookupLimited = createConcurrencyLimiter(MAX_CONCURRENT_REVISION_LOOKUPS);

interface RawVideoZapsPage {
  events: NostrEvent[];
  source: 'rest' | 'ws';
  nextCursor: string | null;
  hasMore: boolean;
  denied?: boolean;
}

async function verifyDleqLazy(
  mintUrl: string,
  proofs: WireProof[],
  signal?: AbortSignal,
): Promise<boolean> {
  // Build-time gate: Rollup eliminates `@/lib/cashu/mint` and `@cashu/cashu-ts`
  // completely when `VITE_CASHU_WALLET_ENABLED` is unset.
  if (!isCashuWalletEnabled()) return false;
  const { verifyObserverDleq } = await import('@/lib/cashu/mint');
  return verifyObserverDleq(mintUrl, proofs, signal);
}

export interface UseVideoZapsOptions {
  enabled?: boolean;
  recipientNutzapInfo?: VerifiedNutzapInfo | null;
  recipientLightningPubkey?: string | null;
  confirmedRevisionIds?: ReadonlySet<string>;
  verifyDleq?: VerifyDleqFn;
}

export interface UseVideoZapsResult {
  entries: VerifiedZapEntry[];
  /** Video-attributed NIP-57 Lightning zap total in exact millisatoshis. */
  lightningTotalMsat: number;
  /** Video-attributed NIP-57 Lightning zap total in sats (`lightningTotalMsat / 1000`). */
  lightningTotalSats: number;
  /** Wallet-verified NIP-61 Cashu proof total deduplicated across loaded receipts (not video-exclusive). */
  cashuTotalSats: number;
  count: number;
  isLoading: boolean;
  hasMore: boolean;
  isFetching: boolean;
  isLoadMoreError: boolean;
  loadMore: () => void;
}

function nutzapInfoKey(info: VerifiedNutzapInfo | null | undefined): unknown {
  if (info === undefined) return 'pending';
  if (info === null) return null;
  return {
    lockPubkey: info.lockPubkey,
    expiresAt: info.expiresAt ?? null,
    mints: info.mints
      .map((mint) => ({
        normalized: mint.normalized,
        units: [...mint.units].sort(),
      }))
      .sort((a, b) => (
        a.normalized.localeCompare(b.normalized)
        || JSON.stringify(a.units).localeCompare(JSON.stringify(b.units))
      )),
  };
}

function retainScopedPrefixPlaceholder(
  enabled: boolean,
  baseScopeKey: string,
  confirmedRevisions: string[],
  fingerprint: string[],
) {
  return (
    previousData: VerifyVideoZapsResult | undefined,
    previousQuery: { queryKey: readonly unknown[] } | undefined,
  ): VerifyVideoZapsResult | undefined => {
    if (!enabled || !previousData || !previousQuery) return undefined;
    const prevKey = previousQuery.queryKey as [string, string, string[], string[]];
    if (prevKey[1] !== baseScopeKey) return undefined;
    const prevConfirmed = prevKey[2];
    if (!Array.isArray(prevConfirmed)) return undefined;
    if (prevConfirmed.length > 0) {
      const nextConfirmed = new Set(confirmedRevisions);
      for (const revId of prevConfirmed) {
        if (!nextConfirmed.has(revId)) return undefined;
      }
    }
    const prevEvents = prevKey[3];
    if (!Array.isArray(prevEvents) || prevEvents.length > fingerprint.length) return undefined;
    for (let i = 0; i < prevEvents.length; i += 1) {
      if (prevEvents[i] !== fingerprint[i]) return undefined;
    }
    return previousData;
  };
}

function canonicalEventFingerprint(event: NostrEvent): string {
  return JSON.stringify([
    event.id,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content,
    event.sig,
  ]);
}

function collectCandidateRevisionIds(
  events: NostrEvent[],
  currentVideoId: string,
): string[] {
  const seen = new Set<string>();
  for (const event of events) {
    const eTags = event.tags
      .filter((tag) => tag[0] === 'e' && typeof tag[1] === 'string')
      .map((tag) => tag[1]);
    if (eTags.length !== 1) continue;
    const candidateId = eTags[0];
    if (candidateId !== currentVideoId && isHex64(candidateId)) {
      seen.add(candidateId);
    }
  }
  return Array.from(seen).sort();
}

export function useVideoZaps(
  target: ZapTarget | null,
  options: UseVideoZapsOptions = {},
): UseVideoZapsResult {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const { snapshot: walletSnapshot } = useCashuWallet();
  const author = useAuthor(options.enabled !== false && target?.event ? target.pubkey : undefined);
  const apiUrl = API_CONFIG.funnelcake.baseUrl;
  const videoId = target?.event?.id ?? '';
  const targetCoordinate = target ? zapTargetCoordinate(target) : null;
  const enabled = Boolean(options.enabled !== false && target?.event && videoId);

  const allowInsecureLocal = import.meta.env.DEV;
  // Keep normalized mint URLs structured (never comma-joined/split, since URL paths may contain commas).
  const allowedMintsList = useMemo(() => {
    const normalized = new Set<string>();
    for (const raw of [...getDefaultCashuMints(), ...walletSnapshot.mints]) {
      const url = tryNormalizeMintUrl(raw, { allowInsecureLocal });
      if (url) normalized.add(url);
    }
    return Array.from(normalized).sort();
  }, [walletSnapshot.mints, allowInsecureLocal]);

  const allowedMints = useMemo(() => new Set(allowedMintsList), [allowedMintsList]);
  const verifyDleq = options.verifyDleq ?? verifyDleqLazy;
  const rawQueryKey = useMemo(
    () => ['video-zaps', videoId, target?.pubkey ?? '', targetCoordinate ?? ''] as const,
    [videoId, target?.pubkey, targetCoordinate],
  );

  const rawQuery = useInfiniteQuery<RawVideoZapsPage>({
    queryKey: rawQueryKey,
    enabled,
    initialPageParam: undefined as string | undefined,
    staleTime: 10_000,
    gcTime: 5 * 60_000,
    retry: false,
    refetchInterval: (query) => (
      (query.state.status === 'error' && !query.state.data)
      || query.state.data?.pages.some((page) => page.source === 'ws')
        ? ZAP_VERIFICATION_RETRY_INTERVAL_MS
        : false
    ),
    getNextPageParam: (lastPage) => (
      lastPage.source === 'rest' && lastPage.hasMore && lastPage.nextCursor
        ? lastPage.nextCursor
        : undefined
    ),
    queryFn: async ({ pageParam, signal }) => {
      const cursor = typeof pageParam === 'string' ? pageParam : undefined;

      if (cursor !== undefined) {
        // Attempt cursor pagination directly (independent of the shared feed
        // breaker) so unrelated REST failures cannot permanently disable
        // Load more while /api/videos/{id}/zaps is reachable.
        const restResult = await fetchVideoZaps(apiUrl, videoId, {
          limit: VIDEO_ZAPS_PAGE_SIZE,
          cursor,
          signal,
        });
        if (restResult.status === 'not_found') {
          return {
            events: [],
            source: 'rest',
            nextCursor: null,
            hasMore: false,
            denied: true,
          };
        }
        if (restResult.status !== 'ok') {
          throw new Error('Funnelcake API returned no page for zap cursor');
        }
        return {
          events: restResult.data,
          source: 'rest',
          nextCursor: restResult.pagination.next_cursor,
          hasMore: restResult.pagination.has_more,
        };
      }

      // Give initial zap history a bounded REST attempt independent of the
      // shared feed breaker so authoritative 403/404 visibility denials are
      // never bypassed when an unrelated endpoint tripped the breaker.
      try {
        const restSignal = AbortSignal.any([signal, AbortSignal.timeout(VIDEO_ZAPS_REST_TIMEOUT_MS)]);
        const restResult = await fetchVideoZaps(apiUrl, videoId, {
          limit: VIDEO_ZAPS_PAGE_SIZE,
          signal: restSignal,
        });
        if (restResult.status === 'ok') {
          return {
            events: restResult.data,
            source: 'rest',
            nextCursor: restResult.pagination.next_cursor,
            hasMore: restResult.pagination.has_more,
          };
        }
        // Authoritative REST denial / missing video (403 or Funnelcake 404 "Video not found"):
        // do NOT bypass visibility enforcement by falling back to an unfiltered relay read.
        if (restResult.status === 'not_found') {
          return {
            events: [],
            source: 'rest',
            nextCursor: null,
            hasMore: false,
            denied: true,
          };
        }
      } catch (err) {
        if (signal.aborted || isAbortError(err)) throw err;
      }

      // If this video already has cached REST pages (including an authoritative
      // denial), treat a transient REST outage on refresh as an error so React
      // Query preserves both loaded pages/cursors and prior denials instead of
      // overwriting them with an unpaginated or unfiltered WebSocket snapshot.
      const existingData = queryClient.getQueryData<InfiniteData<RawVideoZapsPage>>(rawQueryKey);
      if (existingData?.pages.some((page) => page.source === 'rest')) {
        throw new Error('Funnelcake API temporarily unavailable during zap refresh');
      }

      const filters: NostrFilter[] = [
        { kinds: [KIND_NUTZAP, KIND_ZAP_RECEIPT], '#e': [videoId], limit: VIDEO_ZAPS_PAGE_SIZE },
      ];
      if (targetCoordinate) {
        filters.push({ kinds: [KIND_NUTZAP, KIND_ZAP_RECEIPT], '#a': [targetCoordinate], limit: VIDEO_ZAPS_PAGE_SIZE });
      }

      const wsSignal = AbortSignal.any([signal, AbortSignal.timeout(VIDEO_ZAPS_WS_TIMEOUT_MS)]);
      // Use EOSE-aware reads when the pool exposes relay().req() so CLOSED or
      // timeout before EOSE throws and retries while the dialog stays open
      // instead of caching an empty or partial page as complete history.
      const wsEvents = typeof (nostr as Partial<RelaySource>).relay === 'function'
        ? await readUntilEose(nostr as RelaySource, PRIMARY_RELAY.url, filters, wsSignal)
        : await nostr.query(filters, {
            signal: wsSignal,
            relays: [PRIMARY_RELAY.url],
          });
      wsSignal.throwIfAborted();

      return {
        events: wsEvents,
        source: 'ws',
        nextCursor: null,
        hasMore: false,
      };
    },
  });

  const rawPages = rawQuery.data?.pages;
  const hasRawPages = Boolean(rawPages);
  const isAuthoritativelyDenied = useMemo(
    () => Boolean(rawPages?.some((page) => page.denied)),
    [rawPages],
  );
  const allRawEvents = useMemo(
    () => (isAuthoritativelyDenied || !rawPages ? [] : rawPages.flatMap((page) => page.events)),
    [isAuthoritativelyDenied, rawPages],
  );
  const rawCashuEvents = useMemo(
    () => allRawEvents.filter((event) => event.kind === KIND_NUTZAP),
    [allRawEvents],
  );
  const rawLightningEvents = useMemo(
    () => allRawEvents.filter((event) => event.kind === KIND_ZAP_RECEIPT),
    [allRawEvents],
  );
  const rawCashuFingerprint = useMemo(
    () => rawCashuEvents.map(canonicalEventFingerprint),
    [rawCashuEvents],
  );
  const rawLightningFingerprint = useMemo(
    () => rawLightningEvents.map(canonicalEventFingerprint),
    [rawLightningEvents],
  );
  const hasAnyNutzap = rawCashuEvents.length > 0;
  const hasAnyLightningZap = rawLightningEvents.length > 0;
  const candidateRevisionIds = useMemo(
    () => (targetCoordinate && !isAuthoritativelyDenied
      ? collectCandidateRevisionIds(allRawEvents, videoId)
      : []),
    [allRawEvents, isAuthoritativelyDenied, targetCoordinate, videoId],
  );
  const lightningCandidateRevisionSet = useMemo(
    () => new Set(targetCoordinate ? collectCandidateRevisionIds(rawLightningEvents, videoId) : []),
    [rawLightningEvents, targetCoordinate, videoId],
  );
  const cashuCandidateRevisionSet = useMemo(
    () => new Set(targetCoordinate ? collectCandidateRevisionIds(rawCashuEvents, videoId) : []),
    [rawCashuEvents, targetCoordinate, videoId],
  );

  const nutzapInfoQueryKey = ['nutzap-info-observer', target?.pubkey ?? ''] as const;
  const nutzapInfoQuery = useQuery<ObserverNutzapInfo>({
    queryKey: nutzapInfoQueryKey,
    enabled: enabled && !isAuthoritativelyDenied && hasRawPages && hasAnyNutzap && options.recipientNutzapInfo === undefined,
    staleTime: 30_000,
    gcTime: 60_000,
    retry: false,
    // Recheck REST while the dialog stays open after an error, a WebSocket
    // fallback (e.g. REST unavailable + empty relay EOSE), or an answer behind
    // the shared revision floor, so Cashu receipts appear once REST recovers;
    // authoritative REST misses stay terminal.
    refetchInterval: (query) => (
      query.state.status === 'error' || query.state.data?.source === 'ws' || query.state.data?.behindFloor
        ? ZAP_VERIFICATION_RETRY_INTERVAL_MS
        : false
    ),
    queryFn: async ({ signal }) => {
      let source: 'rest' | 'ws' = 'rest';
      const { info, behindFloor } = await fetchTrackedNutzapInfo(queryClient, {
        apiUrl,
        nostr: nostr as NutzapInfoRelayClient,
        pubkey: target!.pubkey,
        signal,
        allowInsecureLocal,
        includeExpired: true,
        onSource: (resolvedSource) => {
          source = resolvedSource;
        },
      });
      if (!behindFloor) return { info, source, behindFloor };
      // An answer below the shared revision floor (an older revision, or an empty
      // relay read after a verified one) is not an authoritative change, so keep the
      // routing these rows were verified with, and keep polling until one isn't behind.
      const previous = queryClient.getQueryData<ObserverNutzapInfo>(nutzapInfoQueryKey);
      return { info: previous ? previous.info : info, source, behindFloor };
    },
  });

  const lud16 = author.data?.metadata?.lud16;
  const lud06 = author.data?.metadata?.lud06;
  const lightningProviderQuery = useQuery<string | null>({
    queryKey: ['zap-provider-pubkey', target?.pubkey ?? '', lud16 ?? '', lud06 ?? ''],
    enabled: enabled && !isAuthoritativelyDenied && hasRawPages && hasAnyLightningZap && options.recipientLightningPubkey === undefined && Boolean(lud16 || lud06),
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    retry: false,
    refetchInterval: (query) => query.state.status === 'error' ? ZAP_VERIFICATION_RETRY_INTERVAL_MS : false,
    queryFn: ({ signal }) => resolveZapReceiptAuthorizer({ lud16, lud06 }, signal),
  });

  // Confirm each historical video revision ID independently by (coordinate, revisionId)
  // so loading additional revisions on later pages preserves already-confirmed history.
  // Single-ID relay REQ hits Funnelcake's `relay_events_by_id` (retaining superseded
  // addressable revisions, unlike `/api/event/{id}` over `events_deduped`).
  const revisionQueriesEnabled = enabled
    && !isAuthoritativelyDenied
    && hasRawPages
    && options.confirmedRevisionIds === undefined;
  const revisionQueries = useQueries({
    queries: candidateRevisionIds.map((candidateId) => {
      const revisionQueryKey = ['video-zap-revision', targetCoordinate ?? '', candidateId] as const;
      return {
        queryKey: revisionQueryKey,
        enabled: revisionQueriesEnabled,
        staleTime: (query: { state: { data?: boolean } }) =>
          query.state.data === true ? Infinity : 5 * 60_000,
        gcTime: 10 * 60_000,
        retry: false,
        refetchInterval: (query: { state: { status: string; data?: boolean } }) =>
          query.state.status === 'error' && query.state.data !== true
            ? ZAP_VERIFICATION_RETRY_INTERVAL_MS
            : false,
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          if (!target) return false;
          return runRevisionLookupLimited(signal, async () => {
            const wsSignal = AbortSignal.any([signal, AbortSignal.timeout(VIDEO_ZAPS_WS_TIMEOUT_MS)]);
            const filters: NostrFilter[] = [{ ids: [candidateId], limit: 1 }];
            let relayError: unknown = null;
            try {
              // Production Nostrify NPool.query() swallows timeouts and CLOSED before EOSE,
              // returning []. Use readUntilEose when the pool exposes relay().req() so an
              // incomplete relay read throws instead of caching a 5-minute negative result.
              const relayEvents = typeof (nostr as Partial<RelaySource>).relay === 'function'
                ? await readUntilEose(nostr as RelaySource, PRIMARY_RELAY.url, filters, wsSignal)
                : await nostr.query(filters, { signal: wsSignal, relays: [PRIMARY_RELAY.url] });
              const match = relayEvents.find((event) => event.id === candidateId);
              if (match && isVerifiedHistoricalVideoRevision(match, target)) {
                return true;
              }
              wsSignal.throwIfAborted();
            } catch (err) {
              if (signal.aborted || (isAbortError(err) && !wsSignal.aborted)) throw err;
              relayError = err;
            }
            const restSignal = AbortSignal.any([signal, AbortSignal.timeout(VIDEO_ZAPS_REST_TIMEOUT_MS)]);
            const event = await fetchEventById(apiUrl, candidateId, restSignal);
            if (event && event.id === candidateId && isVerifiedHistoricalVideoRevision(event, target)) {
              return true;
            }
            if (relayError) {
              throw relayError;
            }
            return false;
          });
        },
      };
    }),
  });

  const resolvedNutzapInfo = options.recipientNutzapInfo !== undefined
    ? options.recipientNutzapInfo
    : (hasAnyNutzap ? (nutzapInfoQuery.data?.info ?? null) : null);

  const resolvedLightningPubkey = options.recipientLightningPubkey !== undefined
    ? options.recipientLightningPubkey
    : (hasAnyLightningZap && (lud16 || lud06) ? (lightningProviderQuery.data ?? null) : null);

  const hasExplicitConfirmedRevisions = options.confirmedRevisionIds !== undefined;
  const confirmedRevisionListKey = JSON.stringify(
    hasExplicitConfirmedRevisions
      ? Array.from(options.confirmedRevisionIds!).sort()
      : candidateRevisionIds.filter((_, index) => revisionQueries[index]?.data === true),
  );

  const confirmedRevisionList = useMemo<string[]>(
    () => JSON.parse(confirmedRevisionListKey) as string[],
    [confirmedRevisionListKey],
  );

  const confirmedRevisionIds = useMemo<ReadonlySet<string> | undefined>(
    () => (confirmedRevisionList.length > 0 ? new Set(confirmedRevisionList) : undefined),
    [confirmedRevisionList],
  );

  // Scope each rail's confirmed revision key to revisions referenced by that rail so
  // resolving a historical revision on one rail never re-triggers or clears the other.
  const lightningConfirmedRevisionsKey = useMemo(
    () => (hasExplicitConfirmedRevisions
      ? confirmedRevisionList
      : confirmedRevisionList.filter((id) => lightningCandidateRevisionSet.has(id))),
    [confirmedRevisionList, lightningCandidateRevisionSet, hasExplicitConfirmedRevisions],
  );
  const cashuConfirmedRevisionsKey = useMemo(
    () => (hasExplicitConfirmedRevisions
      ? confirmedRevisionList
      : confirmedRevisionList.filter((id) => cashuCandidateRevisionSet.has(id))),
    [confirmedRevisionList, cashuCandidateRevisionSet, hasExplicitConfirmedRevisions],
  );

  // Separate verification scopes & queries per payment rail so a stalled Cashu
  // mint never blocks Lightning receipts and a slow LNURL server never blocks Cashu.
  // Confirmed revision lists sit in their own key slot so monotonically adding a
  // newly confirmed revision on page 2 preserves page 1's verified rows on the same rail.
  const lightningBaseScopeKey = useMemo(
    () => JSON.stringify([
      videoId,
      target?.pubkey ?? '',
      targetCoordinate ?? '',
      resolvedLightningPubkey ?? '',
    ]),
    [
      videoId,
      target?.pubkey,
      targetCoordinate,
      resolvedLightningPubkey,
    ],
  );

  const cashuBaseScopeKey = useMemo(
    () => JSON.stringify([
      videoId,
      target?.pubkey ?? '',
      targetCoordinate ?? '',
      allowedMintsList,
      nutzapInfoKey(hasAnyNutzap ? resolvedNutzapInfo : null),
    ]),
    [
      videoId,
      target?.pubkey,
      targetCoordinate,
      allowedMintsList,
      hasAnyNutzap,
      resolvedNutzapInfo,
    ],
  );

  // Scoped cache of proof DLEQ checks verified under the current video/routing
  // scope so a transport failure on an older paginated receipt never drops
  // already-verified newer Cashu rows. Resets whenever scope changes or denied.
  const verifiedCashuProofsRef = useRef<{ scopeKey: string; keys: Set<string> }>({
    scopeKey: '',
    keys: new Set(),
  });
  if (isAuthoritativelyDenied || verifiedCashuProofsRef.current.scopeKey !== cashuBaseScopeKey) {
    verifiedCashuProofsRef.current = { scopeKey: cashuBaseScopeKey, keys: new Set() };
  }

  const lightningEnabled = enabled && !isAuthoritativelyDenied && hasRawPages && rawLightningEvents.length > 0;
  const cashuEnabled = enabled && !isAuthoritativelyDenied && hasRawPages && rawCashuEvents.length > 0;

  const verifiedLightningQuery = useQuery<VerifyVideoZapsResult>({
    queryKey: [
      'video-zaps-verified-lightning',
      lightningBaseScopeKey,
      lightningConfirmedRevisionsKey,
      rawLightningFingerprint,
    ],
    enabled: lightningEnabled,
    placeholderData: retainScopedPrefixPlaceholder(
      lightningEnabled,
      lightningBaseScopeKey,
      lightningConfirmedRevisionsKey,
      rawLightningFingerprint,
    ),
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!target || rawLightningEvents.length === 0) {
        return {
          entries: [] as VerifiedZapEntry[],
          lightningTotalMsat: 0,
          lightningTotalSats: 0,
          cashuTotalSats: 0,
          count: 0,
          hasMintTransportFailure: false,
        };
      }
      return verifyVideoZaps({
        events: rawLightningEvents,
        target,
        recipientNutzapInfo: null,
        recipientLightningPubkey: resolvedLightningPubkey,
        allowedMints: EMPTY_ALLOWED_MINTS,
        verifyDleq: UNUSED_VERIFY_DLEQ,
        confirmedRevisionIds,
        signal,
        allowInsecureLocal,
      });
    },
  });

  const verifiedCashuQuery = useQuery<VerifyVideoZapsResult>({
    queryKey: [
      'video-zaps-verified-cashu',
      cashuBaseScopeKey,
      cashuConfirmedRevisionsKey,
      rawCashuFingerprint,
    ],
    enabled: cashuEnabled,
    placeholderData: retainScopedPrefixPlaceholder(
      cashuEnabled,
      cashuBaseScopeKey,
      cashuConfirmedRevisionsKey,
      rawCashuFingerprint,
    ),
    staleTime: (query) => query.state.data?.hasMintTransportFailure ? 0 : 60_000,
    retry: false,
    refetchInterval: (query) => query.state.data?.hasMintTransportFailure ? ZAP_VERIFICATION_RETRY_INTERVAL_MS : false,
    queryFn: async ({ signal }) => {
      if (!target || rawCashuEvents.length === 0) {
        return {
          entries: [] as VerifiedZapEntry[],
          lightningTotalMsat: 0,
          lightningTotalSats: 0,
          cashuTotalSats: 0,
          count: 0,
          hasMintTransportFailure: false,
        };
      }
      return verifyVideoZaps({
        events: rawCashuEvents,
        target,
        recipientNutzapInfo: resolvedNutzapInfo,
        recipientLightningPubkey: null,
        allowedMints,
        verifyDleq,
        confirmedRevisionIds,
        verifiedProofKeys: verifiedCashuProofsRef.current.keys,
        signal,
        allowInsecureLocal,
      });
    },
  });

  const lightningVerified = lightningEnabled ? verifiedLightningQuery.data : undefined;
  const cashuVerified = cashuEnabled ? verifiedCashuQuery.data : undefined;

  const merged = useMemo<Omit<VerifyVideoZapsResult, 'hasMintTransportFailure'>>(() => {
    if (isAuthoritativelyDenied) {
      return { entries: [], lightningTotalMsat: 0, lightningTotalSats: 0, cashuTotalSats: 0, count: 0 };
    }
    const entries = [
      ...(lightningVerified?.entries ?? []),
      ...(cashuVerified?.entries ?? []),
    ].sort((a, b) => (b.createdAt - a.createdAt) || a.id.localeCompare(b.id));
    const lightningTotalMsat = lightningVerified?.lightningTotalMsat ?? 0;
    return {
      entries,
      lightningTotalMsat,
      lightningTotalSats: lightningTotalMsat / 1000,
      cashuTotalSats: cashuVerified?.cashuTotalSats ?? 0,
      count: entries.length,
    };
  }, [isAuthoritativelyDenied, lightningVerified, cashuVerified]);

  const lightningPending = lightningEnabled && !lightningVerified && verifiedLightningQuery.isLoading;
  const cashuPending = cashuEnabled && !cashuVerified && verifiedCashuQuery.isLoading;

  return {
    entries: merged.entries,
    lightningTotalMsat: merged.lightningTotalMsat,
    lightningTotalSats: merged.lightningTotalSats,
    cashuTotalSats: merged.cashuTotalSats,
    count: merged.count,
    isLoading: rawQuery.isLoading
      || (hasRawPages && !isAuthoritativelyDenied && merged.entries.length === 0 && (lightningPending || cashuPending)),
    hasMore: !isAuthoritativelyDenied && Boolean(rawQuery.hasNextPage),
    isFetching: rawQuery.isFetching,
    isLoadMoreError: !isAuthoritativelyDenied && rawQuery.isFetchNextPageError,
    loadMore: () => {
      if (!isAuthoritativelyDenied && rawQuery.hasNextPage && !rawQuery.isFetching) {
        void rawQuery.fetchNextPage({ cancelRefetch: false });
      }
    },
  };
}
