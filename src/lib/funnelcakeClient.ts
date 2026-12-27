// ABOUTME: Funnelcake REST API client for efficient video queries
// ABOUTME: Provides pre-computed trending scores and engagement metrics

import { debugLog, debugError } from './debug';
import { API_CONFIG } from '@/config/api';
import {
  canAttemptFunnelcake,
  type FunnelcakeFailureCategory,
  isFunnelcakeAvailable,
  recordFunnelcakeFailure,
  recordFunnelcakeSuccess,
  releaseFunnelcakeProbe,
} from './funnelcakeHealth';
import {
  getFunnelcakeCircuitScope,
  type FunnelcakeCircuitScope,
} from './funnelcakeCircuitScope';
import type {
  FunnelcakeVideoRaw,
  FunnelcakeProofSummary,
  FunnelcakeResponse,
  FunnelcakeFetchOptions,
  FunnelcakeSearchOptions,
  FunnelcakeUserFeedOptions,
  FunnelcakeVideoStats,
  FunnelcakeHashtag,
  FunnelcakeViner,
  FunnelcakePinnedVideosResponse,
  FunnelcakeCategory,
  FunnelcakeNutzapInfoResult,
  FunnelcakeVideoZapsResult,
} from '@/types/funnelcake';
import type { RawNotificationsApiResponse } from '@/types/notification';
import { transformNotificationsResponse } from '@/lib/notificationTransform';
import type { NotificationsResponse } from '@/types/notification';
import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';
import { createNip98AuthHeader } from '@/lib/nip98Auth';
import { looksLikeSecretKey } from '@/lib/searchUtils';
import { extractVideoMetadata } from '@/lib/videoParser';
import { ArchiveLookupRejectedError, checkArchiveMedia, divineMediaHash, resolveMediaHash } from './archiveMedia';
import { shareRequest } from '@/lib/sharedRequest';

/**
 * Convert a byte array to hex string
 * Funnelcake returns id/pubkey as number arrays like [49, 52, 55, ...]
 */
export function parseByteArrayId(raw: number[]): string {
  if (!Array.isArray(raw) || raw.length === 0) {
    return '';
  }
  return raw.map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Build URL with query parameters
 */
function buildUrl(baseUrl: string, endpoint: string, params: Record<string, string | number | boolean | undefined>): string {
  const url = new URL(endpoint, baseUrl);

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  });

  return url.toString();
}

function isAbortRequestError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError';
}

function isTimeoutRequestError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'TimeoutError';
}

export function isDefinitiveLookupFailure(status: number | null): boolean {
  return status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Tell a request its caller cancelled from one that timed out. Some engines
 * report both as a plain AbortError, so the signals decide before the name does.
 */
function classifyInterruption(
  err: unknown,
  signals: { caller?: AbortSignal; timeout: AbortSignal; combined: AbortSignal },
): { cancelled: boolean; timedOut: boolean } {
  const { caller, timeout, combined } = signals;
  const signalTimedOut = isTimeoutRequestError(combined.reason);
  const abortedByCaller = !!caller?.aborted && combined.reason === caller.reason && !signalTimedOut;
  const timedOut = signalTimedOut || timeout.aborted || isTimeoutRequestError(err);
  return { cancelled: abortedByCaller || (!timedOut && isAbortRequestError(err)), timedOut };
}

function failureDetails(endpoint: string, start: number, failure: FunnelcakeFailureCategory, method: 'GET' | 'POST' = 'GET') {
  const path = endpoint.split('?')[0];
  // A GET for a video with d tag "bulk" shares a path with the bulk POST.
  const routes = Object.entries(API_CONFIG.funnelcake.endpoints)
    .filter(([name]) => name.startsWith('bulk') === (method === 'POST'));
  const segments = path.split('/');
  // Exact paths first, so a fixed route never takes the name of a {placeholder} one.
  const operation = routes.find(([, template]) => template === path)
    ?? routes.find(([, template]) => {
      const parts = template.split('/');
      return parts.length === segments.length
        && parts.every((part, i) => part.startsWith('{') || part === segments[i]);
    });
  return { operation: operation?.[0] ?? 'other', failure, elapsedMs: Math.round(performance.now() - start) };
}

/**
 * Record an error response against the shared circuit breaker. Only server,
 * overload and transport failures count towards opening it. Any other 4xx (bad
 * query, missing profile) proves Funnelcake is answering, so it also closes a
 * half-open circuit (#815).
 */
function recordErrorResponse(
  apiUrl: string,
  statusCode: number | null,
  message: string,
  endpoint: string,
  start: number,
  isInvalidJson: boolean,
  scope: FunnelcakeCircuitScope,
  method: 'GET' | 'POST' = 'GET',
): void {
  if (isInvalidJson || statusCode === null || statusCode >= 500 || statusCode === 429) {
    recordFunnelcakeFailure(apiUrl, message, scope, failureDetails(endpoint, start, isInvalidJson ? 'invalid-json' : 'http', method));
  } else {
    recordFunnelcakeSuccess(apiUrl, scope);
  }
}

/**
 * Make a Funnelcake API request with error handling
 */
export async function funnelcakeRequest<T>(
  apiUrl: string,
  endpoint: string,
  params: Record<string, string | number | boolean | undefined> = {},
  signal?: AbortSignal,
  timeoutMs: number = API_CONFIG.funnelcake.timeout,
  options: { healthReadOnly?: boolean } = {},
): Promise<T> {
  const url = buildUrl(apiUrl, endpoint, params);
  const scope = getFunnelcakeCircuitScope(endpoint, params);

  debugLog(`[FunnelcakeClient] Request: ${url}`);

  const start = performance.now();
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  try {
    combinedSignal.throwIfAborted();
    const response = await fetch(url, {
      signal: combinedSignal,
      headers: {
        'Accept': 'application/json',
      },
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => {
        combinedSignal.throwIfAborted();
        return 'Unknown error';
      });
      throw new FunnelcakeApiError(
        `Funnelcake API error: ${response.status} ${response.statusText}`,
        response.status,
        errorText
      );
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch (jsonErr) {
      if (jsonErr instanceof SyntaxError) {
        throw new FunnelcakeApiError(jsonErr.message, response.status, undefined, false, true);
      }
      throw jsonErr;
    }
    if (!options.healthReadOnly) recordFunnelcakeSuccess(apiUrl, scope);

    debugLog(`[FunnelcakeClient] Response OK:`, {
      endpoint,
      resultCount: typeof data === 'object' && data !== null && 'videos' in data && Array.isArray((data as { videos?: unknown }).videos)
        ? (data as { videos: unknown[] }).videos.length
        : 'N/A',
    });

    return data as T;
  } catch (err) {
    const { cancelled, timedOut } = classifyInterruption(
      err, { caller: signal, timeout: timeoutSignal, combined: combinedSignal },
    );

    // Aborted requests (e.g. user typing fast in search) are not backend failures —
    // don't let them trip the circuit breaker (fixes #167)
    if (cancelled) {
      debugLog(`[FunnelcakeClient] Request aborted (not a failure): ${endpoint}`);
      // A read-only request claimed no probe, so it has none to give back.
      if (!options.healthReadOnly) releaseFunnelcakeProbe(apiUrl, scope);
      throw err;
    }

    // Don't double-record if it's already a FunnelcakeApiError
    if (err instanceof FunnelcakeApiError) {
      if (!options.healthReadOnly) recordErrorResponse(apiUrl, err.statusCode, err.message, endpoint, start, err.isInvalidJson, scope);
      throw err;
    }

    const message = err instanceof Error ? err.message : 'Unknown error';
    if (!options.healthReadOnly) {
      recordFunnelcakeFailure(apiUrl, message, scope, failureDetails(endpoint, start, timedOut ? 'timeout' : 'network'));
    }

    debugError(`[FunnelcakeClient] Request failed: ${message}`);
    throw new FunnelcakeApiError(message, null, undefined, timedOut);
  }
}

/**
 * Custom error class for Funnelcake API errors
 */
export class FunnelcakeApiError extends Error {
  constructor(
    message: string,
    public statusCode: number | null,
    public details?: string,
    public isTimeout: boolean = false,
    public isInvalidJson: boolean = false,
  ) {
    super(message);
    this.name = 'FunnelcakeApiError';
  }
}

/**
 * Check if Funnelcake API is available at the given URL
 * Uses circuit breaker state and optional active health check
 */
export async function checkFunnelcakeAvailable(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  activeCheck: boolean = false
): Promise<boolean> {
  // Only an active check sends the request that a claimed probe needs
  if (!(activeCheck ? isFunnelcakeAvailable(apiUrl) : canAttemptFunnelcake(apiUrl))) {
    return false;
  }

  // Optionally perform active health check
  if (activeCheck) {
    try {
      await funnelcakeRequest<{ status: string }>(
        apiUrl,
        API_CONFIG.funnelcake.endpoints.health
      );
      return true;
    } catch {
      return false;
    }
  }

  return true;
}

/**
 * Wrap a bare v1 video array in the FunnelcakeResponse envelope, synthesizing
 * the pagination cursor the same way fetchVideos does for direct fetches:
 * offset-based for sorted feeds, timestamp for chronological (sort=recent).
 * Used for edge-injected feeds, which arrive as raw v1 arrays.
 */
export function normalizeVideoArrayResponse(
  videos: FunnelcakeVideoRaw[],
  { sort = 'trending', limit = 20, offset = 0 }: { sort?: string; limit?: number; offset?: number } = {}
): FunnelcakeResponse {
  const videoCount = videos.length;
  const nextOffset = offset + videoCount;
  const next_cursor = videoCount >= limit
    ? (sort !== 'recent' ? String(nextOffset) : String(videos[videoCount - 1].created_at))
    : undefined;

  return {
    videos,
    has_more: videoCount >= limit,
    next_cursor,
  };
}

/**
 * Fetch videos from Funnelcake API
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param options - Fetch options (sort, limit, pagination cursor, etc.)
 * @returns Promise with videos and pagination info
 */
export async function fetchVideos(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  options: FunnelcakeFetchOptions = {}
): Promise<FunnelcakeResponse> {
  const { sort = 'trending', limit = 20, before, offset, classic, platform, category, signal } = options;

  const params: Record<string, string | number | boolean | undefined> = {
    sort,
    limit,
    classic,
    platform,
    category,
  };

  // Add pagination param
  if (offset !== undefined) {
    params.offset = offset;
  } else if (before !== undefined) {
    // If before looks like a small number (offset), use it as offset for sorted feeds
    const beforeNum = parseInt(before, 10);
    if (sort !== 'recent' && !isNaN(beforeNum) && beforeNum < 1000000000) {
      params.offset = beforeNum;
    } else {
      params.before = before;
    }
  }

  // API returns array directly, wrap it in expected format
  const videos = await funnelcakeRequest<FunnelcakeVideoRaw[]>(
    apiUrl,
    API_CONFIG.funnelcake.endpoints.videos,
    params,
    signal
  );

  const currentOffset = offset ?? (params.offset as number | undefined) ?? 0;
  return normalizeVideoArrayResponse(videos, { sort, limit, offset: currentOffset });
}

/**
 * Fetch videos from Funnelcake v2 API (`/api/v2/videos`).
 *
 * v2 differs from v1 in two ways:
 * - response is an envelope: `{ data: VideoListItemDoc[], pagination: { next_cursor, has_more } }`
 * - pagination uses an opaque `cursor` query param (not `before`)
 *
 * Item field names overlap with v1 (`embedded_likes`, `tags`, `thumbnail`, etc.), so the
 * existing `transformFunnelcakeVideo` works once we map the envelope back to FunnelcakeResponse.
 *
 * Supports the v2-only `sort=watching` mode (24h CDN view count, no age decay).
 */
export async function fetchVideosV2(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  options: FunnelcakeFetchOptions = {}
): Promise<FunnelcakeResponse> {
  const {
    sort = 'watching',
    period,
    limit = 20,
    before,
    offset,
    classic,
    platform,
    exclude_platform,
    category,
    signal,
  } = options;

  const params: Record<string, string | number | boolean | undefined> = {
    sort,
    period,
    limit,
    classic,
    platform,
    exclude_platform,
    category,
  };

  if (offset !== undefined) {
    params.offset = offset;
  } else if (before !== undefined) {
    // v2 uses opaque `cursor` query param; the hook threads the prior page's
    // next_cursor through `before` to keep one shared option shape.
    params.cursor = before;
  }

  type V2Envelope = {
    data: FunnelcakeVideoRaw[];
    pagination?: { next_cursor?: string | null; has_more?: boolean };
  };

  const envelope = await funnelcakeRequest<V2Envelope>(
    apiUrl,
    API_CONFIG.funnelcake.endpoints.videosV2,
    params,
    signal
  );

  const videos = Array.isArray(envelope?.data) ? envelope.data : [];
  const pagination = envelope?.pagination ?? {};

  return {
    videos,
    has_more: pagination.has_more === true,
    next_cursor: pagination.next_cursor ?? undefined,
  };
}

/**
 * Search videos via Funnelcake API
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param options - Search options (query, tag, author, etc.)
 * @returns Promise with matching videos and pagination info
 */
export async function searchVideos(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  options: FunnelcakeSearchOptions = {}
): Promise<FunnelcakeResponse> {
  const { query, tag, author, sort = 'trending', limit = 20, before, offset, classic, platform, category, signal } = options;

  if ((query && looksLikeSecretKey(query)) || (tag && looksLikeSecretKey(tag))) {
    return { videos: [], has_more: false };
  }

  // Use /api/videos endpoint for hashtag searches (tag parameter)
  // Use /api/search endpoint for text searches (q parameter)
  const isHashtagSearch = !!tag && !query;
  const endpoint = isHashtagSearch
    ? API_CONFIG.funnelcake.endpoints.videos
    : API_CONFIG.funnelcake.endpoints.search;

  const params: Record<string, string | number | boolean | undefined> = {
    q: query,
    tag,
    author,
    sort,
    limit,
    classic,
    platform,
    category,
  };

  // Add pagination param - prefer offset for sorted results
  if (offset !== undefined) {
    params.offset = offset;
  } else if (before !== undefined) {
    // If before looks like a small number (offset), use it as offset for sorted feeds
    const beforeNum = parseInt(before, 10);
    if (sort !== 'recent' && !isNaN(beforeNum) && beforeNum < 1000000000) {
      params.offset = beforeNum;
    } else {
      params.before = before;
    }
  }

  // API returns array directly, wrap it in expected format
  const videos = await funnelcakeRequest<FunnelcakeVideoRaw[]>(
    apiUrl,
    endpoint,
    params,
    signal
  );

  const videoCount = videos.length;
  const currentOffset = offset ?? (params.offset as number | undefined) ?? 0;
  const nextOffset = currentOffset + videoCount;

  // For sorted feeds, return offset-based cursor; for chronological, return timestamp
  const next_cursor = videoCount >= limit
    ? (sort !== 'recent' ? String(nextOffset) : String(videos[videoCount - 1].created_at))
    : undefined;

  return {
    videos,
    has_more: videoCount >= limit,
    next_cursor,
  };
}

/**
 * Search user profiles via Funnelcake REST API
 * Returns ranked results with metadata, follower counts, etc.
 */
export interface FunnelcakeProfileResult {
  pubkey: string;
  name: string;
  display_name: string;
  nip05: string;
  about: string;
  picture: string;
  banner: string;
  follower_count: number;
  video_count: number;
}

export interface FunnelcakeProfileSearchOptions {
  query: string;
  limit?: number;
  offset?: number;
  sortBy?: 'followers' | 'relevance';
  hasVideos?: boolean;
  signal?: AbortSignal;
}

export async function searchProfiles(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  options: FunnelcakeProfileSearchOptions,
): Promise<FunnelcakeProfileResult[]> {
  const {
    query,
    limit = 20,
    offset,
    sortBy,
    hasVideos,
    signal,
  } = options;

  if (looksLikeSecretKey(query)) {
    return [];
  }

  return funnelcakeRequest<FunnelcakeProfileResult[]>(
    apiUrl,
    API_CONFIG.funnelcake.endpoints.searchProfiles,
    {
      q: query,
      limit,
      offset,
      sort_by: sortBy,
      has_videos: hasVideos,
    },
    signal,
  );
}

/**
 * Fetch videos by a specific user
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param pubkey - User's public key (hex)
 * @param options - Fetch options
 * @returns Promise with user's videos and pagination info
 */
export async function fetchUserVideos(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  pubkey: string,
  options: FunnelcakeFetchOptions = {}
): Promise<FunnelcakeResponse> {
  const { limit = 20, before, offset, sort, view, signal } = options;

  const endpoint = API_CONFIG.funnelcake.endpoints.userVideos.replace('{pubkey}', pubkey);

  // This endpoint only supports limit + offset pagination (not before/cursor)
  const currentOffset = offset
    ?? (before !== undefined ? parseInt(before, 10) : undefined)
    ?? 0;

  const params: Record<string, string | number | boolean | undefined> = {
    limit,
    offset: currentOffset || undefined, // omit if 0
    sort: sort || undefined,
    view: view || undefined,
  };

  // API returns array directly, wrap it in expected format
  const videos = await funnelcakeRequest<FunnelcakeVideoRaw[]>(
    apiUrl,
    endpoint,
    params,
    signal
  );

  const videoCount = videos.length;
  const nextOffset = currentOffset + videoCount;

  return {
    videos,
    has_more: videoCount >= limit,
    next_cursor: videoCount >= limit ? String(nextOffset) : undefined,
  };
}

/**
 * Fetch personalized feed for a user (videos from followed accounts)
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param options - User feed options including pubkey
 * @returns Promise with feed videos and pagination info
 */
export async function fetchUserFeed(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  options: FunnelcakeUserFeedOptions
): Promise<FunnelcakeResponse> {
  const { pubkey, sort = 'recent', limit = 20, before, offset, signal } = options;

  const endpoint = API_CONFIG.funnelcake.endpoints.userFeed.replace('{pubkey}', pubkey);

  const params: Record<string, string | number | boolean | undefined> = {
    sort,
    limit,
  };

  // Add pagination param - prefer offset for sorted results
  if (offset !== undefined) {
    params.offset = offset;
  } else if (before !== undefined) {
    const beforeNum = parseInt(before, 10);
    if (sort !== 'recent' && !isNaN(beforeNum) && beforeNum < 1000000000) {
      params.offset = beforeNum;
    } else {
      params.before = before;
    }
  }

  // API returns array directly, wrap it in expected format
  const videos = await funnelcakeRequest<FunnelcakeVideoRaw[]>(
    apiUrl,
    endpoint,
    params,
    signal
  );

  const videoCount = videos.length;
  const currentOffset = offset ?? (params.offset as number | undefined) ?? 0;
  const nextOffset = currentOffset + videoCount;

  const next_cursor = videoCount >= limit
    ? (sort !== 'recent' ? String(nextOffset) : String(videos[videoCount - 1].created_at))
    : undefined;

  return {
    videos,
    has_more: videoCount >= limit,
    next_cursor,
  };
}

/**
 * Response from recommendations endpoint
 */
interface FunnelcakeRecommendationsResponse {
  videos: FunnelcakeVideoRaw[];
  source: 'personalized' | 'popular' | 'recent';
  limit: number;
  offset: number;
  has_more: boolean;
  next_offset: number | null;
  next_cursor: string | null;
  fallback_applied: boolean;
}

/**
 * Options for fetching recommendations
 */
export interface FunnelcakeRecommendationsOptions {
  pubkey: string;
  limit?: number;
  cursor?: string;           // Preferred: opaque cursor from previous response
  offset?: number;           // Compatibility fallback only
  category?: string;
  fallback?: 'popular' | 'recent';
  content_safety?: string;
  nsfw?: boolean;
  signal?: AbortSignal;
}

/**
 * Fetch personalized video recommendations for a user
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param options - Recommendations options including pubkey
 * @returns Promise with recommended videos and pagination info
 */
export async function fetchRecommendations(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  options: FunnelcakeRecommendationsOptions
): Promise<FunnelcakeResponse & { source?: string; fallback_applied?: boolean }> {
  const { pubkey, limit = 20, cursor, offset, category, fallback, content_safety, nsfw, signal } = options;

  const endpoint = API_CONFIG.funnelcake.endpoints.userRecommendations.replace('{pubkey}', pubkey);

  // Send both cursor and offset. Newer servers honor cursor, while older
  // ones ignore it and continue to paginate via numeric offsets.
  const params: Record<string, string | number | boolean | undefined> = {
    limit,
    cursor,
    offset,
    category,
    fallback,
    content_safety,
    nsfw,
  };

  debugLog(`[FunnelcakeClient] Fetching recommendations for ${pubkey}`, { limit, cursor, offset, category, fallback });

  const response = await funnelcakeRequest<FunnelcakeRecommendationsResponse>(
    apiUrl,
    endpoint,
    params,
    signal,
    API_CONFIG.funnelcake.recommendationsTimeout
  );

  const videoCount = response.videos?.length || 0;
  const serverSupportsCursorMetadata = 'has_more' in response;
  const hasMore = serverSupportsCursorMetadata
    ? (response.has_more ?? false)
    : videoCount > 0;
  const nextCursor = serverSupportsCursorMetadata
    ? (response.next_cursor ?? (response.next_offset !== null ? String(response.next_offset) : undefined))
    : (videoCount > 0 ? String((offset || 0) + limit) : undefined);

  debugLog(
    `[FunnelcakeClient] Got ${videoCount} recommendations (source: ${response.source}, has_more: ${hasMore}, fallback_applied: ${response.fallback_applied}, cursor_mode: ${serverSupportsCursorMetadata ? 'server' : 'offset-fallback'})`
  );

  return {
    videos: response.videos || [],
    has_more: hasMore,
    next_cursor: nextCursor,
    source: response.source,
    fallback_applied: response.fallback_applied,
  };
}

/**
 * Fetch how many votes each answer of a NIP-88 poll has, counted by
 * Funnelcake one vote per pubkey without deleted votes and moderated accounts.
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param pollId - The poll's `kind:1068` event ID (hex)
 * @param signal - Optional abort signal
 * @returns Promise with the votes by answer id
 */
export async function fetchPollResults(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  pollId: string,
  signal?: AbortSignal
): Promise<Record<string, number>> {
  const endpoint = API_CONFIG.funnelcake.endpoints.pollResults.replace('{pollId}', encodeURIComponent(pollId));
  const response = await funnelcakeRequest<{ options?: unknown }>(apiUrl, endpoint, {}, signal);
  if (!Array.isArray(response.options)) {
    throw new FunnelcakeApiError('Funnelcake API error: poll results without options', null);
  }
  const votes: Record<string, number> = {};
  for (const option of response.options) {
    if (!option || typeof option !== 'object') continue;
    const { id, votes: count } = option as { id?: unknown; votes?: unknown };
    if (typeof id === 'string' && typeof count === 'number' && Number.isFinite(count)) {
      votes[id] = count;
    }
  }
  return votes;
}

/**
 * Fetch statistics for a specific video
 *
 * Leaves the shared circuit breaker as it is, so check `canAttemptFunnelcake`
 * first and not `isFunnelcakeAvailable`: it would never answer a claimed probe.
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param eventId - Video event ID (hex)
 * @param signal - Optional abort signal
 * @returns Promise with video statistics
 */
export async function fetchVideoStats(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  eventId: string,
  signal?: AbortSignal
): Promise<FunnelcakeVideoStats> {
  const endpoint = API_CONFIG.funnelcake.endpoints.videoStats.replace('{eventId}', eventId);

  return funnelcakeRequest<FunnelcakeVideoStats>(apiUrl, endpoint, {}, signal, undefined, { healthReadOnly: true });
}

/**
 * Fetch popular hashtags (by total video count)
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param limit - Maximum number of hashtags to return (1-100, default 50)
 * @param signal - Optional abort signal
 * @returns Promise with popular hashtags
 */
export async function fetchPopularHashtags(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  limit: number = 50,
  signal?: AbortSignal
): Promise<FunnelcakeHashtag[]> {
  // API returns array directly
  return funnelcakeRequest<FunnelcakeHashtag[]>(
    apiUrl,
    API_CONFIG.funnelcake.endpoints.hashtags,
    { limit },
    signal
  );
}

/**
 * Fetch trending hashtags (time-weighted)
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param limit - Maximum number of hashtags to return
 * @param signal - Optional abort signal
 * @param query - Optional hashtag name substring to search server-side
 * @returns Promise with trending hashtags
 */
export async function fetchTrendingHashtags(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  limit: number = 20,
  signal?: AbortSignal,
  query?: string
): Promise<FunnelcakeHashtag[]> {
  if (query && looksLikeSecretKey(query)) {
    return [];
  }

  // API returns array directly
  return funnelcakeRequest<FunnelcakeHashtag[]>(
    apiUrl,
    API_CONFIG.funnelcake.endpoints.trendingHashtags,
    { limit, q: query },
    signal
  );
}

/**
 * Fetch classic Vine creators (popular Viners)
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param limit - Maximum number of viners to return
 * @param signal - Optional abort signal
 * @returns Promise with classic viners
 */
export async function fetchClassicViners(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  limit: number = 20,
  signal?: AbortSignal
): Promise<FunnelcakeViner[]> {
  // Backed by the pre-aggregated /api/users/top archive ranking endpoint.
  return funnelcakeRequest<FunnelcakeViner[]>(
    apiUrl,
    API_CONFIG.funnelcake.endpoints.topCreators,
    { limit, platform: 'vine' },
    signal
  );
}

/**
 * Fetch a user's pinned video coordinates and resolved videos via
 * `GET /api/users/{pubkey}/pinned-videos`.
 */
export async function fetchUserPinnedVideos(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  pubkey: string,
  signal?: AbortSignal
): Promise<FunnelcakePinnedVideosResponse> {
  const endpoint = API_CONFIG.funnelcake.endpoints.userPinnedVideos.replace('{pubkey}', () => pubkey);
  const raw = await funnelcakeRequest<Partial<FunnelcakePinnedVideosResponse>>(
    apiUrl,
    endpoint,
    {},
    signal
  );
  return {
    coordinates: Array.isArray(raw?.coordinates)
      ? raw.coordinates.filter((coord): coord is string => typeof coord === 'string')
      : [],
    videos: Array.isArray(raw?.videos) ? raw.videos : [],
  };
}

/**
 * Fetch categories from Funnelcake API
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param signal - Optional abort signal
 * @returns Promise with categories array
 */
export async function fetchCategories(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  signal?: AbortSignal
): Promise<FunnelcakeCategory[]> {
  return funnelcakeRequest<FunnelcakeCategory[]>(
    apiUrl,
    API_CONFIG.funnelcake.endpoints.categories,
    {},
    signal
  );
}

/**
 * Response from /api/videos/{id} endpoint
 */
interface VideoByIdResponse {
  event: {
    id: string;
    pubkey: string;
    created_at: number;
    kind: number;
    tags: string[][];
    content: string;
    sig: string;
  };
  stats: {
    reactions: number;
    comments: number;
    reposts: number;
    engagement_score: number;
    trending_score: number;
    embedded_loops?: number;
    author_name?: string;
    author_avatar?: string;
    sha256?: string;
    age_restricted?: boolean;
    moderation_status?: string;
    proof?: FunnelcakeProofSummary;
  };
  age_restricted?: boolean;
  moderation_status?: string;
  proof?: FunnelcakeProofSummary;
}

/**
 * Fetch a single video by event ID or d_tag
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param identifier - Video event ID (hex) or d_tag
 * @param pubkey - Optional author pubkey for faster lookup
 * @param signal - Optional abort signal
 * @returns Promise with the video or null if not found
 */
export async function fetchVideoById(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  identifier: string,
  pubkey?: string,
  signal?: AbortSignal,
  options?: {
    throwOnError?: boolean;
    verifyArchiveMedia?: boolean;
    /** Distinguish permanent removal (HTTP 410) from a lookup miss. */
    throwOnGone?: boolean;
    /** The profile window cannot establish that the direct resource changed. */
    onProfileFallback?: () => void;
    /**
     * Leave the shared circuit breaker as it is: neither this lookup's answer
     * nor its failure is recorded. For optional surfaces that must not move
     * the core feeds between REST and the relay.
     */
    healthReadOnly?: boolean;
  },
): Promise<(FunnelcakeVideoRaw & { fallbackVideoUrls?: string[] }) | null> {
  debugLog(`[FunnelcakeClient] fetchVideoById: ${identifier}, pubkey: ${pubkey || 'none'}`);

  try {
    let directError: unknown = null;
    // First try the direct /api/videos/{id} endpoint
    try {
      const response = identifier === '.' || identifier === '..'
        ? null
        : await funnelcakeRequest<VideoByIdResponse>(
          apiUrl,
          API_CONFIG.funnelcake.endpoints.videoById.replace('{id}', encodeURIComponent(identifier)),
          {},
          signal,
          15000,
          { healthReadOnly: options?.healthReadOnly },
        );

      if (
        response
        && response.event
        && typeof response.event === 'object'
        && typeof response.event.id === 'string'
        && typeof response.event.pubkey === 'string'
        && typeof response.event.kind === 'number'
        && typeof response.event.created_at === 'number'
        && (response.event.content === undefined || typeof response.event.content === 'string')
        && Array.isArray(response.event.tags)
        && response.event.tags.every((tag) => Array.isArray(tag) && tag.every((item) => typeof item === 'string'))
        && response.stats
        && typeof response.stats === 'object'
      ) {
        debugLog(`[FunnelcakeClient] Found video via direct lookup`);
        // Transform the response to FunnelcakeVideoRaw format
        const event = response.event;
        const stats = response.stats;

        // Extract data from tags
        const getTag = (name: string) => event.tags.find(t => t[0] === name)?.[1];
        const platform = getTag('platform');
        const isClassicVine = (platform?.toLowerCase() === 'vine')
          || event.tags.some(t => t[0] === 'l' && t[1] === 'vine-archive');
        const metadata = extractVideoMetadata(event);

        // A replacement can carry stricter flags, but its blob cannot establish
        // that the pinned event was removed. Let the hook reconcile the IDs.
        const verifyMedia = options?.verifyArchiveMedia && event.id === identifier;
        // Bind the hash to the selected URL. A different rendition can
        // declare a different hash even on the same event.
        const selectedHash = resolveMediaHash(response, metadata?.url);
        const mediaHash = selectedHash ?? undefined;
        const mediaDecision = verifyMedia
          ? await checkArchiveMedia(mediaHash, url => fetch(url, {
            signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(5000)]),
          }))
          : undefined;
        if (mediaDecision === 'blocked') return null;
        const moderationStatus = response.moderation_status ?? stats.moderation_status;
        const ageRestricted =
          mediaDecision === 'age'
          || response.age_restricted === true
          || response.moderation_status === 'age_restricted'
          || stats.age_restricted === true
          || stats.moderation_status === 'age_restricted';

        return {
          id: event.id,
          pubkey: event.pubkey,
          created_at: event.created_at,
          kind: event.kind,
          d_tag: getTag('d') || '',
          title: getTag('title'),
          content: event.content,
          thumbnail: metadata ? metadata.thumbnailUrl || getTag('image') || getTag('thumb') : undefined,
          video_url: metadata?.url ?? '',
          ...(mediaHash && { sha256: mediaHash }),
          ...(selectedHash === null && { mediaHashConflict: true }),
          ...(!verifyMedia && metadata?.fallbackUrls && { fallbackVideoUrls: metadata.fallbackUrls }),
          hls_url: !verifyMedia || metadata?.hlsUrl === metadata?.url || divineMediaHash(metadata?.hlsUrl) === mediaHash
            ? metadata?.hlsUrl : undefined,
          author_name: stats.author_name,
          author_avatar: stats.author_avatar,
          reactions: stats.reactions,
          comments: stats.comments,
          reposts: stats.reposts,
          engagement_score: stats.engagement_score,
          trending_score: stats.trending_score,
          loops: stats.embedded_loops || parseInt(getTag('loops') || '0') || null,
          platform,
          classic: isClassicVine,
          tags: event.tags,
          proof: response.proof ?? stats.proof,
          ...(ageRestricted ? { age_restricted: true } : {}),
          ...(moderationStatus ? { moderation_status: moderationStatus } : {}),
        };
      }
      if (options?.throwOnError && identifier !== '.' && identifier !== '..') {
        throw new ArchiveLookupRejectedError('Invalid video lookup response');
      }
    } catch (err) {
      if (isAbortRequestError(err)) {
        throw err;
      }
      if (err instanceof FunnelcakeApiError && err.statusCode === 410) {
        debugLog(`[FunnelcakeClient] Video permanently removed (410): ${identifier}`);
        // Only this endpoint names the video. A profile-list 410 is not a removal.
        if (options?.throwOnGone) throw Object.assign(err, { videoGone: true });
        return null;
      }
      if (options?.throwOnError && err instanceof FunnelcakeApiError && err.isInvalidJson) {
        const rejected = new ArchiveLookupRejectedError('Invalid video lookup response');
        if (!pubkey) {
          throw rejected;
        }
        directError = rejected;
        debugLog(`[FunnelcakeClient] Direct lookup returned invalid JSON, trying fallbacks`);
      } else {
        const isDefinitiveMiss = err instanceof FunnelcakeApiError && err.statusCode === 404;
        if (options?.throwOnError && !isDefinitiveMiss) {
          if (!pubkey) {
            throw err;
          }
          directError = err;
        }

        debugLog(`[FunnelcakeClient] Direct lookup failed, trying fallbacks`);
      }
    }

    // If we have pubkey, try fetching user's videos
    if (pubkey) {
      const response = await fetchUserVideos(apiUrl, pubkey, {
        limit: 50,
        signal,
      });

      const video = response.videos.find(v => v.id === identifier)
        ?? response.videos.find(v => v.d_tag === identifier);

      if (video) {
        options?.onProfileFallback?.();
        debugLog(`[FunnelcakeClient] Found video via user videos`);
        return video;
      }
      if (directError) {
        throw directError;
      }
    }

    debugLog(`[FunnelcakeClient] Video not found: ${identifier}`);
    return null;
  } catch (err) {
    if (isAbortRequestError(err) || options?.throwOnError
      || (options?.throwOnGone && err instanceof FunnelcakeApiError && err.statusCode === 410)) {
      throw err;
    }

    debugError(`[FunnelcakeClient] fetchVideoById error:`, err);
    return null;
  }
}

/**
 * Convert raw Funnelcake video to a format with hex IDs
 * Utility for use in transformation layer
 */
export function normalizeVideoIds(video: FunnelcakeVideoRaw): FunnelcakeVideoRaw & { id: string; pubkey: string } {
  return {
    ...video,
    id: Array.isArray(video.id) ? parseByteArrayId(video.id as unknown as number[]) : video.id as unknown as string,
    pubkey: Array.isArray(video.pubkey) ? parseByteArrayId(video.pubkey as unknown as number[]) : video.pubkey as unknown as string,
  } as FunnelcakeVideoRaw & { id: string; pubkey: string };
}

/**
 * User loop stats from leaderboard
 */
export interface UserLoopStats {
  views: number;
  unique_viewers: number;
  loops: number;
  videos_with_views: number;
}

/**
 * Leaderboard creator entry
 */
interface LeaderboardCreatorEntry {
  pubkey: string;
  name: string;
  display_name: string;
  picture: string;
  views: number;
  unique_viewers: number;
  loops: number;
  videos_with_views: number;
}

/**
 * Leaderboard response
 */
interface LeaderboardResponse {
  period: string;
  entries: LeaderboardCreatorEntry[];
}

/**
 * Fetch user loop/view stats from the creator leaderboard
 * This is a workaround until the user profile endpoint includes this data
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param pubkey - User's public key (hex)
 * @param signal - Optional abort signal
 * @returns Promise with loop stats or null if user not in leaderboard
 */
export async function fetchUserLoopStats(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  pubkey: string,
  signal?: AbortSignal
): Promise<UserLoopStats | null> {
  debugLog(`[FunnelcakeClient] fetchUserLoopStats: ${pubkey}`);

  try {
    // Fetch the all-time leaderboard with a high limit to find the user
    const response = await funnelcakeRequest<LeaderboardResponse>(
      apiUrl,
      API_CONFIG.funnelcake.endpoints.leaderboardCreators,
      { period: 'alltime', limit: 500 },
      signal
    );

    // Find the user in the leaderboard
    const entry = response.entries?.find(e => e.pubkey === pubkey);

    if (!entry) {
      debugLog(`[FunnelcakeClient] User not found in leaderboard: ${pubkey}`);
      return null;
    }

    debugLog(`[FunnelcakeClient] Found user loop stats:`, entry);

    return {
      views: entry.views || 0,
      unique_viewers: entry.unique_viewers || 0,
      loops: entry.loops || 0,
      videos_with_views: entry.videos_with_views || 0,
    };
  } catch (err) {
    if (isAbortRequestError(err)) {
      throw err;
    }

    debugLog(`[FunnelcakeClient] fetchUserLoopStats failed:`, err);
    return null;
  }
}

/**
 * Raw API response from /api/users/{pubkey} endpoint
 */
interface FunnelcakeUserResponse {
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
    first_activity?: string;
  };
  engagement: {
    total_reactions: number;
    total_loops?: number;
    total_views?: number;
    archived_loops?: number;
  };
}

/**
 * Flattened profile data for easy consumption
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
  // Stats
  video_count?: number;
  first_activity?: string;
  follower_count?: number;
  following_count?: number;
  total_loops?: number;
  total_views?: number;
  archived_loops?: number;
  total_reactions?: number;
}

/**
 * Fetch user profile data from Funnelcake /api/users/{pubkey} endpoint
 * This is the dedicated profile endpoint that returns user metadata and stats
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param pubkey - User's public key (hex)
 * @param signal - Optional abort signal
 * @returns Promise with profile data or null if not found
 */
export async function fetchUserProfile(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  pubkey: string,
  signal?: AbortSignal
): Promise<FunnelcakeProfile | null> {
  debugLog(`[FunnelcakeClient] fetchUserProfile: ${pubkey}`);

  if (signal?.aborted) {
    // No request will follow to give back a probe the caller claimed
    releaseFunnelcakeProbe(apiUrl, 'users');
    throw signal.reason;
  }

  const endpoint = API_CONFIG.funnelcake.endpoints.userProfile.replace('{pubkey}', pubkey);

  try {
    const response = await shareRequest(
      buildUrl(apiUrl, endpoint, {}),
      sharedSignal => funnelcakeRequest<FunnelcakeUserResponse>(apiUrl, endpoint, {}, sharedSignal),
      signal,
    );

    // Flatten the nested response into FunnelcakeProfile
    const profile: FunnelcakeProfile = {
      pubkey: response.pubkey,
      has_nutzap_info: typeof response.has_nutzap_info === 'boolean' ? response.has_nutzap_info : undefined,
      // Profile fields (may be null)
      name: response.profile?.name,
      display_name: response.profile?.display_name,
      picture: response.profile?.picture,
      banner: response.profile?.banner,
      about: response.profile?.about,
      nip05: response.profile?.nip05,
      lud16: response.profile?.lud16,
      lud06: response.profile?.lud06 || undefined,
      website: response.profile?.website,
      // Stats
      video_count: response.stats?.video_count,
      first_activity: response.stats?.first_activity,
      follower_count: response.social?.follower_count,
      following_count: response.social?.following_count,
      total_reactions: response.engagement?.total_reactions,
      total_loops: response.engagement?.total_loops,
      total_views: response.engagement?.total_views,
      archived_loops: response.engagement?.archived_loops,
    };

    debugLog(`[FunnelcakeClient] Got profile:`, profile);
    return profile;
  } catch (err) {
    if (err instanceof FunnelcakeApiError && err.statusCode === 404) {
      debugLog(`[FunnelcakeClient] Profile not found (404): ${pubkey}`);
      return null;
    }

    debugLog(`[FunnelcakeClient] Profile fetch failed:`, err);
    throw err;
  }
}

/**
 * Response from POST /api/users/bulk endpoint
 */
export interface FunnelcakeBulkUsersResponse {
  users: Array<{
    pubkey: string;
    has_nutzap_info?: boolean;
    profile?: {
      name?: string;
      display_name?: string;
      picture?: string;
      banner?: string;
      about?: string;
      nip05?: string;
      lud16?: string;
      lud06?: string;
      website?: string;
    };
    social?: {
      follower_count: number;
      following_count: number;
    };
    stats?: {
      video_count: number;
    };
  }>;
  missing: string[];
}

/**
 * Response from POST /api/videos/stats/bulk endpoint
 */
export interface FunnelcakeBulkStatsResponse {
  stats: Array<{
    id: string;
    reactions: number;
    comments: number;
    reposts: number;
    views?: number;
    loops?: number;
    engagement_score?: number;
    trending_score?: number;
  }>;
  missing: string[];
}

/**
 * The server rejects a larger batch with `400 Maximum 100 pubkeys allowed`, so an
 * oversized call returns no profiles at all.
 */
const BULK_USERS_MAX_PUBKEYS = 100;
const BULK_USERS_MAX_CONCURRENCY = 3;

function bulkFailure(err: unknown, timedOut: boolean, decoded: boolean): FunnelcakeFailureCategory {
  if (timedOut) return 'timeout';
  if (decoded) return 'invalid-response';
  return err instanceof SyntaxError ? 'invalid-json' : 'network';
}

/**
 * Fetch multiple user profiles in bulk via POST /api/users/bulk
 * Much more efficient than individual requests for feeds and lists
 *
 * Requests over the server's per-call cap are split into chunks and merged, so
 * callers can pass a whole follow list without knowing the limit.
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param pubkeys - Array of user public keys (hex)
 * @param signal - Optional abort signal
 * @returns Promise with users array and missing pubkeys
 */
export async function fetchBulkUsers(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  pubkeys: string[],
  signal?: AbortSignal
): Promise<FunnelcakeBulkUsersResponse> {
  // Return early for empty input
  if (pubkeys.length === 0) {
    return { users: [], missing: [] };
  }

  if (pubkeys.length > BULK_USERS_MAX_PUBKEYS) {
    const chunks: string[][] = [];
    for (let index = 0; index < pubkeys.length; index += BULK_USERS_MAX_PUBKEYS) {
      chunks.push(pubkeys.slice(index, index + BULK_USERS_MAX_PUBKEYS));
    }

    debugLog(`[FunnelcakeClient] fetchBulkUsers: ${pubkeys.length} pubkeys in ${chunks.length} chunks`);

    const responses: FunnelcakeBulkUsersResponse[] = new Array(chunks.length);
    let nextChunk = 0;
    const workers = Array.from(
      { length: Math.min(BULK_USERS_MAX_CONCURRENCY, chunks.length) },
      async () => {
        while (nextChunk < chunks.length) {
          const chunkIndex = nextChunk;
          nextChunk += 1;
          responses[chunkIndex] = await fetchBulkUsers(apiUrl, chunks[chunkIndex], signal);
        }
      },
    );
    await Promise.all(workers);

    return {
      users: responses.flatMap((response) => response.users),
      missing: responses.flatMap((response) => response.missing),
    };
  }

  debugLog(`[FunnelcakeClient] fetchBulkUsers: ${pubkeys.length} pubkeys`);

  const start = performance.now();
  const endpoint = API_CONFIG.funnelcake.endpoints.bulkUsers;
  const timeout = API_CONFIG.funnelcake.timeout;
  const timeoutSignal = AbortSignal.timeout(timeout);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  let decoded = false;
  try {
    const response = await fetch(`${apiUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pubkeys }),
      signal: combinedSignal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      recordErrorResponse(apiUrl, response.status, `HTTP ${response.status}`, endpoint, start, false, 'users', 'POST');
      throw new FunnelcakeApiError(
        `Funnelcake bulk users error: ${response.status} ${response.statusText}`,
        response.status,
        errorText
      );
    }

    const data = await response.json();
    decoded = true;

    const users = data.users || [];
    const missing = data.missing || [];
    debugLog(`[FunnelcakeClient] Got ${users.length} users, ${missing.length} missing`);
    recordFunnelcakeSuccess(apiUrl, 'users');
    return { users, missing };
  } catch (err) {
    const { cancelled, timedOut } = classifyInterruption(
      err, { caller: signal, timeout: timeoutSignal, combined: combinedSignal },
    );
    if (cancelled) {
      releaseFunnelcakeProbe(apiUrl, 'users');
      throw err;
    }

    if (err instanceof FunnelcakeApiError) {
      throw err;
    }

    const message = err instanceof Error ? err.message : 'Unknown error';
    const failure = bulkFailure(err, timedOut, decoded);
    recordFunnelcakeFailure(apiUrl, message, 'users', failureDetails(endpoint, start, failure, 'POST'));
    debugError(`[FunnelcakeClient] fetchBulkUsers failed: ${message}`);
    throw new FunnelcakeApiError(message, null, undefined, timedOut);
  }
}

/**
 * Fetch statistics for multiple videos in bulk via POST /api/videos/stats/bulk
 * Much more efficient than individual fetchVideoStats calls
 *
 * @param apiUrl - Base URL of the Funnelcake API
 * @param eventIds - Array of video event IDs (hex)
 * @param signal - Optional abort signal
 * @returns Promise with stats array and missing event IDs
 */
export async function fetchBulkVideoStats(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  eventIds: string[],
  signal?: AbortSignal
): Promise<FunnelcakeBulkStatsResponse> {
  // Return early for empty input
  if (eventIds.length === 0) {
    return { stats: [], missing: [] };
  }

  debugLog(`[FunnelcakeClient] fetchBulkVideoStats: ${eventIds.length} event IDs`);

  const start = performance.now();
  const endpoint = API_CONFIG.funnelcake.endpoints.bulkVideoStats;
  const timeout = API_CONFIG.funnelcake.timeout;
  const timeoutSignal = AbortSignal.timeout(timeout);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  let decoded = false;
  try {
    const response = await fetch(`${apiUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_ids: eventIds }),
      signal: combinedSignal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      recordErrorResponse(apiUrl, response.status, `HTTP ${response.status}`, endpoint, start, false, 'videos', 'POST');
      throw new FunnelcakeApiError(
        `Funnelcake bulk stats error: ${response.status} ${response.statusText}`,
        response.status,
        errorText
      );
    }

    const data = await response.json();
    decoded = true;

    // Funnelcake returns stats as an object keyed by event ID, e.g.
    // { "stats": { "eventId1": { views: 3, ... }, ... } }
    // Normalize to the array format the frontend expects.
    const rawStats = data.stats;
    const statsArray = Array.isArray(rawStats)
      ? rawStats
      : Object.entries(rawStats || {}).map(([id, s]) => ({
          id,
          ...(s as Record<string, unknown>),
        }));

    debugLog(`[FunnelcakeClient] Got ${statsArray.length} stats, ${data.missing?.length || 0} missing`);

    recordFunnelcakeSuccess(apiUrl, 'videos');
    return {
      stats: statsArray,
      missing: data.missing || [],
    };
  } catch (err) {
    const { cancelled, timedOut } = classifyInterruption(
      err, { caller: signal, timeout: timeoutSignal, combined: combinedSignal },
    );
    if (cancelled) {
      releaseFunnelcakeProbe(apiUrl, 'videos');
      throw err;
    }

    if (err instanceof FunnelcakeApiError) {
      throw err;
    }

    const message = err instanceof Error ? err.message : 'Unknown error';
    const failure = bulkFailure(err, timedOut, decoded);
    recordFunnelcakeFailure(apiUrl, message, 'videos', failureDetails(endpoint, start, failure, 'POST'));
    debugError(`[FunnelcakeClient] fetchBulkVideoStats failed: ${message}`);
    throw new FunnelcakeApiError(message, null, undefined, timedOut);
  }
}

// ---------------------------------------------------------------------------
// NIP-98 authenticated Funnelcake requests (bypass circuit breaker so that
// per-user 401s don't open the circuit for unauthenticated traffic).
// ---------------------------------------------------------------------------

/**
 * Make a NIP-98-authenticated request to a Funnelcake endpoint.
 * Intentionally bypasses the circuit breaker.
 */
async function authenticatedFunnelcakeRequest<T>(
  apiUrl: string,
  endpoint: string,
  signer: NostrSigner,
  options: {
    method?: string;
    params?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const { method = 'GET', params = {}, body, signal } = options;
  const url = buildUrl(apiUrl, endpoint, params);
  const timeout = API_CONFIG.funnelcake.timeout;
  const serializedBody = body === undefined ? undefined : JSON.stringify(body);

  const authHeader = method === 'GET' && signal
    ? await createNip98AuthHeader(signer, url, method, serializedBody, undefined, { signal })
    : await createNip98AuthHeader(signer, url, method, serializedBody);
  if (!authHeader) {
    throw new FunnelcakeApiError('Failed to create NIP-98 auth header', null);
  }

  const timeoutSignal = AbortSignal.timeout(timeout);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  const fetchOptions: RequestInit = {
    method,
    signal: combinedSignal,
    headers: {
      'Accept': 'application/json',
      'Authorization': authHeader,
      ...(serializedBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(serializedBody !== undefined ? { body: serializedBody } : {}),
  };

  debugLog(`[FunnelcakeClient] Auth request: ${method} ${url}`);

  const response = await fetch(url, fetchOptions);

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new FunnelcakeApiError(
      `Funnelcake API error: ${response.status} ${response.statusText}`,
      response.status,
      errorText,
    );
  }

  return response.json() as Promise<T>;
}

/**
 * Fetch paginated notifications for a user (NIP-98 authenticated).
 * Bypasses circuit breaker.
 */
export async function fetchNotifications(
  apiUrl: string,
  pubkey: string,
  signer: NostrSigner,
  options?: {
    limit?: number;
    before?: string;
    types?: string[];
    unreadOnly?: boolean;
    signal?: AbortSignal;
  },
): Promise<NotificationsResponse> {
  const endpoint = API_CONFIG.funnelcake.endpoints.userNotifications.replace('{pubkey}', pubkey);

  const params: Record<string, string | number | boolean | undefined> = {
    limit: options?.limit ?? 50,
    before: options?.before,
    types: options?.types?.length ? options.types.join(',') : undefined,
    unread_only: options?.unreadOnly ? true : undefined,
  };

  const raw = await authenticatedFunnelcakeRequest<RawNotificationsApiResponse>(
    apiUrl,
    endpoint,
    signer,
    { params, signal: options?.signal },
  );

  return transformNotificationsResponse(raw);
}

/**
 * Fetch unread notification count (lightweight, uses limit=1).
 * Bypasses circuit breaker.
 */
export async function fetchUnreadCount(
  apiUrl: string,
  pubkey: string,
  signer: NostrSigner,
  signal?: AbortSignal,
): Promise<number> {
  const endpoint = API_CONFIG.funnelcake.endpoints.userNotifications.replace('{pubkey}', pubkey);

  const raw = await authenticatedFunnelcakeRequest<RawNotificationsApiResponse>(
    apiUrl,
    endpoint,
    signer,
    { params: { limit: 1 }, signal },
  );

  return raw.unread_count ?? 0;
}

/**
 * Mark notifications as read (NIP-98 authenticated).
 * Bypasses circuit breaker.
 *
 * @param notificationIds - Specific IDs to mark, or omit/empty to mark all
 */
export async function markNotificationsRead(
  apiUrl: string,
  pubkey: string,
  signer: NostrSigner,
  notificationIds?: string[],
): Promise<{ success: boolean; markedCount: number }> {
  const endpoint = API_CONFIG.funnelcake.endpoints.userNotificationsRead.replace('{pubkey}', pubkey);

  const body = notificationIds && notificationIds.length > 0
    ? { notification_ids: notificationIds }
    : {};

  const result = await authenticatedFunnelcakeRequest<{ success?: boolean; marked_count?: number }>(
    apiUrl,
    endpoint,
    signer,
    { method: 'POST', body },
  );

  return {
    success: result.success !== false,
    markedCount: result.marked_count ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Creator analytics
// ---------------------------------------------------------------------------

/**
 * Fetch the server-aggregated creator analytics for a single pubkey.
 *
 * Calls `GET /api/users/{pubkey}/analytics?window=…`. Requires NIP-98 auth
 * signed by the same pubkey - the backend refuses cross-account requests.
 *
 * Replaces the previous client-side approach of paginating every video and
 * POSTing all IDs to `/api/videos/stats/bulk` - that capped out at 200
 * videos (frontend page limit) and 400'd at >100 IDs (backend cap).
 */
export async function fetchCreatorAnalytics(
  apiUrl: string,
  pubkey: string,
  signer: NostrSigner,
  options: {
    window?: import('@/types/creatorAnalytics').CreatorAnalyticsWindow;
    topPostsSort?: 'views' | 'engagement';
    signal?: AbortSignal;
  } = {},
): Promise<import('@/types/funnelcake').FunnelcakeCreatorAnalyticsResponse> {
  const endpoint = API_CONFIG.funnelcake.endpoints.userAnalytics.replace('{pubkey}', pubkey);
  const params: Record<string, string | number | boolean | undefined> = {
    window: options.window,
    top_posts_sort: options.topPostsSort,
  };

  return authenticatedFunnelcakeRequest<import('@/types/funnelcake').FunnelcakeCreatorAnalyticsResponse>(
    apiUrl,
    endpoint,
    signer,
    { params, signal: options.signal },
  );
}

/**
 * Response shape for `POST /api/videos/bulk`.
 */
export interface FunnelcakeBulkVideosResponse {
  videos: FunnelcakeVideoRaw[];
  missing: string[];
  source_event_id?: string | null;
}

/**
 * Fetch full metadata for up to 100 videos by event ID in a single request.
 *
 * Used to hydrate the top-N posts returned by `fetchCreatorAnalytics`
 * (which gives IDs only). The backend caps the request at 100 IDs and
 * returns 400 past that - callers should batch if they need more.
 */
export async function fetchBulkVideos(
  apiUrl: string,
  eventIds: string[],
  signal?: AbortSignal,
): Promise<FunnelcakeBulkVideosResponse> {
  if (eventIds.length === 0) {
    return { videos: [], missing: [] };
  }

  const start = performance.now();
  const endpoint = API_CONFIG.funnelcake.endpoints.bulkVideos;
  const timeout = API_CONFIG.funnelcake.timeout;
  const timeoutSignal = AbortSignal.timeout(timeout);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  try {
    const response = await fetch(`${apiUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_ids: eventIds }),
      signal: combinedSignal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      recordErrorResponse(apiUrl, response.status, `HTTP ${response.status}`, endpoint, start, false, 'videos', 'POST');
      throw new FunnelcakeApiError(
        `Funnelcake bulk videos error: ${response.status} ${response.statusText}`,
        response.status,
        errorText,
      );
    }

    const data = await response.json();
    recordFunnelcakeSuccess(apiUrl, 'videos');

    return {
      videos: Array.isArray(data?.videos) ? data.videos : [],
      missing: Array.isArray(data?.missing) ? data.missing : [],
      source_event_id: data?.source_event_id ?? null,
    };
  } catch (err) {
    if (err instanceof FunnelcakeApiError) throw err;
    const { cancelled, timedOut } = classifyInterruption(
      err, { caller: signal, timeout: timeoutSignal, combined: combinedSignal },
    );
    if (cancelled) {
      releaseFunnelcakeProbe(apiUrl, 'videos');
      throw err;
    }

    const message = err instanceof Error ? err.message : 'Unknown error';
    // Any JSON body is usable here (a missing list reads as empty), so nothing fails after decoding.
    const failure = bulkFailure(err, timedOut, false);
    recordFunnelcakeFailure(apiUrl, message, 'videos', failureDetails(endpoint, start, failure, 'POST'));
    debugError(`[FunnelcakeClient] fetchBulkVideos failed: ${message}`);
    throw new FunnelcakeApiError(message, null, undefined, timedOut);
  }
}

// Collabs landed before a shared list-envelope helper; keep this local unwrap
// narrow to the response shape this endpoint returns.
function asVideoArray(raw: unknown): FunnelcakeVideoRaw[] {
  if (Array.isArray(raw)) return raw as FunnelcakeVideoRaw[];
  if (raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)) {
    return (raw as { data: FunnelcakeVideoRaw[] }).data;
  }
  return [];
}

export async function fetchUserCollabs(
  pubkey: string,
  options: {
    sort?: 'recent' | 'popular' | 'likes' | 'comments' | 'published';
    limit?: number;
    offset?: number;
    view?: 'compact';
    signal?: AbortSignal;
    apiUrl?: string;
  } = {},
): Promise<FunnelcakeVideoRaw[]> {
  const apiUrl = options.apiUrl ?? API_CONFIG.funnelcake.baseUrl;
  const raw = await funnelcakeRequest<unknown>(
    apiUrl,
    API_CONFIG.funnelcake.endpoints.userCollabs.replace('{pubkey}', () => pubkey),
    {
      sort: options.sort ?? 'recent',
      limit: options.limit ?? 50,
      offset: options.offset ?? 0,
      view: options.view || undefined,
    },
    options.signal,
  );
  return asVideoArray(raw);
}

function isRawNostrEvent(value: unknown): value is NostrEvent {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.pubkey === 'string' &&
    typeof candidate.created_at === 'number' &&
    Number.isFinite(candidate.created_at) &&
    typeof candidate.kind === 'number' &&
    Number.isInteger(candidate.kind) &&
    Array.isArray(candidate.tags) &&
    candidate.tags.every((tag) => Array.isArray(tag) && tag.every((item) => typeof item === 'string')) &&
    typeof candidate.content === 'string' &&
    typeof candidate.sig === 'string'
  );
}

/**
 * Fetches a user's uncached kind-10019 nutzap info from Funnelcake REST.
 * Runs independently of the shared feed circuit breaker without writing to it
 * so slow or degraded kind-10019 lookups never disable unrelated core feeds.
 */
export async function fetchUserNutzapInfo(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  pubkey: string,
  signal?: AbortSignal,
): Promise<FunnelcakeNutzapInfoResult> {
  if (!pubkey || pubkey === '.' || pubkey === '..') {
    return { status: 'unavailable' };
  }

  const endpoint = API_CONFIG.funnelcake.endpoints.userNutzapInfo.replace(
    '{pubkey}',
    encodeURIComponent(pubkey),
  );
  const url = buildUrl(apiUrl, endpoint, {});
  const timeoutSignal = AbortSignal.timeout(API_CONFIG.funnelcake.timeout);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  try {
    const response = await fetch(url, {
      signal: combinedSignal,
      cache: 'no-store',
      headers: {
        'Accept': 'application/json',
      },
    });

    if (response.status === 403) {
      return { status: 'not_found' };
    }

    if (response.status === 404) {
      const errorBody = await response.json().catch(() => {
        combinedSignal.throwIfAborted();
        return null;
      }) as { error?: unknown } | null;
      if (errorBody && errorBody.error === 'Event not found') {
        return { status: 'not_found' };
      }
      return { status: 'unavailable' };
    }

    if (response.status === 400 || !response.ok) {
      return { status: 'unavailable' };
    }

    const data: unknown = await response.json();
    if (!isRawNostrEvent(data)) {
      return { status: 'unavailable' };
    }

    return { status: 'found', event: data };
  } catch (err) {
    const signalTimedOut = isTimeoutRequestError(combinedSignal.reason);
    const abortedByCaller = signal?.aborted
      && combinedSignal.reason === signal.reason
      && !signalTimedOut;
    const timedOut = signalTimedOut || timeoutSignal.aborted || isTimeoutRequestError(err);

    if (abortedByCaller || (!timedOut && isAbortRequestError(err))) {
      throw err;
    }

    return { status: 'unavailable' };
  }
}

/**
 * Zap history attempts `/api/videos/{id}/zaps` independently of the shared
 * Funnelcake host circuit breaker and never writes to it: route-specific 5xx
 * responses or timeouts must not open the host breaker and divert unrelated
 * core feeds to the relay, and unrelated feed outages must not bypass
 * authoritative zap visibility denials.
 */
export async function fetchVideoZaps(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  videoId: string,
  options: {
    limit?: number;
    cursor?: string;
    signal?: AbortSignal;
  } = {},
): Promise<FunnelcakeVideoZapsResult> {
  if (!videoId || videoId === '.' || videoId === '..') {
    return { status: 'unavailable' };
  }

  const { limit = 50, cursor, signal } = options;
  const endpoint = API_CONFIG.funnelcake.endpoints.videoZaps.replace(
    '{id}',
    encodeURIComponent(videoId),
  );
  const url = buildUrl(apiUrl, endpoint, { limit, cursor });
  const timeoutSignal = AbortSignal.timeout(API_CONFIG.funnelcake.timeout);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  try {
    const response = await fetch(url, {
      signal: combinedSignal,
      headers: {
        'Accept': 'application/json',
      },
    });

    if (response.status === 403) {
      return { status: 'not_found' };
    }

    if (response.status === 404) {
      const errorBody = await response.json().catch(() => {
        combinedSignal.throwIfAborted();
        return null;
      }) as { error?: unknown } | null;
      if (errorBody && errorBody.error === 'Video not found') {
        return { status: 'not_found' };
      }
      return { status: 'unavailable' };
    }

    if (response.status === 400) {
      return { status: 'unavailable' };
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => {
        combinedSignal.throwIfAborted();
        return 'Unknown error';
      });
      combinedSignal.throwIfAborted();
      throw new FunnelcakeApiError(
        `Funnelcake video zaps error: ${response.status} ${response.statusText}`,
        response.status,
        errorText,
      );
    }

    const body = await response.json() as {
      data?: unknown;
      pagination?: { next_cursor?: unknown; has_more?: unknown };
    };
    if (!body || !Array.isArray(body.data)) {
      return { status: 'unavailable' };
    }

    return {
      status: 'ok',
      data: body.data.filter(isRawNostrEvent),
      pagination: {
        next_cursor: typeof body.pagination?.next_cursor === 'string' ? body.pagination.next_cursor : null,
        has_more: body.pagination?.has_more === true,
      },
    };
  } catch (err) {
    const signalTimedOut = isTimeoutRequestError(combinedSignal.reason);
    const abortedByCaller = signal?.aborted
      && combinedSignal.reason === signal.reason
      && !signalTimedOut;
    const timedOut = signalTimedOut || timeoutSignal.aborted || isTimeoutRequestError(err);

    if (abortedByCaller || (!timedOut && isAbortRequestError(err))) {
      throw err;
    }

    if (err instanceof FunnelcakeApiError) {
      throw err;
    }

    const message = err instanceof Error ? err.message : 'Unknown error';
    throw new FunnelcakeApiError(message, null, undefined, timedOut);
  }
}

/**
 * Single-event REST lookup used as a fallback for historical zap revision
 * confirmation. Runs independently of the shared Funnelcake circuit breaker
 * without writing to it so concurrent revision lookups cannot trip the host
 * breaker for core feeds. Returns `null` only on definitive 404/403/400
 * misses and throws `FunnelcakeApiError` on transient 5xx/network/timeout
 * failures so callers never mistake an outage for a negative lookup.
 */
export async function fetchEventById(
  apiUrl: string = API_CONFIG.funnelcake.baseUrl,
  eventId: string,
  signal?: AbortSignal,
): Promise<NostrEvent | null> {
  if (!eventId || eventId === '.' || eventId === '..') {
    return null;
  }

  const endpoint = API_CONFIG.funnelcake.endpoints.eventById.replace(
    '{id}',
    encodeURIComponent(eventId),
  );
  const url = buildUrl(apiUrl, endpoint, {});
  const timeoutSignal = AbortSignal.timeout(API_CONFIG.funnelcake.timeout);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  try {
    const response = await fetch(url, {
      signal: combinedSignal,
      headers: {
        'Accept': 'application/json',
      },
    });

    if (response.status === 404 || response.status === 403 || response.status === 400) {
      return null;
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => {
        combinedSignal.throwIfAborted();
        return 'Unknown error';
      });
      combinedSignal.throwIfAborted();
      throw new FunnelcakeApiError(
        `Funnelcake event error: ${response.status} ${response.statusText}`,
        response.status,
        errorText,
      );
    }

    const body: unknown = await response.json();
    if (isRawNostrEvent(body)) {
      return body;
    }
    if (body && typeof body === 'object' && 'event' in body && isRawNostrEvent((body as { event: unknown }).event)) {
      return (body as { event: NostrEvent }).event;
    }
    return null;
  } catch (err) {
    const signalTimedOut = isTimeoutRequestError(combinedSignal.reason);
    const abortedByCaller = signal?.aborted
      && combinedSignal.reason === signal.reason
      && !signalTimedOut;
    const timedOut = signalTimedOut || timeoutSignal.aborted || isTimeoutRequestError(err);

    if (abortedByCaller || (!timedOut && isAbortRequestError(err))) {
      throw err;
    }

    if (err instanceof FunnelcakeApiError) {
      throw err;
    }

    const message = err instanceof Error ? err.message : 'Unknown error';
    throw new FunnelcakeApiError(message, null, undefined, timedOut);
  }
}
