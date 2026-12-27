// ABOUTME: Core video event types and interfaces for Divine Web
// ABOUTME: Defines the structure of NIP-71 video events and related metadata

import type { NostrEvent } from '@nostrify/nostrify';
import type { ContentWarningLabel } from '@/lib/contentWarnings';

// Video Event Kinds
export const NORMAL_VIDEO_KIND = 34235;
export const SHORT_VIDEO_KIND = 34236; // Kind 34236 - Addressable short-form videos

// Video kinds shown in ordinary feeds
export const VIDEO_KINDS = [SHORT_VIDEO_KIND];
export const VIDEO_REFERENCE_KINDS = [21, 22, NORMAL_VIDEO_KIND, SHORT_VIDEO_KIND];

export const REPOST_KIND = 6;

/** Kind 22236 - Ephemeral video view event (NIP-71 extension) */
export const VIEW_EVENT_KIND = 22236;

export interface VideoMetadata {
  url: string;
  fallbackUrls?: string[];  // Alternative URLs to try if primary fails
  hlsUrl?: string;  // HLS manifest URL (.m3u8) for adaptive bitrate streaming
  mimeType?: string;
  dimensions?: string;
  blurhash?: string;
  thumbnailUrl?: string;
  duration?: number;
  size?: number;
  hash?: string;
}

export interface VideoEvent extends NostrEvent {
  videoMetadata?: VideoMetadata;
  title?: string;
  hashtags?: string[];
  isRepost?: boolean;
  reposterPubkey?: string;
  repostedAt?: number;
  originalEvent?: NostrEvent;
}

export interface RepostEvent extends NostrEvent {
  kind: typeof REPOST_KIND;
  referencedEventAddress?: string;
  referencedAuthor?: string;
}

export type ProofModeLevel = 'verified_mobile' | 'verified_web' | 'basic_proof' | 'unverified';

/**
 * What the backend found out about a video's proof. `undecided`: it noted the
 * parts of the proof but has not judged them.
 */
export type ProofVerdict = 'verified' | 'rejected' | 'undecided';

export interface ProofModeData {
  level: ProofModeLevel;
  // CAUTION: when this data is built from a compact Funnelcake proof summary
  // (resolveVideoProof in src/lib/proofVerdict.ts), the string fields
  // below hold the sentinel 'summary:present' instead of real values. Treat
  // them as presence flags — never render them verbatim in UI.
  manifest?: string; // Raw JSON string (or 'summary:present' sentinel)
  manifestData?: Record<string, unknown>; // Parsed manifest object
  deviceAttestation?: string; // Hardware attestation token (iOS App Attest / Android Play Integrity), or sentinel
  pgpFingerprint?: string; // PGP public key fingerprint for signature verification, or sentinel
  c2paManifestId?: string; // Content Credentials manifest ID, or sentinel
}

export interface OriginData {
  platform: string;      // e.g., 'vine', 'tiktok', 'instagram'
  externalId: string;    // Original platform's ID
  url?: string;          // Original platform URL
  metadata?: string;     // Optional additional metadata
}

export interface RepostMetadata {
  eventId: string;           // Repost event ID
  reposterPubkey: string;    // Who reposted
  repostedAt: number;        // When they reposted
}

/**
 * What a sticker the Divine app placed on a video opens or takes answers on.
 * The `kind` field of a `sticker` tag; see `src/lib/videoStickers.ts`.
 */
export type VideoStickerKind =
  | 'link'
  | 'mention'
  | 'hashtag'
  | 'sound'
  | 'place'
  | 'countdown'
  | 'reply'
  | 'poll'
  | 'quiz'
  | 'slider'
  | 'question'
  | 'prompt'
  | 'replies';

/**
 * Who may answer a `prompt` (Add yours) or `replies` sticker with a video of
 * their own. Always `everyone` on any other kind.
 */
export type VideoStickerAudience = 'everyone' | 'following' | 'creator';

/**
 * A sticker burned into a video's frames that a viewer can click, read from
 * the video event's `sticker` tag.
 *
 * The area is where the sticker stands on the video frame: its centre and its
 * size before it is turned, as fractions of the frame's width (`centerX`,
 * `width`) and height (`centerY`, `height`), turned clockwise by
 * `rotationDegrees` around its centre.
 */
export interface VideoSticker {
  kind: VideoStickerKind;
  /**
   * What a click opens: an http(s) address for `link`, a lowercase hex pubkey
   * for `mention`, a lowercase hashtag without `#` for `hashtag`, a place's
   * full name for `place`, a lowercase hex event id for `reply`. Empty for
   * some kinds; see the Divine sticker tag spec.
   */
  target: string;
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  /** Clockwise, already reduced to less than a whole turn. */
  rotationDegrees: number;
  /** When the sticker appears, in ms of the published video; absent from its start. */
  startMs?: number;
  /** When the sticker disappears, in ms; absent until the video ends. */
  endMs?: number;
  /** The look the app drew it in, such as `light`. */
  style?: string;
  /** The text the sticker shows, without `@` or `#`; lines split by `\n`. */
  label?: string;
  audience: VideoStickerAudience;
}

export interface ParsedVideoData {
  /** Detail queue only. A verified replacement reopens via the original event. */
  compilationAnchorId?: string;
  /** Position in the unfiltered source, independent of the fullscreen queue index. */
  navigationIndex?: number;
  id: string;                // Original video event ID
  pubkey: string;            // Original author pubkey
  authorName?: string;       // Cached author name from Funnelcake API
  authorAvatar?: string;     // Cached author avatar from Funnelcake API
  kind: number;              // Original Nostr event kind
  createdAt: number;
  originalVineTimestamp?: number; // Custom published_at timestamp (NIP-31 - can be set by any video)
  content: string;
  videoUrl: string;
  fallbackVideoUrls?: string[];  // Alternative URLs to try if primary fails
  hlsUrl?: string;  // HLS manifest URL (.m3u8) for adaptive bitrate streaming
  thumbnailUrl?: string;
  blurhash?: string; // Blurhash for progressive loading placeholder
  title?: string;
  duration?: number;
  dimensions?: string; // Video dimensions from imeta dim tag (e.g., "1080x1920")
  mediaHashConflict?: boolean; // Conflicting evidence cannot support a copied proof verdict.
  sha256?: string; // Content hash from imeta x or Divine-hosted media URL
  ageRestricted?: boolean;
  // A different revision needs an adult viewer. It cannot authorize this media.
  inheritedAgeRestriction?: boolean;
  // The creator's own content-warning labels (absent when none); see src/lib/contentWarnings.ts
  contentWarnings?: ContentWarningLabel[];
  hashtags: string[];
  hasYearInReviewTag?: boolean; // From the original event tags
  vineId: string | null;
  loopCount?: number;
  divineViewCount?: number;
  likeCount?: number;
  repostCount?: number;
  commentCount?: number;
  proofMode?: ProofModeData; // ProofMode verification data; read it through src/lib/proofVerdict.ts
  proofVerdict?: ProofVerdict; // Backend's verdict on the proof (absent when it sent no answer)
  origin?: OriginData;        // Import source platform info (if imported content)
  isVineMigrated: boolean;    // True only if origin platform is 'vine'

  // NEW: Aggregated repost data (replaces individual isRepost/reposterPubkey/repostedAt)
  reposts: RepostMetadata[];

  // Subtitle / text track fields (Kind 39307)
  textTrackRef?: string;       // "39307:<pubkey>:subtitles:<d-tag>"
  textTrackContent?: string;   // Embedded VTT string from API
  textTrackLanguage?: string;  // e.g. "en"

  // Clickable stickers from the event's `sticker` tags (absent when none)
  stickers?: VideoSticker[];
  // The video this one replies to, from its NIP-22 root tags: a
  // `kind:pubkey:d` address or an event id (absent when it is no video reply)
  replyRootRouteId?: string;
  // Series list coordinate ("30005:<creator>:<d-tag>") when this video is an episode
  seriesCoordinate?: string;

  // Original Nostr event for full source viewing
  originalEvent?: NostrEvent;

  // COMPUTED FIELDS: Use helper functions from videoParser.ts
  // - isReposted(video): boolean - Has any reposts
  // - getLatestRepostTime(video): number - Most recent repost timestamp (or createdAt if no reposts)
  // - getTotalReposts(video): number - Total number of reposts
  // - getUniqueReposters(video): RepostMetadata[] - Deduplicated list of reposters
}

export interface UserInteractions {
  hasLiked: boolean;
  hasReposted: boolean;
  likeEventId: string | null;
  repostEventId: string | null;
}

export function supportsDivineVideoInteractions(video: Pick<ParsedVideoData, 'kind' | 'originalEvent'>): boolean {
  return (video.originalEvent?.kind ?? video.kind) === SHORT_VIDEO_KIND;
}
