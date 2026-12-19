// ABOUTME: Feed and player chip showing which series a video belongs to and jumping straight to that episode

import type { MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CaretRight, FilmStrip } from '@phosphor-icons/react';
import { SmartLink } from '@/components/SmartLink';
import { useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import { useSeriesLookup } from '@/hooks/useSeriesLookup';
import { buildSeriesPlayUrl, parseSeriesCoordinate } from '@/lib/series';
import { cn } from '@/lib/utils';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';

interface SeriesChipProps {
  video: Pick<ParsedVideoData, 'pubkey' | 'vineId' | 'seriesCoordinate'> & Partial<Pick<ParsedVideoData, 'kind'>>;
  activeSeriesCoordinate?: string;
  variant?: 'card' | 'overlay';
  className?: string;
}

function isSameTabNavigation(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0
    && !event.metaKey
    && !event.ctrlKey
    && !event.shiftKey
    && !event.altKey;
}

export function SeriesChip({
  video,
  activeSeriesCoordinate,
  variant = 'card',
  className,
}: SeriesChipProps) {
  const { t } = useTranslation();
  const { state: fullscreenState, exitFullscreen } = useFullscreenFeed();
  const parsedActive = parseSeriesCoordinate(activeSeriesCoordinate);
  const parsedVideo = parseSeriesCoordinate(video.seriesCoordinate, video.pubkey);
  const isSameActiveSeries = Boolean(
    parsedActive && parsedVideo && parsedActive.coordinate === parsedVideo.coordinate,
  );

  const { data } = useSeriesLookup(video, { enabled: !isSameActiveSeries });

  if (isSameActiveSeries || !data) {
    return null;
  }

  const label = t('series.chipLabel', {
    name: data.series.name,
    episode: data.episodeNumber,
    total: data.totalEpisodes,
    defaultValue: '{{name}} · Ep {{episode}} of {{total}}',
  });

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    event.stopPropagation();
    // Retire any originating fullscreen overlay on same-tab navigation so an unavailable
    // or empty destination falls back cleanly to the series grid instead of staying covered.
    if (fullscreenState.isOpen && isSameTabNavigation(event)) {
      exitFullscreen(fullscreenState.requestId);
    }
  };

  return (
    <SmartLink
      to={buildSeriesPlayUrl(data.series.pubkey, data.series.id, { listIndex: data.listIndex })}
      ownerPubkey={data.series.pubkey}
      state={video.vineId ? { seriesEpisodeCoordinate: `${SHORT_VIDEO_KIND}:${data.series.pubkey.toLowerCase()}:${video.vineId}` } : undefined}
      onClick={handleClick}
      aria-label={label}
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-full border-2 px-2.5 py-1 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        variant === 'overlay'
          ? 'border-white/30 bg-black/75 text-white hover:bg-black/90'
          : 'border-brand-dark-green bg-brand-yellow text-brand-dark-green hover:bg-brand-yellow/90 dark:border-brand-green dark:bg-brand-dark-green dark:text-brand-off-white dark:hover:bg-brand-dark-green/90',
        className,
      )}
    >
      <FilmStrip className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{label}</span>
      <CaretRight className="h-3 w-3 shrink-0" aria-hidden="true" />
    </SmartLink>
  );
}
