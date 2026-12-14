// ABOUTME: Fetches and client-side verifies raw 9321/9735 zap receipts for a video
// ABOUTME: Uses Funnelcake GET /api/videos/{id}/zaps with keyset pagination and WebSocket fallback

import { useMemo } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';

import { API_CONFIG } from '@/config/api';
import { PRIMARY_RELAY } from '@/config/relays';
import { getDefaultCashuMints, isCashuWalletEnabled } from '@/config/wallet';
import { useAuthor } from '@/hooks/useAuthor';
import { useCashuWallet } from '@/hooks/useCashuWallet';
import { tryNormalizeMintUrl } from '@/lib/cashu/mintUrl';
import { KIND_NUTZAP, type WireProof } from '@/lib/cashu/nip60';
import type { NutzapInfo } from '@/lib/cashu/nip61';
import { fetchVideoZaps } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { isAbortError } from '@/lib/funnelcakeFallbackReporting';
import { fetchVerifiedNutzapInfo } from '@/lib/zaps/nutzapInfo';
import {
  KIND_ZAP_RECEIPT,
  verifyVideoZaps,
  type VerifiedZapEntry,
  type VerifyDleqFn,
} from '@/lib/zaps/verifyVideoZaps';
import { resolveZapProviderInfo } from '@/lib/zaps/zapRequest';
import { zapTargetCoordinate, type ZapTarget } from '@/lib/zaps/zapTarget';

const VIDEO_ZAPS_PAGE_SIZE = 50;
const VIDEO_ZAPS_WS_TIMEOUT_MS = 8000;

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
        const restPage = await fetchVideoZaps(apiUrl, videoId, {
          limit: VIDEO_ZAPS_PAGE_SIZE,
          cursor,
          signal,
        });
        if (!restPage) {
          throw new Error('Funnelcake API returned no page for zap cursor');
        }
        return {
          events: restPage.data,
          source: 'rest',
          nextCursor: restPage.pagination.next_cursor,
          hasMore: restPage.pagination.has_more,
        };
      }

      if (isFunnelcakeAvailable(apiUrl)) {
        try {
          const restPage = await fetchVideoZaps(apiUrl, videoId, {
            limit: VIDEO_ZAPS_PAGE_SIZE,
            signal,
          });
          if (restPage) {
            return {
              events: restPage.data,
              source: 'rest',
              nextCursor: restPage.pagination.next_cursor,
              hasMore: restPage.pagination.has_more,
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
    () => allRawEvents.map((event) => `${event.id}:${event.created_at}:${event.sig}`),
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

  const nutzapInfoQuery = useQuery<NutzapInfo | null>({
    queryKey: ['nutzap-info', target?.pubkey ?? ''],
    enabled: enabled && rawQuery.isSuccess && hasAnyNutzap && options.recipientNutzapInfo === undefined,
    staleTime: 30_000,
    gcTime: 60_000,
    retry: false,
    queryFn: ({ signal }) => fetchVerifiedNutzapInfo({
      apiUrl,
      nostr,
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

  const resolvedNutzapInfo = options.recipientNutzapInfo !== undefined
    ? options.recipientNutzapInfo
    : (hasAnyNutzap ? (nutzapInfoQuery.data ?? null) : null);

  const resolvedLightningPubkey = options.recipientLightningPubkey !== undefined
    ? options.recipientLightningPubkey
    : (hasAnyLightningZap && (lud16 || lud06) ? (lightningProviderQuery.data ?? null) : null);

  const dependenciesReady =
    (!hasAnyNutzap || options.recipientNutzapInfo !== undefined || !nutzapInfoQuery.isPending) &&
    (!hasAnyLightningZap || options.recipientLightningPubkey !== undefined || (!author.isLoading && ((!lud16 && !lud06) || !lightningProviderQuery.isPending)));

  const confirmedRevisionsKey = useMemo(
    () => (options.confirmedRevisionIds ? Array.from(options.confirmedRevisionIds).sort() : []),
    [options.confirmedRevisionIds],
  );

  const verifiedQuery = useQuery({
    queryKey: [
      'video-zaps-verified',
      videoId,
      target?.pubkey ?? '',
      rawEventsFingerprint,
      allowedMintsList,
      nutzapInfoFingerprint(hasAnyNutzap ? resolvedNutzapInfo : null),
      resolvedLightningPubkey ?? '',
      confirmedRevisionsKey,
    ],
    enabled: enabled && rawQuery.isSuccess && dependenciesReady,
    placeholderData: keepPreviousData,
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
        confirmedRevisionIds: options.confirmedRevisionIds,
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
    isLoading: rawQuery.isLoading || (rawQuery.isSuccess && !verified && (verifiedQuery.isLoading || !dependenciesReady)),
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
