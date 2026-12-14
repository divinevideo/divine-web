// ABOUTME: Fetches and client-side verifies raw 9321/9735 zap receipts for a video
// ABOUTME: Uses Funnelcake GET /api/videos/{id}/zaps with keyset pagination and WebSocket fallback

import { useMemo } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';

import { API_CONFIG } from '@/config/api';
import { PRIMARY_RELAY } from '@/config/relays';
import { getDefaultCashuMints } from '@/config/wallet';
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
import { zapTargetCoordinate, type ZapTarget } from '@/lib/zaps/zapTarget';

const VIDEO_ZAPS_PAGE_SIZE = 50;
const VIDEO_ZAPS_WS_TIMEOUT_MS = 8000;

interface RawVideoZapsPage {
  events: NostrEvent[];
  source: 'rest' | 'ws';
  nextCursor: string | null;
  hasMore: boolean;
}

let cachedMintVerifyDleq: VerifyDleqFn | null = null;

async function verifyDleqLazy(mintUrl: string, proofs: WireProof[]): Promise<boolean> {
  if (!cachedMintVerifyDleq) {
    const { createMintOps } = await import('@/lib/cashu/mint');
    const mintOps = createMintOps();
    cachedMintVerifyDleq = (url, wireProofs) => mintOps.verifyDleq(url, wireProofs);
  }
  return cachedMintVerifyDleq(mintUrl, proofs);
}

export interface UseVideoZapsOptions {
  enabled?: boolean;
  recipientNutzapInfo?: NutzapInfo | null;
  verifyDleq?: VerifyDleqFn;
}

export interface UseVideoZapsResult {
  entries: VerifiedZapEntry[];
  totalSats: number;
  count: number;
  isLoading: boolean;
  hasMore: boolean;
  isFetchingMore: boolean;
  loadMore: () => void;
}

export function useVideoZaps(
  target: ZapTarget | null,
  options: UseVideoZapsOptions = {},
): UseVideoZapsResult {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const { snapshot: walletSnapshot } = useCashuWallet();
  const apiUrl = API_CONFIG.funnelcake.baseUrl;
  const videoId = target?.event?.id ?? '';
  const targetCoordinate = target ? zapTargetCoordinate(target) : null;
  const enabled = Boolean(options.enabled !== false && target?.event && videoId);

  const allowInsecureLocal = import.meta.env.DEV;
  const allowedMintsKey = useMemo(() => {
    const normalized = new Set<string>();
    for (const raw of [...getDefaultCashuMints(), ...walletSnapshot.mints]) {
      const url = tryNormalizeMintUrl(raw, { allowInsecureLocal });
      if (url) normalized.add(url);
    }
    return Array.from(normalized).sort().join(',');
  }, [walletSnapshot.mints, allowInsecureLocal]);

  const allowedMints = useMemo(
    () => new Set(allowedMintsKey ? allowedMintsKey.split(',') : []),
    [allowedMintsKey],
  );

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

      if (isFunnelcakeAvailable(apiUrl)) {
        try {
          const restPage = await fetchVideoZaps(apiUrl, videoId, {
            limit: VIDEO_ZAPS_PAGE_SIZE,
            cursor,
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
          if (cursor) throw err;
        }
      }

      // Only fall back to WebSocket for the initial page (cursor pagination is REST-only).
      if (cursor) {
        return { events: [], source: 'ws', nextCursor: null, hasMore: false };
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
  const rawSource: 'rest' | 'ws' = rawPages?.[0]?.source ?? 'rest';
  const rawEventIdsKey = useMemo(
    () => allRawEvents.map((event) => event.id).join(','),
    [allRawEvents],
  );
  const hasAnyNutzap = useMemo(
    () => allRawEvents.some((event) => event.kind === KIND_NUTZAP),
    [allRawEvents],
  );

  const recipientNutzapKey = options.recipientNutzapInfo
    ? `${options.recipientNutzapInfo.lockPubkey}:${options.recipientNutzapInfo.mints.map((m) => m.normalized).sort().join(',')}`
    : (options.recipientNutzapInfo === null ? 'none' : 'auto');

  // Verify accumulated pages together so cross-page proof-secret replays cannot double-count.
  const verifiedQuery = useQuery({
    queryKey: [
      'video-zaps-verified',
      videoId,
      target?.pubkey ?? '',
      rawSource,
      rawEventIdsKey,
      allowedMintsKey,
      recipientNutzapKey,
    ],
    enabled: enabled && rawQuery.isSuccess,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!target || allRawEvents.length === 0) {
        return { entries: [] as VerifiedZapEntry[], totalSats: 0, count: 0 };
      }

      let recipientNutzapInfo: NutzapInfo | null = options.recipientNutzapInfo ?? null;
      if (hasAnyNutzap && options.recipientNutzapInfo === undefined) {
        recipientNutzapInfo = await queryClient.fetchQuery({
          queryKey: ['nutzap-info', target.pubkey],
          staleTime: 30_000,
          queryFn: ({ signal: infoSignal }) => fetchVerifiedNutzapInfo({
            apiUrl,
            nostr,
            pubkey: target.pubkey,
            signal: infoSignal,
            allowInsecureLocal,
          }),
        }).catch((err) => {
          if (isAbortError(err) || signal.aborted) throw err;
          return null;
        });
      }

      return verifyVideoZaps({
        events: allRawEvents,
        target,
        recipientNutzapInfo,
        allowedMints,
        verifyDleq,
        source: rawSource,
        allowInsecureLocal,
      });
    },
  });

  const verified = verifiedQuery.data;

  return {
    entries: verified?.entries ?? [],
    totalSats: verified?.totalSats ?? 0,
    count: verified?.count ?? 0,
    isLoading: rawQuery.isLoading || (rawQuery.isSuccess && verifiedQuery.isLoading),
    hasMore: Boolean(rawQuery.hasNextPage),
    isFetchingMore: rawQuery.isFetchingNextPage,
    loadMore: () => {
      if (rawQuery.hasNextPage && !rawQuery.isFetchingNextPage) {
        void rawQuery.fetchNextPage();
      }
    },
  };
}
