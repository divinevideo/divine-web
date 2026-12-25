// ABOUTME: Liberal video URL parser implementing Postel's Law for maximum compatibility
// ABOUTME: Extracts video URLs and metadata from multiple tag sources with fallback to content parsing

import type { NostrEvent } from '@nostrify/nostrify';
import { SHORT_VIDEO_KIND, VIDEO_KINDS, type ParsedVideoData, type RepostMetadata } from '@/types/video';
import type { VideoMetadata, VideoEvent, ProofModeData, ProofModeLevel } from '@/types/video';
import { getVideoStickerFields } from '@/lib/videoStickers';
import { getContentWarningFields } from '@/lib/contentWarnings';
import { extractSeriesCoordinateFromTags } from '@/lib/series';

// Common video file extensions - used only as hints, not requirements
const _VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.gif', '.m3u8', '.mpd', '.avi', '.mkv', '.ogv', '.ogg'];

/**
 * Checks if a URL looks like it could be a video URL
 * Following Postel's Law - be liberal in what we accept
 */
function isValidVideoUrl(url: string): boolean {
  try {
    // Just verify it's a valid URL structure
    const parsedUrl = new URL(url);

    // Block vine.co URLs - they're CORS-blocked and the site is dead
    if (parsedUrl.hostname === 'vine.co' || parsedUrl.hostname.endsWith('.vine.co')) {
      return false;
    }

    // Accept any other valid URL - let the video player handle whether it can play it
    return true;
  } catch {
    // Not a valid URL structure
    return false;
  }
}

export function isHlsVideoUrl(url: string): boolean {
  return /^[^?#]*\.m3u8(?:[?#]|$)/i.test(url);
}

export function getPrimaryHlsUrl({ videoUrl, hlsUrl }: Pick<ParsedVideoData, 'videoUrl' | 'hlsUrl'>): string | undefined {
  return hlsUrl === videoUrl || isHlsVideoUrl(videoUrl) ? videoUrl : undefined;
}

const HLS_MIME = /^(?:application\/(?:vnd\.apple\.|x-)?|audio\/(?:x-)?)mpegurl(?:;|$)/i;

/**
 * Parse imeta tag to extract video metadata
 * Supports two formats:
 * Format 1: ["imeta", "url https://...", "m video/mp4"] - space-separated key-value
 * Format 2: ["imeta", "url", "https://...", "m", "video/mp4"] - separate elements
 */
export function parseImetaTag(tag: string[]): VideoMetadata | null {
  if (tag[0] !== 'imeta') return null;

  const metadata: VideoMetadata = { url: '' };

  // Detect format: if tag[1] contains a space, it's Format 1
  const isFormat1 = tag[1] && tag[1].includes(' ');

  if (isFormat1) {
    // Format 1: "key value" pairs with space separation
    for (let i = 1; i < tag.length; i++) {
      const element = tag[i];
      if (!element || typeof element !== 'string') continue;

      const spaceIndex = element.indexOf(' ');
      if (spaceIndex === -1) continue;

      const key = element.substring(0, spaceIndex);
      const value = element.substring(spaceIndex + 1);

      if (!value) continue;

      switch (key) {
        case 'url':
          if (isValidVideoUrl(value)) {
            metadata.url = value;
          }
          break;
        case 'm':
          metadata.mimeType = value;
          break;
        case 'dim':
          metadata.dimensions = value;
          break;
        case 'blurhash':
          metadata.blurhash = value;
          break;
        case 'image':
          metadata.thumbnailUrl = value;
          break;
        case 'duration':
          metadata.duration = parseInt(value);
          break;
        case 'size':
          metadata.size = parseInt(value);
          break;
        case 'x':
          metadata.hash = value;
          break;
        case 'hls':
          metadata.hlsUrl = value;
          break;
      }
    }
  } else {
    // Format 2: separate elements for keys and values
    for (let i = 1; i < tag.length; i += 2) {
      const key = tag[i];
      const value = tag[i + 1];

      if (!key || !value || typeof key !== 'string' || typeof value !== 'string') continue;

      switch (key) {
        case 'url':
          if (isValidVideoUrl(value)) {
            metadata.url = value;
          }
          break;
        case 'm':
          metadata.mimeType = value;
          break;
        case 'dim':
          metadata.dimensions = value;
          break;
        case 'blurhash':
          metadata.blurhash = value;
          break;
        case 'image':
          metadata.thumbnailUrl = value;
          break;
        case 'duration':
          metadata.duration = parseInt(value);
          break;
        case 'size':
          metadata.size = parseInt(value);
          break;
        case 'x':
          metadata.hash = value;
          break;
        case 'hls':
          metadata.hlsUrl = value;
          break;
      }
    }
  }

  if (!metadata.url || (metadata.mimeType?.toLowerCase().startsWith('audio/') && !HLS_MIME.test(metadata.mimeType))) return null;
  if (isHlsVideoUrl(metadata.url) || HLS_MIME.test(metadata.mimeType ?? '')) {
    metadata.hlsUrl = metadata.url;
  }
  return metadata;
}

/**
 * Convert Divine CDN HLS URL to MP4 URL (only for specific Divine CDN URLs)
 * Example: https://cdn.divine.video/xyz/manifest/video.m3u8 -> https://cdn.divine.video/xyz/downloads/default.mp4
 */
function _convertHlsToMp4(hlsUrl: string): string | null {
  // Only convert Divine CDN URLs to avoid breaking other services
  if (hlsUrl.includes('cdn.divine.video') && hlsUrl.includes('/manifest/video.m3u8')) {
    return hlsUrl.replace('/manifest/video.m3u8', '/downloads/default.mp4');
  }
  return null;
}

/**
 * Extract video URL from event following spec priority
 */
function extractVideoUrl(event: NostrEvent): string | null {
  // Primary video URL should be in `imeta` tag with url field
  for (const tag of event.tags) {
    if (tag[0] === 'imeta') {
      const metadata = parseImetaTag(tag);
      if (metadata?.url && isValidVideoUrl(metadata.url)) {
        return metadata.url;
      }
    }
  }

  // Fallback 1: Check 'url' tag (basic video URL)
  const urlTag = event.tags.find(tag => tag[0] === 'url' && tag[1] && isValidVideoUrl(tag[1]));
  if (urlTag?.[1]) {
    return urlTag[1];
  }

  // Fallback 2: Check 'r' tag for video reference
  const rTags = event.tags.filter(tag => tag[0] === 'r' && tag[1] && isValidVideoUrl(tag[1]));
  for (const rTag of rTags) {
    // Prioritize MP4 URLs over streaming formats
    if (rTag[1].includes('.mp4')) {
      return rTag[1];
    }
  }

  // Return first valid r tag if no MP4 found
  if (rTags.length > 0) {
    return rTags[0][1];
  }

  // Last resort: Parse URLs from content
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const urls = event.content.match(urlRegex) || [];
  for (const url of urls) {
    if (isValidVideoUrl(url)) {
      return url;
    }
  }

  return null;
}

/**
 * Extract limited fallback video URLs from event tags
 */
function _extractAllVideoUrls(event: NostrEvent): string[] {
  const urls: string[] = [];

  // 1. All URLs from imeta tags (both MP4 and HLS)
  for (const tag of event.tags) {
    if (tag[0] === 'imeta') {
      const metadata = parseImetaTag(tag);
      if (metadata?.url && isValidVideoUrl(metadata.url) && !urls.includes(metadata.url)) {
        // Prioritize MP4 URLs over HLS
        if (metadata.url.includes('.mp4')) {
          urls.unshift(metadata.url);
        } else {
          urls.push(metadata.url);
        }
      }
    }
  }

  // 2. Only include MP4 r tags as fallbacks (skip streaming formats that cause issues)
  const rTags = event.tags.filter(tag => tag[0] === 'r' && tag[1] && isValidVideoUrl(tag[1]));
  for (const rTag of rTags) {
    if (rTag[1].includes('.mp4') && !urls.includes(rTag[1])) {
      urls.push(rTag[1]);
    }
  }

  // 3. URL tag as final fallback
  const urlTag = event.tags.find(tag => tag[0] === 'url' && tag[1] && isValidVideoUrl(tag[1]));
  if (urlTag?.[1] && !urls.includes(urlTag[1])) {
    urls.push(urlTag[1]);
  }

  // Limit to max 3 URLs to prevent cascade failures
  return urls.slice(0, 3);
}

/**
 * Extract video metadata from video event
 *
 * Follows Postel's Law: Be liberal in what you accept.
 * Multiple imeta tags represent different versions of the same video.
 * We find the imeta with the best primary URL and use all metadata from THAT imeta.
 * This prevents mixing broken URLs from one imeta with good URLs from another.
 *
 * For short videos (like 6-second clips), we skip HLS entirely since it's overkill
 * and direct MP4 playback is more reliable and faster.
 */
export function extractVideoMetadata(event: NostrEvent): VideoMetadata | null {
  // First, find the best imeta tag (the one with a working primary URL)
  // Prioritize MP4 over HLS for primary URL since MP4 is more reliable
  let bestImeta: VideoMetadata | null = null;
  let bestScore = -1;

  for (const tag of event.tags) {
    if (tag[0] === 'imeta') {
      const imetaData = parseImetaTag(tag);
      if (imetaData?.url && isValidVideoUrl(imetaData.url)) {
        // Score: MP4 > other formats > HLS-only
        let score = 0;
        if (imetaData.url.includes('.mp4')) {
          score = 100;
        } else if (imetaData.url.includes('.webm') || imetaData.url.includes('.mov')) {
          score = 90;
        } else if (imetaData.hlsUrl === imetaData.url) {
          score = 50; // HLS as primary is less preferred
        } else {
          score = 70; // Unknown format, medium priority
        }

        // Bonus for having additional metadata (indicates more complete imeta)
        if (imetaData.hlsUrl) score += 10;
        if (imetaData.thumbnailUrl) score += 5;
        if (imetaData.mimeType) score += 2;

        if (score > bestScore) {
          bestScore = score;
          bestImeta = imetaData;
        }
      }
    }
  }

  // Fall back to old extraction method if no good imeta found
  if (!bestImeta) {
    const primaryUrl = extractVideoUrl(event);
    if (!primaryUrl) {
      return null;
    }
    bestImeta = { url: primaryUrl };
    const declared = event.tags.some(([name, value]) => (name === 'url' || name === 'r') && value === primaryUrl);
    const type = event.tags.find(([name]) => name === 'm')?.[1];
    if (declared && HLS_MIME.test(type ?? '')) {
      bestImeta.hlsUrl = primaryUrl;
      bestImeta.mimeType = type;
    }
  }

  const metadata: VideoMetadata = { ...bestImeta };

  // Generate HLS URL from hash when available on media.divine.video
  // This ensures hlsUrl is available as a fallback for codec compatibility issues
  if (!metadata.hlsUrl && metadata.hash && metadata.url.includes('media.divine.video')) {
    metadata.hlsUrl = `https://media.divine.video/${metadata.hash}/hls/master.m3u8`;
  }

  // Only fill in missing metadata from other imeta tags (don't override URLs!)
  for (const tag of event.tags) {
    if (tag[0] === 'imeta') {
      const imetaData = parseImetaTag(tag);
      if (imetaData) {
        // Only copy non-URL metadata that's missing
        metadata.mimeType = metadata.mimeType || imetaData.mimeType;
        metadata.dimensions = metadata.dimensions || imetaData.dimensions;
        metadata.blurhash = metadata.blurhash || imetaData.blurhash;
        metadata.thumbnailUrl = metadata.thumbnailUrl || imetaData.thumbnailUrl;
        metadata.duration = metadata.duration || imetaData.duration;
        metadata.size = metadata.size || imetaData.size;
        metadata.hash = metadata.hash || imetaData.hash;
        // DON'T copy hlsUrl from other imeta tags - keep URLs from same source
      }
    }
  }

  // Build fallback URLs from other imeta tags, but only MP4s (more reliable)
  const fallbackUrls: string[] = [];
  for (const tag of event.tags) {
    if (tag[0] === 'imeta') {
      const imetaData = parseImetaTag(tag);
      if (imetaData?.url &&
          imetaData.url !== metadata.url &&
          imetaData.url.includes('.mp4') &&
          isValidVideoUrl(imetaData.url) &&
          !fallbackUrls.includes(imetaData.url)) {
        fallbackUrls.push(imetaData.url);
      }
    }
  }

  if (fallbackUrls.length > 0) {
    metadata.fallbackUrls = fallbackUrls.slice(0, 2); // Limit fallbacks
  }

  return metadata;
}

/**
 * Parse a video event and extract all relevant data
 */
export function parseVideoEvent(event: NostrEvent): VideoEvent | null {
  // Extract video metadata
  const videoMetadata = extractVideoMetadata(event);
  if (!videoMetadata) {
    return null;
  }

  // Extract other metadata
  const titleTag = event.tags.find(tag => tag[0] === 'title');
  const title = titleTag?.[1];

  // Extract hashtags
  const hashtags = event.tags
    .filter(tag => tag[0] === 't')
    .map(tag => tag[1])
    .filter(Boolean);

  // Create VideoEvent
  const videoEvent: VideoEvent = {
    ...event,
    videoMetadata,
    title,
    hashtags
  };

  return videoEvent;
}

/**
 * Longest year-in-review recap the app renders, in seconds, which bounds its
 * permalink playback. The hashtag is public, so anyone can tag a long video.
 */
export const YEAR_IN_REVIEW_MAX_PLAYBACK_SECONDS = 89;

export function hasYearInReviewVideoTag(tags?: NostrEvent['tags']): boolean {
  return tags?.some(([name, value]) => name === 't' && value === 'yearinreview') ?? false;
}

/**
 * Get the d tag (vine ID) from an event
 */
export function getVineId(event: NostrEvent): string | null {
  const dTag = event.tags.find(tag => tag[0] === 'd');
  return dTag?.[1] || null;
}

/**
 * Get original publication timestamp from event tags
 * NOTE: This is the published_at tag (NIP-31) which can be used by ANY video
 * to set a custom publication date. DO NOT use this to determine if a video
 * is from Vine - use getOriginPlatform() instead.
 */
export function getOriginalVineTimestamp(event: NostrEvent): number | undefined {
  // Check for published_at tag (NIP-31 timestamp)
  const publishedAtTag = event.tags.find(tag => tag[0] === 'published_at');
  if (publishedAtTag?.[1]) {
    const timestamp = parseInt(publishedAtTag[1]);
    if (!isNaN(timestamp)) {
      return timestamp;
    }
  }

  // Check for vine_created_at tag (fallback)
  const vineCreatedAtTag = event.tags.find(tag => tag[0] === 'vine_created_at' || tag[0] === 'original_created_at');
  if (vineCreatedAtTag?.[1]) {
    const timestamp = parseInt(vineCreatedAtTag[1]);
    if (!isNaN(timestamp)) return timestamp;
  }

  return undefined;
}

/**
 * Get origin platform information from event tags
 * Checks both 'origin' tag (newer format) and 'platform' tag (legacy vine-archaeologist format)
 * Origin format: ["origin", platform, external-id, original-url, optional-metadata]
 * Example: ["origin", "vine", "hBFP5LFKUOU", "https://vine.co/v/hBFP5LFKUOU"]
 * Platform format: ["platform", "vine"] (used by vine-archaeologist)
 */
export function getOriginPlatform(event: NostrEvent): {
  platform: string;
  externalId: string;
  url?: string;
  metadata?: string;
} | undefined {
  // First check for 'origin' tag (newer format)
  const originTag = event.tags.find(tag => tag[0] === 'origin');
  if (originTag && originTag[1] && originTag[2]) {
    return {
      platform: originTag[1],
      externalId: originTag[2],
      url: originTag[3],
      metadata: originTag[4]
    };
  }

  // Fallback to 'platform' tag (legacy vine-archaeologist format)
  const platformTag = event.tags.find(tag => tag[0] === 'platform');
  if (platformTag && platformTag[1]) {
    // For platform tag, extract externalId from d tag
    const dTag = event.tags.find(tag => tag[0] === 'd');
    const externalId = dTag?.[1] || '';

    // Extract original URL from r tag
    const rTag = event.tags.find(tag => tag[0] === 'r' && tag[1]?.includes('vine.co'));

    return {
      platform: platformTag[1],
      externalId,
      url: rTag?.[1],
      metadata: undefined
    };
  }

  return undefined;
}

/**
 * Check if video is migrated from original Vine platform
 * Uses 'origin' or 'platform' tag, NOT 'published_at' tag
 */
export function isVineMigrated(event: NostrEvent): boolean {
  const origin = getOriginPlatform(event);
  return origin?.platform?.toLowerCase() === 'vine';
}

/**
 * Get text-track reference from event tags
 * Returns the coordinate string for a Kind 39307 subtitle event
 * Tag format: ["text-track", "39307:<pubkey>:subtitles:<d-tag>", "en"]
 */
export function getTextTrackRef(event: NostrEvent): { ref: string; language?: string } | undefined {
  const tag = event.tags.find(t => t[0] === 'text-track');
  if (tag?.[1]) {
    return { ref: tag[1], language: tag[2] };
  }
  return undefined;
}

/**
 * Get loop count from event tags
 */
export function getLoopCount(event: NostrEvent): number {
  // Check for loop_count tag
  const loopCountTag = event.tags.find(tag => tag[0] === 'loop_count' || tag[0] === 'loops');
  if (loopCountTag?.[1]) {
    const count = parseInt(loopCountTag[1]);
    if (!isNaN(count)) return count;
  }

  // Check for view_count tag as fallback
  const viewCountTag = event.tags.find(tag => tag[0] === 'view_count' || tag[0] === 'views');
  if (viewCountTag?.[1]) {
    const count = parseInt(viewCountTag[1]);
    if (!isNaN(count)) return count;
  }

  // Return 0 for videos without explicit view counts
  return 0;
}

/**
 * Get original Vine like count from event tags
 */
export function getOriginalLikeCount(event: NostrEvent): number | undefined {
  const likesTag = event.tags.find(tag => tag[0] === 'likes');
  if (likesTag?.[1]) {
    const count = parseInt(likesTag[1]);
    if (!isNaN(count)) return count;
  }
  return undefined;
}

/**
 * Get original Vine repost count from event tags
 */
export function getOriginalRepostCount(event: NostrEvent): number | undefined {
  const repostsTag = event.tags.find(tag => tag[0] === 'reposts' || tag[0] === 'revines');
  if (repostsTag?.[1]) {
    const count = parseInt(repostsTag[1]);
    if (!isNaN(count)) return count;
  }
  return undefined;
}

/**
 * Get original Vine comment count from event tags
 */
export function getOriginalCommentCount(event: NostrEvent): number | undefined {
  const commentsTag = event.tags.find(tag => tag[0] === 'comments');
  if (commentsTag?.[1]) {
    const count = parseInt(commentsTag[1]);
    if (!isNaN(count)) return count;
  }
  return undefined;
}

/**
 * Extract ProofMode verification data from event tags
 * Tags follow Flutter app format (matching video_event_publisher.dart):
 * - verification: verified_mobile | verified_web | basic_proof | unverified
 * - proofmode: JSON string with native proof data
 * - device_attestation: Device attestation token
 * - pgp_fingerprint: PGP public key fingerprint
 */
export function getProofModeData(event: NostrEvent): ProofModeData | undefined {
  // Archived Vine imports predate ProofMode and should only use archive badges.
  if (isVineMigrated(event)) {
    return undefined;
  }

  const levelTag = event.tags.find(tag => tag[0] === 'verification');
  const manifestTag = event.tags.find(tag => tag[0] === 'proofmode');
  const attestationTag = event.tags.find(tag => tag[0] === 'device_attestation');
  const fingerprintTag = event.tags.find(tag => tag[0] === 'pgp_fingerprint');
  const c2paManifestTag = event.tags.find(tag => tag[0] === 'c2pa_manifest_id');

  const hasProofFields = Boolean(
    manifestTag?.[1] ||
    attestationTag?.[1] ||
    fingerprintTag?.[1] ||
    c2paManifestTag?.[1]
  );

  // No proof tags at all
  if (!levelTag?.[1] && !hasProofFields) {
    return undefined;
  }

  // Parse verification level
  let level: ProofModeLevel = 'unverified';
  const tagLevel = levelTag?.[1];
  if (tagLevel === 'verified_mobile' || tagLevel === 'verified_web' ||
      tagLevel === 'basic_proof' || tagLevel === 'unverified') {
    level = tagLevel;
  }

  // Parse manifest JSON if present
  let manifestData: Record<string, unknown> | undefined;
  if (manifestTag?.[1]) {
    try {
      manifestData = JSON.parse(manifestTag[1]);
    } catch {
      // Invalid JSON, ignore
    }
  }

  return {
    level,
    manifest: manifestTag?.[1],
    manifestData,
    deviceAttestation: attestationTag?.[1],
    pgpFingerprint: fingerprintTag?.[1],
    c2paManifestId: c2paManifestTag?.[1],
  };
}

/**
 * Generate thumbnail URL for a video
 */
export function getThumbnailUrl(event: VideoEvent): string | undefined {
  // First check if we have thumbnail in metadata
  if (event.videoMetadata?.thumbnailUrl) {
    return event.videoMetadata.thumbnailUrl;
  }

  // Check for image tag
  const imageTag = event.tags.find(tag => tag[0] === 'image');
  if (imageTag?.[1]) {
    return imageTag[1];
  }

  // Check for thumb tag
  const thumbTag = event.tags.find(tag => tag[0] === 'thumb');
  if (thumbTag?.[1]) {
    return thumbTag[1];
  }

  // If we have a video URL, return it as fallback (video element can show first frame)
  if (event.videoMetadata?.url) {
    return event.videoMetadata.url;
  }

  // No thumbnail available
  return undefined;
}

/**
 * Helper functions for working with ParsedVideoData reposts array
 */

/**
 * Check if a video has been reposted
 */
export function isReposted(video: ParsedVideoData): boolean {
  return video.reposts && video.reposts.length > 0;
}

/**
 * Get the most recent repost timestamp, or createdAt if no reposts
 */
export function getLatestRepostTime(video: ParsedVideoData): number {
  if (!video.reposts || video.reposts.length === 0) {
    return video.createdAt;
  }
  return Math.max(...video.reposts.map(r => r.repostedAt));
}

/**
 * Get total number of reposts
 */
export function getTotalReposts(video: ParsedVideoData): number {
  return video.reposts ? video.reposts.length : 0;
}

/**
 * Get list of unique reposters (deduplicated by pubkey)
 */
export function getUniqueReposters(video: ParsedVideoData): RepostMetadata[] {
  if (!video.reposts || video.reposts.length === 0) return [];

  const seen = new Set<string>();
  return video.reposts.filter(repost => {
    if (seen.has(repost.reposterPubkey)) return false;
    seen.add(repost.reposterPubkey);
    return true;
  });
}

/**
 * Add a repost to a video's reposts array
 */
export function addRepost(video: ParsedVideoData, repost: RepostMetadata): ParsedVideoData {
  return {
    ...video,
    reposts: [...(video.reposts || []), repost]
  };
}

/**
 * Validates that a NIP-71 video event has required fields
 * Centralized validation function used by all video hooks
 */
export function validateVideoEvent(event: NostrEvent, acceptedKinds: readonly number[] = VIDEO_KINDS): boolean {
  if (!acceptedKinds.includes(event.kind)) return false;

  // Addressable video events require a d tag.
  if (event.kind === SHORT_VIDEO_KIND || event.kind === 34235) {
    const vineId = getVineId(event);
    if (!vineId) {
      // Validation failure - missing required d tag
      return false;
    }
  }

  return true;
}

/**
 * Parse video events into standardized format
 * Centralized parsing function used by all video hooks
 *
 * @param events - Array of NostrEvent objects to parse
 * @returns Array of ParsedVideoData objects
 */
export function parseVideoEvents(events: NostrEvent[]): ParsedVideoData[] {
  const parsedVideos: ParsedVideoData[] = [];

  for (const event of events) {
    if (!validateVideoEvent(event)) continue;

    const videoEvent = parseVideoEvent(event);
    if (!videoEvent) continue;

    const vineId = getVineId(event);
    if (!vineId && event.kind === SHORT_VIDEO_KIND) continue;

    const videoUrl = videoEvent.videoMetadata?.url;
    if (!videoUrl) continue;

    // Filter out videos that are 7 seconds or longer (keep short-form only)
    // Duration is in seconds from imeta tag
    const duration = videoEvent.videoMetadata?.duration;
    if (duration !== undefined && duration >= 7) continue;

    const textTrack = getTextTrackRef(event);

    parsedVideos.push({
      id: event.id,
      pubkey: event.pubkey,
      kind: event.kind,
      createdAt: event.created_at,
      originalVineTimestamp: getOriginalVineTimestamp(event),
      content: event.content,
      videoUrl,
      fallbackVideoUrls: videoEvent.videoMetadata?.fallbackUrls,
      hlsUrl: videoEvent.videoMetadata?.hlsUrl,
      thumbnailUrl: getThumbnailUrl(videoEvent),
      blurhash: videoEvent.videoMetadata?.blurhash,
      title: videoEvent.title,
      duration: videoEvent.videoMetadata?.duration,
      dimensions: videoEvent.videoMetadata?.dimensions,
      sha256: videoEvent.videoMetadata?.hash,
      hashtags: videoEvent.hashtags || [],
      vineId,
      loopCount: getLoopCount(event),
      likeCount: getOriginalLikeCount(event),
      repostCount: getOriginalRepostCount(event),
      commentCount: getOriginalCommentCount(event),
      proofMode: getProofModeData(event),
      origin: getOriginPlatform(event),
      isVineMigrated: isVineMigrated(event),
      textTrackRef: textTrack?.ref,
      textTrackLanguage: textTrack?.language,
      seriesCoordinate: extractSeriesCoordinateFromTags(event.tags, event.pubkey),
      ...getVideoStickerFields(event.tags),
      ...getContentWarningFields(event.tags),
      reposts: [],
      originalEvent: event
    });
  }

  return parsedVideos;
}
