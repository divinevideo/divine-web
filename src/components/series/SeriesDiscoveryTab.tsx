// ABOUTME: Discovery Series tab showing paginated public video series rows with episode previews

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { FilmStrip } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useSeriesDiscovery } from '@/hooks/useSeriesDiscovery';
import { useWatchHistoryScope } from '@/hooks/useWatchHistoryScope';
import { readWatchedVideos } from '@/lib/watchHistory';
import { SeriesDiscoveryRow } from './SeriesDiscoveryRow';

export function SeriesDiscoveryTab() {
  const { t } = useTranslation();
  const { scope } = useWatchHistoryScope();
  const {
    series,
    isLoading,
    isError,
    isFetchNextPageError,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    refetch,
  } = useSeriesDiscovery();

  const watchedAddresses = useMemo(() => readWatchedVideos(scope), [scope]);

  if (isLoading && series.length === 0) {
    return (
      <div
        role="status"
        className="space-y-6"
        aria-label={t('series.discoveryLoadingAria', { defaultValue: 'Loading series' })}
      >
        {Array.from({ length: 3 }, (_, rowIndex) => (
          <div key={rowIndex} className="space-y-3 border-b border-border pb-6">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-72" />
            <div className="flex gap-3 overflow-hidden">
              {Array.from({ length: 4 }, (_, cardIndex) => (
                <Skeleton key={cardIndex} className="aspect-[3/4] w-32 shrink-0 rounded-2xl sm:w-36" />
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (isError && !isFetchNextPageError && series.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed p-10 text-center">
        <FilmStrip className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
        <p className="font-semibold text-foreground">
          {t('series.discoveryErrorTitle', { defaultValue: 'Series did not load.' })}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('series.discoveryErrorDescription', { defaultValue: 'Something got in the way. Try again?' })}
        </p>
        <Button type="button" variant="outline" className="mt-4" onClick={() => void refetch()}>
          {t('series.tryAgain', { defaultValue: 'Try again' })}
        </Button>
      </div>
    );
  }

  if (series.length === 0 && !hasNextPage && !isFetchNextPageError) {
    return (
      <div className="rounded-2xl border border-dashed p-10 text-center">
        <FilmStrip className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
        <p className="font-semibold text-foreground">
          {t('series.discoveryEmptyTitle', { defaultValue: 'No series yet.' })}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('series.discoveryEmptyDescription', {
            defaultValue: 'Stories told one loop at a time will show up here.',
          })}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {isError && !isFetchNextPageError && series.length > 0 && (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed p-4 text-center">
          <p className="text-sm text-muted-foreground">
            {t('series.discoveryErrorDescription', { defaultValue: 'Something got in the way. Try again?' })}
          </p>
          <Button type="button" variant="outline" onClick={() => void refetch()}>
            {t('series.tryAgain', { defaultValue: 'Try again' })}
          </Button>
        </div>
      )}

      {series.map((item) => (
        <SeriesDiscoveryRow
          key={item.coordinate}
          series={item}
          watchedAddresses={watchedAddresses}
        />
      ))}

      {isFetchNextPageError && (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed p-6 text-center">
          <p className="text-sm text-muted-foreground">
            {t('series.discoveryErrorDescription', { defaultValue: 'Something got in the way. Try again?' })}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={isFetchingNextPage}
            onClick={() => void fetchNextPage()}
          >
            {t('series.tryAgain', { defaultValue: 'Try again' })}
          </Button>
        </div>
      )}

      {hasNextPage && !isFetchNextPageError && (
        <div className="flex justify-center pt-2">
          <Button
            type="button"
            variant="outline"
            disabled={isFetchingNextPage}
            onClick={() => void fetchNextPage()}
          >
            {isFetchingNextPage
              ? t('series.loadingMore', { defaultValue: 'Loading more…' })
              : t('series.loadMore', { defaultValue: 'Load more series' })}
          </Button>
        </div>
      )}
    </div>
  );
}
