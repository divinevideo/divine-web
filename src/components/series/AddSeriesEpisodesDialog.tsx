// ABOUTME: Picker dialog letting a series creator add their already-published videos in chosen order with cross-series move confirmation

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNostr } from '@nostrify/react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { CircleNotch, FilmStrip, Warning } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useAddPublishedVideosToSeries,
  type PendingSeriesListUpdates,
} from '@/hooks/useSeriesMutations';
import { useToast } from '@/hooks/useToast';
import { useDiscoveredAgeRestrictedIds } from '@/hooks/useAgeRestrictedPreference';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import type { CachedNostrQueryOptions } from '@/lib/cachedNostr';
import { parseVideoDataFromEvent } from '@/lib/parsedVideoData';
import { isNewerParsedVideo } from '@/lib/parsedVideoSelection';
import {
  buildSeriesCoordinate,
  getSeriesEpisodeCoordinates,
  parseSeriesCoordinate,
} from '@/lib/series';
import { cn } from '@/lib/utils';
import { readPendingSeriesAddition, writePendingSeriesAddition } from '@/lib/seriesPendingUpdates';
import { shouldMaskSeriesEpisodeThumbnail } from '@/lib/seriesEpisodeSlots';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';

interface AddSeriesEpisodesDialogProps {
  open: boolean;
  onClose: () => void;
  series: VideoList;
  onEpisodesAdded?: (addedCoordinates: string[]) => void;
}

export function AddSeriesEpisodesDialog({
  open,
  onClose,
  series,
  onEpisodesAdded,
}: AddSeriesEpisodesDialogProps) {
  const { t } = useTranslation();
  const { nostr } = useNostr();
  const { toast } = useToast();
  const addPublished = useAddPublishedVideosToSeries();
  const owner = series.pubkey.toLowerCase();
  const targetSeriesCoord = buildSeriesCoordinate(owner, series.id);
  const [selectedCoords, setSelectedCoords] = useState<string[]>(() => readPendingSeriesAddition(targetSeriesCoord)?.failedCoordinates ?? []);
  const [confirmMoveOpen, setConfirmMoveOpen] = useState(false);
  const [confirmDiscardPending, setConfirmDiscardPending] = useState(false);
  const [pendingListUpdates, setPendingListUpdates] = useState<PendingSeriesListUpdates | null>(() => readPendingSeriesAddition(targetSeriesCoord)?.updates ?? null);
  const [pendingFailedCoords, setPendingFailedCoords] = useState<string[]>(() => readPendingSeriesAddition(targetSeriesCoord)?.failedCoordinates ?? []);
  const discoveredAgeRestrictedIds = useDiscoveredAgeRestrictedIds();
  const existingEpisodeCoords = useMemo(
    () => new Set(getSeriesEpisodeCoordinates(series)),
    [series],
  );
  const baseEpisodeCount = existingEpisodeCoords.size;

  const pageSize = 100;
  const { data, isLoading, isError, isFetchingNextPage, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: ['series-add-candidates', owner, series.id],
    initialPageParam: undefined as number | undefined,
    queryFn: async (context) => {
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(8000)]);
      const events = await nostr.query(
        [{
          kinds: [SHORT_VIDEO_KIND],
          authors: [owner],
          limit: pageSize,
          until: context.pageParam,
        }],
        { signal, requireComplete: true } satisfies CachedNostrQueryOptions,
      );
      const oldest = Math.min(...events.map((event) => event.created_at));
      return {
        videos: events.map(parseVideoDataFromEvent).filter((video): video is ParsedVideoData => Boolean(video)),
        eventIds: events.map((event) => event.id),
        nextUntil: events.length >= pageSize && Number.isFinite(oldest) ? oldest : undefined,
      };
    },
    getNextPageParam: (lastPage, allPages) => {
      if (lastPage.nextUntil === undefined) return undefined;
      const seen = new Set(allPages.slice(0, -1).flatMap((page) => page.eventIds));
      return lastPage.eventIds.some((id) => !seen.has(id)) ? lastPage.nextUntil : lastPage.nextUntil - 1;
    },
    enabled: open,
  });

  const candidateVideos = useMemo(() => {
    const byCoordinate = new Map<string, ParsedVideoData>();
    for (const video of data?.pages.flatMap((page) => page.videos) ?? []) {
      if (!video.vineId || video.pubkey.toLowerCase() !== owner) continue;
      const coord = `${SHORT_VIDEO_KIND}:${owner}:${video.vineId}`;
      if (existingEpisodeCoords.has(coord)) continue;
      const existing = byCoordinate.get(coord);
      if (!existing || isNewerParsedVideo(video, existing)) byCoordinate.set(coord, video);
    }
    return Array.from(byCoordinate.values()).sort((a, b) => b.createdAt - a.createdAt);
  }, [data, existingEpisodeCoords, owner]);

  const videoByCoord = useMemo(() => {
    const map = new Map<string, ParsedVideoData>();
    for (const video of candidateVideos) {
      if (!video.vineId) continue;
      map.set(`${SHORT_VIDEO_KIND}:${owner}:${video.vineId}`, video);
    }
    return map;
  }, [candidateVideos, owner]);

  const pickedVideos = useMemo(
    () => selectedCoords
      .map((coord) => videoByCoord.get(coord))
      .filter((video): video is ParsedVideoData => Boolean(video)),
    [selectedCoords, videoByCoord],
  );

  const videosInOtherSeries = useMemo(
    () => pickedVideos.filter((video) => {
      const prior = parseSeriesCoordinate(video.seriesCoordinate, owner)?.coordinate;
      return Boolean(prior && prior !== targetSeriesCoord);
    }),
    [owner, pickedVideos, targetSeriesCoord],
  );

  const toggleCoordinate = (coord: string) => {
    setSelectedCoords((previous) => (
      previous.includes(coord)
        ? previous.filter((item) => item !== coord)
        : [...previous, coord]
    ));
  };

  const runAdd = async () => {
    setConfirmMoveOpen(false);
    setConfirmDiscardPending(false);
    const wasRetry = Boolean(pendingListUpdates);
    if (addPublished.isPending || (!pendingListUpdates && pickedVideos.length === 0)) return;

    try {
      const outcome = await addPublished.mutateAsync(
        pendingListUpdates
          ? {
              targetSeries: series,
              videos: [],
              retryListUpdates: pendingListUpdates,
            }
          : {
              targetSeries: series,
              videos: pickedVideos,
            },
      );

      if (outcome.succeeded.length > 0 && !outcome.targetAppendFailed
        && (!pendingListUpdates || pendingListUpdates.targetNeedsAppend)) {
        onEpisodesAdded?.(outcome.succeeded);
      }

      const failedCoords = wasRetry
        ? pendingFailedCoords
        : outcome.failed.map((item) => item.coordinate);

      if (outcome.pendingListUpdates) {
        setPendingListUpdates(outcome.pendingListUpdates);
        setPendingFailedCoords(failedCoords);
        setSelectedCoords(failedCoords);
        writePendingSeriesAddition(targetSeriesCoord, { updates: outcome.pendingListUpdates, failedCoordinates: failedCoords });
        toast({
          title: outcome.pendingListUpdates.targetNeedsAppend
            ? t('series.attachErrorTitle', { defaultValue: 'Video is live, but series update failed' })
            : t('series.addErrorTitle', { defaultValue: 'Could not add episodes' }),
          description: outcome.pendingListUpdates.targetNeedsAppend
            ? t('series.attachErrorDescription', {
                defaultValue: 'Your video published. Retry attaching it to the series without re-uploading.',
              })
            : t('series.notifyErrorDescription', {
                defaultValue: 'Relay trouble got in the way. Try again?',
              }),
          variant: 'destructive',
        });
        return;
      }

      setPendingListUpdates(null);
      setPendingFailedCoords([]);
      writePendingSeriesAddition(targetSeriesCoord, null);

      if (failedCoords.length > 0) {
        // Keep only the failed videos selected so the creator can retry cleanly.
        setSelectedCoords(failedCoords);
        toast({
          title: t('series.addPartialErrorTitle', { defaultValue: 'Some episodes could not be added' }),
          description: t('series.addPartialErrorDescription', {
            failedCount: failedCoords.length,
            defaultValue: '{{failedCount}} video(s) stayed selected so you can try again.',
          }),
          variant: 'destructive',
        });
        return;
      }

      toast({
        title: t('series.episodesAddedTitle', { defaultValue: 'Episodes added' }),
        description: t('series.episodesAddedDescription', {
          count: outcome.succeeded.length,
          defaultValue: 'Added {{count}} episode(s) to this series.',
        }),
      });
      setSelectedCoords([]);
      onClose();
    } catch (error) {
      toast({
        title: t('series.addErrorTitle', { defaultValue: 'Could not add episodes' }),
        description: error instanceof Error ? error.message : t('series.notifyErrorDescription', {
          defaultValue: 'Relay trouble got in the way. Try again?',
        }),
        variant: 'destructive',
      });
    }
  };

  const requestClose = () => {
    if (addPublished.isPending) return;
    if (pendingListUpdates && !confirmDiscardPending) {
      setConfirmDiscardPending(true);
      return;
    }
    setConfirmDiscardPending(false);
    setPendingListUpdates(null);
    setPendingFailedCoords([]);
    onClose();
  };

  const handlePrimaryClick = () => {
    if (addPublished.isPending) return;
    if (pendingListUpdates) {
      void runAdd();
      return;
    }
    if (pickedVideos.length === 0) return;
    if (videosInOtherSeries.length > 0) {
      setConfirmMoveOpen(true);
      return;
    }
    void runAdd();
  };

  const addButtonLabel = pendingListUpdates
    ? t('series.retryAttachButton', { defaultValue: 'Retry attaching' })
    : t('series.addCountEpisodes', {
        count: selectedCoords.length,
        defaultValue: 'Add {{count}} episodes',
      });

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) requestClose(); }}>
      <DialogContent className="max-w-2xl border-2 border-brand-dark-green sm:rounded-[22px]">
        <DialogHeader>
          <DialogTitle className="font-display text-xl font-extrabold">
            {t('series.addEpisodesTitle', { defaultValue: 'Add published videos' })}
          </DialogTitle>
          <DialogDescription>
            {t('series.addEpisodesDescription', {
              defaultValue: 'Tap your videos in the order they should join the end of this series.',
            })}
          </DialogDescription>
        </DialogHeader>

        {pendingListUpdates && !confirmDiscardPending && (
          <p role="alert" className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
            {t('series.attachErrorTitle', { defaultValue: 'Video is live, but series update failed' })}
          </p>
        )}
        {confirmDiscardPending ? (
          <div className="space-y-4 rounded-2xl border-2 border-brand-dark-green bg-muted/40 p-5">
            <div className="flex items-start gap-3">
              <Warning className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold text-foreground">
                  {t('series.unsavedChangesTitle', { defaultValue: 'Save changes before closing?' })}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t('series.attachErrorDescription', {
                    defaultValue: 'Your video published. Retry attaching it to the series without re-uploading.',
                  })}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setConfirmDiscardPending(false)}>
                {t('series.keepEditing', { defaultValue: 'Keep editing' })}
              </Button>
              <Button type="button" variant="outline" onClick={requestClose}>
                {t('series.finishWithoutAttachButton', { defaultValue: 'Done for now' })}
              </Button>
            </div>
          </div>
        ) : confirmMoveOpen ? (
          <div className="space-y-4 rounded-2xl border-2 border-brand-dark-green bg-muted/40 p-5">
            <div className="flex items-start gap-3">
              <Warning className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold text-foreground">
                  {t('series.moveConfirmTitle', { defaultValue: 'Move from another series?' })}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t('series.moveConfirmDescription', {
                    count: videosInOtherSeries.length,
                    defaultValue: '{{count}} selected video(s) belong to another series and will move into this one.',
                  })}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setConfirmMoveOpen(false)}>
                {t('series.cancel', { defaultValue: 'Cancel' })}
              </Button>
              <Button type="button" variant="sticker" onClick={() => void runAdd()}>
                {t('series.moveAndAddButton', { defaultValue: 'Move and add' })}
              </Button>
            </div>
          </div>
        ) : isLoading ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="aspect-square rounded-xl" />
            ))}
          </div>
        ) : candidateVideos.length === 0 && isError ? (
          <div className="space-y-3 rounded-2xl border border-dashed p-8 text-center text-sm text-muted-foreground">
            <p>{t('profilePage.failedToLoadVideos')}</p>
            <Button type="button" variant="outline" onClick={() => void (hasNextPage ? fetchNextPage() : refetch())}>
              {t('series.tryAgain', { defaultValue: 'Try again' })}
            </Button>
          </div>
        ) : candidateVideos.length === 0 && !hasNextPage ? (
          <div className="rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">
            {t('series.noCandidateVideos', {
              defaultValue: 'All of your published videos are already in this series.',
            })}
          </div>
        ) : (
          <ScrollArea className="max-h-[55vh] pr-2">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {candidateVideos.map((video) => {
                if (!video.vineId) return null;
                const coord = `${SHORT_VIDEO_KIND}:${owner}:${video.vineId}`;
                const pickIndex = selectedCoords.indexOf(coord);
                const isSelected = pickIndex >= 0;
                const assignedEpisodeNumber = baseEpisodeCount + pickIndex + 1;
                const title = video.title || video.content || video.vineId;

                return (
                  <button
                    key={coord}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={addPublished.isPending || Boolean(pendingListUpdates)}
                    aria-label={title}
                    onClick={() => toggleCoordinate(coord)}
                    className={cn(
                      'group relative overflow-hidden rounded-xl border-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      isSelected
                        ? 'border-brand-green ring-2 ring-brand-green'
                        : 'border-border hover:border-primary',
                    )}
                  >
                    <div className="relative aspect-square bg-muted">
                      {video.thumbnailUrl && !shouldMaskSeriesEpisodeThumbnail(video, discoveredAgeRestrictedIds) ? (
                        <img src={video.thumbnailUrl} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                          <FilmStrip className="h-7 w-7" aria-hidden="true" />
                        </div>
                      )}
                      {isSelected && (
                        <span className="absolute left-2 top-2 rounded-full bg-brand-green px-2 py-0.5 text-xs font-bold text-brand-dark-green tabular-nums">
                          {t('series.episodeShort', {
                            number: assignedEpisodeNumber,
                            defaultValue: 'Ep {{number}}',
                          })}
                        </span>
                      )}
                    </div>
                    <p className="line-clamp-1 p-2 text-xs font-medium text-foreground">
                      {title}
                    </p>
                  </button>
                );
              })}
            </div>
          </ScrollArea>
        )}

        {!confirmMoveOpen && !confirmDiscardPending && hasNextPage && (
          <Button
            type="button"
            variant="outline"
            disabled={isFetchingNextPage || addPublished.isPending || Boolean(pendingListUpdates)}
            onClick={() => void fetchNextPage()}
          >
            {isFetchingNextPage ? t('profilePage.loadingMore') : t('recentRestorations.more')}
          </Button>
        )}
        {!confirmMoveOpen && !confirmDiscardPending && (
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={requestClose} disabled={addPublished.isPending}>
              {t('series.cancel', { defaultValue: 'Cancel' })}
            </Button>
            <Button
              type="button"
              variant="sticker"
              disabled={(!pendingListUpdates && pickedVideos.length === 0) || addPublished.isPending}
              onClick={handlePrimaryClick}
            >
              {addPublished.isPending && (
                <CircleNotch className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              {addButtonLabel}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
