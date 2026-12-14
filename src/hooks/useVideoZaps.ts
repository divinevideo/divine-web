// ABOUTME: Fetches and client-side verifies raw 9321/9735 zap receipts for a video
// ABOUTME: Uses Funnelcake GET /api/videos/{id}/zaps with keyset pagination, revision confirmation, and WS fallback

import { useMemo } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';

import { API_CONFIG } from '@/config/api';
import { PRIMARY_RELAY } from '@/config/relays';
import { getDefaultCashuMints, isCashuWalletEnabled } from '@/config/wallet';
import { useAuthor } from '@/hooks/useAuthor';
import { useCashuWallet } from '@/hooks/useCashuWallet';
import { isHex64 } from '@/lib/cashu/keys';
import { tryNormalizeMintUrl } from '@/lib/cashu/mintUrl';
import { KIND_NUTZAP, type WireProof } from '@/lib/cashu/nip60';
import type { NutzapInfo } from '@/lib/cashu/nip61';
import { fetchEventById, fetchVideoZaps } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { isAbortError } from '@/lib/funnelcakeFallbackReporting';
import { fetchVerifiedNutzapInfo } from '@/lib/zaps/nutzapInfo';
import {
  isVerifiedHistoricalVideoRevision,
  KIND_ZAP_RECEIPT,
  verifyVideoZaps,
  type VerifiedZapEntry,
  type VerifyDleqFn,
  type VerifyVideoZapsResult,
} from '@/lib/zaps/verifyVideoZaps';
import { resolveZapProviderInfo } from '@/lib/zaps/zapRequest';
import { zapTargetCoordinate, type ZapTarget } from '@/lib/zaps/zapTarget';

const VIDEO_ZAPS_PAGE_SIZE = 50;
const VIDEO_ZAPS_WS_TIMEOUT_MS = 8000;
const MAX_CANDIDATE_HISTORICAL_REVISIONS = 10;

interface RawVideoZapsPage {
  events: NostrEvent[];
  source: 'rest' | 'ws';
  nextCursor: string | null;
  hasMore: boolean;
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
  recipientNutzapInfo?: NutzapInfo | null;
  recipientLightningPubkey?: string | null;
  confirmedRevisionIds?: ReadonlySet<string>;
  verifyDleq?: VerifyDleqFn;
}

export interface UseVideoZapsResult {
  entries: VerifiedZapEntry[];
  totalSats: number;
  count: number;
  isLoading: boolean;
  hasMore: boolean;
  isFetchingMore: boolean;
  isLoadMoreError: boolean;
  loadMore: () => void;
}

function nutzapInfoFingerprint(info: NutzapInfo | null | undefined): string {
  if (info === undefined) return 'pending';
  if (info === null) return 'none';
  const mints = info.mints
    .map((mint) => `${mint.normalized}[${[...mint.units].sort().join('|')}]`)
    .sort()
    .join(';');
  return `${info.lockPubkey}::${mints}`;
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
    if (seen.size >= MAX_CANDIDATE_HISTORICAL_REVISIONS) break;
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

  const rawQuery = useInfiniteQuery<RawVideoZapsPage>({
    queryKey: ['video-zaps', videoId, target?.pubkey ?? '', targetCoordinate ?? ''],
    enabled,
    initialPageParam: undefined as string | undefined,
    staleTime: 10_000,
    gcTime: 5 * 60_000,
    retry: false,
    getNextPageParam: (lastPage) => (
      lastPage.source === 'rest' && lastPage.hasMore && lastPage.nextCursor
        ? lastPage.nextCursor
        : undefined
    ),
    queryFn: async ({ pageParam, signal }) => {
      const cursor = typeof pageParam === 'string' ? pageParam : undefined;

      if (cursor !== undefined) {
        if (!isFunnelcakeAvailable(apiUrl)) {
          throw new Error('Funnelcake API unavailable for next zap page');
        }
        const restResult = await fetchVideoZaps(apiUrl, videoId, {
          limit: VIDEO_ZAPS_PAGE_SIZE,
          cursor,
          signal,
        });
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

      if (isFunnelcakeAvailable(apiUrl)) {
        try {
          const restResult = await fetchVideoZaps(apiUrl, videoId, {
            limit: VIDEO_ZAPS_PAGE_SIZE,
            signal,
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
            };
          }
        } catch (err) {
          if (isAbortError(err)) throw err;
        }
      }

      const filters: Array<Record<string, unknown>> = [
        { kinds: [KIND_NUTZAP, KIND_ZAP_RECEIPT], '#e': [videoId], limit: VIDEO_ZAPS_PAGE_SIZE },
      ];
      if (targetCoordinate) {
        filters.push({ kinds: [KIND_NUTZAP, KIND_ZAP_RECEIPT], '#a': [targetCoordinate], limit: VIDEO_ZAPS_PAGE_SIZE });
      }

      const wsSignal = AbortSignal.any([signal, AbortSignal.timeout(VIDEO_ZAPS_WS_TIMEOUT_MS)]);
      const wsEvents = await nostr.query(filters as Parameters<typeof nostr.query>[0], {
        signal: wsSignal,
        relays: [PRIMARY_RELAY.url],
      });

      return {
        events: wsEvents,
        source: 'ws',
        nextCursor: null,
        hasMore: false,
      };
    },
  });

  const rawPages = rawQuery.data?.pages;
  const allRawEvents = useMemo(
    () => (rawPages ? rawPages.flatMap((page) => page.events) : []),
    [rawPages],
  );
  const rawEventsFingerprint = useMemo(
    () => allRawEvents.map(canonicalEventFingerprint),
    [allRawEvents],
  );
  const hasAnyNutzap = useMemo(
    () => allRawEvents.some((event) => event.kind === KIND_NUTZAP),
    [allRawEvents],
  );
  const hasAnyLightningZap = useMemo(
    () => allRawEvents.some((event) => event.kind === KIND_ZAP_RECEIPT),
    [allRawEvents],
  );
  const candidateRevisionIds = useMemo(
    () => (targetCoordinate ? collectCandidateRevisionIds(allRawEvents, videoId) : []),
    [allRawEvents, targetCoordinate, videoId],
  );

  const nutzapInfoQuery = useQuery<NutzapInfo | null>({
    queryKey: ['nutzap-info', target?.pubkey ?? ''],
    enabled: enabled && rawQuery.isSuccess && hasAnyNutzap && options.recipientNutzapInfo === undefined,
    staleTime: 30_000,
    gcTime: 60_000,
    retry: false,
    queryFn: ({ signal }) => fetchVerifiedNutzapInfo({
      apiUrl,
      nostr: nostr as Parameters<typeof fetchVerifiedNutzapInfo>[0]['nostr'],
      pubkey: target!.pubkey,
      signal,
      allowInsecureLocal,
    }),
  });

  const lud16 = author.data?.metadata?.lud16;
  const lud06 = author.data?.metadata?.lud06;
  const lightningProviderQuery = useQuery<string | null>({
    queryKey: ['zap-provider-pubkey', target?.pubkey ?? '', lud16 ?? '', lud06 ?? ''],
    enabled: enabled && rawQuery.isSuccess && hasAnyLightningZap && options.recipientLightningPubkey === undefined && Boolean(lud16 || lud06),
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const provider = await resolveZapProviderInfo({ lud16, lud06 }, signal);
      return provider?.nostrPubkey ?? null;
    },
  });

  const resolvedRevisionsQuery = useQuery<string[]>({
    queryKey: ['video-zap-revisions', targetCoordinate ?? '', candidateRevisionIds],
    enabled: enabled && rawQuery.isSuccess && options.confirmedRevisionIds === undefined && candidateRevisionIds.length > 0,
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!target || candidateRevisionIds.length === 0) return [];
      const confirmed: string[] = [];
      const results = await Promise.all(
        candidateRevisionIds.map(async (candidateId) => {
          if (isFunnelcakeAvailable(apiUrl)) {
            const event = await fetchEventById(apiUrl, candidateId, signal);
            if (event && event.id === candidateId && isVerifiedHistoricalVideoRevision(event, target)) {
              return candidateId;
            }
          }
          return null;
        }),
      );
      for (const id of results) {
        if (id) confirmed.push(id);
      }
      return confirmed.sort();
    },
  });

  const resolvedNutzapInfo = options.recipientNutzapInfo !== undefined
    ? options.recipientNutzapInfo
    : (hasAnyNutzap ? (nutzapInfoQuery.data ?? null) : null);

  const resolvedLightningPubkey = options.recipientLightningPubkey !== undefined
    ? options.recipientLightningPubkey
    : (hasAnyLightningZap && (lud16 || lud06) ? (lightningProviderQuery.data ?? null) : null);

  const confirmedRevisionIds = useMemo(() => {
    if (options.confirmedRevisionIds !== undefined) return options.confirmedRevisionIds;
    return resolvedRevisionsQuery.data && resolvedRevisionsQuery.data.length > 0
      ? new Set(resolvedRevisionsQuery.data)
      : undefined;
  }, [options.confirmedRevisionIds, resolvedRevisionsQuery.data]);

  const confirmedRevisionsKey = useMemo(
    () => (confirmedRevisionIds ? Array.from(confirmedRevisionIds).sort() : []),
    [confirmedRevisionIds],
  );

  // Scope key for everything except the appended page events, so placeholderData
  // ONLY retains rows while appending pages to the exact same video under the exact
  // same verification inputs (never across video switches or authorization changes).
  const verificationScopeKey = useMemo(
    () => JSON.stringify([
      videoId,
      target?.pubkey ?? '',
      targetCoordinate ?? '',
      allowedMintsList,
      nutzapInfoFingerprint(hasAnyNutzap ? resolvedNutzapInfo : null),
      resolvedLightningPubkey ?? '',
      confirmedRevisionsKey,
    ]),
    [
      videoId,
      target?.pubkey,
      targetCoordinate,
      allowedMintsList,
      hasAnyNutzap,
      resolvedNutzapInfo,
      resolvedLightningPubkey,
      confirmedRevisionsKey,
    ],
  );

  // Run verification independently as soon as raw events arrive — do not block
  // Cashu verification on a slow LNURL provider lookup or vice versa.
  const verifiedQuery = useQuery<VerifyVideoZapsResult>({
    queryKey: [
      'video-zaps-verified',
      verificationScopeKey,
      rawEventsFingerprint,
    ],
    enabled: enabled && rawQuery.isSuccess,
    placeholderData: (previousData, previousQuery) => {
      if (!enabled || !previousData || !previousQuery) return undefined;
      const prevKey = previousQuery.queryKey as [string, string, string[]];
      if (prevKey[1] !== verificationScopeKey) return undefined;
      const prevEvents = prevKey[2];
      if (!Array.isArray(prevEvents) || prevEvents.length > rawEventsFingerprint.length) return undefined;
      for (let i = 0; i < prevEvents.length; i += 1) {
        if (prevEvents[i] !== rawEventsFingerprint[i]) return undefined;
      }
      return previousData;
    },
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!target || allRawEvents.length === 0) {
        return { entries: [] as VerifiedZapEntry[], totalSats: 0, count: 0 };
      }

      return verifyVideoZaps({
        events: allRawEvents,
        target,
        recipientNutzapInfo: resolvedNutzapInfo,
        recipientLightningPubkey: resolvedLightningPubkey,
        allowedMints,
        verifyDleq,
        confirmedRevisionIds,
        signal,
        allowInsecureLocal,
      });
    },
  });

  const verified = verifiedQuery.data;

  return {
    entries: verified?.entries ?? [],
    totalSats: verified?.totalSats ?? 0,
    count: verified?.count ?? 0,
    isLoading: rawQuery.isLoading || (rawQuery.isSuccess && !verified && verifiedQuery.isLoading),
    hasMore: Boolean(rawQuery.hasNextPage),
    isFetchingMore: rawQuery.isFetchingNextPage,
    isLoadMoreError: rawQuery.isFetchNextPageError,
    loadMore: () => {
      if (rawQuery.hasNextPage && !rawQuery.isFetchingNextPage) {
        void rawQuery.fetchNextPage();
      }
    },
  };
}
