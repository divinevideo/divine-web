// ABOUTME: Maps a series' authoritative episode list onto player videos with watched, playing, and New state

import { contentWarningsRequireAge } from '@/lib/contentWarnings';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { getSeriesEpisodeCoordinates } from '@/lib/series';
import { videoAddress } from '@/lib/videoAddress';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';

/**
 * Whether an episode's raw `<img>` thumbnail must be masked with a neutral placeholder
 * in the series strip and all-episodes drawer:
 * - Age-restricted videos require authenticated media requests and must never leak
 *   thumbnails to signed-out/unverified viewers (or render broken for verified adults).
 * - Content-warned episodes (both 18+ age-requiring and self-labelled warnings) must
 *   not leak uncovered thumbnails beside or over a gated player.
 */
export function shouldMaskSeriesEpisodeThumbnail(
  video: Pick<ParsedVideoData, 'id' | 'pubkey' | 'kind' | 'vineId' | 'ageRestricted' | 'contentWarnings'> | undefined,
  discoveredAgeRestrictedIds?: ReadonlySet<string>,
): boolean {
  if (!video) return false;
  if (video.ageRestricted === true) return true;
  if (contentWarningsRequireAge(video.contentWarnings)) return true;
  if (video.contentWarnings && video.contentWarnings.length > 0) return true;
  if (discoveredAgeRestrictedIds && discoveredAgeRestrictedIds.size > 0) {
    if (discoveredAgeRestrictedIds.has(video.id) || discoveredAgeRestrictedIds.has(videoAddress(video))) {
      return true;
    }
  }
  return false;
}

export type SeriesEpisodeProgress = 'unwatched' | 'playing' | 'watched';

export interface SeriesEpisodeSlot {
  number: number;
  coordinate: string;
  video?: ParsedVideoData;
  playerIndex?: number;
  progress: SeriesEpisodeProgress;
  isNew: boolean;
}

function getLatestVisitMs(seenWhenOpened: ReadonlyMap<string, number | null>): number | null {
  let latest: number | null = null;
  for (const timestamp of seenWhenOpened.values()) {
    if (timestamp !== null && (latest === null || timestamp > latest)) {
      latest = timestamp;
    }
  }
  return latest;
}

export function buildSeriesEpisodeSlots(params: {
  series: VideoList;
  videos: readonly ParsedVideoData[];
  currentIndex: number;
  watchedAddresses: ReadonlySet<string>;
  seenWhenOpened: ReadonlyMap<string, number | null>;
}): SeriesEpisodeSlot[] {
  const { series, videos, currentIndex, watchedAddresses, seenWhenOpened } = params;
  const author = series.pubkey.toLowerCase();
  const episodeCoordinates = getSeriesEpisodeCoordinates(series);

  const playerIndexByCoordinate = new Map<string, number>();
  for (let index = 0; index < videos.length; index += 1) {
    const video = videos[index];
    if (!video.vineId || video.pubkey.toLowerCase() !== author) continue;
    const coordinate = `${SHORT_VIDEO_KIND}:${author}:${video.vineId}`;
    if (!playerIndexByCoordinate.has(coordinate)) {
      playerIndexByCoordinate.set(coordinate, index);
    }
  }

  const lastVisitMs = getLatestVisitMs(seenWhenOpened);
  let markedPlaying = false;

  return episodeCoordinates.map((coordinate, index) => {
    const number = index + 1;
    const playerIndex = playerIndexByCoordinate.get(coordinate);
    if (playerIndex === undefined) {
      return {
        number,
        coordinate,
        progress: 'unwatched',
        isNew: false,
      };
    }

    const video = videos[playerIndex];
    const isPlaying = playerIndex === currentIndex && !markedPlaying;
    if (isPlaying) {
      markedPlaying = true;
    }
    const progress: SeriesEpisodeProgress = isPlaying
      ? 'playing'
      : watchedAddresses.has(videoAddress(video))
        ? 'watched'
        : 'unwatched';
    const publishedAtMs = (video.originalVineTimestamp ?? video.createdAt) * 1000;
    const isNew = progress === 'unwatched' && lastVisitMs !== null && publishedAtMs > lastVisitMs;

    return {
      number,
      coordinate,
      video,
      playerIndex,
      progress,
      isNew,
    };
  });
}
