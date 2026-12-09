// ABOUTME: Picks the playback URL for videos hosted on media.divine.video
// ABOUTME: Plays faststart progressive renditions (480p for classic Vines, 720p for modern videos) with original fallback

import { getOptimalVideoUrl } from '@/lib/bandwidthTracker';
import { getPrimaryHlsUrl } from '@/lib/videoParser';
import type { ParsedVideoData } from '@/types/video';

const DIVINE_MEDIA_HOSTNAME = 'media.divine.video';
const ORIGINAL_BLOB_PATH = /^\/([0-9a-f]{64})(?:\.[a-z0-9]+)?$/i;
const PROGRESSIVE_RENDITION_PATH = /^\/([0-9a-f]{64})\/(480p|720p)\.mp4$/i;

/**
 * How long a failed progressive rendition is skipped. A missing rendition makes the
 * media server start transcoding, so it is worth trying again later.
 */
const UNAVAILABLE_RETRY_MS = 10 * 60 * 1000;

const unavailableSince = new Map<string, number>();

type ProgressiveRendition = '480p' | '720p';

interface DivineMediaPath {
  origin: string;
  hash: string;
}

function toProgressiveUrl({ origin, hash }: DivineMediaPath, rendition: ProgressiveRendition): string {
  return `${origin}/${hash}/${rendition}.mp4`;
}

function unavailableKey(hash: string, rendition: ProgressiveRendition): string {
  return `${hash}:${rendition}`;
}

function matchDivineMediaPath(url: string, pattern: RegExp): DivineMediaPath | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== DIVINE_MEDIA_HOSTNAME) return undefined;
    const hash = pattern.exec(parsed.pathname)?.[1];
    return hash ? { origin: parsed.origin, hash: hash.toLowerCase() } : undefined;
  } catch {
    return undefined;
  }
}

function matchProgressiveRendition(url: string): { hash: string; rendition: ProgressiveRendition } | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== DIVINE_MEDIA_HOSTNAME) return undefined;
    const match = PROGRESSIVE_RENDITION_PATH.exec(parsed.pathname);
    if (!match) return undefined;
    return {
      hash: match[1].toLowerCase(),
      rendition: match[2].toLowerCase() as ProgressiveRendition,
    };
  } catch {
    return undefined;
  }
}

function isMarkedUnavailable(hash: string, rendition: ProgressiveRendition, now: number): boolean {
  const key = unavailableKey(hash, rendition);
  const failedAt = unavailableSince.get(key);
  if (failedAt === undefined) return false;
  if (now - failedAt < UNAVAILABLE_RETRY_MS) return true;
  unavailableSince.delete(key);
  return false;
}

export function isClassicVineVideo(video: Pick<ParsedVideoData, 'isVineMigrated' | 'originalVineTimestamp'>): boolean {
  return video.isVineMigrated ||
    (video.originalVineTimestamp !== undefined && video.originalVineTimestamp < 1484611200);
}

export function getInitialHlsUrl(video: ParsedVideoData): string | undefined {
  const primaryHlsUrl = getPrimaryHlsUrl(video);
  if (primaryHlsUrl) return primaryHlsUrl;
  if (!video.duration || video.duration <= 60 || isClassicVineVideo(video)) return undefined;

  const optimalHlsUrl = getOptimalVideoUrl(video.videoUrl);
  return video.hlsUrl || (optimalHlsUrl !== video.videoUrl ? optimalHlsUrl : undefined);
}

/**
 * Returns the progressive 720p MP4 rendition of an original Divine blob URL
 * (`https://media.divine.video/{sha256}`, with or without an extension).
 * Any other URL, including renditions and HLS playlists, returns undefined.
 *
 * Divine videos are a few seconds long, so one faststart MP4 request starts
 * faster than HLS, and the rendition is a fraction of the original's size.
 */
export function getProgressive720pUrl(url: string): string | undefined {
  const match = matchDivineMediaPath(url, ORIGINAL_BLOB_PATH);
  return match ? toProgressiveUrl(match, '720p') : undefined;
}

/**
 * Returns the progressive 480p MP4 rendition of an original Divine blob URL.
 * Classic Vines are square 480x480 clips whose original blobs often place the
 * MP4 moov atom at EOF (requiring 3 sequential HTTP range requests), whereas
 * the 480p rendition is faststart and roughly a third of the original size.
 */
export function getProgressive480pUrl(url: string): string | undefined {
  const match = matchDivineMediaPath(url, ORIGINAL_BLOB_PATH);
  return match ? toProgressiveUrl(match, '480p') : undefined;
}

/**
 * Returns true if the rendition is a generated progressive MP4 of this original blob.
 */
export function isProgressiveRenditionOf(renditionUrl: string, originalUrl: string): boolean {
  return renditionUrl === getProgressive480pUrl(originalUrl) || renditionUrl === getProgressive720pUrl(originalUrl);
}

/**
 * Remembers that a progressive rendition failed to load, so the next playback
 * of the same video goes straight to the original for a while. URLs that are
 * not progressive renditions are ignored.
 */
export function markProgressiveUnavailable(url: string, now: number = Date.now()): void {
  const match = matchProgressiveRendition(url);
  if (match) unavailableSince.set(unavailableKey(match.hash, match.rendition), now);
}

/**
 * Orders the URLs a player should try: the progressive faststart rendition of a
 * Divine blob (480p for migrated Vine archive clips, 720p for modern uploads,
 * unless it recently failed), then the source itself, then the fallbacks.
 */
export function buildPlaybackUrls(
  src: string | undefined,
  fallbackUrls: readonly string[] = [],
  { now = Date.now(), isVineMigrated = false }: { now?: number; isVineMigrated?: boolean } = {},
): string[] {
  const urls: string[] = [];
  if (src) {
    const original = matchDivineMediaPath(src, ORIGINAL_BLOB_PATH);
    const preferredRendition: ProgressiveRendition = isVineMigrated ? '480p' : '720p';
    if (original && !isMarkedUnavailable(original.hash, preferredRendition, now)) {
      urls.push(toProgressiveUrl(original, preferredRendition));
    }
    urls.push(src);
  }
  urls.push(...fallbackUrls);
  return [...new Set(urls)];
}
