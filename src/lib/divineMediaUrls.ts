// ABOUTME: Picks the playback URL for videos hosted on media.divine.video
// ABOUTME: Plays advertised or server-approved faststart renditions (480p for classic Vines, 720p for modern videos), else the original
// ABOUTME: Remembers renditions and HLS playlists that recently turned out to be unavailable

import { createExpiringCache } from '@/lib/expiringCache';
import { getPrimaryHlsUrl } from '@/lib/videoParser';
import type { ParsedVideoData } from '@/types/video';

const DIVINE_MEDIA_HOSTNAME = 'media.divine.video';
export function isDivineMediaOrigin(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === 'https://' + DIVINE_MEDIA_HOSTNAME && parsed.protocol === 'https:'
      && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

const ORIGINAL_BLOB_PATH = /^\/([0-9a-f]{64})(?:\.[a-z0-9]+)?$/i;
const PROGRESSIVE_RENDITION_PATH = /^\/([0-9a-f]{64})\/(480p|720p)\.mp4$/i;
const HLS_PLAYLIST_PATH = /^\/[0-9a-f]{64}\/hls\/[^/]+\.m3u8$/i;

/**
 * How long a failed rendition or HLS playlist is skipped. A missing rendition makes
 * the media server start transcoding, so it is worth trying again later.
 */
const UNAVAILABLE_RETRY_MS = 10 * 60 * 1000;

const unavailableMedia = createExpiringCache<true>(500);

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

export function isCanonicalProgressiveOrOriginal(url: string): boolean {
  const prefix = `https://${DIVINE_MEDIA_HOSTNAME}`;
  if (!url.startsWith(prefix)) return false;
  const path = url.slice(prefix.length);
  return ORIGINAL_BLOB_PATH.test(path) || PROGRESSIVE_RENDITION_PATH.test(path);
}

function isMarkedUnavailable(hash: string, rendition: ProgressiveRendition, now: number): boolean {
  return unavailableMedia.get(unavailableKey(hash, rendition), now) === true;
}

/**
 * Each playlist has its own key: the server can refuse `master.m3u8` and still
 * serve `stream_480p.m3u8` of the same video.
 */
function hlsPlaylistKey(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const { hostname, pathname } = new URL(url);
    return hostname === DIVINE_MEDIA_HOSTNAME && HLS_PLAYLIST_PATH.test(pathname)
      ? pathname.toLowerCase()
      : undefined;
  } catch {
    return undefined;
  }
}

export function isClassicVineVideo(video: Pick<ParsedVideoData, 'isVineMigrated' | 'originalVineTimestamp'>): boolean {
  return video.isVineMigrated ||
    (video.originalVineTimestamp !== undefined && video.originalVineTimestamp < 1484611200);
}

export function getInitialHlsUrl(video: ParsedVideoData): string | undefined {
  const primaryHlsUrl = getPrimaryHlsUrl(video);
  if (primaryHlsUrl) return primaryHlsUrl;
  if (!video.duration || video.duration <= 60 || isClassicVineVideo(video)) return undefined;

  return video.hlsUrl;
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
  if (match) unavailableMedia.set(unavailableKey(match.hash, match.rendition), true, UNAVAILABLE_RETRY_MS, now);
}

/**
 * Remembers that the media server cannot provide this HLS playlist, so the next
 * playback goes straight to the MP4 for a while. Only for a 422 answer, which
 * means the video cannot be converted; other errors may pass. URLs that are not
 * Divine HLS playlists are ignored.
 */
export function markHlsUnavailable(url: string, now: number = Date.now()): void {
  const key = hlsPlaylistKey(url);
  if (key) unavailableMedia.set(key, true, UNAVAILABLE_RETRY_MS, now);
}

/** Returns true if the media server recently refused this HLS playlist for good. */
export function isHlsUnavailable(url: string | undefined, now: number = Date.now()): boolean {
  const key = hlsPlaylistKey(url);
  return key !== undefined && unavailableMedia.get(key, now) === true;
}

/**
 * Orders the URLs a player should try without speculatively fabricating
 * transcoded variants that were not advertised by event metadata or confirmed
 * by the media server.
 *
 * When a preferred progressive rendition (480p for migrated Vine archive clips,
 * 720p for modern uploads) is explicitly advertised in `fallbackUrls` or present
 * in `confirmedPaths` (and not recently marked unavailable), it is tried first
 * with the canonical source as fallback. Otherwise the canonical source plays
 * immediately.
 */
export function buildPlaybackUrls(
  src: string | undefined,
  fallbackUrls: readonly string[] = [],
  {
    now = Date.now(),
    isVineMigrated = false,
    canonicalizeOriginal = false,
    confirmedPaths,
  }: {
    now?: number;
    isVineMigrated?: boolean;
    canonicalizeOriginal?: boolean;
    confirmedPaths?: ReadonlySet<string>;
  } = {},
): string[] {
  const urls: string[] = [];
  if (src) {
    const original = matchDivineMediaPath(src, ORIGINAL_BLOB_PATH);
    const preferredRendition: ProgressiveRendition = isVineMigrated ? '480p' : '720p';
    if (original && !isMarkedUnavailable(original.hash, preferredRendition, now)) {
      const preferredUrl = toProgressiveUrl(original, preferredRendition);
      const preferredPath = `/${original.hash}/${preferredRendition}.mp4`;
      const isConfirmed = confirmedPaths?.has(preferredPath) === true;
      const isAdvertised = fallbackUrls.includes(preferredUrl);
      if (isConfirmed || isAdvertised) {
        urls.push(preferredUrl);
      }
    }
    urls.push(src);
  }
  for (const fallback of fallbackUrls) {
    const match = matchProgressiveRendition(fallback);
    if (match && isMarkedUnavailable(match.hash, match.rendition, now)) {
      continue;
    }
    urls.push(fallback);
  }
  // The bare hash and its .mp4 alias address the same verified original.
  // Never strip signatures, fragments, rendition names or third-party paths.
  if (canonicalizeOriginal) {
    return [...new Set(urls.map(url =>
      /^https:\/\/media\.divine\.video\/[0-9a-f]{64}\.mp4$/.test(url) ? url.slice(0, -4) : url
    ))];
  }
  return [...new Set(urls)];
}
