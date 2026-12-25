// ABOUTME: Hook to fetch a single video by ID via Funnelcake REST API
// ABOUTME: Provides fast video lookup for VideoPage with profile and hashtag context support

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { type InfiniteData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { relayUrlKey } from '@/lib/relayUrlPolicy';
import { getContentWarningFields } from '@/lib/contentWarnings';
import { getVineId, parseImetaTag } from '@/lib/videoParser';
import { ArchiveLookupRejectedError, readMediaUrl } from '@/lib/archiveMedia';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { fetchVideoById, fetchUserVideos, searchVideos } from '@/lib/funnelcakeClient';
import { mergeDuplicateRestrictions, restoreExactRow, transformFunnelcakeVideo, transformToVideoPage } from '@/lib/funnelcakeTransform';
import { getFunnelcakeUrl, PRIMARY_RELAY } from '@/config/relays';
import { useAppContext } from '@/hooks/useAppContext';
import { useFeaturedTab } from '@/hooks/useFeaturedTab';
import { useFeaturedTabVideos } from '@/hooks/useFeaturedTabVideos';
import { useFeedBlocklist } from '@/hooks/useFeedBlocklist';
import { FEED_PAGE_SIZE } from '@/config/feed';
import { filterBlockedVideoPages } from '@/lib/blocklistFilter';
import { debugLog } from '@/lib/debug';
import { videoAddress } from '@/lib/videoAddress';
import { matchesVideoRoute, matchesVideoTarget, type VideoRouteTarget } from '@/lib/videoRoute';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';
import { isHex64 } from '@/lib/nostrCoordinates';
import type { NostrEvent } from '@nostrify/nostrify';
import type { FunnelcakeVideoRaw } from '@/types/funnelcake';
import type { SortMode } from '@/types/nostr';
import type { ResolvedFeaturedTab } from '@/types/featuredTabs';

// A direct event can have a caption URL even when all media tags are
// missing. Only list projections may provide a media field without tags.
function hasDirectMedia(video: ParsedVideoData, tags?: string[][], revision = false, profileProjection = false): boolean {
  const media = readMediaUrl(video.videoUrl);
  if (revision && !media) return false;
  let url: URL;
  try { url = media?.parsed ?? new URL(video.videoUrl); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const videoPath = /\.(mp4|webm|mov|m4v|m3u8)$/i.test(url.pathname);
  const bareBlob = !!media?.hash && url.pathname.toLowerCase() === `/${media.hash}`;
  if (revision && (!tags || (!videoPath && !bareBlob))) return false;
  const gif = !revision && url.pathname.toLowerCase().endsWith('.gif');
  const explicitUrl = videoPath || (!revision && (bareBlob || gif || /\.(mpd|avi|mkv|ogv|ogg)$/i.test(url.pathname)));
  const isVideoMime = (value: string) => {
    const mime = value.split(';', 1)[0].trim().toLowerCase();
    return mime.startsWith('video/') || /^application\/(?:vnd\.apple\.|x-)?mpegurl$/.test(mime)
      || (!revision && /^audio\/(?:x-)?mpegurl$/.test(mime))
      || (!revision && explicitUrl && mime === 'application/octet-stream')
      || (gif && mime === 'image/gif');
  };
  // The event parser supports extensionless media. A named source on
  // the exact event is stronger evidence than a URL found in its caption.
  const namedSource = !revision && !/\.(jpe?g|png|webp|avif|svg|html?|json|vtt|srt)$/i.test(url.pathname);
  const declaredType = !revision && tags?.find(tag => tag[0] === 'm')?.[1];
  // A profile row carries a separate video_url even if the author also
  // pasted it into the caption. Direct event parsing can infer one from prose.
  if (profileProjection && namedSource) return true;
  // Some list and archive projections carry a standalone media field
  // alongside identity tags. Never treat a link parsed from prose as one.
  if (!tags || !tags.some(tag => ['imeta', 'url', 'r'].includes(tag[0]))) {
    return !revision && explicitUrl && !video.content.includes(video.videoUrl);
  }
  return tags.some(tag => {
    if (tag[0] === 'url' || (!revision && tag[0] === 'r')) {
      if (tag[1] !== video.videoUrl) return false;
      if (declaredType) return isVideoMime(declaredType);
      return explicitUrl || (tag[0] === 'url' && namedSource);
    }
    const meta = parseImetaTag(tag);
    if (!meta || meta.url !== video.videoUrl) return false;
    return meta.mimeType ? isVideoMime(meta.mimeType) : explicitUrl || namedSource;
  });
}

// The first-party single-video endpoint resolves retained event IDs by the
// original author's kind and d tag. Feed rows and relay events do not prove this.
function isCurrentShortVideoRevision(
  apiUrl: string,
  target: VideoRouteTarget,
  video: ParsedVideoData,
  tags?: string[][],
): boolean {
  if (!hasDirectMedia(video, tags, true)) return false;
  return (apiUrl === 'https://api.divine.video' || apiUrl === 'https://relay.divine.video')
    && !target.address && !target.eventId && !target.legacyAuthor
    && isHex64(target.lookupId)
    && video.kind === SHORT_VIDEO_KIND && Boolean(video.vineId) && !video.isVineMigrated
    && isHex64(video.id) && isHex64(video.pubkey);
}

// The deduplicated event API can lose superseded rows. Ask the production
// video relay alone, stopping at the first exact event rather than pool EOSE.
async function readOriginalFromRelay(
  nostr: ReturnType<typeof useNostr>['nostr'],
  id: string,
  signal: AbortSignal,
): Promise<NostrEvent | null> {
  const options = { relays: [PRIMARY_RELAY.url], signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) };
  for await (const message of nostr.req([{ ids: [id], kinds: [SHORT_VIDEO_KIND], limit: 1 }], options)) {
    if (message[0] === 'EVENT' && message[2].id === id) return message[2];
    if (message[0] === 'EOSE') return null;
    if (message[0] === 'CLOSED') break;
  }
  throw new Error('Unable to read the original video from the relay');
}

// The API's flags describe the current event. An older event can carry a
// stricter creator label, so finish the exact lookup before exposing media.
async function checkRevisionWarnings(
  videoId: string,
  video: ParsedVideoData,
  signal: AbortSignal,
  apiUrl: string,
  readOriginal: (id: string) => Promise<NostrEvent | null>,
): Promise<ParsedVideoData | 'gone' | null> {
  const id = videoId.toLowerCase();
  const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const response = await fetch(`${apiUrl}/api/event/${id}`, { signal: lookupSignal, redirect: 'error' });
  if (response.status === 410) return 'gone';
  if (!response.ok && response.status !== 404) throw new Error('Unable to verify the original video');
  const body: NostrEvent | { event: NostrEvent } | null = response.status === 404
    ? await readOriginal(id)
    : await response.json();
  if (!body || typeof body !== 'object') return null;
  const original = 'id' in body ? body : body.event;
  if (original?.id !== id || !Array.isArray(original.tags)
    || !original.tags.every(tag => Array.isArray(tag) && tag.every(field => typeof field === 'string'))) return null;
  if (original.kind !== video.kind || original.pubkey !== video.pubkey || getVineId(original) !== video.vineId) {
    return null;
  }
  return mergeDuplicateRestrictions(video, { ...video, ...getContentWarningFields(original.tags) });
}

function clearEdgeSingleVideo(): void {
  if (typeof window === 'undefined') return;
  if (window.__DIVINE_FEED_TYPE__ === 'single') {
    delete window.__DIVINE_FEED__;
    delete window.__DIVINE_FEED_TYPE__;
  }
}

function consumeEdgeSingleVideo(
  isTarget: (video: ParsedVideoData) => boolean,
  allowRegularVideos: boolean,
): SingleVideoLookupResult | undefined {
  if (typeof window === 'undefined') return undefined;
  if (window.__DIVINE_FEED_TYPE__ !== 'single' || !window.__DIVINE_FEED__) {
    return undefined;
  }

  const edgeData = window.__DIVINE_FEED__;
  // Consume the single-video page-load global once even if unusable/mismatched
  // so stale initial data never leaks onto a later in-session video navigation.
  clearEdgeSingleVideo();

  const rawVideos = Array.isArray(edgeData)
    ? edgeData
    : (Array.isArray(edgeData.videos) ? edgeData.videos : []);
  const raw = rawVideos[0] as FunnelcakeVideoRaw | undefined;
  if (!raw || typeof raw !== 'object') return undefined;
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.pubkey !== 'string' || !raw.pubkey) {
    return undefined;
  }
  // Age-restricted and content-warned edge payloads intentionally withhold
  // direct playback (and alias lookups can mark has_content_warning without
  // merging exact-event tags); let the client query fetch the authoritative record.
  if (
    raw.age_restricted === true ||
    raw.moderation_status === 'age_restricted' ||
    raw.has_content_warning === true ||
    !raw.video_url
  ) {
    return undefined;
  }
  if (typeof raw.created_at !== 'number' || !Number.isFinite(raw.created_at) || raw.created_at <= 0) {
    return undefined;
  }

  const video = transformFunnelcakeVideo(raw, { allowRegularVideos });
  if (!video || !isTarget(video)) return undefined;

  return { status: 'matched', video };
}

interface UseVideoByIdOptions {
  /** A compilation names an event. A tag-only result cannot occupy that slot. */
  exactAnchor?: boolean;
  discoveryFeed?: ReturnType<typeof import('./useInfiniteVideosFunnelcake').useInfiniteVideosFunnelcake>;
  videoId: string;
  routeTarget?: VideoRouteTarget;
  /**
   * Author the link names (an `naddr1` or a `kind:pubkey:d` route). When set,
   * `videoId` is a `d` tag and only that author's video with it is accepted;
   * `/api/videos/{id}` matches a `d` tag across every account.
   */
  author?: string;
  pubkey?: string;   // Optional pubkey for profile context
  hashtag?: string;  // Optional hashtag for hashtag feed context
  query?: string;    // Optional search query for bounded search navigation
  featuredTabId?: string;
  sortMode?: SortMode | 'relevance';
  currentIndex?: number; // Optional global index from feed context for neighbor windowing
  enabled?: boolean;
  isVideoVisible?: (video: ParsedVideoData) => boolean;
  /** Keep contextual neighbor videos even when the target video was resolved via single-video fallback. */
  preserveContextVideos?: boolean;
  /** Propagate transient lookup errors instead of collapsing them into null, so callers can distinguish definitive 404/410 removal. */
  distinguishNotFound?: boolean;
}

type SingleVideoLookupResult = { profileOnly?: boolean } & (
  | { status: 'matched'; video: ParsedVideoData; wasRemoved?: false }
  | { status: 'other'; video: ParsedVideoData; originalGone?: true; verificationFailed?: true; relaySkipped?: boolean; wasRemoved?: boolean; preservedRestrictions?: ParsedVideoData }
  | { status: 'not_found'; originalGone?: true; wasRemoved?: true; preservedRestrictions?: ParsedVideoData }
);

// Repeating a lookup cannot improve a rejected archive answer or a malformed request.
function isDeterministicLookupError(error: unknown) {
  return error instanceof ArchiveLookupRejectedError
    || (typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 400);
}

interface UseVideoByIdResult {
  video: ParsedVideoData | null;
  /** Exact-target result of the direct `/api/videos/{id}` lookup, independent of context feeds. */
  directVideo: ParsedVideoData | null;
  /** Non-target valid video returned by `/api/videos/{id}` (e.g., a newer revision at the same address). */
  directRevision: ParsedVideoData | null;
  /** Verified exact-event moderation preserved when a later refresh returns a different revision. */
  directPreservedRestrictions: ParsedVideoData | null;
  /** For moderation only. The feed can contain a revision before we know the requested address. */
  contextVideos: ParsedVideoData[] | null;
  reconcileNeighbours?: (rows: ParsedVideoData[]) => ParsedVideoData[];
  videos: ParsedVideoData[] | null;  // Neighboring videos for navigation
  featuredNavigationState: FeaturedNavigationState;
  featuredTab: ResolvedFeaturedTab | null;
  windowOffset: number;
  fetchedCount: number;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => Promise<ParsedVideoData[] | null>;
  isLoading: boolean;
  /** The direct single-video lookup is in flight or paused offline, so `video` may be a cached copy. */
  isLookupPending: boolean;
  /** True only before the first strict or bare-hex single-video lookup resolves or fails (false during background refetches). */
  isInitialLookupPending: boolean;
  isLookupFailed: boolean;
  retryLookup?: () => void;
  /** True only when the direct single-video lookup succeeded with a definitive not-found (not a transient error). */
  isDefinitiveNotFound: boolean;
  originalGone: boolean;
  error: Error | null;
}

/** How many of an author's newest videos to scan, as fetchVideoById's own author-list step does. */
const AUTHOR_VIDEO_SCAN_LIMIT = 50;

/**
 * Find `author`'s video with d tag `dTag` among their newest videos. A failed
 * request returns null, so the page falls back to the relay, which queries by
 * author and d tag; an abort still propagates.
 */
async function fetchAuthorVideoByDTag(
  apiUrl: string,
  author: string,
  dTag: string,
  signal: AbortSignal,
  matches?: (video: ParsedVideoData) => boolean,
): Promise<ParsedVideoData | null> {
  try {
    const { videos } = await fetchUserVideos(apiUrl, author, { limit: AUTHOR_VIDEO_SCAN_LIMIT, signal });
    // The list can hold another account's entry with the same d tag (a
    // repost, say), so match the author and d tag together.
    for (const raw of videos) {
      if (raw.d_tag !== dTag) continue;
      const video = transformFunnelcakeVideo(raw);
      if (video && (matches ? matches(video) : matchesVideoRoute(video, dTag, author))) return video;
    }
    return null;
  } catch (err) {
    if (signal.aborted) throw err;
    debugLog(`[useVideoByIdFunnelcake] Could not read the video list of ${author}; leaving ${dTag} to the relay`, err);
    return null;
  }
}

const NAVIGATION_WINDOW_SIZE = 16;
const NAVIGATION_WINDOW_REUSE_LIMIT = 2 * NAVIGATION_WINDOW_SIZE;
const NAVIGATION_PAGE_BUDGET = 5;
const ALL_VIDEOS_VISIBLE = () => true;

type NavigationVideo = ParsedVideoData & { navigationIndex?: number };
export type FeaturedNavigationState = 'not-featured' | 'ok' | 'unresolved' | 'tab-unavailable' | 'target-out-of-range';

interface VideoNavigationPage {
  videos: NavigationVideo[];
  offset?: number;
}

/**
 * Flatten infinite-query pages into one navigation list, dropping any row that
 * repeats across the page boundary. Offset pagination can shift a video onto two
 * consecutive pages when a publish/delete lands between fetches, so a plain
 * flatMap yields duplicate cards (and duplicate React keys). Keyed by the
 * addressable coordinate (pubkey:kind:d-tag), matching the per-response dedup in
 * transformFunnelcakeResponse.
 */
function flattenUniqueVideos(pages?: VideoNavigationPage[]): NavigationVideo[] | null {
  if (!pages) return null;
  const indexByKey = new Map<string, number>();
  const videos: NavigationVideo[] = [];
  for (const page of pages) {
    for (const video of page.videos) {
      const key = videoAddress(video);
      const existingIndex = indexByKey.get(key);
      if (existingIndex !== undefined) {
        videos[existingIndex] = mergeDuplicateRestrictions(videos[existingIndex], video);
        continue;
      }
      indexByKey.set(key, videos.length);
      videos.push(video);
    }
  }
  return videos;
}

function getNavigationWindowOffset(currentIndex?: number): number {
  if (currentIndex === undefined || currentIndex < 0) {
    return 0;
  }
  return Math.max(0, currentIndex - Math.floor(NAVIGATION_WINDOW_SIZE / 2));
}

function mapSearchSortModeToFunnelcakeSort(sortMode: SortMode | 'relevance' = 'relevance') {
  switch (sortMode) {
    case 'top':
      return 'loops' as const;
    case 'rising':
    case 'controversial':
      return 'engagement' as const;
    case 'classic':
      return 'loops' as const;
    case 'hot':
    case 'relevance':
    default:
      return 'trending' as const;
  }
}

function getFeedNavigationPageBudget(currentIndex?: number): number {
  if (currentIndex === undefined || currentIndex < 0) {
    return 1;
  }

  return Math.min(
    NAVIGATION_PAGE_BUDGET,
    Math.ceil((currentIndex + 1) / FEED_PAGE_SIZE) + 1
  );
}

function visibleVideosFromResult(
  data: { pages: VideoNavigationPage[] } | undefined,
  blockedPubkeys: ReadonlySet<string>
): NavigationVideo[] | null {
  return flattenUniqueVideos(filterBlockedVideoPages(data, blockedPubkeys)?.pages);
}

async function fetchVisiblePagePastBlocked(
  fetchNextPage: (options?: { cancelRefetch?: boolean }) => Promise<{
    data?: { pages: VideoNavigationPage[] };
    hasNextPage?: boolean;
    isError?: boolean;
    error?: Error | null;
  }>,
  currentVideos: ParsedVideoData[] | null,
  blockedPubkeys: ReadonlySet<string>,
  isVideoVisible: (video: ParsedVideoData) => boolean = ALL_VIDEOS_VISIBLE,
  pageBudget: number = NAVIGATION_PAGE_BUDGET
): Promise<ParsedVideoData[] | null> {
  const startCount = currentVideos?.filter(isVideoVisible).length ?? 0;
  let result = await fetchNextPage({ cancelRefetch: false });
  if (result.isError) throw result.error ?? new Error('Could not load more videos');

  let visible = visibleVideosFromResult(result.data, blockedPubkeys) ?? currentVideos;
  let loadedPages = result.data?.pages.length ?? 0;
  let skipped = 0;

  while (
    (visible?.filter(isVideoVisible).length ?? 0) <= startCount &&
    result.hasNextPage &&
    skipped < pageBudget
  ) {
    result = await fetchNextPage({ cancelRefetch: false });
    if (result.isError) throw result.error ?? new Error('Could not load more videos');

    const nextLoadedPages = result.data?.pages.length ?? 0;
    if (nextLoadedPages <= loadedPages) break;
    loadedPages = nextLoadedPages;
    visible = visibleVideosFromResult(result.data, blockedPubkeys) ?? visible;
    skipped += 1;
  }

  return visible;
}

/**
 * Hook to fetch a single video by ID via Funnelcake REST API
 *
 * If pubkey is provided, fetches all videos from that user for navigation context.
 * If hashtag is provided, fetches videos from that hashtag for navigation context.
 * The single video lookup is faster than WebSocket queries.
 */
export function useVideoByIdFunnelcake(options: UseVideoByIdOptions): UseVideoByIdResult {
  const { videoId, author, routeTarget, pubkey, hashtag, query, featuredTabId, sortMode = 'relevance', currentIndex, enabled = true, isVideoVisible, preserveContextVideos = false, distinguishNotFound = false } = options;
  const isTarget = (video: ParsedVideoData) => routeTarget
    ? matchesVideoTarget(video, routeTarget)
    : matchesVideoRoute(video, videoId, author);
  const { config } = useAppContext();
  const { nostr } = useNostr();
  const blockedPubkeys = useFeedBlocklist();
  const feedPageBudget = getFeedNavigationPageBudget(currentIndex);
  const trimmedQuery = query?.trim();
  const isHashtagSearch = !!trimmedQuery && trimmedQuery.startsWith('#');
  const searchValue = isHashtagSearch ? trimmedQuery?.slice(1).toLowerCase() : trimmedQuery;

  // Determine API URL from current relay
  const funnelcakeUrl = getFunnelcakeUrl(config.relayUrl) || getFunnelcakeBaseUrl();

  const userQueryKey = ['funnelcake-user-videos', pubkey, funnelcakeUrl, sortMode];
  const hashtagQueryKey = ['funnelcake-hashtag-videos', hashtag, funnelcakeUrl, sortMode];
  const searchQueryKey = ['funnelcake-search-videos', searchValue, sortMode, funnelcakeUrl];
  const contextQueryKey = pubkey ? userQueryKey : hashtag ? hashtagQueryKey : searchQueryKey;
  const contextKey = JSON.stringify(contextQueryKey);
  const targetKey = JSON.stringify([videoId, routeTarget ?? author, currentIndex]);
  const initialOffset = getNavigationWindowOffset(currentIndex);
  const anchoredWindowRef = useRef({ contextKey, offset: initialOffset, targetKey });
  const queryClient = useQueryClient();

  // Reuse nearby pages but recenter at the edges and on long runs through the list.
  const previous = anchoredWindowRef.current;
  if (previous.contextKey !== contextKey) {
    anchoredWindowRef.current = { contextKey, offset: initialOffset, targetKey };
  } else if (previous.targetKey !== targetKey) {
    const cachedData = queryClient.getQueryData<InfiniteData<VideoNavigationPage>>(
      [...contextQueryKey, previous.offset],
    );
    const cachedVideos = visibleVideosFromResult(cachedData, blockedPubkeys);
    const cachedIndex = cachedVideos?.findIndex(isTarget) ?? -1;
    const targetIndex = cachedVideos?.[cachedIndex]?.navigationIndex ?? currentIndex;
    const hasEarlierVideo = cachedIndex > 0
      && cachedVideos?.slice(0, cachedIndex).some(isVideoVisible ?? ALL_VIDEOS_VISIBLE);
    const withinReuseLimit = targetIndex === undefined || targetIndex < previous.offset + NAVIGATION_WINDOW_REUSE_LIMIT;
    const offset = cachedIndex >= 0 && withinReuseLimit && (previous.offset === 0 || hasEarlierVideo)
      ? previous.offset
      : getNavigationWindowOffset(targetIndex);
    anchoredWindowRef.current = { contextKey, offset, targetKey };
  }

  const windowOffset = anchoredWindowRef.current.offset;
  const featuredTabState = useFeaturedTab({
    apiUrl: funnelcakeUrl,
    enabled: enabled && !!featuredTabId,
  });
  const eligibleFeaturedTabId = featuredTabState.tab?.id === featuredTabId
    ? featuredTabId
    : undefined;

  // Play all can continue on the detail page. Match the source feed's
  // ordering and archive filter, including Hot's empty hashtag fallback.
  const sourceSort = sortMode === 'hot' ? 'watching' : mapSearchSortModeToFunnelcakeSort(sortMode);
  const archiveFilter = sortMode === 'classic' ? { classic: true, platform: 'vine' } : {};
  const userVideosQuery = useInfiniteQuery<VideoNavigationPage, Error>({
    queryKey: [...userQueryKey, windowOffset],
    queryFn: async ({ pageParam, signal }) => {
      if (!pubkey) {
        throw new Error('User pubkey is required');
      }

      debugLog(`[useVideoByIdFunnelcake] Fetching user videos for ${pubkey}`);
      const response = await fetchUserVideos(funnelcakeUrl, pubkey, {
        limit: NAVIGATION_WINDOW_SIZE,
        offset: Number(pageParam),
        sort: sortMode === 'relevance' ? 'recent' : sourceSort,
        ...archiveFilter,
        signal,
      });

      return transformToVideoPage(response, 'offset', Number(pageParam));
    },
    initialPageParam: windowOffset,
    getNextPageParam: (lastPage) => lastPage.offset,
    enabled: enabled && !!pubkey,
    staleTime: 300000, // 5 minutes
    gcTime: 900000,    // 15 minutes
  });

  const hashtagVideosQuery = useInfiniteQuery<VideoNavigationPage, Error>({
    queryKey: [...hashtagQueryKey, windowOffset],
    queryFn: async ({ pageParam, signal }) => {
      if (!hashtag) {
        throw new Error('Hashtag is required');
      }

      debugLog(`[useVideoByIdFunnelcake] Fetching hashtag videos for #${hashtag}`);
      const request = {
        tag: hashtag.toLowerCase(),
        limit: NAVIGATION_WINDOW_SIZE,
        offset: Number(pageParam),
        ...archiveFilter,
        signal,
      };
      let response = await searchVideos(funnelcakeUrl, { ...request, sort: sourceSort });
      if (sourceSort === 'watching' && !response.videos.length) {
        response = await searchVideos(funnelcakeUrl, { ...request, sort: 'loops' });
      }

      return transformToVideoPage(response, 'offset', Number(pageParam));
    },
    initialPageParam: windowOffset,
    getNextPageParam: (lastPage) => lastPage.offset,
    enabled: enabled && !!hashtag && !pubkey, // Only fetch if hashtag context and no pubkey
    staleTime: 300000, // 5 minutes
    gcTime: 900000,    // 15 minutes
  });

  const searchVideosQuery = useInfiniteQuery<VideoNavigationPage, Error>({
    queryKey: [...searchQueryKey, windowOffset],
    queryFn: async ({ pageParam, signal }) => {
      if (!searchValue) {
        throw new Error('Search query is required');
      }

      debugLog(`[useVideoByIdFunnelcake] Fetching search videos for ${searchValue}`);
      const response = await searchVideos(funnelcakeUrl, {
        query: isHashtagSearch ? undefined : searchValue,
        tag: isHashtagSearch ? searchValue : undefined,
        sort: mapSearchSortModeToFunnelcakeSort(sortMode),
        limit: NAVIGATION_WINDOW_SIZE,
        offset: Number(pageParam),
        classic: sortMode === 'classic' ? true : undefined,
        platform: sortMode === 'classic' ? 'vine' : undefined,
        signal,
      });

      return transformToVideoPage(response, 'offset', Number(pageParam));
    },
    initialPageParam: windowOffset,
    getNextPageParam: (lastPage) => lastPage.offset,
    enabled: enabled && !!searchValue && !pubkey && !hashtag,
    staleTime: 300000,
    gcTime: 900000,
  });

  const tabQuery = useFeaturedTabVideos({
    configId: eligibleFeaturedTabId,
    apiUrl: funnelcakeUrl,
    pageSize: FEED_PAGE_SIZE,
    enabled: enabled && !!eligibleFeaturedTabId && !pubkey && !hashtag && !searchValue,
  });
  const {
    data: pagedFeedData,
    error: pagedFeedError,
    fetchNextPage: fetchNextFeedPage,
    hasNextPage: feedHasNextPage,
    isFetchingNextPage: isFetchingNextFeedPage,
    isLoading: isFeedLoading,
  } = options.discoveryFeed ?? tabQuery;
  const hasPagedFeed = Boolean(options.discoveryFeed || eligibleFeaturedTabId);
  const filteredFeedData = useMemo(
    () => filterBlockedVideoPages(pagedFeedData, blockedPubkeys),
    [pagedFeedData, blockedPubkeys]
  );
  const filteredUserVideosData = useMemo(
    () => filterBlockedVideoPages(userVideosQuery.data, blockedPubkeys),
    [userVideosQuery.data, blockedPubkeys]
  );
  const filteredHashtagVideosData = useMemo(
    () => filterBlockedVideoPages(hashtagVideosQuery.data, blockedPubkeys),
    [hashtagVideosQuery.data, blockedPubkeys]
  );
  const filteredSearchVideosData = useMemo(
    () => filterBlockedVideoPages(searchVideosQuery.data, blockedPubkeys),
    [searchVideosQuery.data, blockedPubkeys]
  );
  const userVideos = useMemo(
    () => flattenUniqueVideos(filteredUserVideosData?.pages),
    [filteredUserVideosData]
  );
  const hashtagVideos = useMemo(
    () => flattenUniqueVideos(filteredHashtagVideosData?.pages),
    [filteredHashtagVideosData]
  );
  const searchVideosForContext = useMemo(
    () => flattenUniqueVideos(filteredSearchVideosData?.pages),
    [filteredSearchVideosData]
  );
  const feedVideos = useMemo(
    () => flattenUniqueVideos(filteredFeedData?.pages),
    [filteredFeedData]
  );
  const matchesContext = options.exactAnchor ? (row: ParsedVideoData) => row.id === videoId : isTarget;
  const feedContextVideo = feedVideos?.find(matchesContext) || null;
  const hasEnoughFeedNeighbors = currentIndex === undefined || currentIndex < 0
    ? Boolean(feedContextVideo)
    : Boolean(feedVideos && feedVideos.length > currentIndex + 1);

  useEffect(() => {
    if (
      !hasPagedFeed || pagedFeedError ||
      (feedContextVideo && hasEnoughFeedNeighbors) ||
      !feedHasNextPage ||
      isFetchingNextFeedPage ||
      (pagedFeedData?.pages.length ?? 0) >= feedPageBudget
    ) {
      return;
    }

    void fetchNextFeedPage();
  }, [
    hasPagedFeed,
    pagedFeedError,
    feedContextVideo,
    hasEnoughFeedNeighbors,
    feedHasNextPage,
    isFetchingNextFeedPage,
    pagedFeedData,
    feedPageBudget,
    fetchNextFeedPage,
  ]);

  const contextVideos = userVideos ?? hashtagVideos ?? searchVideosForContext ?? feedVideos ?? null;
  const contextVideo = contextVideos?.find(row => row.id === videoId && isTarget(row))
    ?? contextVideos?.find(matchesContext) ?? null;
  let contextLoading = false;
  if (pubkey) {
    contextLoading = userVideosQuery.isLoading;
  } else if (hashtag) {
    contextLoading = hashtagVideosQuery.isLoading;
  } else if (searchValue) {
    contextLoading = searchVideosQuery.isLoading;
  } else if (hasPagedFeed) {
    contextLoading = isFeedLoading || isFetchingNextFeedPage;
  }

  let contextError: Error | null = null;
  if (pubkey) {
    contextError = userVideosQuery.error as Error | null;
  } else if (hashtag) {
    contextError = hashtagVideosQuery.error as Error | null;
  } else if (searchValue) {
    contextError = searchVideosQuery.error as Error | null;
  } else if (hasPagedFeed) {
    contextError = pagedFeedError as Error | null;
  }
  const bareHexLookup = routeTarget && !author && !routeTarget.address && !routeTarget.eventId
    && !routeTarget.legacyAuthor && routeTarget.lookupId === videoId && isHex64(videoId);
  // An exact feed row can outlive removal. It also cannot restore a 410.
  const shouldLookupSingleVideo = enabled && !!videoId && (
    distinguishNotFound || bareHexLookup || !contextVideo
  );

  // The author is part of the key so an author-held lookup never reuses a
  // bare lookup's cached answer, which can be another account's video.
  // Separate strict (`distinguishNotFound`) cache entries from ordinary lookups so
  // a transient error collapsed to `null` by an ordinary route never masquerades
  // as a definitive removal on an archive route sharing the same QueryClient.
  const singleVideoQueryKey = useMemo(() => [
    ...(routeTarget
      ? ['funnelcake-video', videoId, funnelcakeUrl, routeTarget]
      : author
      ? ['funnelcake-video', videoId, funnelcakeUrl, author]
      : ['funnelcake-video', videoId, funnelcakeUrl]),
    ...(distinguishNotFound ? ['strict'] : []),
  ] as const, [author, distinguishNotFound, funnelcakeUrl, routeTarget, videoId]);

  // Direct video links are addressable Nostr events. Feed/profile navigation is
  // filtered, but the detail fallback intentionally stays unfiltered.
  const singleVideoQuery = useQuery({
    queryKey: singleVideoQueryKey,
    initialData: () => {
      // Edge HTML can predate a correction or removal. A bare link must
      // complete the first check before any media can become a retained match.
      if (!shouldLookupSingleVideo || distinguishNotFound || bareHexLookup) {
        // Still clear any single-video edge global (e.g., on /v/ strict lookups)
        // so it cannot leak onto a later in-session /video/:id navigation.
        clearEdgeSingleVideo();
        return undefined;
      }
      return consumeEdgeSingleVideo(isTarget, Boolean(routeTarget));
    },
    initialDataUpdatedAt: 0,
    queryFn: async ({ signal }): Promise<SingleVideoLookupResult> => {
      debugLog(`[useVideoByIdFunnelcake] Fetching single video ${videoId}${author ? ` by ${author}` : ''}`);
      // With an author named, no pubkey goes to fetchVideoById: its own
      // author-list step matches a d tag from any account, and
      // fetchAuthorVideoByDTag below scans that list holding the author.
      // The profile fallback can match an exact ID or d tag outside the
      // navigation window, but cannot reverse a previously recorded 410.
      const previous = queryClient.getQueryData<SingleVideoLookupResult>(singleVideoQueryKey);
      const profileOnly = previous?.profileOnly;
      const removed = previous?.status !== 'matched' && previous?.originalGone ? previous : undefined;
      let profileFallback = false;
      const raw = distinguishNotFound
        ? await fetchVideoById(funnelcakeUrl, videoId, undefined, signal, {
          throwOnError: true,
          ...(routeTarget?.eventId && { verifyArchiveMedia: true }),
        })
        : bareHexLookup
          ? await fetchVideoById(funnelcakeUrl, videoId, removed ? undefined : pubkey, signal, {
            throwOnError: true, throwOnGone: true,
            ...(pubkey && !removed && { onProfileFallback: () => { profileFallback = true; } }),
          })
            .catch((error: unknown) => {
              if (error instanceof Error && 'videoGone' in error && error.videoGone === true) return 'gone' as const;
              throw error;
            })
          : await fetchVideoById(funnelcakeUrl, videoId, author ? undefined : pubkey, signal);

      if (raw === 'gone') return {
        status: 'not_found', originalGone: true,
        preservedRestrictions: previous?.status === 'matched' ? previous.video : previous?.preservedRestrictions,
      };
      const video = raw ? transformFunnelcakeVideo(raw, { allowRegularVideos: Boolean(routeTarget) }) : null;
      // Restore declared MP4 mirrors only from the checked event, never a
      // stale row, a profile projection or an archive with a separate media check.
      if (bareHexLookup && !distinguishNotFound && !profileFallback && video?.id === videoId && raw?.fallbackVideoUrls) {
        video.fallbackVideoUrls = raw.fallbackVideoUrls.filter(videoUrl =>
          hasDirectMedia({ ...video, videoUrl }, raw.tags));
      }
      if (distinguishNotFound && raw && !video) {
        throw new ArchiveLookupRejectedError('Video lookup returned an unusable payload');
      }
      if (!author) {
        const preservedRestrictions = previous?.status === 'matched' ? previous.video : previous?.preservedRestrictions;
        // The detail client derives the address from tags. An incomplete
        // refresh of the identical event can still add restrictions, but its
        // media cannot replace a checked source or reverse a removal.
        if (bareHexLookup && !video && raw && !raw.d_tag && preservedRestrictions?.vineId
          && raw.id === preservedRestrictions.id && raw.pubkey === preservedRestrictions.pubkey
          && raw.kind === preservedRestrictions.kind) {
          const partial = transformFunnelcakeVideo({ ...raw, d_tag: preservedRestrictions.vineId });
          if (partial) {
            const retained = mergeDuplicateRestrictions(preservedRestrictions, partial);
            if (removed) return { ...removed, preservedRestrictions: retained };
            if (retained.videoUrl) return { status: 'matched', video: retained, profileOnly };
          }
        }
        // On the first check there may be no address yet. Keep only
        // event-level warnings for the exact feed or relay copy, never a source.
        if (bareHexLookup && !video && raw && raw.id === videoId && typeof raw.pubkey === 'string'
          && isHex64(raw.pubkey) && !raw.d_tag) {
          const flags: ParsedVideoData = {
            id: videoId, pubkey: raw.pubkey, kind: raw.kind, createdAt: raw.created_at,
            vineId: null, videoUrl: '', content: '', hashtags: [], reposts: [], isVineMigrated: false,
            inheritedAgeRestriction: raw.age_restricted === true || raw.moderation_status === 'age_restricted',
            ...getContentWarningFields(raw.tags),
          };
          const retained = preservedRestrictions?.id === flags.id && preservedRestrictions.pubkey === flags.pubkey
            && preservedRestrictions.kind === flags.kind ? mergeDuplicateRestrictions(flags, preservedRestrictions) : flags;
          if (removed) return { ...removed, preservedRestrictions: retained };
          // A previously verified revision is already bound to this original.
          // A mere tag match or profile result does not establish that link.
          if (!profileOnly && preservedRestrictions?.videoUrl && !isTarget(preservedRestrictions)
            && preservedRestrictions.pubkey === flags.pubkey && preservedRestrictions.kind === flags.kind) {
            return { status: 'matched', video: mergeDuplicateRestrictions(preservedRestrictions, flags) };
          }
          return { status: 'other', video: retained, profileOnly,
            preservedRestrictions: preservedRestrictions?.videoUrl ? preservedRestrictions : retained };
        }
        // A 404 or an incomplete verification cannot undo an explicit 410.
        // Only an authoritative match or verified revision restores playback.
        if (!video && removed) return removed;
        // A temporary miss must not put a stale feed URL back into either player.
        // A revision that disappears may still fall back to the exact relay event.
        if (bareHexLookup && !distinguishNotFound && !raw && !profileOnly
          && previous?.status === 'matched' && previous.video.id === videoId) {
          return previous;
        }
        if (!video) return {
          status: 'not_found', wasRemoved: true, profileOnly,
          ...(!distinguishNotFound && preservedRestrictions && { preservedRestrictions }),
        };
        const sameClip = !distinguishNotFound && preservedRestrictions &&
          (preservedRestrictions.id === video.id || videoAddress(preservedRestrictions) === videoAddress(video));
        // A bare link can initially name a d tag. Once an exact event or
        // verified revision established the address, a later tag hit at
        // another address cannot change the identity behind that link.
        if (bareHexLookup && !removed && preservedRestrictions?.videoUrl && video.id !== videoId
          && video.vineId === videoId && !sameClip
          && (preservedRestrictions.id === videoId || !isTarget(preservedRestrictions))) {
          return { status: 'matched', video: preservedRestrictions, profileOnly };
        }
        // An ordinary miss keeps the last match in preservedRestrictions.
        // A profile hit for that event can restore the match, never its stale URL.
        if (profileFallback && !profileOnly && !removed && preservedRestrictions?.videoUrl) {
          const retained = sameClip ? mergeDuplicateRestrictions(preservedRestrictions, video) : preservedRestrictions;
          return { status: 'matched', video: retained };
        }
        const candidate = sameClip ? mergeDuplicateRestrictions(video, preservedRestrictions) : video;
        // An exact event can arrive without a media URL. Keep its warnings
        // for a playable feed/relay copy, but never use it to reverse a 410.
        // The endpoint also accepts d tags. A tag alone cannot establish
        // that a removed event was restored, even for playable media.
        const needsRevisionCheck = removed && video.id !== videoId;
        const partial = isTarget(video) && !needsRevisionCheck ? !hasDirectMedia(video, raw?.tags, false, profileFallback)
          : sameClip && routeTarget && !isCurrentShortVideoRevision(funnelcakeUrl, routeTarget, video, raw?.tags);
        if (bareHexLookup && partial) {
          if (removed) return { ...removed, preservedRestrictions: candidate };
          if (sameClip && preservedRestrictions.videoUrl) {
            return { status: 'matched', video: mergeDuplicateRestrictions(preservedRestrictions, candidate), profileOnly };
          }
          return { status: 'other', video: candidate, preservedRestrictions, profileOnly };
        }
        if (!routeTarget || (isTarget(video) && !needsRevisionCheck)) {
          return { status: 'matched', video: candidate, profileOnly: profileFallback };
        }
        let relaySkipped = false;
        if (!distinguishNotFound && videoId === routeTarget.lookupId
          && isCurrentShortVideoRevision(funnelcakeUrl, routeTarget, video, raw?.tags)) {
          try {
            const checked = await checkRevisionWarnings(videoId, candidate, signal, funnelcakeUrl, async id => {
              relaySkipped = !!config.disabledPresetUrls?.some(url => relayUrlKey(url) === relayUrlKey(PRIMARY_RELAY.url));
              return relaySkipped ? null : readOriginalFromRelay(nostr, id, signal);
            });
            if (checked === 'gone') return { status: 'other', video: candidate, originalGone: true, preservedRestrictions };
            if (checked) {
              const original = preservedRestrictions?.id === videoId && preservedRestrictions.pubkey === checked.pubkey
                && preservedRestrictions.kind === checked.kind ? preservedRestrictions : null;
              return { status: 'matched', video: original ? mergeDuplicateRestrictions(checked, original) : checked };
            }
          } catch (error) {
            if (signal.aborted) throw error;
            if (removed) return removed;
            if (previous?.status === 'matched' && previous.video.id === candidate.id) {
              return { status: 'matched', video: candidate };
            }
            // Withhold playback but keep stricter flags for any exact relay copy.
            return { status: 'other', video: candidate, verificationFailed: true, preservedRestrictions, profileOnly };
          }
        }
        if (removed) return removed;
        const wasRemoved = Boolean(previous?.status === 'not_found' || previous?.wasRemoved);
        return { status: 'other', video, wasRemoved, preservedRestrictions, relaySkipped, profileOnly };
      }
      if (video && isTarget(video)) return { status: 'matched', video };
      // `/api/videos/{d}` found nothing, or answered with another account's
      // video for a shared d tag.
      const authorVideo = await fetchAuthorVideoByDTag(funnelcakeUrl, author, videoId, signal, isTarget);
      return authorVideo ? { status: 'matched', video: authorVideo } : { status: 'not_found', wasRemoved: true };
    },
    // Keep bare-ID checks active across feed hits, including a restored video.
    enabled: shouldLookupSingleVideo,
    // Transient failures retry in the background before the error control shows.
    // Invalid archive data cannot improve by repeating the same lookup.
    ...(bareHexLookup && { retry: false }),
    ...(distinguishNotFound && {
      retry: (failureCount: number, error: unknown) => failureCount < 3 && !isDeterministicLookupError(error),
    }),
    staleTime: ({ state: { data } }) => {
      if (data && data.status !== 'matched' && data.originalGone) return 0;
      if (data?.status === 'other' && (data.verificationFailed || data.relaySkipped || data.video.id === videoId)) return 0;
      return 300000;
    },
    gcTime: 900000,
  });

  const originalGone = Boolean(bareHexLookup && singleVideoQuery.data?.status !== 'matched'
    && singleVideoQuery.data?.originalGone);
  const lookupError = singleVideoQuery.error;
  const canRetryLookup = (lookupError && !isDeterministicLookupError(lookupError))
    || (singleVideoQuery.data?.status === 'other' && singleVideoQuery.data.verificationFailed);
  // Keep the same lookup cache (including removals) as the inline page.
  // Different IDs are verified revisions only if the bare matcher did
  // not already accept them by tag. A shared event never accepts a tag.
  const match = singleVideoQuery.data?.status === 'matched' ? singleVideoQuery.data.video : null;
  const directVideo = options.exactAnchor && match && match.id !== videoId && match.vineId === videoId
    ? null : match;
  const directRevision = singleVideoQuery.data?.status === 'other' ? singleVideoQuery.data.video : null;
  const directPreservedRestrictions = singleVideoQuery.data && singleVideoQuery.data.status !== 'matched'
    ? (singleVideoQuery.data.preservedRestrictions ?? null)
    : null;
  const directModerationSources = useMemo(
    () => [directVideo, directRevision, directPreservedRestrictions].filter((v): v is ParsedVideoData => v !== null),
    [directPreservedRestrictions, directRevision, directVideo],
  );
  const video = useMemo(() => {
    if (directVideo && routeTarget && (!matchesVideoTarget(directVideo, routeTarget)
      || (bareHexLookup && (directVideo.id === videoId || directVideo.id === contextVideo?.id)))) {
      // A verified revision replaces even a cached exact row. The old row
      // can still contribute restrictions, never its stale media URL.
      let merged = directVideo;
      for (const row of contextVideos ?? []) {
        if (row.id === merged.id) merged = restoreExactRow(merged, row);
        else if (videoAddress(row) === videoAddress(merged)) merged = mergeDuplicateRestrictions(merged, row);
      }
      return merged;
    }
    if (contextVideo) {
      let merged = contextVideo;
      for (const source of directModerationSources) {
        if (merged.id === source.id || videoAddress(merged) === videoAddress(source)) {
          merged = mergeDuplicateRestrictions(merged, source);
        }
      }
      return merged;
    }
    return directVideo;
  }, [bareHexLookup, contextVideo, contextVideos, directModerationSources, directVideo, routeTarget, videoId]);
  const hasVerifiedSlot = bareHexLookup && directVideo && contextVideos?.some(row => row.id === directVideo.id);
  const baseVideos = contextVideo || hasVerifiedSlot || (preserveContextVideos && contextVideos?.length) ? contextVideos : null;
  const videos = useMemo(() => {
    if (!baseVideos || directModerationSources.length === 0) return baseVideos;
    let changed = false;
    const merged = baseVideos.map((item) => {
      // A restored direct event can carry corrected URLs even with the same ID.
      const restored = bareHexLookup && directVideo && directVideo.id === item.id;
      let next = restored
        ? { ...restoreExactRow(directVideo, item), navigationIndex: (item as NavigationVideo).navigationIndex }
        : item;
      const itemKey = videoAddress(item);
      for (const source of directModerationSources) {
        if (next.id === source.id || itemKey === videoAddress(source)) {
          next = mergeDuplicateRestrictions(next, source);
        }
      }
      if (next !== item) changed = true;
      return next;
    });
    return changed ? merged : baseVideos;
  }, [bareHexLookup, baseVideos, directModerationSources, directVideo]);
  // Switching the active event must not undo an earlier direct check.
  // Read only this API's bare event cache. Never promote a tag-only hit.
  const reconcileNeighbours = useCallback((rows: ParsedVideoData[]) => {
    const lookup = (id: string) => queryClient.getQueryData<SingleVideoLookupResult>(
      ['funnelcake-video', id, funnelcakeUrl, { lookupId: id, address: null }],
    );
    const queued = new Set(rows.map(row => row.id));
    return rows.flatMap((row, index) => {
      if (row.id === videoId || row.id === directVideo?.id || row.compilationAnchorId) return [row];
      const cached = lookup(row.id);
      if (cached?.status !== 'matched') return cached?.originalGone ? [] : [row];
      const checked = cached.video;
      if (checked.id === row.id) return [restoreExactRow(checked, row)];
      if (checked.vineId === row.id || videoAddress(checked) !== videoAddress(row)) return [row];
      const revision = lookup(checked.id);
      if (queued.has(checked.id) || (revision?.status !== 'matched' && revision?.originalGone)) return [];
      const current = revision?.status === 'matched' && revision.video.id === checked.id
        ? restoreExactRow(revision.video, checked) : checked;
      return [{
        ...mergeDuplicateRestrictions(current, row), compilationAnchorId: row.id,
        navigationIndex: row.navigationIndex ?? index,
      }];
    });
  }, [directVideo?.id, funnelcakeUrl, queryClient, videoId]);
  const featuredPagesLoaded = pagedFeedData?.pages.length ?? 0;
  const featuredNavigationState: FeaturedNavigationState = (() => {
    if (!featuredTabId) return 'not-featured';
    if (!eligibleFeaturedTabId) {
      return featuredTabState.isResolved ? 'tab-unavailable' : 'unresolved';
    }
    if (
      !contextVideo &&
      !isFeedLoading &&
      !isFetchingNextFeedPage &&
      (featuredPagesLoaded >= feedPageBudget || !feedHasNextPage)
    ) {
      return 'target-out-of-range';
    }
    return 'ok';
  })();
  const isLoading = contextLoading || singleVideoQuery.isLoading;
  const error = video
    ? null
    : ((singleVideoQuery.error as Error | null) || contextError);
  const fetchedCount = pubkey
    ? (userVideosQuery.data?.pages.reduce((sum, page) => sum + page.videos.length, 0) ?? 0)
    : hashtag
      ? (hashtagVideosQuery.data?.pages.reduce((sum, page) => sum + page.videos.length, 0) ?? 0)
      : searchValue
        ? (searchVideosQuery.data?.pages.reduce((sum, page) => sum + page.videos.length, 0) ?? 0)
        : hasPagedFeed
          ? (pagedFeedData?.pages.reduce((sum, page) => sum + page.videos.length, 0) ?? 0)
          : 0;
  const hasNextPage = pubkey
    ? Boolean(userVideosQuery.hasNextPage)
    : hashtag
      ? Boolean(hashtagVideosQuery.hasNextPage)
      : searchValue
        ? Boolean(searchVideosQuery.hasNextPage)
        : Boolean(hasPagedFeed && feedHasNextPage);
  const isFetchingNextPage = pubkey
    ? userVideosQuery.isFetchingNextPage
    : hashtag
      ? hashtagVideosQuery.isFetchingNextPage
      : searchValue
        ? searchVideosQuery.isFetchingNextPage
        : Boolean(hasPagedFeed && isFetchingNextFeedPage);

  return {
    video,
    directVideo,
    directRevision,
    directPreservedRestrictions,
    contextVideos,
    reconcileNeighbours: bareHexLookup ? reconcileNeighbours : undefined,
    videos,
    featuredNavigationState,
    featuredTab: featuredTabState.tab,
    windowOffset: hasPagedFeed ? 0 : windowOffset,
    fetchedCount,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage: async () => {
      if (pubkey) {
        if (!userVideosQuery.hasNextPage) return userVideos;
        return fetchVisiblePagePastBlocked(userVideosQuery.fetchNextPage, userVideos, blockedPubkeys, isVideoVisible);
      }

      if (hashtag) {
        if (!hashtagVideosQuery.hasNextPage) return hashtagVideos;
        return fetchVisiblePagePastBlocked(hashtagVideosQuery.fetchNextPage, hashtagVideos, blockedPubkeys, isVideoVisible);
      }

      if (searchValue) {
        if (!searchVideosQuery.hasNextPage) return searchVideosForContext;
        return fetchVisiblePagePastBlocked(searchVideosQuery.fetchNextPage, searchVideosForContext, blockedPubkeys, isVideoVisible);
      }

      if (!hasPagedFeed || !feedHasNextPage) return feedVideos;
      return fetchVisiblePagePastBlocked(fetchNextFeedPage, feedVideos, blockedPubkeys, isVideoVisible);
    },
    isLoading,
    isLookupPending: singleVideoQuery.fetchStatus !== 'idle',
    isInitialLookupPending: Boolean(
      enabled
      && (distinguishNotFound || bareHexLookup)
      && singleVideoQuery.isPending
    ),
    isLookupFailed: Boolean(
      enabled && distinguishNotFound && !singleVideoQuery.isPending
      && !directVideo && !directPreservedRestrictions && !singleVideoQuery.data?.wasRemoved
    ),
    originalGone,
    retryLookup: !originalGone && canRetryLookup ? () => { void singleVideoQuery.refetch(); } : undefined,
    isDefinitiveNotFound: Boolean(
      enabled
      && distinguishNotFound
      && (singleVideoQuery.data?.status === 'not_found' || singleVideoQuery.data?.wasRemoved)
    ),
    error,
  };
}
