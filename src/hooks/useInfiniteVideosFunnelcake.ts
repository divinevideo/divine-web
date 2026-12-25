// ABOUTME: Infinite scroll hook for video feeds using Funnelcake REST API
// ABOUTME: Provides pre-computed trending scores and efficient cursor-based pagination

import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { FEED_PAGE_SIZE } from '@/config/feed';
import { getPreburnedIconicClassics } from '@/data/iconicClassics';
import { normalizeIconicClassicsApiUrl } from '../../compute-js/src/iconicClassics.js';
import { useIndexedVideoPages } from './useIndexedVideoPages';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import type { ParsedVideoData } from '@/types/video';
import type { FunnelcakeFetchOptions, FunnelcakeVideoRaw } from '@/types/funnelcake';
import { fetchVideos, fetchVideosV2, searchVideos, fetchUserVideos, fetchUserFeed, fetchRecommendations, normalizeVideoArrayResponse } from '@/lib/funnelcakeClient';
import { enrichAgeRestrictedVideos } from '@/lib/ageRestrictedVideos';
import { isAbortError } from '@/lib/funnelcakeFallbackReporting';
import { transformToVideoPage } from '@/lib/funnelcakeTransform';
import { debugLog } from '@/lib/debug';
import { performanceMonitor } from '@/lib/performanceMonitoring';
import { videoAddress } from '@/lib/videoAddress';

const EDGE_INJECTED_FEED_LIMIT = 10;

export type FunnelcakeFeedType = 'trending' | 'recent' | 'classics' | 'hashtag' | 'profile' | 'home' | 'recommendations' | 'category' | 'popular';
export type FunnelcakeSortMode = 'trending' | 'recent' | 'loops' | 'engagement' | 'classic' | 'watching';
export type PopularSource = 'new' | 'classic' | 'all';
export type PopularPeriod = 'now' | 'today' | 'week' | 'month' | 'all';

// These detail queues use the original page slot to reopen a shared clip.
// Record local positions before deduplication, then add the page offset once.
function needsPagePositions(feedType: FunnelcakeFeedType) {
  return feedType === 'classics' || feedType === 'trending' || feedType === 'home' || feedType === 'recent';
}

interface UseInfiniteVideosFunnelcakeOptions {
  feedType: FunnelcakeFeedType;
  apiUrl?: string;          // Override API URL (for classics always using Divine)
  sortMode?: FunnelcakeSortMode;
  popularSource?: PopularSource;
  popularPeriod?: PopularPeriod;
  hashtag?: string;         // For hashtag feed
  category?: string;        // For category feed
  pubkey?: string;          // For profile and home feeds
  pageSize?: number;
  enabled?: boolean;
  randomizeWithinTop?: number;  // Randomize starting offset within top N results (e.g. 500)
}

interface FunnelcakeVideoPage {
  videos: ParsedVideoData[];
  /**
   * Rows this page fetched, as the API returned them. Required, not optional:
   * infinite scroll paginates on this (divine-web#380), and `countFetchedVideos`
   * falls back to `videos.length` when it is absent, so an optional field would
   * let a dropped assignment revert the count to the parsed length silently.
   */
  fetchedRows: number;
  nextCursor: number | undefined;
  offset?: number;
  /** Opaque cursor string for recommendations pagination */
  recommendationsCursor?: string;
  /** Opaque cursor string for v2 endpoints (trending) */
  v2Cursor?: string;
  iconicNextOffset?: number;
  mode?: 'recommendations' | 'popular' | 'iconic' | 'archive';
}

function isRetryableFunnelcakeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return true;

  const { name, isTimeout, statusCode } = error as { name?: unknown; isTimeout?: unknown; statusCode?: unknown };
  if (isAbortError(error) || isTimeout === true || name === 'TimeoutError') return false;

  return !(typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500);
}

/**
 * Retry policy for Funnelcake feed queries.
 * Never retries timeouts (each attempt already waited the full timeout budget,
 * so retrying amplifies a slow response into a 25-60s spinner) or 4xx errors.
 */
export function shouldRetryFunnelcakeFetch(
  feedType: FunnelcakeFeedType,
  failureCount: number,
  error: Error,
): boolean {
  const maxRetries = feedType === 'recommendations' ? 1 : 2;
  return failureCount < maxRetries && isRetryableFunnelcakeError(error);
}

function getUniqueVideoCount(pages: FunnelcakeVideoPage[]): number {
  const seenKeys = new Set<string>();

  for (const page of pages) {
    for (const video of page.videos) {
      seenKeys.add(videoAddress(video));
    }
  }

  return seenKeys.size;
}

function isPopularFallbackPageParam(
  pageParam: unknown
): pageParam is { mode: 'popular'; offset: number; navigationOffset?: number } {
  return typeof pageParam === 'object'
    && pageParam !== null
    && 'mode' in pageParam
    && (pageParam as { mode?: string }).mode === 'popular'
    && 'offset' in pageParam
    && typeof (pageParam as { offset?: unknown }).offset === 'number';
}

function isIconicClassicsPageParam(
  pageParam: unknown
): pageParam is { mode: 'iconic'; offset: number } {
  return typeof pageParam === 'object'
    && pageParam !== null
    && 'mode' in pageParam
    && (pageParam as { mode?: string }).mode === 'iconic'
    && 'offset' in pageParam
    && typeof (pageParam as { offset?: unknown }).offset === 'number';
}

function isArchiveClassicsPageParam(
  pageParam: unknown
): pageParam is { mode: 'archive'; offset: number; seenVideoKeys: string[] } {
  return typeof pageParam === 'object'
    && pageParam !== null
    && 'mode' in pageParam
    && (pageParam as { mode?: string }).mode === 'archive'
    && 'offset' in pageParam
    && typeof (pageParam as { offset?: unknown }).offset === 'number'
    && 'seenVideoKeys' in pageParam
    && Array.isArray((pageParam as { seenVideoKeys?: unknown }).seenVideoKeys);
}

type TransformedVideoPage = ReturnType<typeof transformToVideoPage>;

/**
 * The page of pre-burned iconic Vines starting at `offset`. Undefined when the
 * first page parses empty, so the caller falls back to the network archive.
 */
function buildIconicClassicsPage(
  iconicClassics: FunnelcakeVideoRaw[],
  offset: number,
  pageSize: number,
): FunnelcakeVideoPage | undefined {
  const rawSlice = iconicClassics.slice(offset, offset + pageSize);
  const page = transformToVideoPage(rawSlice, 'timestamp', 0);
  if (page.videos.length === 0 && offset === 0) return undefined;

  const nextOffset = offset + rawSlice.length;
  return {
    videos: page.videos,
    fetchedRows: rawSlice.length,
    nextCursor: undefined,
    iconicNextOffset: nextOffset < iconicClassics.length ? nextOffset : undefined,
    mode: 'iconic',
  };
}

/** The bundle's iconic Vines replace the edge-injected classics page; drop it so nothing reads it later. */
function discardEdgeInjectedClassics(): void {
  if (typeof window !== 'undefined' && window.__DIVINE_FEED_TYPE__ === 'classics') {
    delete window.__DIVINE_FEED__;
    delete window.__DIVINE_FEED_TYPE__;
    delete window.__DIVINE_FEED_API__;
  }
}

function collectIconicVideoKeys(pages: FunnelcakeVideoPage[]): string[] {
  return pages
    .filter((page) => page.mode === 'iconic')
    .flatMap((page) => page.videos.map(videoAddress));
}

/**
 * Drops archive Vines the iconic pages already showed. Fullscreen auto-advance
 * waits for another clip, so keep loading while a whole archive page repeats
 * curated clips and the offset advances.
 */
async function dropSeenArchiveClassics(
  firstPage: TransformedVideoPage,
  { apiUrl, options, offset, seenVideoKeys }: {
    apiUrl: string;
    options: FunnelcakeFetchOptions;
    offset: number;
    seenVideoKeys: string[];
  },
): Promise<TransformedVideoPage> {
  const seenKeys = new Set(seenVideoKeys);
  const unseen = (video: ParsedVideoData) => !seenKeys.has(videoAddress(video));
  let page = firstPage;
  let videos = page.videos.filter(unseen);
  let fetchedRows = page.fetchedRows;
  let archiveOffset = offset;
  while (videos.length === 0 && page.offset !== undefined && page.offset > archiveOffset) {
    archiveOffset = page.offset;
    const next = await fetchVideos(apiUrl, { ...options, offset: archiveOffset });
    page = transformToVideoPage(next, 'offset', 0);
    fetchedRows += page.fetchedRows;
    videos = page.videos.filter(unseen);
  }
  return { ...page, videos, fetchedRows };
}

function isRecommendationsCursorPageParam(
  pageParam: unknown
): pageParam is {
  mode: 'recommendations';
  navigationOffset?: number;
  cursor: string;
  seenVideoKeys: string[];
  popularOffset: number;
} {
  return typeof pageParam === 'object'
    && pageParam !== null
    && 'mode' in pageParam
    && (pageParam as { mode?: string }).mode === 'recommendations'
    && 'cursor' in pageParam
    && typeof (pageParam as { cursor?: unknown }).cursor === 'string'
    && 'seenVideoKeys' in pageParam
    && Array.isArray((pageParam as { seenVideoKeys?: unknown }).seenVideoKeys)
    && 'popularOffset' in pageParam
    && typeof (pageParam as { popularOffset?: unknown }).popularOffset === 'number';
}

/**
 * Map feed type and sort mode to Funnelcake API options
 */
function getFetchOptions(
  feedType: FunnelcakeFeedType,
  sortMode?: FunnelcakeSortMode,
  pageSize: number = 20,
  popularSource?: PopularSource,
  popularPeriod?: PopularPeriod
): FunnelcakeFetchOptions {
  const baseOptions: FunnelcakeFetchOptions = {
    limit: pageSize,
  };

  switch (feedType) {
    case 'popular':
      return {
        ...baseOptions,
        sort: 'popular',
        period: popularPeriod ?? 'now',
        ...(popularSource === 'new' ? { exclude_platform: 'vine' } : {}),
        ...(popularSource === 'classic' ? { platform: 'vine' } : {}),
      };

    case 'classics':
      // Classic Vines: filter by platform=vine, sort by loops
      return {
        ...baseOptions,
        classic: true,
        platform: 'vine',
        sort: 'loops',
      };

    case 'trending':
      // Trending uses /api/v2/videos with sort=watching by default — 24h CDN view
      // count with no age decay, surfaces classic Vines getting current attention.
      return {
        ...baseOptions,
        sort: sortMode === 'classic' ? 'loops' : (sortMode || 'watching'),
        ...(sortMode === 'classic' ? { classic: true, platform: 'vine' } : {}),
      };

    case 'recent':
      return {
        ...baseOptions,
        sort: 'recent',
      };

    case 'hashtag':
      return {
        ...baseOptions,
        sort: sortMode === 'classic' ? 'loops' : (sortMode || 'trending'),
        ...(sortMode === 'classic' ? { classic: true, platform: 'vine' } : {}),
      };

    case 'profile':
      return {
        ...baseOptions,
        sort: sortMode === 'classic' ? 'loops' : (sortMode || 'recent'),
        ...(sortMode === 'classic' ? { classic: true, platform: 'vine' } : {}),
      };

    case 'home':
      return {
        ...baseOptions,
        sort: sortMode === 'classic' ? 'loops' : (sortMode || 'recent'),
        ...(sortMode === 'classic' ? { classic: true, platform: 'vine' } : {}),
      };

    case 'category':
      return {
        ...baseOptions,
        sort: sortMode === 'classic' ? 'loops' : (sortMode || 'trending'),
        ...(sortMode === 'classic' ? { classic: true, platform: 'vine' } : {}),
      };

    case 'recommendations':
      return {
        ...baseOptions,
        // Recommendations endpoint handles its own sorting
      };

    default:
      return baseOptions;
  }
}

function consumeEdgeInjectedFeed(
  feedType: FunnelcakeFeedType,
  effectiveApiUrl: string,
): { page: FunnelcakeVideoPage; parseTime: number } | null {
  if (typeof window === 'undefined' || !window.__DIVINE_FEED__) {
    return null;
  }

  const edgeFeedType = window.__DIVINE_FEED_TYPE__;
  const edgeMatchesFeed = edgeFeedType === feedType || (edgeFeedType === undefined && feedType === 'trending');
  if (!edgeMatchesFeed) {
    return null;
  }

  const totalStart = performance.now();
  const edgeData = window.__DIVINE_FEED__;
  const edgeApi = window.__DIVINE_FEED_API__;
  delete window.__DIVINE_FEED__; // Consume once
  delete window.__DIVINE_FEED_TYPE__;
  delete window.__DIVINE_FEED_API__;

  // Injected trending/popular pages paginate with the v2 opaque cursor,
  // matching the cursorType used for network fetches of the same feed.
  const edgeCursorType =
    feedType === 'recommendations' || feedType === 'trending' || feedType === 'popular'
      ? 'cursor'
      : 'timestamp';

  // The worker may inject a bare v1 array. For v1-paginated feeds, wrap it
  // with a synthesized cursor (same rules as fetchVideos) so scrolling
  // continues past the injected page. Opaque-cursor (v2) feeds can't
  // synthesize a valid cursor from an array, so those render as a single
  // page — the worker injects a v2 envelope for them instead.
  const edgeApiMatches = !edgeApi || normalizeIconicClassicsApiUrl(effectiveApiUrl) === edgeApi;
  const edgePayload = edgeApiMatches ? edgeData : [];
  const payload = Array.isArray(edgePayload) && edgeCursorType === 'timestamp'
    ? normalizeVideoArrayResponse(edgePayload, {
        sort: feedType === 'classics' ? 'loops' : 'recent',
        limit: EDGE_INJECTED_FEED_LIMIT,
      })
    : edgePayload;
  const page = feedType === 'recommendations' || needsPagePositions(feedType)
    ? transformToVideoPage(payload, edgeCursorType, 0)
    : transformToVideoPage(payload, edgeCursorType);

  // An empty or unparseable injected payload must never become the first
  // page (it would render the empty state and stop pagination) — fall
  // through to a normal network fetch instead.
  if (page.videos.length > 0) {
    const parseTime = performance.now() - totalStart;
    debugLog(`[useInfiniteVideosFunnelcake] Using edge-injected ${feedType} feed data`);
    return {
      page: {
        videos: page.videos,
        fetchedRows: page.fetchedRows,
        nextCursor: page.nextCursor,
        offset: page.offset,
        recommendationsCursor: feedType === 'recommendations' ? page.rawCursor : undefined,
        v2Cursor: feedType === 'trending' || feedType === 'popular' ? page.rawCursor : undefined,
      },
      parseTime,
    };
  }

  debugLog(`[useInfiniteVideosFunnelcake] Edge-injected ${feedType} feed empty or unparseable; fetching from network`);
  return null;
}

/**
 * Infinite scroll hook for Funnelcake-powered video feeds
 *
 * Supports:
 * - trending: Videos sorted by trending score
 * - recent: Chronological videos
 * - classics: Classic Vine archive (always uses Divine's Funnelcake)
 * - hashtag: Videos with specific hashtag
 * - profile: Videos by specific user
 * - home: Personalized feed for logged-in user
 * - recommendations: AI-powered personalized recommendations (requires login)
 */
export function useInfiniteVideosFunnelcake({
  feedType,
  apiUrl,
  sortMode,
  popularSource = 'new',
  popularPeriod = 'now',
  hashtag,
  category,
  pubkey,
  pageSize = FEED_PAGE_SIZE,
  enabled = true,
  randomizeWithinTop,
}: UseInfiniteVideosFunnelcakeOptions) {
  const { user } = useCurrentUser();

  // For randomized feeds: pick a random page-aligned starting offset on mount
  const totalPages = randomizeWithinTop ? Math.floor(randomizeWithinTop / pageSize) : 0;
  const [randomStartPage] = useState(() =>
    totalPages > 0 ? Math.floor(Math.random() * totalPages) : 0
  );
  const randomStartOffset = randomStartPage * pageSize;

  // Determine API URL:
  // - Classics always use Divine's Funnelcake
  // - Other feeds use provided apiUrl or default
  const effectiveApiUrl = feedType === 'classics'
    ? getFunnelcakeBaseUrl()
    : (apiUrl || getFunnelcakeBaseUrl());

  const queryKey = [
    'funnelcake-videos',
    feedType,
    effectiveApiUrl,
    sortMode,
    popularSource,
    popularPeriod,
    hashtag,
    category,
    feedType === 'recommendations' ? user?.pubkey : pubkey,
    pageSize,
    randomStartOffset,
  ] as const;
  const queryKeyJson = JSON.stringify(queryKey);
  const isQueryEnabled = enabled && ((feedType !== 'home' && feedType !== 'recommendations') || !!user?.pubkey);

  // Track if an initial synchronous iconic-classics parse returned empty so
  // queryFn does not re-parse the same empty snapshot before falling back.
  const initialIconicFailedRef = useRef(false);

  // Synchronously hydrate from pre-burned iconic classics or edge-injected feed
  // data (window.__DIVINE_FEED__) so the very first render has isLoading: false
  // and populated videos — avoiding a skeleton flash over edge HTML.
  const [initialEdge] = useState(() => {
    if (!isQueryEnabled || randomizeWithinTop) {
      return null;
    }
    if (feedType === 'classics') {
      const iconicClassics = getPreburnedIconicClassics(effectiveApiUrl);
      if (iconicClassics.length > 0) {
        const start = performance.now();
        const iconicPage = buildIconicClassicsPage(iconicClassics, 0, pageSize);
        if (iconicPage) {
          discardEdgeInjectedClassics();
          return {
            page: iconicPage,
            parseTime: performance.now() - start,
            updatedAt: Date.now(),
            queryKeyJson,
            feedType: 'classics-iconic',
            sortMode,
          };
        }
        initialIconicFailedRef.current = true;
        debugLog('[useInfiniteVideosFunnelcake] Pre-burned iconic classics parsed empty; falling back to network');
        return null;
      }
    }
    const consumed = consumeEdgeInjectedFeed(feedType, effectiveApiUrl);
    if (!consumed) {
      return null;
    }
    return {
      page: consumed.page,
      parseTime: consumed.parseTime,
      updatedAt: Date.now(),
      queryKeyJson,
      feedType,
      sortMode,
    };
  });

  useEffect(() => {
    if (!initialEdge) return;
    performanceMonitor.recordFeedLoad({
      feedType: `funnelcake-${initialEdge.feedType}`,
      queryTime: 0,
      parseTime: initialEdge.parseTime,
      totalTime: initialEdge.parseTime,
      videoCount: initialEdge.page.videos.length,
      sortMode: initialEdge.sortMode,
    });
  }, [initialEdge]);

  const matchesInitialEdge = initialEdge !== null && initialEdge.queryKeyJson === queryKeyJson;

  const indexPages = useIndexedVideoPages<FunnelcakeVideoPage>(pageSize);
  return useInfiniteQuery<FunnelcakeVideoPage, Error>({
    queryKey,
    select: needsPagePositions(feedType) ? indexPages : undefined,

    initialData: matchesInitialEdge
      ? {
          pages: [initialEdge.page],
          pageParams: [undefined],
        }
      : undefined,
    initialDataUpdatedAt: matchesInitialEdge ? initialEdge.updatedAt : undefined,

    queryFn: async ({ pageParam, signal }) => {
      const totalStart = performance.now();

      const iconicClassics = feedType === 'classics' && !randomizeWithinTop
        ? getPreburnedIconicClassics(effectiveApiUrl)
        : [];
      const isIconicClassicsParam = isIconicClassicsPageParam(pageParam);
      if (
        iconicClassics.length > 0
        && (isIconicClassicsParam || (!pageParam && !initialIconicFailedRef.current))
      ) {
        const iconicPage = buildIconicClassicsPage(
          iconicClassics,
          isIconicClassicsParam ? pageParam.offset : 0,
          pageSize
        );
        if (iconicPage) {
          if (!pageParam) discardEdgeInjectedClassics();
          performanceMonitor.recordFeedLoad({
            feedType: 'funnelcake-classics-iconic',
            queryTime: 0,
            parseTime: performance.now() - totalStart,
            totalTime: performance.now() - totalStart,
            videoCount: iconicPage.videos.length,
            sortMode,
          });
          return iconicPage;
        }
        debugLog('[useInfiniteVideosFunnelcake] Pre-burned iconic classics parsed empty; falling back to network');
      }

      // Fallback edge check if the hook mounted disabled and became enabled later
      // while window.__DIVINE_FEED__ was still waiting to be consumed.
      if (!pageParam && !randomizeWithinTop) {
        const consumed = consumeEdgeInjectedFeed(feedType, effectiveApiUrl);
        if (consumed) {
          performanceMonitor.recordFeedLoad({
            feedType: `funnelcake-${feedType}`,
            queryTime: 0,
            parseTime: consumed.parseTime,
            totalTime: consumed.parseTime,
            videoCount: consumed.page.videos.length,
            sortMode,
          });
          return consumed.page;
        }
      }

      // Handle pagination cursor
      const isPopularFallback = isPopularFallbackPageParam(pageParam);
      const isRecommendationsCursorParam = isRecommendationsCursorPageParam(pageParam);
      const isArchiveClassicsParam = isArchiveClassicsPageParam(pageParam);
      const isOffsetParam = typeof pageParam === 'object'
        && pageParam !== null
        && 'offset' in pageParam
        && !isPopularFallback
        && !isRecommendationsCursorParam
        && !isArchiveClassicsParam;
      const before = isOffsetParam
        ? String((pageParam as { offset: number }).offset)
        : !isArchiveClassicsParam && pageParam
          ? String(pageParam)
          : undefined;

      const options = getFetchOptions(feedType, sortMode, pageSize, popularSource, popularPeriod);
      options.signal = signal;

      // For randomized feeds or archive classics continuation, use offset directly
      if (isArchiveClassicsParam) {
        options.offset = pageParam.offset;
      } else if (randomizeWithinTop && isOffsetParam) {
        options.offset = (pageParam as { offset: number }).offset;
      } else {
        options.before = before;
      }

      debugLog(`[useInfiniteVideosFunnelcake] Fetching ${feedType} feed from ${effectiveApiUrl}`, {
        sortMode,
        before,
        pageSize,
        hashtag,
        pubkey,
      });

      const queryStart = performance.now();
      const fetchPopularFallback = (offset: number) => fetchVideos(effectiveApiUrl, {
        limit: pageSize,
        sort: 'popular',
        offset,
        signal,
      });
      let response;
      let responseMode: FunnelcakeVideoPage['mode'] = isArchiveClassicsParam ? 'archive' : undefined;
      let cursorType: 'timestamp' | 'offset' | 'cursor' =
        isArchiveClassicsParam
          ? 'offset'
          : feedType === 'recommendations' || feedType === 'trending' || feedType === 'popular'
            ? 'cursor'
            : 'timestamp';

      try {
        switch (feedType) {
          case 'hashtag':
            if (!hashtag) throw new Error('Hashtag required for hashtag feed');
            response = await searchVideos(effectiveApiUrl, {
              ...options,
              tag: hashtag.toLowerCase(),
            });
            if (sortMode === 'watching' && response.videos.length === 0) {
              response = await searchVideos(effectiveApiUrl, {
                ...options,
                sort: 'loops',
                tag: hashtag.toLowerCase(),
              });
            }
            break;

          case 'profile':
            if (!pubkey) throw new Error('Pubkey required for profile feed');
            response = await fetchUserVideos(effectiveApiUrl, pubkey, options);
            break;

          case 'home':
            if (!user?.pubkey) {
              debugLog('[useInfiniteVideosFunnelcake] No user logged in for home feed');
              return { videos: [], fetchedRows: 0, nextCursor: undefined };
            }
            response = await fetchUserFeed(effectiveApiUrl, {
              ...options,
              pubkey: user.pubkey,
            });
            break;

          case 'recommendations': {
            if (!user?.pubkey) {
              debugLog('[useInfiniteVideosFunnelcake] No user logged in for recommendations feed');
              return { videos: [], fetchedRows: 0, nextCursor: undefined };
            }
            if (isPopularFallback) {
              responseMode = 'popular';
              cursorType = 'offset';
              response = await fetchPopularFallback(pageParam.offset);
            } else {
              responseMode = 'recommendations';
              // Recommendations use cursor-based pagination, with numeric-offset
              // fallback for older servers that do not return cursor metadata yet.
              const recCursor = isRecommendationsCursorParam
                ? pageParam.cursor
                : typeof pageParam === 'string'
                  ? pageParam
                  : undefined;
              const recOffset = recCursor ? parseInt(recCursor, 10) : undefined;
              const isNumericOffset = recOffset !== undefined && !isNaN(recOffset);
              try {
                response = await fetchRecommendations(effectiveApiUrl, {
                  pubkey: user.pubkey,
                  limit: pageSize,
                  cursor: recCursor,
                  offset: isNumericOffset ? recOffset : undefined,
                  fallback: 'popular', // Fall back to popular videos if no personalized recs
                  signal,
                });
              } catch (recErr) {
                if (signal?.aborted || isAbortError(recErr)) {
                  throw recErr;
                }
                debugLog('[useInfiniteVideosFunnelcake] Recommendations request failed; falling back to popular feed:', recErr);
                responseMode = 'popular';
                cursorType = 'offset';
                const offset = isRecommendationsCursorParam ? pageParam.popularOffset : 0;
                response = await fetchPopularFallback(offset).catch((fallbackError: unknown) => {
                  if (signal.aborted || !isRetryableFunnelcakeError(fallbackError)) throw fallbackError;
                  throw isRetryableFunnelcakeError(recErr) ? fallbackError : recErr;
                });
              }
            }
            break;
          }

          case 'category':
            if (!category) throw new Error('Category required for category feed');
            response = await fetchVideos(effectiveApiUrl, {
              ...options,
              category,
            });
            break;

          case 'popular':
          case 'trending':
            // v2 endpoint with sort=watching default; opaque cursor pagination.
            response = await fetchVideosV2(effectiveApiUrl, options);
            break;

          default:
            // recent, classics
            response = await fetchVideos(effectiveApiUrl, options);
        }
      } catch (err) {
        debugLog(`[useInfiniteVideosFunnelcake] Fetch error:`, err);
        throw err;
      }

      const queryTime = performance.now() - queryStart;

      // Transform response to video page.
      const parseStart = performance.now();
      const navigationOffset = feedType === 'recommendations'
        ? ((isRecommendationsCursorParam || isPopularFallback) ? pageParam.navigationOffset ?? 0 : 0)
        : needsPagePositions(feedType) ? 0 : undefined;
      let page = transformToVideoPage(response, cursorType, navigationOffset);

      if (isArchiveClassicsParam && pageParam.seenVideoKeys.length > 0) {
        page = await dropSeenArchiveClassics(page, {
          apiUrl: effectiveApiUrl,
          options,
          offset: pageParam.offset,
          seenVideoKeys: pageParam.seenVideoKeys,
        });
      }

      if (feedType === 'recommendations' && responseMode === 'recommendations' && isRecommendationsCursorParam) {
        const seenKeys = new Set(pageParam.seenVideoKeys);
        const hasNewVideos = page.videos.some(video => !seenKeys.has(videoAddress(video)));

        if (!hasNewVideos) {
          responseMode = 'popular';
          cursorType = 'offset';
          response = await fetchPopularFallback(pageParam.popularOffset);
          page = transformToVideoPage(response, cursorType, navigationOffset);
        }
      }

      const enrichedVideos = feedType === 'profile'
        ? await enrichAgeRestrictedVideos(page.videos, signal)
        : page.videos;
      const parseTime = performance.now() - parseStart;

      const totalTime = performance.now() - totalStart;

      // Record performance metrics
      performanceMonitor.recordQuery({
        relayUrl: effectiveApiUrl,
        queryType: `funnelcake-${feedType}`,
        duration: queryTime,
        eventCount: enrichedVideos.length,
        filters: JSON.stringify({ feedType, sortMode, hashtag, pubkey }),
      });

      performanceMonitor.recordFeedLoad({
        feedType: `funnelcake-${feedType}`,
        queryTime,
        parseTime,
        totalTime,
        videoCount: enrichedVideos.length,
        sortMode,
      });

      debugLog(`[useInfiniteVideosFunnelcake] Got ${enrichedVideos.length} videos in ${queryTime.toFixed(0)}ms`, {
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
      });

      return {
        videos: enrichedVideos,
        fetchedRows: page.fetchedRows,
        nextCursor: page.nextCursor,
        offset: page.offset,
        recommendationsCursor: responseMode === 'recommendations' ? page.rawCursor : undefined,
        v2Cursor: feedType === 'trending' || feedType === 'popular' ? page.rawCursor : undefined,
        mode: responseMode,
      };
    },

    getNextPageParam: (lastPage, allPages) => {
      // Randomized pool: wrap around within top N, stop after all pages covered
      if (randomizeWithinTop && totalPages > 0) {
        if (allPages.length >= totalPages) return undefined; // All pages fetched
        const nextOffset = (randomStartOffset + allPages.length * pageSize) % randomizeWithinTop;
        return { offset: nextOffset };
      }
      if (feedType === 'classics' && (lastPage.mode === 'iconic' || lastPage.mode === 'archive')) {
        if (lastPage.mode === 'iconic' && lastPage.iconicNextOffset !== undefined) {
          return {
            mode: 'iconic' as const,
            offset: lastPage.iconicNextOffset,
          };
        }

        const offset = lastPage.mode === 'iconic' ? 0 : lastPage.offset;
        return offset !== undefined
          ? {
              mode: 'archive' as const,
              offset,
              seenVideoKeys: collectIconicVideoKeys(allPages),
            }
          : undefined;
      }
      if (feedType === 'recommendations') {
        // A cursor can skip or repeat rows. Seek by page and raw slot on
        // shared links, independently of the popular feed's API offset.
        const navigationOffset = allPages.length * pageSize;
        if (lastPage.mode === 'popular') {
          return lastPage.offset !== undefined
            ? { mode: 'popular' as const, offset: lastPage.offset, navigationOffset }
            : undefined;
        }

        if (lastPage.recommendationsCursor) {
          return {
            mode: 'recommendations' as const,
            cursor: lastPage.recommendationsCursor,
            navigationOffset,
            seenVideoKeys: allPages.flatMap(page => page.videos.map(videoAddress)),
            popularOffset: getUniqueVideoCount(allPages),
          };
        }

        return {
          mode: 'popular' as const,
          navigationOffset,
          offset: getUniqueVideoCount(allPages),
        };
      }
      // Trending uses opaque v2 cursors — pass through as a string page param
      if (feedType === 'trending' || feedType === 'popular') {
        return lastPage.videos.length > 0 ? lastPage.v2Cursor : undefined;
      }
      // Use offset for sorted pagination, timestamp for chronological
      if (lastPage.offset !== undefined) {
        return { offset: lastPage.offset };
      }
      return lastPage.nextCursor;
    },

    initialPageParam: randomizeWithinTop
      ? { offset: randomStartOffset }
      : undefined,

    enabled: isQueryEnabled,

    retry: (failureCount, error) => shouldRetryFunnelcakeFetch(feedType, failureCount, error),

    staleTime: 60000,  // 1 minute
    gcTime: 600000,    // 10 minutes

    meta: {
      source: 'funnelcake',
      apiUrl: effectiveApiUrl,
    },
  });
}
