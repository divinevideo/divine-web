import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { API_CONFIG } from '@/config/api';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';
import type { FunnelcakeVideoRaw } from '@/types/funnelcake';
import { fetchUserVideos, fetchVideoById } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { debugLog } from '@/lib/debug';
import { getOriginalVineTimestamp, isVineMigrated } from '@/lib/videoParser';

interface UseProfileJoinedDateOptions {
  videos?: ParsedVideoData[];
  totalVideoCount?: number;
  allVideosLoaded?: boolean;
  firstActivity?: string;
  /** True when the profile is known to have no classic Vine archive videos. */
  hasNoClassicArchive?: boolean;
  enabled?: boolean;
}

// Vine shut down on January 17, 2017. A `first_activity` timestamp earlier
// than this already reflects original Vine-era `created_at` timestamps;
// a post-shutdown `first_activity` on a classic Viner could reflect Nostr
// import time rather than an older `published_at` tag.
const VINE_SHUTDOWN_MS = Date.UTC(2017, 0, 17);

function parseFirstActivityDate(
  firstActivity?: string,
  hasNoClassicArchive: boolean = false,
): Date | null {
  if (!firstActivity) return null;
  const parsedMs = Date.parse(firstActivity);
  if (!Number.isFinite(parsedMs) || parsedMs <= 0) return null;
  if (!hasNoClassicArchive && parsedMs >= VINE_SHUTDOWN_MS) return null;
  return new Date(parsedMs);
}

function getLoadedVideoTimestamps(videos: ParsedVideoData[]) {
  const exactVineTimestamps = videos
    .filter(video => video.isVineMigrated && typeof video.originalVineTimestamp === 'number')
    .map(video => video.originalVineTimestamp as number);

  const earliestLoadedVideoTimestamp = videos.length > 0
    ? Math.min(...videos.map(video => video.createdAt))
    : null;

  return {
    earliestExactVineTimestamp: exactVineTimestamps.length > 0 ? Math.min(...exactVineTimestamps) : null,
    earliestLoadedVideoTimestamp,
  };
}

function getOriginalVineTimestampFromRawVideo(video: FunnelcakeVideoRaw | null): number | null {
  if (!video?.tags) return null;

  const event = {
    id: typeof video.id === 'string' ? video.id : '',
    pubkey: typeof video.pubkey === 'string' ? video.pubkey : '',
    created_at: video.created_at,
    kind: video.kind,
    tags: video.tags,
    content: video.content || '',
    sig: '',
  } as NostrEvent;

  return getOriginalVineTimestamp(event) ?? null;
}

function getEarliestTimestampFromEvents(events: NostrEvent[]): number | null {
  const timestamps = events
    .map(event => {
      if (event.kind === SHORT_VIDEO_KIND && isVineMigrated(event)) {
        return getOriginalVineTimestamp(event) ?? event.created_at;
      }
      return event.created_at;
    })
    .filter((timestamp): timestamp is number => typeof timestamp === 'number' && !Number.isNaN(timestamp));

  return timestamps.length > 0 ? Math.min(...timestamps) : null;
}

export function useProfileJoinedDate(
  pubkey: string,
  {
    videos = [],
    totalVideoCount = 0,
    allVideosLoaded = false,
    firstActivity,
    hasNoClassicArchive = false,
    enabled = true,
  }: UseProfileJoinedDateOptions = {},
) {
  const { nostr } = useNostr();
  const apiUrl = API_CONFIG.funnelcake.baseUrl;

  const {
    earliestExactVineTimestamp,
    earliestLoadedVideoTimestamp,
  } = useMemo(() => getLoadedVideoTimestamps(videos), [videos]);

  return useQuery({
    queryKey: [
      'profile-joined-date',
      pubkey,
      totalVideoCount,
      allVideosLoaded,
      firstActivity ?? null,
      hasNoClassicArchive,
      earliestExactVineTimestamp,
      earliestLoadedVideoTimestamp,
    ],
    enabled: enabled && !!pubkey,
    staleTime: 300000,
    gcTime: 1800000,
    retry: 1,
    queryFn: async ({ signal }) => {
      if (!pubkey) return null;

      const firstActivityDate = parseFirstActivityDate(
        firstActivity,
        hasNoClassicArchive,
      );
      if (firstActivityDate && earliestExactVineTimestamp) {
        return new Date(Math.min(firstActivityDate.getTime(), earliestExactVineTimestamp * 1000));
      }
      if (firstActivityDate) {
        return firstActivityDate;
      }
      if (earliestExactVineTimestamp) {
        return new Date(earliestExactVineTimestamp * 1000);
      }

      if (allVideosLoaded && earliestLoadedVideoTimestamp) {
        return new Date(earliestLoadedVideoTimestamp * 1000);
      }

      if (totalVideoCount > 0 && isFunnelcakeAvailable(apiUrl, 'users')) {
        try {
          const oldestVideoOffset = Math.max(totalVideoCount - 1, 0);
          const response = await fetchUserVideos(apiUrl, pubkey, {
            limit: 1,
            offset: oldestVideoOffset,
            sort: 'recent',
            signal,
          });

          const oldestVideo = response.videos[0];
          if (oldestVideo) {
            let joinedTimestamp = oldestVideo.created_at;

            if (
              oldestVideo.platform === 'vine'
              || oldestVideo.classic === true
              || oldestVideo.verified_archive === true
            ) {
              // Read the original Vine timestamp from the list row first. Only
              // a row without one needs the single-video lookup, which answers
              // to the videos breaker; without either, keep created_at.
              let originalVineTimestamp = getOriginalVineTimestampFromRawVideo(oldestVideo);
              if (!originalVineTimestamp && isFunnelcakeAvailable(apiUrl, 'videos')) {
                const fullVideo = await fetchVideoById(apiUrl, oldestVideo.id, pubkey, signal);
                originalVineTimestamp = getOriginalVineTimestampFromRawVideo(fullVideo);
              }
              if (originalVineTimestamp) {
                joinedTimestamp = originalVineTimestamp;
              }
            }

            return new Date(joinedTimestamp * 1000);
          }
        } catch (error) {
          debugLog('[useProfileJoinedDate] Failed to fetch oldest profile video', error);
        }
      }

      try {
        const joinedDateSignal = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
        const events = await nostr.query([{
          authors: [pubkey],
          kinds: [SHORT_VIDEO_KIND, 0, 3],
          limit: 200,
        }], { signal: joinedDateSignal });

        const earliestEventTimestamp = getEarliestTimestampFromEvents(events);
        if (earliestEventTimestamp) {
          return new Date(earliestEventTimestamp * 1000);
        }
      } catch (error) {
        debugLog('[useProfileJoinedDate] Failed to query Nostr fallback events', error);
      }

      if (earliestLoadedVideoTimestamp) {
        return new Date(earliestLoadedVideoTimestamp * 1000);
      }

      return null;
    },
  });
}
