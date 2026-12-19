// ABOUTME: Fetches and client-side verifies raw 9321/9735 zap receipts for a video
// ABOUTME: Uses Funnelcake GET /api/videos/{id}/zaps with keyset pagination, revision confirmation, and WS fallback

import { useMemo } from 'react';
import {
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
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
import {
  fetchVerifiedNutzapInfo,
  type NutzapInfoRelayClient,
  type VerifiedNutzapInfo,
} from '@/lib/zaps/nutzapInfo';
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
const REVISION_LOOKUP_TIMEOUT_MS = 5000;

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
  // Build-time gate: with `VITE_CASHU_WALLET_ENABLED` unset, Rollup drops this
  // import, so zap history never loads `@/lib/cashu/mint` or `@cashu/cashu-ts`.
  // The build still emits both as lazy chunks for the wallet's own import.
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

function collectCandidateRevisionIds(events: NostrEvent[], currentVideoId: string): string[] {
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
  const allowInsecureLocal = import.meta.env.DEV;

  const videoId = target?.event?.id ?? '';
  const targetCoordinate = useMemo(() => (target ? zapTargetCoordinate(target) : null), [target]);
  const enabled = (options.enabled ?? true) && Boolean(videoId);

  const allowedMints = useMemo(() => {
    const set = new Set<string>();
    for (const url of [...getDefaultCashuMints(), ...walletSnapshot.mints]) {
      const normalized = tryNormalizeMintUrl(url, { allowInsecureLocal });
      if (normalized) set.add(normalized);
    }
    return set;
  }, [walletSnapshot.mints, allowInsecureLocal]);

  const rawQueryKey = useMemo(
    () => ['video-zaps-raw', videoId, targetCoordinate ?? ''] as const,
    [videoId, targetCoordinate],
  );

  const rawQuery = useInfiniteQuery<RawVideoZapsPage>({
    queryKey: rawQueryKey,
    enabled,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => (
      lastPage.source === 'rest' && lastPage.hasMore && lastPage.nextCursor
        ? lastPage.nextCursor
        : undefined
    ),
    queryFn: async ({ pageParam, signal }) => {
      const cursor = typeof pageParam === 'string' ? pageParam : undefined;

      if (cursor !== undefined) {
        const restResult = await fetchVideoZaps(apiUrl, videoId, {
          limit: VIDEO_ZAPS_PAGE_SIZE,
          cursor,
          signal,
        });
        if (restResult.status === 'not_found') {
          return { events: [], source: 'rest', nextCursor: null, hasMore: false, denied: true };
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
        // Authoritative REST denial / missing video (403 or 404 "Video not found"):
        // never bypass visibility enforcement with an unfiltered relay read.
        if (restResult.status === 'not_found') {
          return { events: [], source: 'rest', nextCursor: null, hasMore: false, denied: true };
        }
      } catch (err) {
        if (signal.aborted || isAbortError(err)) throw err;
      }

      // Preserve previously loaded REST pages (including denials) across transient refresh outages.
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
      const wsEvents = typeof (nostr as Partial<RelaySource>).relay === 'function'
        ? await readUntilEose(nostr as RelaySource, PRIMARY_RELAY.url, filters, wsSignal)
        : await nostr.query(filters, { signal: wsSignal, relays: [PRIMARY_RELAY.url] });
      wsSignal.throwIfAborted();

      return { events: wsEvents, source: 'ws', nextCursor: null, hasMore: false };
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
  const hasAnyNutzap = useMemo(() => allRawEvents.some((e) => e.kind === KIND_NUTZAP), [allRawEvents]);
  const hasAnyLightningZap = useMemo(() => allRawEvents.some((e) => e.kind === KIND_ZAP_RECEIPT), [allRawEvents]);

  const candidateRevisionIds = useMemo(
    () => (targetCoordinate && !isAuthoritativelyDenied ? collectCandidateRevisionIds(allRawEvents, videoId) : []),
    [allRawEvents, isAuthoritativelyDenied, targetCoordinate, videoId],
  );

  const nutzapInfoQuery = useQuery<VerifiedNutzapInfo | null>({
    queryKey: ['nutzap-info-observer', target?.pubkey ?? ''],
    enabled: enabled && !isAuthoritativelyDenied && hasRawPages && hasAnyNutzap && options.recipientNutzapInfo === undefined,
    staleTime: 30_000,
    gcTime: 60_000,
    retry: false,
    queryFn: ({ signal }) => fetchVerifiedNutzapInfo({
      apiUrl,
      nostr: nostr as NutzapInfoRelayClient,
      pubkey: target!.pubkey,
      signal,
      allowInsecureLocal,
      includeExpired: true,
    }),
  });

  const lud16 = author.data?.metadata?.lud16;
  const lud06 = author.data?.metadata?.lud06;
  const lightningProviderQuery = useQuery<string | null>({
    queryKey: ['zap-provider-pubkey', target?.pubkey ?? '', lud16 ?? '', lud06 ?? ''],
    enabled: enabled && !isAuthoritativelyDenied && hasRawPages && hasAnyLightningZap && options.recipientLightningPubkey === undefined && Boolean(lud16 || lud06),
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    retry: false,
    queryFn: ({ signal }) => resolveZapReceiptAuthorizer({ lud16, lud06 }, signal),
  });

  const revisionQueries = useQueries({
    queries: candidateRevisionIds.map((revisionId) => ({
      queryKey: ['video-zap-revision', targetCoordinate ?? '', revisionId] as const,
      enabled: enabled && !isAuthoritativelyDenied && Boolean(targetCoordinate) && options.confirmedRevisionIds === undefined,
      staleTime: 5 * 60_000,
      gcTime: 10 * 60_000,
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const filters: NostrFilter[] = [{ ids: [revisionId], limit: 1 }];
        let events: NostrEvent[] = [];
        let relayFailed = false;
        try {
          const relaySignal = AbortSignal.any([signal, AbortSignal.timeout(REVISION_LOOKUP_TIMEOUT_MS)]);
          events = typeof (nostr as Partial<RelaySource>).relay === 'function'
            ? await readUntilEose(nostr as RelaySource, PRIMARY_RELAY.url, filters, relaySignal)
            : await nostr.query(filters, { signal: relaySignal, relays: [PRIMARY_RELAY.url] });
        } catch (err) {
          if (signal.aborted) throw err;
          relayFailed = true;
        }
        if (events.some((event) => event.id === revisionId && isVerifiedHistoricalVideoRevision(event, target!))) {
          return true;
        }
        // REST gets its own deadline: a relay that ran out of time must not leave
        // the fallback with a signal that has already ended.
        const restSignal = AbortSignal.any([signal, AbortSignal.timeout(REVISION_LOOKUP_TIMEOUT_MS)]);
        const restEvent = await fetchEventById(apiUrl, revisionId, restSignal);
        if (restEvent && restEvent.id === revisionId && isVerifiedHistoricalVideoRevision(restEvent, target!)) {
          return true;
        }
        if (relayFailed) {
          throw new Error('Historical revision confirmation failed on relay');
        }
        return false;
      },
    })),
  });

  const resolvedNutzapInfo = options.recipientNutzapInfo !== undefined
    ? options.recipientNutzapInfo
    : (hasAnyNutzap ? (nutzapInfoQuery.data ?? null) : null);

  const resolvedLightningPubkey = options.recipientLightningPubkey !== undefined
    ? options.recipientLightningPubkey
    : (hasAnyLightningZap && (lud16 || lud06) ? (lightningProviderQuery.data ?? null) : null);

  const confirmedRevisionIds = useMemo<ReadonlySet<string> | undefined>(() => {
    if (options.confirmedRevisionIds !== undefined) return options.confirmedRevisionIds;
    const confirmed = candidateRevisionIds.filter((_, index) => revisionQueries[index]?.data === true);
    return confirmed.length > 0 ? new Set(confirmed) : undefined;
  }, [options.confirmedRevisionIds, candidateRevisionIds, revisionQueries]);

  const verifiedQuery = useQuery<VerifyVideoZapsResult>({
    queryKey: [
      'video-zaps-verified',
      videoId,
      targetCoordinate ?? '',
      allRawEvents.map((e) => e.id).join(','),
      resolvedLightningPubkey ?? '',
      resolvedNutzapInfo?.lockPubkey ?? '',
      resolvedNutzapInfo?.expiresAt ?? '',
      resolvedNutzapInfo?.mints.map((m) => `${m.normalized}:${m.units.join('|')}`).sort().join(',') ?? '',
      Array.from(allowedMints).sort().join(','),
      confirmedRevisionIds ? Array.from(confirmedRevisionIds).sort().join(',') : '',
    ],
    enabled: enabled && !isAuthoritativelyDenied && hasRawPages && allRawEvents.length > 0,
    placeholderData: (previousData, previousQuery) => {
      const prevKey = previousQuery?.queryKey;
      if (Array.isArray(prevKey) && prevKey[1] === videoId && prevKey[2] === (targetCoordinate ?? '')) {
        return previousData;
      }
      return undefined;
    },
    staleTime: 60_000,
    retry: false,
    queryFn: ({ signal }) => verifyVideoZaps({
      events: allRawEvents,
      target: target!,
      recipientNutzapInfo: resolvedNutzapInfo,
      recipientLightningPubkey: resolvedLightningPubkey,
      allowedMints,
      verifyDleq: options.verifyDleq ?? verifyDleqLazy,
      confirmedRevisionIds,
      signal,
      allowInsecureLocal,
    }),
  });

  const empty: VerifyVideoZapsResult = {
    entries: [],
    lightningTotalMsat: 0,
    lightningTotalSats: 0,
    cashuTotalSats: 0,
    count: 0,
  };
  const result = isAuthoritativelyDenied || allRawEvents.length === 0 ? empty : (verifiedQuery.data ?? empty);

  return {
    ...result,
    isLoading: rawQuery.isLoading
      || (hasRawPages && !isAuthoritativelyDenied && allRawEvents.length > 0 && !verifiedQuery.data && verifiedQuery.isLoading),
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
