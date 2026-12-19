// ABOUTME: Transform Funnelcake API responses to ParsedVideoData format
// ABOUTME: Bridges the gap between REST API data and existing video display components

import { parseByteArrayId } from './funnelcakeClient';
import type { ParsedVideoData, ProofModeData, ProofModeLevel } from '@/types/video';
import type { FunnelcakeVideoRaw, FunnelcakeResponse } from '@/types/funnelcake';
import { debugLog } from './debug';
import { getProofModeData, getVineId, hasYearInReviewVideoTag } from './videoParser';
import { extractSha256FromVideoUrl, normalizeSha256 } from './videoVerification';
import { extractHashtagsFromTags } from '@/lib/hashtag';
import { videoAddress } from '@/lib/videoAddress';
import { getVideoStickerFields } from '@/lib/videoStickers';
import { getContentWarningFields } from '@/lib/contentWarnings';
import { extractSeriesCoordinateFromTags, parseSeriesCoordinate } from '@/lib/series';
import { parseArchivedLoopCount } from '@/lib/archivedLoopCounts.mjs';
import type { NostrEvent } from '@nostrify/nostrify';

function getVineExternalId(raw: FunnelcakeVideoRaw): string {
  const originTag = raw.tags?.find((tag) => tag[0] === 'origin');
  if (originTag?.[1]?.toLowerCase() === 'vine' && originTag[2]) {
    return originTag[2];
  }

  return raw.d_tag || '';
}

function normalizeLoopCount(loops?: number | null): number {
  return typeof loops === 'number' && Number.isFinite(loops) && loops > 0
    ? Math.floor(loops)
    : 0;
}

export function parseFullEvent(raw: FunnelcakeVideoRaw, id: string, pubkey: string): NostrEvent | undefined {
  const eventJson = raw.event_json;
  if (eventJson) {
    try {
      const event = typeof eventJson === 'string' ? JSON.parse(eventJson) : eventJson;
      if (event && typeof event === 'object' && Array.isArray(event.tags)) {
        // Detail APIs may send partial payloads; default any missing fields
        // from the raw row the same way the tags branch below does.
        const partial = event as Partial<NostrEvent> & { tags: string[][] };
        return {
          id: typeof partial.id === 'string' ? partial.id : id,
          pubkey: typeof partial.pubkey === 'string' ? partial.pubkey : pubkey,
          created_at: typeof partial.created_at === 'number' ? partial.created_at : raw.created_at,
          kind: typeof partial.kind === 'number' ? partial.kind : raw.kind,
          tags: partial.tags,
          content: typeof partial.content === 'string' ? partial.content : (raw.content || ''),
          sig: typeof partial.sig === 'string' ? partial.sig : '',
        } as NostrEvent;
      }
    } catch {
      // Fall through to top-level tags below.
    }
  }

  if (!raw.tags) return undefined;

  return {
    id,
    pubkey,
    created_at: raw.created_at,
    kind: raw.kind,
    tags: raw.tags,
    content: raw.content || '',
    sig: '',
  } as NostrEvent;
}

function isProofModeLevel(level: string): level is ProofModeLevel {
  return level === 'verified_mobile' ||
    level === 'verified_web' ||
    level === 'basic_proof' ||
    level === 'unverified';
}

/**
 * Sentinel stored in ProofModeData component fields when the data comes from a
 * compact proof summary. A summary only says "this component exists and did
 * not fail verification" — it carries no real manifest JSON, fingerprint, or
 * attestation token. These values are presence markers only and MUST NOT be
 * rendered verbatim in UI (e.g. ProofModeBadge's showDetails popover).
 */
const SUMMARY_PRESENT = 'summary:present';

function proofSummaryToProofMode(raw: FunnelcakeVideoRaw): ProofModeData | undefined {
  if (!raw.proof || raw.proof.status === 'unknown' || raw.proof.status === 'invalid') return undefined;

  const checks = raw.proof.checks ?? {};
  const manifest = checks.proofmode_present && checks.proofmode_parse_ok === true
    ? SUMMARY_PRESENT
    : undefined;
  const deviceAttestation = checks.device_attestation_present && checks.device_attestation_valid !== false
    ? SUMMARY_PRESENT
    : undefined;
  const pgpFingerprint = checks.pgp_signature_present && checks.pgp_signature_valid !== false
    ? SUMMARY_PRESENT
    : undefined;
  const c2paManifestId = checks.c2pa_manifest_present && checks.c2pa_manifest_valid !== false
    ? SUMMARY_PRESENT
    : undefined;

  // A summary with no usable components carries nothing worth badging — even
  // a (contradictory) 'verified' status over an all-failed checklist.
  if (!manifest && !deviceAttestation && !pgpFingerprint && !c2paManifestId) {
    return undefined;
  }

  const isVerified = raw.proof.status === 'verified';
  const summaryLevel = raw.proof.level && isProofModeLevel(raw.proof.level)
    ? raw.proof.level
    : undefined;
  // Only a 'verified' status can earn a verified_* badge. Cap anything else to
  // basic_proof — the same fallback used when present/partial summaries omit
  // the level entirely.
  const cappedLevel = !isVerified && (summaryLevel === 'verified_mobile' || summaryLevel === 'verified_web')
    ? 'basic_proof'
    : summaryLevel;
  const level: ProofModeLevel = cappedLevel ?? (isVerified ? 'verified_web' : 'basic_proof');

  return {
    level,
    manifest,
    deviceAttestation,
    pgpFingerprint,
    c2paManifestId,
  };
}

/**
 * Transform a single Funnelcake video to ParsedVideoData format.
 *
 * An addressable video needs a `d` tag so interactions can survive edits.
 * Explicit detail lookups can also accept regular videos identified by event ID.
 */
export function transformFunnelcakeVideo(raw: FunnelcakeVideoRaw, options: { allowRegularVideos?: boolean } = {}): ParsedVideoData | null {
  // Handle byte array conversion for id and pubkey
  const id = Array.isArray(raw.id) ? parseByteArrayId(raw.id) : String(raw.id);
  const pubkey = Array.isArray(raw.pubkey) ? parseByteArrayId(raw.pubkey) : String(raw.pubkey);

  const titleHashtags = raw.title?.match(/#\w+/g) ?? [];
  const eventHashtags = raw.tags?.flatMap(([name, value]) => name === 't' && value ? [value] : []) ?? [];
  const hashtags = [...new Set(extractHashtagsFromTags([...titleHashtags, ...eventHashtags]))];

  const taggedPlatform = raw.tags?.find((tag) => tag[0] === 'platform')?.[1]?.toLowerCase();
  const originPlatform = raw.tags?.find((tag) => tag[0] === 'origin')?.[1]?.toLowerCase();

  // Single-video lookups can omit top-level platform/classic fields, so fall back to tags.
  const isVineMigrated = raw.platform === 'vine' || raw.classic === true || taggedPlatform === 'vine' || originPlatform === 'vine';

  const fullEvent = parseFullEvent(raw, id, pubkey);
  const fullEventProofMode = fullEvent ? getProofModeData(fullEvent) : undefined;
  const summaryProofMode = proofSummaryToProofMode(raw);
  // When edge hydration trims bulky `proofmode` / `device_attestation` tags
  // while keeping compact tags and `raw.proof`, merge presence markers from
  // `summaryProofMode` so the verification checklist stays intact.
  const mergedProofMode = fullEventProofMode && summaryProofMode
    ? {
        ...summaryProofMode,
        ...fullEventProofMode,
        manifest: fullEventProofMode.manifest ?? summaryProofMode.manifest,
        deviceAttestation: fullEventProofMode.deviceAttestation ?? summaryProofMode.deviceAttestation,
        pgpFingerprint: fullEventProofMode.pgpFingerprint ?? summaryProofMode.pgpFingerprint,
        c2paManifestId: fullEventProofMode.c2paManifestId ?? summaryProofMode.c2paManifestId,
      }
    : (fullEventProofMode ?? summaryProofMode);

  // Thin list payloads can omit the top-level d_tag while still carrying the
  // event's tags, so read those before giving up on the coordinate.
  const vineId = raw.d_tag || (fullEvent ? getVineId(fullEvent) : null);
  const sourceKind = fullEvent?.kind ?? raw.kind;
  if (!vineId && !(options.allowRegularVideos && [21, 22].includes(sourceKind))) {
    debugLog('[FunnelcakeTransform] Dropping video with no d tag:', id);
    return null;
  }

  const video: ParsedVideoData = {
    id,
    pubkey,
    authorName: raw.author_name, // Cached author name from Funnelcake
    authorAvatar: raw.author_avatar, // Cached author avatar from Funnelcake
    kind: sourceKind,
    createdAt: raw.created_at,
    content: raw.content || '',
    videoUrl: raw.video_url,
    hlsUrl: raw.hls_url,
    thumbnailUrl: raw.thumbnail,
    blurhash: raw.blurhash,
    title: raw.title,
    dimensions: raw.dim ?? raw.dimensions, // Video dimensions from API (e.g., "1080x1920"); v2 uses `dimensions`
    // Validated before it wins: a truthy but malformed backend hash would
    // otherwise shadow the URL-derived one, and downstream moderation lookups
    // silently no-op on anything that is not 64 hex.
    sha256: normalizeSha256(raw.sha256) ?? extractSha256FromVideoUrl(raw.video_url),
    ageRestricted: raw.age_restricted === true || raw.moderation_status === 'age_restricted',
    hashtags,
    hasYearInReviewTag: hasYearInReviewVideoTag(fullEvent?.tags),

    // Vine-specific fields
    vineId, // The `d` tag: the addressable event's unique identifier
    // For Vine imports, `loopCount` is the original archive count. For native
    // Divine videos, it is the current playback loop count from Funnelcake.
    loopCount: isVineMigrated
      ? (parseArchivedLoopCount(raw) ?? normalizeLoopCount(raw.loops))
      : normalizeLoopCount(raw.loops),
    divineViewCount: raw.views ?? 0,

    // Social metrics from Funnelcake (pre-computed).
    // Schema varies by endpoint:
    // - v1 /api/videos: only `embedded_*` populated
    // - v1 /api/users/{pubkey}/videos: only `reactions|comments|reposts` populated
    // - v2 /api/v2/videos: BOTH populated — `embedded_*` carries archive-import stats
    //   (e.g. 138k Vine likes), `reactions|comments|reposts` carries current Nostr
    //   engagement. We want to surface activity loudly, so add them — Vine rows show
    //   archive + current together, native rows just show current. The missing side
    //   defaults to 0 so v1 endpoints stay correct.
    likeCount: (raw.embedded_likes ?? 0) + (raw.reactions ?? 0),
    repostCount: (raw.embedded_reposts ?? 0) + (raw.reposts ?? 0),
    commentCount: (raw.embedded_comments ?? 0) + (raw.comments ?? 0),

    // Origin data for Vine migrations
    isVineMigrated,
    origin: isVineMigrated ? {
      platform: 'vine',
      externalId: getVineExternalId(raw),
    } : undefined,

    // Subtitle / text track fields from API
    textTrackRef: raw.text_track_ref,
    textTrackContent: raw.text_track_content,

    // Clickable stickers and the video a reply answers, from the event's tags
    seriesCoordinate:
      parseSeriesCoordinate(raw.series, pubkey)?.coordinate
      ?? extractSeriesCoordinateFromTags(fullEvent?.tags ?? raw.tags, pubkey),
    ...getVideoStickerFields(fullEvent?.tags),
    ...getContentWarningFields(fullEvent?.tags),

    // ProofMode data - merge parsed event tags with compact proof summary fallbacks
    proofMode: mergedProofMode,

    // Empty reposts array (Funnelcake doesn't return individual reposts)
    reposts: [],

    // No original event from REST API
    originalEvent: undefined,
  };

  return video;
}

/**
 * Merge moderation restrictions from a duplicate row onto the surviving video
 * without changing object identity when nothing stricter is added.
 */
export function mergeDuplicateRestrictions<T extends ParsedVideoData>(
  base: T,
  incoming: ParsedVideoData,
): T {
  const mergedAgeRestricted = Boolean(base.ageRestricted || incoming.ageRestricted);
  const mergedWarnings = incoming.contentWarnings?.length
    ? Array.from(new Set([...(base.contentWarnings ?? []), ...incoming.contentWarnings]))
    : base.contentWarnings;
  const warningsChanged = (mergedWarnings?.length ?? 0) !== (base.contentWarnings?.length ?? 0);
  if (Boolean(base.ageRestricted) === mergedAgeRestricted && !warningsChanged) return base;
  return {
    ...base,
    ...(mergedAgeRestricted ? { ageRestricted: true } : {}),
    ...(mergedWarnings?.length ? { contentWarnings: mergedWarnings } : {}),
  };
}

/**
 * Transform a Funnelcake API response to an array of ParsedVideoData
 */
export function transformFunnelcakeResponse(response: FunnelcakeResponse | FunnelcakeVideoRaw[]): ParsedVideoData[] {
  const rawVideos = Array.isArray(response) ? response : response.videos;

  if (!Array.isArray(rawVideos)) {
    debugLog('[FunnelcakeTransform] No videos in response');
    return [];
  }

  const transformed = rawVideos
    .map(raw => {
      try {
        return transformFunnelcakeVideo(raw);
      } catch (err) {
        debugLog('[FunnelcakeTransform] Failed to transform video:', err, raw);
        return null;
      }
    })
    .filter((v): v is ParsedVideoData => v !== null);

  // Deduplicate by pubkey:kind:d-tag (addressable event key per NIP-33)
  // The API may return duplicate rows for the same video; preserve stricter
  // moderation flags before dropping duplicates.
  const indexByKey = new Map<string, number>();
  const videos: ParsedVideoData[] = [];
  for (const v of transformed) {
    const key = videoAddress(v);
    const existingIndex = indexByKey.get(key);
    if (existingIndex !== undefined) {
      videos[existingIndex] = mergeDuplicateRestrictions(videos[existingIndex], v);
      continue;
    }
    indexByKey.set(key, videos.length);
    videos.push(v);
  }

  if (videos.length < transformed.length) {
    debugLog(`[FunnelcakeTransform] Deduplicated ${transformed.length} → ${videos.length} videos`);
  }
  debugLog(`[FunnelcakeTransform] Transformed ${videos.length}/${rawVideos.length} videos`);

  return videos;
}

/**
 * Transform Funnelcake response to video page format for infinite scroll hooks
 */
export function transformToVideoPage(
  response: FunnelcakeResponse | FunnelcakeVideoRaw[],
  cursorType: 'timestamp' | 'offset' | 'cursor' = 'timestamp'
): {
  videos: ParsedVideoData[];
  /**
   * Rows the API returned for this page, before any of them were dropped.
   *
   * `videos` is what survived within-page dedup and any transform drop, so it
   * under-reports what the page carried. Infinite-scroll accounting needs a
   * count that tracks fetching rather than survival (divine-web#380).
   */
  fetchedRows: number;
  nextCursor: number | undefined;
  offset?: number;
  /** Raw opaque cursor string for cursor-based pagination (recommendations) */
  rawCursor?: string;
  hasMore: boolean;
} {
  const videos = transformFunnelcakeResponse(response);
  const rawRows = Array.isArray(response) ? response : response.videos;
  const fetchedRows = Array.isArray(rawRows) ? rawRows.length : 0;

  // Parse next cursor based on pagination type
  let nextCursor: number | undefined;
  let offset: number | undefined;
  let rawCursor: string | undefined;

  const hasMore = !Array.isArray(response) && response.has_more;
  const nextCursorValue = !Array.isArray(response) ? response.next_cursor : undefined;

  if (hasMore && nextCursorValue) {
    if (cursorType === 'cursor') {
      // Opaque cursor: pass through as-is (recommendations)
      rawCursor = nextCursorValue;
    } else if (cursorType === 'offset') {
      offset = parseInt(nextCursorValue, 10);
    } else {
      // Timestamp cursor - parse as number
      nextCursor = parseInt(nextCursorValue, 10);
      // If parsing fails, use last video's timestamp
      if (isNaN(nextCursor) && videos.length > 0) {
        nextCursor = videos[videos.length - 1].createdAt - 1;
      }
    }
  }

  return {
    videos,
    fetchedRows,
    nextCursor,
    offset,
    rawCursor,
    hasMore,
  };
}

/**
 * Merge Funnelcake stats into existing ParsedVideoData
 * Useful for updating videos with fresh stats
 */
export function mergeVideoStats(
  video: ParsedVideoData,
  stats: {
    reactions?: number;
    comments?: number;
    reposts?: number;
    loops?: number;
  }
): ParsedVideoData {
  return {
    ...video,
    likeCount: stats.reactions ?? video.likeCount,
    commentCount: stats.comments ?? video.commentCount,
    repostCount: stats.reposts ?? video.repostCount,
    loopCount: stats.loops !== undefined
      ? normalizeLoopCount(stats.loops)
      : video.loopCount,
  };
}
