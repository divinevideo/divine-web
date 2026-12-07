import { useEffect, useRef } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { VideoGrid } from '@/components/VideoGrid';
import { Button } from '@/components/ui/button';
import { API_CONFIG, getFunnelcakeBaseUrl } from '@/config/api';
import { useAgeRestrictedPreference } from '@/hooks/useAgeRestrictedPreference';
import { useFeedBlocklist } from '@/hooks/useFeedBlocklist';
import { useContentModeration } from '@/hooks/useModeration';
import { usePageContentReady } from '@/hooks/usePageContentReady';
import { filterBlockedVideos } from '@/lib/blocklistFilter';
import { transformFunnelcakeResponse } from '@/lib/funnelcakeTransform';
import { videoAddress } from '@/lib/videoAddress';
import type { FunnelcakeVideoRaw } from '@/types/funnelcake';

interface RestorationPageParam {
  batch: number;
  offset: number;
}

class RestorationFeedError extends Error {
  constructor(readonly status: number) {
    super(`Restoration feed unavailable (${status})`);
  }
}

async function fetchRestorations(baseUrl: string, page: RestorationPageParam | null, signal: AbortSignal) {
  const url = new URL(`${baseUrl}/api/videos/recent-restorations`);
  if (page) {
    url.searchParams.set('batch', String(page.batch));
    url.searchParams.set('offset', String(page.offset));
  }
  const response = await fetch(url.toString(), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(API_CONFIG.funnelcake.timeout)]),
  });
  if (!response.ok) throw new RestorationFeedError(response.status);
  const { batch, data, next_offset: nextOffset } = await response.json() as {
    batch: number;
    data: FunnelcakeVideoRaw[];
    next_offset: number | null;
  };
  if (!Number.isSafeInteger(batch) || batch <= 0 || !Number.isFinite(new Date(batch * 1000).getTime()) || batch % 3600 !== 0
    || (page && page.batch !== batch) || !Array.isArray(data)
    || (nextOffset !== null && (!Number.isSafeInteger(nextOffset) || nextOffset <= (page?.offset ?? 0) || nextOffset >= 1000))) {
    throw new Error('Invalid restoration page');
  }
  return {
    batch,
    videos: transformFunnelcakeResponse(data),
    nextPage: nextOffset === null ? undefined : { batch, offset: nextOffset },
  };
}

function formatRestorationHour(batch: number, locale?: string): string {
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const start = new Date((batch - 3600) * 1000);
  const end = new Date(batch * 1000);
  return `${formatter.format(start)} – ${formatter.format(end)}`;
}

export default function RecentRestorationsPage() {
  const { t, i18n } = useTranslation();
  const { checkContent } = useContentModeration();
  const blockedPubkeys = useFeedBlocklist();
  const { shouldHideVideo } = useAgeRestrictedPreference();
  const queryClient = useQueryClient();
  const sentinel = useRef<HTMLDivElement>(null);
  const baseUrl = getFunnelcakeBaseUrl();
  const { key: visitKey } = useLocation();
  // Keep pages for Back without pinning a new visit to an earlier hour.
  const queryKey = ['recent-restorations', baseUrl, visitKey] as const;
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: null as RestorationPageParam | null,
    queryFn: ({ pageParam, signal }) => fetchRestorations(baseUrl, pageParam, signal),
    getNextPageParam: (lastPage) => lastPage.nextPage,
    staleTime: Infinity,
    gcTime: 10 * 60 * 1000,
    retry: false,
  });
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = query;
  const loaded = query.data?.pages.flatMap((page) => page.videos) ?? [];
  const seen = new Set<string>();
  const videos = filterBlockedVideos(loaded, blockedPubkeys).filter((video) => {
    const address = videoAddress(video);
    if (seen.has(address) || shouldHideVideo(video)) return false;
    const moderation = checkContent({
      pubkey: video.pubkey,
      eventId: video.id,
      hashtags: video.hashtags,
      text: video.content,
    });
    if (moderation.shouldFilter) return false;
    seen.add(address);
    return true;
  });
  const batch = query.data?.pages[0].batch;
  const range = batch && formatRestorationHour(batch, i18n.resolvedLanguage);
  const expired = query.error instanceof RestorationFeedError && query.error.status === 410;

  useEffect(() => {
    const target = sentinel.current;
    if (!target || !hasNextPage || isFetching || isFetchNextPageError || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        void fetchNextPage({ cancelRefetch: false });
      }
    }, { rootMargin: '300px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetching, isFetchNextPageError]);

  usePageContentReady(query.isPending ? null : videos.length ? 'ready' : query.isError ? 'error' : hasNextPage ? null : 'empty');

  return (
    <div className="container mx-auto max-w-6xl space-y-6 px-4 py-6">
      <header className="space-y-1">
        <h1 className="font-display text-2xl font-bold">{t('recentRestorations.title')}</h1>
        {range && <p className="text-muted-foreground">{t('recentRestorations.description', { range })}</p>}
      </header>
      {query.isPending && <p role="status" className="text-muted-foreground">{t('videoPage.loadingVideos')}</p>}
      {videos.length > 0 && <VideoGrid videos={videos} prioritizeFirstThumbnail />}
      {query.isSuccess && videos.length === 0 && !hasNextPage && (
        <p role="status" className="text-muted-foreground">{t('recentRestorations.empty')}</p>
      )}
      {query.isError && (
        <div role="alert" className="space-y-3">
          <p>{t(expired ? 'recentRestorations.expired' : 'profilePage.failedToLoadVideos')}</p>
          <Button variant="outline" onClick={() => {
            if (expired) void queryClient.resetQueries({ queryKey, exact: true });
            else if (isFetchNextPageError) void fetchNextPage({ cancelRefetch: false });
            else void query.refetch();
          }}>
            {t(expired ? 'rss.latestVideos' : 'profilePage.tryAgain')}
          </Button>
        </div>
      )}
      {hasNextPage && !isFetchNextPageError && (
        <div ref={sentinel} className="flex justify-center">
          <Button variant="outline" aria-busy={isFetching} disabled={isFetching} onClick={() => void fetchNextPage({ cancelRefetch: false })}>
            {t(isFetching ? 'profilePage.loadingMore' : 'recentRestorations.more')}
          </Button>
        </div>
      )}
    </div>
  );
}
