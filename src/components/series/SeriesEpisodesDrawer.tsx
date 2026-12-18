// ABOUTME: Expandable drawer listing every episode of a series with watched, playing, and New badges

import { useTranslation } from 'react-i18next';
import { Check, FilmStrip, Play } from '@phosphor-icons/react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import {
  shouldMaskSeriesEpisodeThumbnail,
  type SeriesEpisodeSlot,
} from '@/lib/seriesEpisodeSlots';
import { cn } from '@/lib/utils';
import { isVideoThumbnailUrl } from '@/lib/videoThumbnail';

interface SeriesEpisodesDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  series: VideoList;
  slots: readonly SeriesEpisodeSlot[];
  discoveredAgeRestrictedIds?: ReadonlySet<string>;
  onSelectEpisode: (playerIndex: number) => void;
}

export function SeriesEpisodesDrawer({
  open,
  onOpenChange,
  series,
  slots,
  discoveredAgeRestrictedIds,
  onSelectEpisode,
}: SeriesEpisodesDrawerProps) {
  const { t } = useTranslation();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md border-2 border-brand-dark-green bg-background p-0 sm:rounded-[22px]">
        <DialogHeader className="border-b px-5 py-4 text-left">
          <div className="flex items-center gap-2 text-xs font-bold text-primary">
            <FilmStrip className="h-4 w-4" aria-hidden="true" />
            <span>{t('series.label', { defaultValue: 'Series' })}</span>
          </div>
          <DialogTitle className="font-display text-xl font-extrabold">
            {series.name}
          </DialogTitle>
          <DialogDescription>
            {t('series.episodeCount', {
              count: slots.length,
              defaultValue: '{{count}} episodes',
            })}
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="max-h-[65vh]">
          <div className="divide-y p-2">
            {slots.map((slot) => {
              const playable = slot.playerIndex !== undefined;
              const title = slot.video?.title || slot.video?.content || t('series.episodeTitleFallback', {
                number: slot.number,
                defaultValue: 'Episode {{number}}',
              });
              const epLabel = t('series.episodeShort', {
                number: slot.number,
                defaultValue: 'Ep {{number}}',
              });

              return (
                <button
                  key={slot.number}
                  type="button"
                  disabled={!playable}
                  onClick={() => {
                    if (slot.playerIndex !== undefined) {
                      onSelectEpisode(slot.playerIndex);
                      onOpenChange(false);
                    }
                  }}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                    slot.progress === 'playing'
                      ? 'bg-primary/10 ring-2 ring-primary'
                      : 'hover:bg-accent',
                  )}
                >
                  <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-muted">
                    {slot.video?.thumbnailUrl
                      && !isVideoThumbnailUrl(slot.video.thumbnailUrl, slot.video.videoUrl)
                      && !shouldMaskSeriesEpisodeThumbnail(slot.video, discoveredAgeRestrictedIds) ? (
                      <img
                        src={slot.video.thumbnailUrl}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                        <FilmStrip className="h-5 w-5" aria-hidden="true" />
                      </div>
                    )}
                    <span className="absolute bottom-1 left-1 rounded bg-black/80 px-1 py-0.5 text-[10px] font-bold text-white tabular-nums">
                      {epLabel}
                    </span>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-foreground">
                        {title}
                      </span>
                      {slot.isNew && (
                        <span className="shrink-0 rounded-full bg-brand-green px-2 py-0.5 text-[10px] font-bold text-brand-dark-green">
                          {t('series.newBadge', { defaultValue: 'New' })}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                      {slot.progress === 'playing' ? (
                        <>
                          <Play className="h-3 w-3 text-primary" weight="fill" aria-hidden="true" />
                          <span className="font-semibold text-primary">
                            {t('series.nowPlaying', { defaultValue: 'Playing' })}
                          </span>
                        </>
                      ) : slot.progress === 'watched' ? (
                        <>
                          <Check className="h-3 w-3 text-primary" weight="bold" aria-hidden="true" />
                          <span>{t('series.watched', { defaultValue: 'Watched' })}</span>
                        </>
                      ) : !playable ? (
                        <span>{t('series.unavailable', { defaultValue: 'Unavailable' })}</span>
                      ) : null}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
