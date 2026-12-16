import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { AgeRestrictedPreferenceCard } from '@/components/AgeRestrictedPreferenceCard';
import { VideoGrid } from '@/components/VideoGrid';
import { Button } from '@/components/ui/button';
import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useRecentRestorations } from '@/hooks/useRecentRestorations';

function formatRestorationHour(batch: number, locale?: string): string {
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const start = new Date((batch - 3600) * 1000);
  const end = new Date(batch * 1000);
  return `${formatter.format(start)} – ${formatter.format(end)}`;
}

interface NextPageState {
  fetchNextPage: (options: { cancelRefetch: boolean }) => Promise<unknown>;
  hasNextPage: boolean;
  isFetching: boolean;
  isFetchNextPageError: boolean;
}

function useLoadMoreOnScroll(
  sentinel: RefObject<HTMLDivElement>,
  { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError }: NextPageState,
) {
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
  }, [sentinel, fetchNextPage, hasNextPage, isFetching, isFetchNextPageError]);
}

function RestorationLoadError({ expired, onRetry }: { expired: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="space-y-3">
      <p>{t(expired ? 'recentRestorations.expired' : 'profilePage.failedToLoadVideos')}</p>
      <Button variant="outline" onClick={onRetry}>
        {t(expired ? 'recentRestorations.latest' : 'profilePage.tryAgain')}
      </Button>
    </div>
  );
}

export default function RecentRestorationsPage() {
  const { t, i18n } = useTranslation();
  const sentinel = useRef<HTMLDivElement>(null);
  const {
    query, videos, hasAgeHiddenVideos, batch, expired, loadLatest, visitKey, refreshError, retryRefresh,
  } = useRecentRestorations();
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = query;
  const range = batch && formatRestorationHour(batch, i18n.resolvedLanguage);

  useLoadMoreOnScroll(sentinel, query);
  usePageContentReady(query.isPending ? null : videos.length ? 'ready' : query.isError ? 'error' : hasNextPage ? null : 'empty');

  return (
    <div className="container mx-auto max-w-6xl space-y-6 px-4 py-6">
      <header className="space-y-1">
        <h1 className="font-display text-2xl font-bold">{t('recentRestorations.title')}</h1>
        {range && <p className="text-muted-foreground">{t('recentRestorations.description', { range })}</p>}
      </header>
      {query.isPending && <p role="status" className="text-muted-foreground">{t('videoPage.loadingVideos')}</p>}
      {videos.length > 0 && (
        <VideoGrid
          videos={videos}
          prioritizeFirstThumbnail
          navigationContext={{ source: 'restorations', restorationBatch: batch, restorationVisitKey: visitKey }}
          navigationState={{ restorationGridVisit: visitKey }}
        />
      )}
      {query.isSuccess && videos.length === 0 && !hasNextPage && (
        hasAgeHiddenVideos
          ? <AgeRestrictedPreferenceCard />
          : <p role="status" className="text-muted-foreground">{t('recentRestorations.empty')}</p>
      )}
      {(query.isError || refreshError) && (
        <RestorationLoadError expired={expired} onRetry={() => {
          if (expired) void loadLatest();
          else if (isFetchNextPageError) void fetchNextPage({ cancelRefetch: false });
          else if (refreshError) retryRefresh();
          else void query.refetch();
        }} />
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
