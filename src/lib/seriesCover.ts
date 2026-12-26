// ABOUTME: Loads the episode a series' cover is drawn from and decides whether its thumbnail may be shown
// ABOUTME: The cover is drawn from the episode, so it carries that episode's content warnings and age restriction

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { ArchiveLookupRejectedError, checkArchiveMedia, divineMediaHash } from '@/lib/archiveMedia';
import { fetchVideoById, FunnelcakeApiError, isDefinitiveLookupFailure } from '@/lib/funnelcakeClient';
import { canAttemptFunnelcake } from '@/lib/funnelcakeHealth';
import { transformFunnelcakeVideo } from '@/lib/funnelcakeTransform';
import { sanitizeImageUrl } from '@/lib/imageUtils';
import { fetchListVideos } from '@/lib/listVideos';
import { shouldMaskSeriesEpisodeThumbnail } from '@/lib/seriesEpisodeSlots';
import { parseVideoCoordinate } from '@/lib/videoCoordinates';
import { isVideoThumbnailUrl } from '@/lib/videoThumbnail';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';

const RELAY_TIMEOUT_MS = 6000;
const MODERATION_TIMEOUT_MS = 5000;

// A cover is decoration on a list card, and several cards ask at once. Its
// lookups read the shared Funnelcake circuit breaker but never write to it, so
// neither a slow answer nor an episode Funnelcake has not indexed can push the
// app's feeds onto the relay.
const COVER_LOOKUP_OPTIONS = { healthReadOnly: true, throwOnGone: true, throwOnError: true } as const;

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

  // A read-only lookup must not claim the half-open probe, which it would
  // never answer or give back.
  if (canAttemptFunnelcake(apiUrl, 'videos')) {
    try {
      const raw = await fetchVideoById(apiUrl, address.dTag, undefined, signal, COVER_LOOKUP_OPTIONS);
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
  return await isRelayCoverPublic(video, signal) ? video : null;
}

/**
 * Whether a relay-sourced episode's cover may be drawn: the moderation service
 * must call its video blob public. An episode its warnings already cover needs
 * no check. A blob that cannot be identified, or a malformed answer, is a settled
 * no. A failed or timed-out check throws instead, so the lookup is retried and
 * not remembered as a series without a cover.
 */
async function isRelayCoverPublic(video: ParsedVideoData, signal: AbortSignal): Promise<boolean> {
  // A covered episode holds its cover back anyway. One without a thumbnail of
  // its own is still checked: it can clear the series' own image.
  if (shouldMaskSeriesEpisodeThumbnail(video)) return true;
  const hash = divineMediaHash(video.videoUrl);
  if (!hash) return false;
  try {
    const moderationSignal = AbortSignal.any([signal, AbortSignal.timeout(MODERATION_TIMEOUT_MS)]);
    const decision = await checkArchiveMedia(hash, url => fetch(url, { signal: moderationSignal }));
    return decision === 'public';
  } catch (error) {
    if (error instanceof ArchiveLookupRejectedError) return false;
    throw error;
  }
}

/**
 * The image to draw for a series' cover, or undefined to draw none.
 *
 * The same rule as the series strip and drawer: an episode that is
 * age-restricted or carries any content warning shows no thumbnail, and
 * neither does one whose only "thumbnail" is the video itself.
 *
 * `listImage` is the series' own image (`getSeriesCoverListImage`). As in the
 * app, it is drawn in place of the episode's thumbnail, but only once the
 * episode is available and not covered: a creator's image may show it.
 */
export function getSeriesCoverImageUrl(
  video: ParsedVideoData | null | undefined,
  discoveredAgeRestrictedIds?: ReadonlySet<string>,
  listImage?: string,
): string | undefined {
  if (!video) return undefined;
  if (shouldMaskSeriesEpisodeThumbnail(video, discoveredAgeRestrictedIds)) return undefined;
  if (listImage) return sanitizeImageUrl(listImage);
  if (!video.thumbnailUrl || isVideoThumbnailUrl(video.thumbnailUrl, video.videoUrl)) return undefined;
  return sanitizeImageUrl(video.thumbnailUrl);
}
