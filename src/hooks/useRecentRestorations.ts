import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';

import { getFunnelcakeBaseUrl } from '@/config/api';
import { useAgeRestrictedPreference } from '@/hooks/useAgeRestrictedPreference';
import { useFeedBlocklist } from '@/hooks/useFeedBlocklist';
import { useContentModeration } from '@/hooks/useModeration';
import { filterBlockedVideos } from '@/lib/blocklistFilter';
import { transformFunnelcakeResponse } from '@/lib/funnelcakeTransform';
import {
  fetchRecentRestorations,
  RestorationFeedError,
  type RestorationPageParam,
} from '@/lib/recentRestorationsClient';
import type { ParsedVideoData } from '@/types/video';
import { videoAddress } from '@/lib/videoAddress';

async function fetchRestorationPage(apiUrl: string, pageParam: RestorationPageParam | null, signal: AbortSignal) {
  const page = await fetchRecentRestorations(apiUrl, pageParam, signal);
  return { batch: page.batch, videos: transformFunnelcakeResponse(page.data), nextPage: page.nextPage };
}

interface RestorationPage {
  batch: number;
  videos: ParsedVideoData[];
  nextPage: RestorationPageParam | undefined;
}

type RestorationPages = InfiniteData<RestorationPage, RestorationPageParam | null>;

function restorationPlaybackKey(apiUrl: string, visitKey: string, batch: number) {
  return ['recent-restorations-playback', apiUrl, visitKey, batch] as const;
}

/**
 * Funnelcake answers 503 on purpose while its hydration slots are busy or a
 * replica has not loaded the newer hour yet. Retry those and network failures
 * with React Query's backoff; a 4xx such as an expired batch never recovers.
 */
function shouldRetryRestorationFetch(failureCount: number, error: Error): boolean {
  return failureCount < 2 && !(error instanceof RestorationFeedError && error.status < 500);
}

/**
 * Ranked restorations for one browser history entry, with the viewer's
 * blocklist, age-restriction and moderation rules applied.
 */
export function useRecentRestorations(options: { visitKey?: string; batch?: number; enabled?: boolean } = {}) {
  const { checkContent } = useContentModeration();
  const blockedPubkeys = useFeedBlocklist();
  const { shouldHideVideo } = useAgeRestrictedPreference();
  const queryClient = useQueryClient();
  const apiUrl = getFunnelcakeBaseUrl();
  const { key } = useLocation();
  const [refreshError, setRefreshError] = useState<Error | null>(null);
  const retryRefresh = useRef<() => void>();
  const visitKey = options.visitKey ?? key;
  // Keep pages for Back without pinning a new visit to an earlier hour.
  const visitQueryKey = useMemo(() => ['recent-restorations', apiUrl, visitKey] as const, [apiUrl, visitKey]);
  const queryKey = options.batch
    ? restorationPlaybackKey(apiUrl, visitKey, options.batch)
    : visitQueryKey;
  const query = useInfiniteQuery<RestorationPage, Error, RestorationPages, readonly unknown[], RestorationPageParam | null>({
    queryKey,
    initialPageParam: options.batch ? { batch: options.batch, offset: 0 } : null as RestorationPageParam | null,
    enabled: options.enabled ?? true,
    initialData: (): RestorationPages | undefined => {
      if (!options.batch) return undefined;
      const cached = queryClient.getQueryData<RestorationPages>(visitQueryKey);
      if (cached?.pages[0]?.batch !== options.batch) return undefined;
      return { ...cached, pageParams: [{ batch: options.batch, offset: 0 }, ...cached.pageParams.slice(1)] };
    },
    queryFn: ({ pageParam, signal }) => fetchRestorationPage(apiUrl, pageParam, signal),
    getNextPageParam: (lastPage) => lastPage.nextPage,
    staleTime: Infinity,
    gcTime: 10 * 60 * 1000,
    retry: shouldRetryRestorationFetch,
  });
  const data = query.data;
  useEffect(() => {
    const batch = data?.pages[0]?.batch;
    if (!data || batch === undefined) return;
    const otherKey = options.batch ? visitQueryKey : restorationPlaybackKey(apiUrl, visitKey, batch);
    const firstPageParam = options.batch ? null : { batch, offset: 0 };
    queryClient.setQueryData<RestorationPages>(otherKey, current => {
      if (current?.pages[0]?.batch !== batch || current.pages.length >= data.pages.length) return undefined;
      return { ...data, pageParams: [firstPageParam, ...data.pageParams.slice(1)] };
    }, { updatedAt: queryClient.getQueryState(otherKey)?.dataUpdatedAt });
  }, [apiUrl, data, options.batch, queryClient, visitKey, visitQueryKey]);
  const pages = data?.pages;
  const hasPages = !!pages?.length;

  useEffect(() => {
    setRefreshError(null);
    if (!hasPages || options.batch || options.enabled === false) return;
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (!active || pending || document.visibilityState === 'hidden') return;
      pending = true;
      try {
        const latest = await queryClient.fetchQuery({
          queryKey: ['latest-restorations', apiUrl],
          queryFn: ({ signal }) => fetchRestorationPage(apiUrl, null, signal),
          staleTime: 0,
          gcTime: 60_000,
          retry: shouldRetryRestorationFetch,
        });
        if (!active) return;
        const currentBatch = queryClient.getQueryData<RestorationPages>(visitQueryKey)?.pages[0]?.batch;
        if (currentBatch !== undefined && latest.batch > currentBatch) {
          await queryClient.cancelQueries({ queryKey: visitQueryKey, exact: true });
          if (active) queryClient.setQueryData<RestorationPages>(visitQueryKey, (current) =>
            current && latest.batch > current.pages[0].batch ? { pages: [latest], pageParams: [null] } : current);
        }
        if (active) setRefreshError(null);
      } catch (error) {
        if (active) setRefreshError(error instanceof Error ? error : new Error(String(error)));
      } finally {
        pending = false;
      }
    };
    const check = () => { void refresh(); };
    retryRefresh.current = check;
    const interval = window.setInterval(check, 60_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    if (Date.now() - (queryClient.getQueryState(visitQueryKey)?.dataUpdatedAt ?? 0) >= 60_000) check();
    return () => {
      active = false;
      retryRefresh.current = undefined;
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [apiUrl, hasPages, options.batch, options.enabled, queryClient, visitQueryKey]);
  // Fetch-state changes re-render without new pages; don't rescan up to 1,000 clips.
  const isVideoAllowed = useCallback((video: ParsedVideoData) => {
    if (filterBlockedVideos([video], blockedPubkeys).length === 0) return false;
    const moderation = checkContent({
      pubkey: video.pubkey,
      eventId: video.id,
      hashtags: video.hashtags,
      text: video.content,
    });
    if (moderation.shouldFilter) return false;
    if (shouldHideVideo(video)) return false;
    return true;
  }, [blockedPubkeys, checkContent, shouldHideVideo]);

  const selectVideos = useCallback((pages: Array<{ videos: ParsedVideoData[] }> | undefined) => {
    const seen = new Set<string>();
    let hasAgeHiddenVideos = false;
    const videos = filterBlockedVideos(pages?.flatMap((page) => page.videos) ?? [], blockedPubkeys).filter((video) => {
      const address = videoAddress(video);
      if (seen.has(address)) return false;
      const moderation = checkContent({
        pubkey: video.pubkey,
        eventId: video.id,
        hashtags: video.hashtags,
        text: video.content,
      });
      if (moderation.shouldFilter) return false;
      if (shouldHideVideo(video)) {
        hasAgeHiddenVideos = true;
        return false;
      }
      seen.add(address);
      return true;
    });
    return { videos, hasAgeHiddenVideos };
  }, [blockedPubkeys, checkContent, shouldHideVideo]);
  const { videos, hasAgeHiddenVideos } = useMemo(() => selectVideos(pages), [pages, selectVideos]);
  const fetchNextVideos = async () => {
    let result = await query.fetchNextPage({ cancelRefetch: false });
    if (result.isError) throw result.error;
    let nextVideos = selectVideos(result.data?.pages).videos;
    for (let skipped = 0; nextVideos.length <= videos.length && result.hasNextPage && skipped < 4; skipped++) {
      result = await query.fetchNextPage({ cancelRefetch: false });
      if (result.isError) throw result.error;
      nextVideos = selectVideos(result.data?.pages).videos;
    }
    return nextVideos;
  };

  return {
    query,
    videos,
    isVideoAllowed,
    fetchNextVideos,
    visitKey,
    hasAgeHiddenVideos,
    batch: pages?.[0].batch,
    expired: query.error instanceof RestorationFeedError && query.error.status === 410,
    refreshError,
    retryRefresh: () => retryRefresh.current?.(),
    loadLatest: () => {
      setRefreshError(null);
      return queryClient.resetQueries({ queryKey, exact: true });
    },
  };
}
