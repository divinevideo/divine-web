// ABOUTME: Dialog for managing a series' episodes: drag/keyboard reorder, remove with confirmation, add published videos, and single-revision save

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown,
  ArrowUp,
  CircleNotch,
  DotsSixVertical,
  FilmStrip,
  Plus,
  X,
} from '@phosphor-icons/react';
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
import { useSaveSeriesEpisodeOrder } from '@/hooks/useSeriesMutations';
import { useToast } from '@/hooks/useToast';
import { useDiscoveredAgeRestrictedIds } from '@/hooks/useAgeRestrictedPreference';
import { formatShortDate } from '@/lib/dateFormat';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { getSeriesEpisodeCoordinates } from '@/lib/series';
import { cn } from '@/lib/utils';
import { shouldMaskSeriesEpisodeThumbnail } from '@/lib/seriesEpisodeSlots';
import type { ParsedVideoData } from '@/types/video';
import { AddSeriesEpisodesDialog } from './AddSeriesEpisodesDialog';

export interface ManageableSeriesEpisode {
  video: ParsedVideoData;
  episodeNumber: number;
  coordinate: string;
}

interface ManageSeriesEpisodesDialogProps {
  open: boolean;
  onClose: () => void;
  series: VideoList;
  episodes: readonly ManageableSeriesEpisode[];
}

export function ManageSeriesEpisodesDialog({
  open,
  onClose,
  series,
  episodes,
}: ManageSeriesEpisodesDialogProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const saveOrder = useSaveSeriesEpisodeOrder();

  const [draftEpisodes, setDraftEpisodes] = useState<ManageableSeriesEpisode[]>([...episodes]);
  const [removedCoords, setRemovedCoords] = useState<string[]>([]);
  const [reordered, setReordered] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<{ coord: string; number: number; title: string } | null>(null);
  const [showUnsavedPrompt, setShowUnsavedPrompt] = useState(false);
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const pendingFocusRef = useRef<{ coord: string; direction: 'up' | 'down' } | null>(null);
  const moveButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  // Sync newly added remote episodes without discarding unsaved order edits.
  useEffect(() => {
    if (!open) return;
    setDraftEpisodes((previous) => {
      const removedSet = new Set(removedCoords);
      const existingCoords = new Set(previous.map((item) => item.coordinate));
      const additions = episodes.filter(
        (ep) => !existingCoords.has(ep.coordinate) && !removedSet.has(ep.coordinate),
      );
      if (additions.length === 0 && previous.length > 0) return previous;
      if (previous.length === 0 && removedCoords.length === 0) return [...episodes];
      return [...previous, ...additions];
    });
  }, [episodes, open, removedCoords]);

  const hasChanges = reordered || removedCoords.length > 0;
  const discoveredAgeRestrictedIds = useDiscoveredAgeRestrictedIds();

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    const primary = moveButtonRefs.current.get(`${target.coord}:${target.direction}`);
    const fallbackDirection = target.direction === 'up' ? 'down' : 'up';
    const fallback = moveButtonRefs.current.get(`${target.coord}:${fallbackDirection}`);
    const button = primary && !primary.disabled ? primary : fallback;
    if (button && !button.disabled) {
      button.focus();
    }
  }, [draftEpisodes]);

  const moveEpisode = (fromIndex: number, toIndex: number, keyboardDirection?: 'up' | 'down') => {
    if (toIndex < 0 || toIndex >= draftEpisodes.length || fromIndex === toIndex) return;
    const movedEntry = draftEpisodes[fromIndex];
    if (keyboardDirection && movedEntry) {
      pendingFocusRef.current = { coord: movedEntry.coordinate, direction: keyboardDirection };
    }
    if (movedEntry) {
      const title = movedEntry.video.title || movedEntry.video.content || t('series.episodeTitleFallback', {
        number: toIndex + 1,
        defaultValue: 'Episode {{number}}',
      });
      setLiveAnnouncement(`${title} — ${t('series.episodeShort', { number: toIndex + 1, defaultValue: 'Ep {{number}}' })}`);
    }
    setDraftEpisodes((previous) => {
      const next = [...previous];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
    setReordered(true);
  };

  const confirmRemove = () => {
    if (!pendingRemoval) return;
    setDraftEpisodes((previous) => previous.filter((item) => item.coordinate !== pendingRemoval.coord));
    setRemovedCoords((previous) => (
      previous.includes(pendingRemoval.coord) ? previous : [...previous, pendingRemoval.coord]
    ));
    setPendingRemoval(null);
  };

  const handleSave = async () => {
    if (saveOrder.isPending) return;
    try {
      await saveOrder.mutateAsync({
        ownerPubkey: series.pubkey,
        listId: series.id,
        orderedEpisodeCoordinates: draftEpisodes.map((item) => item.coordinate),
        removedCoordinates: removedCoords,
        reordered,
        initialSeriesEpisodeCoordinates: getSeriesEpisodeCoordinates(series),
      });
      toast({
        title: t('series.orderSavedTitle', { defaultValue: 'Series updated' }),
        description: t('series.orderSavedDescription', {
          defaultValue: 'Your episode order is live.',
        }),
      });
      setShowUnsavedPrompt(false);
      onClose();
    } catch (error) {
      toast({
        title: t('series.orderSaveErrorTitle', { defaultValue: 'Could not save series' }),
        description: error instanceof Error ? error.message : t('series.notifyErrorDescription', {
          defaultValue: 'Relay trouble got in the way. Try again?',
        }),
        variant: 'destructive',
      });
    }
  };

  const requestClose = () => {
    if (hasChanges && !saveOrder.isPending) {
      setShowUnsavedPrompt(true);
      return;
    }
    onClose();
  };

  return (
    <>
      <Dialog open={open && !showAddPicker} onOpenChange={(nextOpen) => { if (!nextOpen) requestClose(); }}>
        <DialogContent className="max-w-xl border-2 border-brand-dark-green sm:rounded-[22px]">
          <DialogHeader>
            <DialogTitle className="font-display text-xl font-extrabold">
              {t('series.manageEpisodesTitle', { defaultValue: 'Manage episodes' })}
            </DialogTitle>
            <DialogDescription>
              {t('series.manageEpisodesDescription', {
                defaultValue: 'Drag episodes into order, remove ones that do not fit, or add published videos.',
              })}
            </DialogDescription>
          </DialogHeader>

          {showUnsavedPrompt ? (
            <div className="space-y-4 rounded-2xl border-2 border-brand-dark-green bg-muted/40 p-5">
              <p className="font-semibold text-foreground">
                {t('series.unsavedChangesTitle', { defaultValue: 'Save changes before closing?' })}
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setShowUnsavedPrompt(false)}>
                  {t('series.keepEditing', { defaultValue: 'Keep editing' })}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setShowUnsavedPrompt(false);
                    onClose();
                  }}
                >
                  {t('series.discard', { defaultValue: 'Discard' })}
                </Button>
                <Button type="button" variant="sticker" onClick={() => void handleSave()}>
                  {t('series.saveOrder', { defaultValue: 'Save order' })}
                </Button>
              </div>
            </div>
          ) : pendingRemoval ? (
            <div className="space-y-4 rounded-2xl border-2 border-brand-dark-green bg-muted/40 p-5">
              <div className="space-y-1">
                <p className="font-semibold text-foreground">
                  {t('series.removeConfirmTitle', {
                    number: pendingRemoval.number,
                    defaultValue: 'Remove episode {{number}}?',
                  })}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t('series.removeConfirmDescription', {
                    defaultValue: 'It leaves the series when you save. This does not delete the video.',
                  })}
                </p>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setPendingRemoval(null)}>
                  {t('series.cancel', { defaultValue: 'Cancel' })}
                </Button>
                <Button type="button" variant="destructive" onClick={confirmRemove}>
                  {t('series.removeButton', { defaultValue: 'Remove' })}
                </Button>
              </div>
            </div>
          ) : draftEpisodes.length === 0 ? (
            <div className="rounded-2xl border border-dashed p-10 text-center space-y-3">
              <FilmStrip className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">
                {t('series.manageEmpty', { defaultValue: 'No episodes in this series yet.' })}
              </p>
            </div>
          ) : (
            <ScrollArea className="max-h-[55vh] pr-2">
              <ul className="space-y-2">
                {draftEpisodes.map((entry, index) => {
                  const displayNumber = reordered ? index + 1 : entry.episodeNumber;
                  const title = entry.video.title || entry.video.content || t('series.episodeTitleFallback', {
                    number: displayNumber,
                    defaultValue: 'Episode {{number}}',
                  });

                  return (
                    <li
                      key={entry.coordinate}
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.setData('text/plain', entry.coordinate);
                        event.dataTransfer.effectAllowed = 'move';
                        setDragIndex(index);
                      }}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={() => {
                        if (dragIndex !== null) {
                          moveEpisode(dragIndex, index);
                        }
                        setDragIndex(null);
                      }}
                      onDragEnd={() => setDragIndex(null)}
                      className={cn(
                        'flex items-center gap-3 rounded-xl border bg-card p-2.5 transition-shadow',
                        dragIndex === index && 'border-brand-green shadow-md',
                      )}
                    >
                      <DotsSixVertical className="h-5 w-5 shrink-0 cursor-grab text-muted-foreground" aria-hidden="true" />

                      <span className="w-10 shrink-0 text-xs font-extrabold text-primary tabular-nums">
                        {t('series.episodeShort', { number: displayNumber, defaultValue: 'Ep {{number}}' })}
                      </span>

                      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-muted">
                        {entry.video.thumbnailUrl && !shouldMaskSeriesEpisodeThumbnail(entry.video, discoveredAgeRestrictedIds) ? (
                          <img src={entry.video.thumbnailUrl} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                            <FilmStrip className="h-5 w-5" aria-hidden="true" />
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-foreground">{title}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatShortDate(new Date((entry.video.originalVineTimestamp ?? entry.video.createdAt) * 1000))}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          ref={(node) => {
                            const key = `${entry.coordinate}:up`;
                            if (node) moveButtonRefs.current.set(key, node);
                            else moveButtonRefs.current.delete(key);
                          }}
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          disabled={index === 0}
                          aria-label={t('series.moveUpAria', { title, defaultValue: 'Move {{title}} up' })}
                          onClick={() => moveEpisode(index, index - 1, 'up')}
                        >
                          <ArrowUp className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <Button
                          ref={(node) => {
                            const key = `${entry.coordinate}:down`;
                            if (node) moveButtonRefs.current.set(key, node);
                            else moveButtonRefs.current.delete(key);
                          }}
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          disabled={index === draftEpisodes.length - 1}
                          aria-label={t('series.moveDownAria', { title, defaultValue: 'Move {{title}} down' })}
                          onClick={() => moveEpisode(index, index + 1, 'down')}
                        >
                          <ArrowDown className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-destructive hover:text-destructive"
                          aria-label={t('series.removeEpisodeAria', { title, defaultValue: 'Remove {{title}}' })}
                          onClick={() => setPendingRemoval({ coord: entry.coordinate, number: displayNumber, title })}
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </ScrollArea>
          )}

          <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {liveAnnouncement}
          </span>

          {!showUnsavedPrompt && !pendingRemoval && (
            <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowAddPicker(true)}
                disabled={saveOrder.isPending}
              >
                <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                {t('series.addEpisodesButton', { defaultValue: 'Add episodes' })}
              </Button>

              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={requestClose} disabled={saveOrder.isPending}>
                  {t('series.cancel', { defaultValue: 'Cancel' })}
                </Button>
                <Button
                  type="button"
                  variant="sticker"
                  disabled={!hasChanges || saveOrder.isPending}
                  onClick={() => void handleSave()}
                >
                  {saveOrder.isPending && (
                    <CircleNotch className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  {t('series.saveOrder', { defaultValue: 'Save order' })}
                </Button>
              </div>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      {showAddPicker && (
        <AddSeriesEpisodesDialog
          open={showAddPicker}
          onClose={() => setShowAddPicker(false)}
          series={series}
        />
      )}
    </>
  );
}
