// ABOUTME: Single series row for Discovery's Series tab with creator header and scrollable episode previews

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FilmStrip, Play } from '@phosphor-icons/react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useAuthor } from '@/hooks/useAuthor';
import type { DiscoveredSeriesEpisodePreview, DiscoveredSeriesItem } from '@/hooks/useSeriesDiscovery';
import { buildListPath } from '@/lib/eventRouting';
import { getSafeProfileImage } from '@/lib/imageUtils';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { buildSeriesPlayUrl } from '@/lib/series';
import { isVideoThumbnailUrl } from '@/lib/videoThumbnail';
import { SHORT_VIDEO_KIND } from '@/types/video';

interface SeriesDiscoveryRowProps {
  series: DiscoveredSeriesItem;
  watchedAddresses: ReadonlySet<string>;
}

function isPreviewWatched(
  preview: DiscoveredSeriesEpisodePreview,
  watchedAddresses: ReadonlySet<string>,
): boolean {
  if (watchedAddresses.has(preview.videoId)) return true;
  if (preview.episodeCoordinate) {
    const parts = preview.episodeCoordinate.split(':');
    if (parts.length >= 3) {
      const pubkey = parts[1];
      const dTag = parts.slice(2).join(':');
      if (watchedAddresses.has(`${pubkey}:${SHORT_VIDEO_KIND}:${dTag}`)) {
        return true;
      }
    }
  }
  return false;
}

export function SeriesDiscoveryRow({ series, watchedAddresses }: SeriesDiscoveryRowProps) {
  const { t } = useTranslation();
  const author = useAuthor(series.pubkey);
  const authorMetadata = author.data?.metadata;
  const authorName = resolveDisplayName(authorMetadata, series.pubkey);
  const seriesHref = buildListPath(series.pubkey, series.listId);

  const watchedFlags = series.previews.map((preview) => (
    preview.number !== undefined && preview.listIndex !== undefined
      ? isPreviewWatched(preview, watchedAddresses)
      : false
  ));
  const firstUnwatchedIndex = series.previews.findIndex(
    (preview, idx) => preview.number !== undefined && preview.listIndex !== undefined && !watchedFlags[idx],
  );

  return (
    <article className="space-y-4 border-b border-border pb-6 last:border-b-0">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <Link
            to={seriesHref}
            className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <h2 className="font-display text-xl font-extrabold text-brand-dark-green hover:text-primary dark:text-brand-off-white">
              {series.title}
            </h2>
            {series.description && (
              <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">
                {series.description}
              </p>
            )}
          </Link>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Avatar size="xs">
                <AvatarImage src={getSafeProfileImage(authorMetadata?.picture)} alt="" />
                <AvatarFallback>{authorName[0]?.toUpperCase()}</AvatarFallback>
              </Avatar>
              <span className="truncate">{authorName}</span>
            </span>
            {series.episodeCount !== undefined && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <FilmStrip className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  {t('series.episodeCount', {
                    count: series.episodeCount,
                    defaultValue: '{{count}} episodes',
                  })}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {series.previews.length > 0 && (
        <div className="flex gap-3 overflow-x-auto pb-1 scrollbar-hide">
          {series.previews.map((preview, idx) => {
            const hasVerifiedPosition = preview.number !== undefined && preview.listIndex !== undefined;
            const watched = hasVerifiedPosition && watchedFlags[idx];
            const isNextUnwatched = hasVerifiedPosition && idx === firstUnwatchedIndex;
            const epLabel = preview.number !== undefined
              ? t('series.episodeShort', {
                  number: preview.number,
                  defaultValue: 'Ep {{number}}',
                })
              : null;
            const playHref = hasVerifiedPosition
              ? buildSeriesPlayUrl(series.pubkey, series.listId, {
                  listIndex: preview.listIndex,
                })
              : seriesHref;
            const linkState = hasVerifiedPosition && preview.episodeCoordinate
              ? { seriesEpisodeCoordinate: preview.episodeCoordinate }
              : undefined;
            const baseAriaName = epLabel
              ? (preview.title ? `${epLabel} ${preview.title}` : epLabel)
              : (preview.title || series.title);
            const ariaStatus = watched
              ? t('series.watched', { defaultValue: 'Watched' })
              : isNextUnwatched
                ? t('series.nextUp', { defaultValue: 'Next up' })
                : null;
            const ariaName = ariaStatus ? `${baseAriaName}, ${ariaStatus}` : baseAriaName;

            return (
              <Link
                key={`${preview.videoId}-${preview.number ?? idx}`}
                to={playHref}
                state={linkState}
                aria-label={ariaName}
                data-next-unwatched={isNextUnwatched ? 'true' : undefined}
                className="group block w-32 shrink-0 space-y-1.5 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-36"
              >
                <div className="relative aspect-[3/4] overflow-hidden rounded-2xl border-2 border-brand-dark-green/20 bg-muted transition-transform group-hover:-translate-y-0.5 dark:border-white/15">
                  {preview.thumbnailUrl && !preview.maskThumbnail && !isVideoThumbnailUrl(preview.thumbnailUrl, preview.video?.videoUrl) ? (
                    <img
                      src={preview.thumbnailUrl}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-brand-light-green/50 dark:bg-brand-dark-green/60">
                      <FilmStrip className="h-7 w-7 text-brand-dark-green dark:text-brand-green" aria-hidden="true" />
                    </div>
                  )}

                  {epLabel && (
                    <span className="absolute left-2 top-2 rounded-md bg-black/80 px-1.5 py-0.5 text-[11px] font-bold text-white tabular-nums">
                      {epLabel}
                    </span>
                  )}

                  {isNextUnwatched && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-3 right-2 inline-flex h-7 w-7 items-center justify-center rounded-full border-2 border-brand-dark-green bg-brand-green text-brand-dark-green shadow-sm"
                    >
                      <Play className="h-3.5 w-3.5" weight="fill" />
                    </span>
                  )}

                  {watched && (
                    <div className="absolute inset-x-0 bottom-0 h-1.5 bg-black/40" aria-hidden="true">
                      <div className="h-full w-full bg-brand-green" />
                    </div>
                  )}
                </div>

                <p className="line-clamp-1 text-xs font-medium text-foreground">
                  {preview.title || epLabel || series.title}
                </p>
              </Link>
            );
          })}
        </div>
      )}
    </article>
  );
}
