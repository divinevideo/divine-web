// ABOUTME: TypeScript types for Funnelcake REST API responses
// ABOUTME: Defines interfaces for video data, search results, and API responses

import type { NostrEvent } from '@nostrify/nostrify';

export interface FunnelcakeProofChecks {
  proofmode_present?: boolean | null;
  proofmode_parse_ok?: boolean | null;
  pgp_signature_present?: boolean | null;
  pgp_signature_valid?: boolean | null;
  device_attestation_present?: boolean | null;
  device_attestation_valid?: boolean | null;
  c2pa_manifest_present?: boolean | null;
  c2pa_manifest_valid?: boolean | null;
}

export interface FunnelcakeProofSummary {
  // 'unknown' | 'present' | 'invalid' | 'verified'; open-ended because
  // getProofVerdict (src/lib/proofVerdict.ts) reads any new value as a rejection
  status: string;
  level?: string;
  checked_at?: number;
  version: number;
  checks: FunnelcakeProofChecks;
}

/**
 * Raw video data from Funnelcake API
 * Note: id and pubkey are hex strings from the API
 *
 * The API has two different response schemas:
 * - /api/videos: uses embedded_likes, embedded_comments, embedded_reposts, has loops
 * - /api/users/{pubkey}/videos: uses reactions, comments, reposts, NO loops
 */
export interface FunnelcakeVideoRaw {
  id: string;             // Hex string event ID
  pubkey: string;         // Hex string pubkey
  created_at: number;     // Unix timestamp
  kind: number;           // Nostr event kind (34236 for videos)
  d_tag?: string;         // Unique identifier for addressable event; thin list payloads can omit it
  title?: string;         // Video title
  content?: string;       // Video content/description (user videos endpoint)
  thumbnail?: string;     // Thumbnail URL
  video_url: string;      // Primary video URL
  hls_url?: string;       // Manifest URL when present in detail metadata
  mediaHashConflict?: boolean; // Conflicting evidence cannot support a copied proof verdict.
  sha256?: string;        // Blossom/media SHA-256 when supplied by compact endpoints
  blurhash?: string;      // Progressive loading placeholder
  dim?: string;           // Video dimensions, v1 (e.g., "1080x1920")
  dimensions?: string;    // Video dimensions, v2 (e.g., "1080x1920")
  author_name?: string;   // Cached author display name
  author_avatar?: string; // Cached author avatar URL
  age_restricted?: boolean;
  has_content_warning?: boolean;
  moderation_status?: string;

  // Social metrics - main videos endpoint uses embedded_* prefix
  reactions?: number;      // Like count (user videos endpoint)
  comments?: number;       // Comment count (user videos endpoint)
  reposts?: number;        // Repost count (user videos endpoint)
  embedded_likes?: number;    // Like count (main videos endpoint)
  embedded_comments?: number; // Comment count (main videos endpoint)
  embedded_reposts?: number;  // Repost count (main videos endpoint)

  engagement_score?: number; // Computed engagement metric
  trending_score?: number;   // Time-weighted popularity score
  loops?: number | null;     // Safe loop count: archived loops for Vine, computed loops for native videos
  views?: number | null;     // User-facing view count from the logical video aggregate

  // Platform origin (for filtering classic vines)
  platform?: string;      // 'vine', 'tiktok', etc.
  classic?: boolean;      // Whether this is a classic/archived vine
  verified_archive?: boolean; // Server-verified classic Vine archive import

  // Subtitle / text track fields
  text_track_ref?: string;     // Reference to Kind 39307 event
  text_track_content?: string; // Embedded VTT content

  // Nostr event tags from detail responses and list responses that include compact tags.
  tags?: string[][];
  series?: string; // Full kind-30005 series coordinate when the video is a series episode
  event_json?: string | Record<string, unknown>; // Full Nostr event payload when provided by detail APIs
  proof?: FunnelcakeProofSummary; // Compact ProofMode summary for list/feed endpoints
}

/**
 * Funnelcake API response for video list endpoints
 */
export interface FunnelcakeResponse {
  videos: FunnelcakeVideoRaw[];
  next_cursor?: string;   // Cursor for pagination (timestamp or offset)
  has_more: boolean;      // Whether more results exist
}

/**
 * Video statistics from Funnelcake API
 */
export interface FunnelcakeVideoStats {
  event_id: string;       // Hex event ID
  reactions: number;
  comments: number;
  reposts: number;
  views?: number;
  loops: number;
  trending_score: number;
  engagement_score: number;
}

/**
 * Aggregated KPI summary returned by /api/users/{pubkey}/analytics.
 * Mirrors `CreatorAnalyticsSummary` in crates/clickhouse/src/queries.rs.
 */
export interface FunnelcakeCreatorAnalyticsSummary {
  video_count: number;
  views?: number | null;
  unique_viewers?: number | null;
  reactions: number;
  comments: number;
  reposts: number;
  shares?: number | null;
  saves?: number | null;
  followers_gained?: number | null;
  profile_visits?: number | null;
  avg_watch_seconds?: number | null;
  completion_rate?: number | null;
  engagement_rate?: number | null;
  has_view_data: boolean;
}

/**
 * Single point in an analytics time series.
 */
export interface FunnelcakeAnalyticsSeriesPoint {
  date: string;
  value: number;
}

/**
 * Time-series payload for the dashboard charts.
 */
export interface FunnelcakeCreatorAnalyticsTimeseries {
  daily_views: FunnelcakeAnalyticsSeriesPoint[];
  daily_interactions: FunnelcakeAnalyticsSeriesPoint[];
  daily_follows: FunnelcakeAnalyticsSeriesPoint[];
}

/**
 * Top post entry returned by the analytics endpoint. Only IDs + a couple of
 * metrics - render metadata must be fetched separately (e.g. via bulk_videos).
 */
export interface FunnelcakeCreatorTopPost {
  id: string;
  views?: number | null;
  engagement_rate?: number | null;
}

/**
 * Full analytics response. Returned by `GET /api/users/{pubkey}/analytics`,
 * requires NIP-98 auth as the requesting user.
 */
export interface FunnelcakeCreatorAnalyticsResponse {
  total_views: number;
  total_loops: number;
  total_watch_time: number;
  unique_viewers: number;
  period: string;
  pubkey: string;
  window: string;
  summary: FunnelcakeCreatorAnalyticsSummary;
  timeseries: FunnelcakeCreatorAnalyticsTimeseries;
  top_posts: FunnelcakeCreatorTopPost[];
}

/**
 * Hashtag data from Funnelcake trending hashtags endpoint
 */
export interface FunnelcakeHashtag {
  hashtag: string;        // Hashtag without # prefix
  video_count: number;    // Number of videos with this tag
  videos_24h?: number;    // Videos in last 24 hours
  videos_7d?: number;     // Videos in last 7 days
  unique_creators?: number; // Number of unique creators
  last_used?: number;     // Unix timestamp of last use
  trending_score: number; // Time-weighted popularity
  thumbnail?: string;     // Thumbnail URL from top video
}

/**
 * Classic Viner (popular Vine creator) from Funnelcake API (`/api/users/top`)
 */
export interface FunnelcakeViner {
  pubkey: string;         // Hex pubkey
  name?: string;          // Display name
  picture?: string;       // Avatar URL
  total_loops: number;    // Sum of all vine loops
  video_count: number;    // Number of videos
  platform?: string;      // Origin platform ('vine', etc.)
  nip05?: string;         // NIP-05 verification
}

/**
 * Response from `GET /api/users/{pubkey}/pinned-videos`
 */
export interface FunnelcakePinnedVideosResponse {
  coordinates: string[];
  videos: FunnelcakeVideoRaw[];
}

/**
 * Category data from Funnelcake categories endpoint
 */
export interface FunnelcakeCategory {
  name: string;
  video_count: number;
}

/**
 * Funnelcake API error response
 */
export interface FunnelcakeError {
  error: string;
  code?: string;
  details?: string;
}

/**
 * Options for fetching videos from Funnelcake
 */
export type FunnelcakePopularPeriod = 'now' | 'today' | 'week' | 'month' | 'all';

export interface FunnelcakeFetchOptions {
  sort?: 'trending' | 'recent' | 'popular' | 'loops' | 'engagement' | 'watching' | 'likes' | 'comments' | 'published';
  period?: FunnelcakePopularPeriod;
  limit?: number;
  before?: string;        // Cursor for pagination (timestamp)
  offset?: number;        // Offset for page-based pagination (0-indexed)
  classic?: boolean;      // Filter for classic/archived vines
  platform?: string;      // Filter by origin platform ('vine', 'tiktok', etc.)
  exclude_platform?: string; // Exclude an origin platform ('vine' for native-only feeds)
  category?: string;      // Filter by content category
  view?: 'compact';       // Optional compact user-videos view (omits raw event tags)
  signal?: AbortSignal;
}

/**
 * Options for searching videos via Funnelcake
 */
export interface FunnelcakeSearchOptions extends FunnelcakeFetchOptions {
  query?: string;         // Text search query
  tag?: string;           // Hashtag filter (without #)
  author?: string;        // Filter by author pubkey
}

/**
 * User feed options for Funnelcake
 */
export interface FunnelcakeUserFeedOptions extends FunnelcakeFetchOptions {
  pubkey: string;         // User pubkey to get feed for
}

/**
 * Funnelcake health status
 */
export interface FunnelcakeHealthStatus {
  available: boolean;
  lastChecked: number;    // Unix timestamp of last health check
  errorCount: number;     // Consecutive error count
  lastError?: string;     // Last error message
}

/**
 * Full user profile response from /api/users/{pubkey}
 */
export interface FunnelcakeUserResponse {
  pubkey: string;
  has_nutzap_info?: boolean;
  profile: {
    name?: string;
    display_name?: string;
    picture?: string;
    banner?: string;
    about?: string;
    nip05?: string;
    lud16?: string;
    lud06?: string;
    website?: string;
  } | null;
  social: {
    follower_count: number;
    following_count: number;
  };
  stats: {
    video_count: number;
    total_reactions: number;
    total_comments: number;
    total_reposts: number;
  };
  engagement?: {
    avg_reactions_per_video: number;
    avg_comments_per_video: number;
    engagement_rate: number;
  };
}

/**
 * Flattened profile for easy use in components
 */
export interface FunnelcakeProfile {
  pubkey: string;
  has_nutzap_info?: boolean;
  name?: string;
  display_name?: string;
  picture?: string;
  banner?: string;
  about?: string;
  nip05?: string;
  lud16?: string;
  lud06?: string;
  website?: string;
  video_count?: number;
  follower_count?: number;
  following_count?: number;
  total_reactions?: number;
  total_loops?: number;
}

/**
 * Recommendations response from /api/users/{pubkey}/recommendations
 */
export interface FunnelcakeRecommendationsResponse {
  videos: FunnelcakeVideoRaw[];
  source: 'personalized' | 'popular' | 'recent';
  limit: number;
  offset: number;
  has_more: boolean;
  next_offset: number | null;
  next_cursor: string | null;
  fallback_applied: boolean;
}

export type FunnelcakeNutzapInfoResult =
  | { status: 'found'; event: NostrEvent }
  | { status: 'not_found' }
  | { status: 'unavailable' };

export interface FunnelcakeVideoZapsResponse {
  data: NostrEvent[];
  pagination: {
    next_cursor: string | null;
    has_more: boolean;
  };
}

export type FunnelcakeVideoZapsResult =
  | ({ status: 'ok' } & FunnelcakeVideoZapsResponse)
  | { status: 'not_found' }
  | { status: 'unavailable' };
