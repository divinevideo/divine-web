import { useEffect, useMemo, useState } from 'react';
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
import { videoAddress } from '@/lib/videoAddress';

async function fetchRestorationPage(apiUrl: string, pageParam: RestorationPageParam | null, signal: AbortSignal) {
  const page = await fetchRecentRestorations(apiUrl, pageParam, signal);
  return { batch: page.batch, videos: transformFunnelcakeResponse(page.data), nextPage: page.nextPage };
}

type RestorationPages = InfiniteData<Awaited<ReturnType<typeof fetchRestorationPage>>, RestorationPageParam | null>;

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
export function useRecentRestorations() {
  const { checkContent } = useContentModeration();
  const blockedPubkeys = useFeedBlocklist();
  const { shouldHideVideo } = useAgeRestrictedPreference();
  const queryClient = useQueryClient();
  const apiUrl = getFunnelcakeBaseUrl();
  const { key: visitKey } = useLocation();
  const [refreshError, setRefreshError] = useState<Error | null>(null);
  // Keep pages for Back without pinning a new visit to an earlier hour.
  const queryKey = useMemo(() => ['recent-restorations', apiUrl, visitKey] as const, [apiUrl, visitKey]);
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: null as RestorationPageParam | null,
    queryFn: ({ pageParam, signal }) => fetchRestorationPage(apiUrl, pageParam, signal),
    getNextPageParam: (lastPage) => lastPage.nextPage,
    staleTime: Infinity,
    gcTime: 10 * 60 * 1000,
    retry: shouldRetryRestorationFetch,
  });
  const pages = query.data?.pages;
  const hasPages = !!pages?.length;

  useEffect(() => {
    setRefreshError(null);
    if (!hasPages) return;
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
        const currentBatch = queryClient.getQueryData<RestorationPages>(queryKey)?.pages[0]?.batch;
        if (currentBatch !== undefined && latest.batch > currentBatch) {
          await queryClient.cancelQueries({ queryKey, exact: true });
          if (active) queryClient.setQueryData<RestorationPages>(queryKey, (current) =>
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
    const interval = window.setInterval(check, 60_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    if (Date.now() - (queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0) >= 60_000) check();
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [apiUrl, hasPages, queryClient, queryKey]);
  // Fetch-state changes re-render without new pages; don't rescan up to 1,000 clips.
  const { videos, hasAgeHiddenVideos } = useMemo(() => {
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
  }, [pages, blockedPubkeys, checkContent, shouldHideVideo]);

  return {
    query,
    videos,
    hasAgeHiddenVideos,
    batch: pages?.[0].batch,
    expired: query.error instanceof RestorationFeedError && query.error.status === 410,
    refreshError,
    loadLatest: () => {
      setRefreshError(null);
      return queryClient.resetQueries({ queryKey, exact: true });
    },
  };
}
