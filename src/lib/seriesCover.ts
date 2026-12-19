// ABOUTME: Loads the episode a creator chose as a series' cover and decides whether its thumbnail may be shown
// ABOUTME: The cover is drawn from the episode, so it carries that episode's content warnings and age restriction

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { ArchiveLookupRejectedError, checkArchiveMedia, divineMediaHash } from '@/lib/archiveMedia';
import { fetchVideoById, FunnelcakeApiError, isDefinitiveLookupFailure } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { transformFunnelcakeVideo } from '@/lib/funnelcakeTransform';
import { sanitizeImageUrl } from '@/lib/imageUtils';
import { fetchListVideos } from '@/lib/listVideos';
import { shouldMaskSeriesEpisodeThumbnail } from '@/lib/seriesEpisodeSlots';
import { parseVideoCoordinate } from '@/lib/videoCoordinates';
import { isVideoThumbnailUrl } from '@/lib/videoThumbnail';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';

const RELAY_TIMEOUT_MS = 6000;
const MODERATION_TIMEOUT_MS = 5000;

type NostrQuerier = {
  query: (filters: NostrFilter[], options: { signal: AbortSignal }) => Promise<NostrEvent[]>;
};

function isCoverEpisode(video: ParsedVideoData | null, pubkey: string, dTag: string): video is ParsedVideoData {
  return !!video
    && video.kind === SHORT_VIDEO_KIND
    && video.pubkey.toLowerCase() === pubkey
    && video.vineId === dTag;
}

/**
 * The episode at a series' cover address (`34236:<owner>:<d>`), or null.
 *
 * Funnelcake answers first, since it knows which videos are age-restricted.
 * `/api/videos/{id}` matches a `d` tag across every account, so a video by
 * anyone but the address' owner is not the cover; the relay, which reads the
 * exact address, covers that miss and a Funnelcake outage.
 *
 * A relay answer carries the episode's own content warnings but needs a
 * separate moderation check of its video blob before a cover can be drawn.
 * If that check is unavailable, the series keeps its fallback.
 */
export async function fetchSeriesCoverEpisode(
  apiUrl: string,
  nostr: NostrQuerier,
  coordinate: string,
  signal: AbortSignal,
): Promise<ParsedVideoData | null> {
  const address = parseVideoCoordinate(coordinate, [SHORT_VIDEO_KIND]);
  if (!address) return null;
  const pubkey = address.pubkey.toLowerCase();

  if (isFunnelcakeAvailable(apiUrl)) {
    // Several cards ask at once, and an episode Funnelcake has not indexed is
    // an ordinary answer: it must not open the circuit breaker for the app.
    try {
      const raw = await fetchVideoById(apiUrl, address.dTag, undefined, signal, {
        missIsHealthy: true,
        throwOnGone: true,
        throwOnError: true,
      });
      const video = raw ? transformFunnelcakeVideo(raw) : null;
      if (isCoverEpisode(video, pubkey, address.dTag)) return video;
    } catch (error) {
      if (error instanceof FunnelcakeApiError) {
        if (isDefinitiveLookupFailure(error.statusCode)) return null;
      } else if (!(error instanceof ArchiveLookupRejectedError)) {
        throw error;
      }
    }
  }

  signal.throwIfAborted();
  // The relay's deadline starts here, so a slow Funnelcake cannot use it up.
  const relaySignal = AbortSignal.any([signal, AbortSignal.timeout(RELAY_TIMEOUT_MS)]);
  const [video] = await fetchListVideos(nostr, [{ type: 'a', value: coordinate }], relaySignal);
  signal.throwIfAborted();
  if (!isCoverEpisode(video ?? null, pubkey, address.dTag)) {
    relaySignal.throwIfAborted();
    return null;
  }
  if (!getSeriesCoverImageUrl(video)) return video;

  const hash = divineMediaHash(video.videoUrl);
  if (!hash) return null;
  try {
    const moderationSignal = AbortSignal.any([signal, AbortSignal.timeout(MODERATION_TIMEOUT_MS)]);
    const decision = await checkArchiveMedia(hash, url => fetch(url, { signal: moderationSignal }));
    return decision === 'public' ? video : null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

/**
 * The image to draw for a series' chosen cover, or undefined to draw none.
 *
 * The same rule as the series strip and drawer: an episode that is
 * age-restricted or carries any content warning shows no thumbnail, and
 * neither does one whose only "thumbnail" is the video itself.
 */
export function getSeriesCoverImageUrl(
  video: ParsedVideoData | null | undefined,
  discoveredAgeRestrictedIds?: ReadonlySet<string>,
): string | undefined {
  if (!video?.thumbnailUrl) return undefined;
  if (isVideoThumbnailUrl(video.thumbnailUrl, video.videoUrl)) return undefined;
  if (shouldMaskSeriesEpisodeThumbnail(video, discoveredAgeRestrictedIds)) return undefined;
  return sanitizeImageUrl(video.thumbnailUrl);
}
