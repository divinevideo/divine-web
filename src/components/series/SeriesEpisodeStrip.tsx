// ABOUTME: Bottom episode strip for the fullscreen series player with watched progress, Ep-1 nudge, drawer, and notify bell

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FilmStrip, ListBullets } from '@phosphor-icons/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useWatchHistoryScope } from '@/hooks/useWatchHistoryScope';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { buildSeriesEpisodeSlots, shouldMaskSeriesEpisodeThumbnail } from '@/lib/seriesEpisodeSlots';
import {
  markSeriesStartNudgeShown,
  shouldOfferStartFromFirstEpisode,
  wasSeriesStartNudgeShown,
} from '@/lib/seriesStartNudge';
import { cn } from '@/lib/utils';
import { videoAddress } from '@/lib/videoAddress';
import { readWatchedTimestamps, readWatchedVideos } from '@/lib/watchHistory';
import type { ParsedVideoData } from '@/types/video';
import { SeriesEpisodesDrawer } from './SeriesEpisodesDrawer';
import { SeriesNotifyBell } from './SeriesNotifyBell';
import { SeriesStartNudge } from './SeriesStartNudge';

const DISCOVERED_AGE_RESTRICTED_KEY = 'discovered-age-restricted-video-ids';

function readDiscoveredAgeRestrictedIds(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DISCOVERED_AGE_RESTRICTED_KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

interface SeriesEpisodeStripProps {
  series: VideoList;
  seriesCoordinate: string;
  videos: readonly ParsedVideoData[];
  currentIndex: number;
  onSelectEpisode: (playerIndex: number) => void;
}

export function SeriesEpisodeStrip({
  series,
  seriesCoordinate,
  videos,
  currentIndex,
  onSelectEpisode,
}: SeriesEpisodeStripProps) {
  const { t } = useTranslation();
  const { scope, isPending: isScopePending } = useWatchHistoryScope();
  const { user } = useCurrentUser();
  // As in the app, the creator gets no bell on their own series: subscribing would
  // publish a notify entry that never fires for its own author.
  const isSeriesAuthor = user?.pubkey.toLowerCase() === series.pubkey.toLowerCase();
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Snapshot watch timestamps and legacy watched membership as each video first appears in this
  // session so "New" badges and the Ep-1 nudge reflect the viewer's state when they opened the series.
  const seenWhenOpenedRef = useRef<{
    key: string;
    map: Map<string, number | null>;
    watched: Set<string>;
  }>({
    key: '',
    map: new Map(),
    watched: new Set(),
  });
  const sessionKey = `${seriesCoordinate}:${scope ?? 'anonymous'}`;
  if (seenWhenOpenedRef.current.key !== sessionKey) {
    seenWhenOpenedRef.current = { key: sessionKey, map: new Map(), watched: new Set() };
  }
  const slots = useMemo(() => {
    const latestTimestamps = readWatchedTimestamps(scope);
    const watchedAddresses = readWatchedVideos(scope);
    for (const video of videos) {
      const addr = videoAddress(video);
      if (!seenWhenOpenedRef.current.map.has(addr)) {
        seenWhenOpenedRef.current.map.set(addr, latestTimestamps.get(addr) ?? null);
        if (watchedAddresses.has(addr)) {
          seenWhenOpenedRef.current.watched.add(addr);
        }
      }
    }
    return buildSeriesEpisodeSlots({
      series,
      videos,
      currentIndex,
      watchedAddresses,
      seenWhenOpened: seenWhenOpenedRef.current.map,
    });
  }, [currentIndex, scope, series, videos]);

  const discoveredAgeRestrictedIds = readDiscoveredAgeRestrictedIds();
  const activeSlot = slots.find((slot) => slot.progress === 'playing');
  const [nudgeEpisode, setNudgeEpisode] = useState<number | null>(null);
  const nudgeDecidedRef = useRef<string | null>(null);
  const landingEpisodeRef = useRef<number | null>(null);

  useEffect(() => {
    landingEpisodeRef.current = null;
    nudgeDecidedRef.current = null;
    setNudgeEpisode(null);
  }, [sessionKey]);

  useEffect(() => {
    // While a sign-in resolves, the history in reach is the signed-out one: decide
    // (and record the nudge) once the account whose history applies is known.
    if (isScopePending || !activeSlot || nudgeDecidedRef.current === sessionKey) {
      return;
    }
    if (landingEpisodeRef.current === null) {
      landingEpisodeRef.current = activeSlot.number;
    }
    if (activeSlot.number !== landingEpisodeRef.current) {
      nudgeDecidedRef.current = sessionKey;
      setNudgeEpisode(null);
      return;
    }

    const alreadyShown = wasSeriesStartNudgeShown(seriesCoordinate, scope);
    if (shouldOfferStartFromFirstEpisode({
      slots,
      activeEpisodeNumber: activeSlot.number,
      seenWhenOpened: seenWhenOpenedRef.current.map,
      watchedWhenOpened: seenWhenOpenedRef.current.watched,
      alreadyShown,
    })) {
      nudgeDecidedRef.current = sessionKey;
      markSeriesStartNudgeShown(seriesCoordinate, scope);
      setNudgeEpisode(activeSlot.number);
    }
  }, [activeSlot, isScopePending, scope, seriesCoordinate, sessionKey, slots]);

  // The nudge is about the episode the viewer landed on: moving to any other one
  // (a swipe, the arrow keys, auto-advance) dismisses it, not only the strip.
  const activeEpisodeNumber = activeSlot?.number;
  useEffect(() => {
    if (nudgeEpisode !== null && activeEpisodeNumber !== nudgeEpisode) {
      setNudgeEpisode(null);
    }
  }, [activeEpisodeNumber, nudgeEpisode]);

  // Keep the playing tile in sight: the player can open at, or move to, an episode
  // far down a long strip.
  const episodeListRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const playingTile = episodeListRef.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (typeof playingTile?.scrollIntoView === 'function') {
      playingTile.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeEpisodeNumber]);

  const dismissNudge = useCallback(() => {
    setNudgeEpisode(null);
  }, []);

  const handleStartFromFirst = useCallback(() => {
    const firstIndex = slots.find((slot) => slot.number === 1)?.playerIndex;
    setNudgeEpisode(null);
    if (firstIndex !== undefined) {
      onSelectEpisode(firstIndex);
    }
  }, [onSelectEpisode, slots]);

  const handleSelectEpisode = useCallback((playerIndex: number) => {
    setNudgeEpisode(null);
    onSelectEpisode(playerIndex);
  }, [onSelectEpisode]);

  return (
    <div
      className="pointer-events-auto absolute inset-x-0 bottom-0 z-[70] px-safe-offset-3 pb-safe-offset-3 pt-2"
      onClick={(event) => event.stopPropagation()}
    >
      {nudgeEpisode !== null && (
        <SeriesStartNudge
          episodeNumber={nudgeEpisode}
          onStartFromFirst={handleStartFromFirst}
          onDismiss={dismissNudge}
        />
      )}

      <div className="mx-auto flex max-w-2xl items-center gap-2 rounded-2xl border border-white/15 bg-black/80 p-2 backdrop-blur-md">
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-label={t('series.allEpisodesAria', { defaultValue: 'All episodes' })}
          className="flex h-[72px] w-12 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-white/20 bg-white/10 px-1 text-white transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-green"
        >
          <ListBullets className="h-4 w-4" aria-hidden="true" />
          <span className="text-[10px] font-semibold leading-tight">
            {t('series.allShort', { defaultValue: 'All' })}
          </span>
        </button>

        <ul
          ref={episodeListRef}
          className="flex flex-1 items-center gap-2 overflow-x-auto scrollbar-hide"
          aria-label={series.name}
        >
          {slots.map((slot) => {
            const playable = slot.playerIndex !== undefined;
            const episodeLabel = t('series.episodeButtonAria', {
              number: slot.number,
              defaultValue: 'Episode {{number}}',
            });
            // The tile shows watched and New only visually; say them in its name too,
            // as separate words rather than a joiner that would be English in every
            // locale. Playing is announced by aria-current, unavailable by disabled.
            const status = slot.progress === 'watched'
              ? t('series.watched', { defaultValue: 'Watched' })
              : slot.isNew
                ? t('series.newBadge', { defaultValue: 'New' })
                : null;

            const showThumbnail = Boolean(slot.video?.thumbnailUrl)
              && !shouldMaskSeriesEpisodeThumbnail(slot.video, discoveredAgeRestrictedIds);

            return (
              <li key={slot.number} className="shrink-0">
                <button
                  type="button"
                  disabled={!playable}
                  aria-current={slot.progress === 'playing' ? 'true' : undefined}
                  onClick={() => {
                    if (slot.playerIndex !== undefined) {
                      handleSelectEpisode(slot.playerIndex);
                    }
                  }}
                  className={cn(
                    'relative h-[72px] w-11 shrink-0 overflow-hidden rounded-xl border-2 bg-zinc-900 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-green disabled:cursor-not-allowed disabled:opacity-40',
                    slot.progress === 'playing'
                      ? 'border-brand-green'
                      : 'border-white/20 hover:border-white/60',
                  )}
                >
                  {showThumbnail ? (
                    <img
                      src={slot.video!.thumbnailUrl}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div
                      className="flex h-full w-full items-center justify-center text-white/40"
                      aria-hidden="true"
                    >
                      <FilmStrip className="h-4 w-4" />
                    </div>
                  )}
                  <div className="absolute inset-0 bg-black/35" aria-hidden="true" />
                  {slot.isNew && (
                    <span
                      aria-hidden="true"
                      className="absolute right-1 top-1 h-2 w-2 rounded-full bg-brand-green ring-1 ring-black"
                    />
                  )}
                  <span className="sr-only">{episodeLabel}</span>
                  {status && <span className="sr-only"> {status}</span>}
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 top-1.5 text-center text-[11px] font-extrabold text-white drop-shadow tabular-nums"
                  >
                    {slot.number}
                  </span>
                  <div className="absolute inset-x-1 bottom-1.5 h-1 overflow-hidden rounded-full bg-white/25">
                    <div
                      className={cn(
                        'h-full rounded-full bg-brand-green',
                        slot.progress === 'watched'
                          ? 'w-full'
                          : slot.progress === 'playing'
                            ? 'w-1/2'
                            : 'w-0',
                      )}
                    />
                  </div>
                </button>
              </li>
            );
          })}

          {!isSeriesAuthor && (
            <li className="shrink-0">
              <SeriesNotifyBell
                seriesCoordinate={seriesCoordinate}
                nextEpisodeNumber={slots.length + 1}
              />
            </li>
          )}
        </ul>
      </div>

      <SeriesEpisodesDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        series={series}
        slots={slots}
        discoveredAgeRestrictedIds={discoveredAgeRestrictedIds}
        onSelectEpisode={handleSelectEpisode}
      />
    </div>
  );
}
