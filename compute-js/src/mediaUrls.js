// ABOUTME: Picks the preferred faststart progressive MP4 URL for media.divine.video blobs
// ABOUTME: Mirrors src/lib/divineMediaUrls.ts for edge-rendered HTML templates

const DIVINE_MEDIA_HOSTNAME = 'media.divine.video';
const ORIGINAL_BLOB_PATH = /^\/([0-9a-f]{64})(?:\.[a-z0-9]+)?$/i;

/**
 * Determine whether a video should prefer the 480p faststart rendition
 * (classic Vines / Vine-migrated archive clips) instead of 720p.
 */
export function isVineMigratedVideo(video, feedType = '') {
  if (!video || typeof video !== 'object') return false;
  if (feedType === 'classics') return true;
  if (video.platform === 'vine' || video.classic === true) {
    return true;
  }
  if (Array.isArray(video.tags)) {
    const platform = video.tags.find((tag) => Array.isArray(tag) && tag[0] === 'platform')?.[1];
    const origin = video.tags.find((tag) => Array.isArray(tag) && tag[0] === 'origin')?.[1];
    return [platform, origin].some((value) => typeof value === 'string' && value.toLowerCase() === 'vine');
  }
  return false;
}

/**
 * Compute the preferred progressive MP4 URL and fallback original URL for an
 * edge-rendered video card.
 *
 * For original blobs on `media.divine.video/{64-hex}[.ext]`, returns the
 * faststart `480p.mp4` rendition for Vine-migrated/classics videos and
 * `720p.mp4` for modern uploads, with the original URL as fallback.
 */
export function getPreferredEdgeVideoUrl(video, { feedType = '' } = {}) {
  const originalUrl = video?.video_url || video?.videoUrl || '';
  if (!originalUrl) {
    return { preferredUrl: '', fallbackUrl: '' };
  }

  try {
    const parsed = new URL(originalUrl);
    if (parsed.hostname === DIVINE_MEDIA_HOSTNAME) {
      const match = ORIGINAL_BLOB_PATH.exec(parsed.pathname);
      if (match) {
        const hash = match[1].toLowerCase();
        const rendition = isVineMigratedVideo(video, feedType) ? '480p' : '720p';
        return {
          preferredUrl: `${parsed.origin}/${hash}/${rendition}.mp4`,
          fallbackUrl: originalUrl,
        };
      }
    }
  } catch {
    // Non-URL string; fall back to originalUrl
  }

  return {
    preferredUrl: originalUrl,
    fallbackUrl: originalUrl,
  };
}
