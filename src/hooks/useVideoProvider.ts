// ABOUTME: Unified video provider hook that selects between Funnelcake and WebSocket
// ABOUTME: Uses an explicit support matrix so unsupported feeds never collapse into generic queries

import { useCallback, useMemo } from 'react';
import { useAppContext } from '@/hooks/useAppContext';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { useInfiniteVideos } from '@/hooks/useInfiniteVideos';
import { useResolvedRelayCapabilities } from '@/hooks/useRelayCapabilities';
import { useInfiniteVideosFunnelcake, type FunnelcakeFeedType, type PopularPeriod, type PopularSource } from '@/hooks/useInfiniteVideosFunnelcake';
import { useFeaturedTabVideos } from '@/hooks/useFeaturedTabVideos';
import { useFeedBlocklist } from '@/hooks/useFeedBlocklist';
import { FEED_PAGE_SIZE, mapToFunnelcakeSortMode } from '@/config/feed';
import { filterBlockedVideoPages } from '@/lib/blocklistFilter';
import { countFetchedVideos } from '@/lib/feedPagination';
import { hasFunnelcake, getFunnelcakeUrl } from '@/config/relays';
import { debugLog } from '@/lib/debug';
import type { RelayCapabilities } from '@/lib/relayCapabilities';
import type { SortMode } from '@/types/nostr';

// Feed types that can be provided
export type VideoFeedType = 'discovery' | 'home' | 'trending' | 'hashtag' | 'profile' | 'recent' | 'classics' | 'foryou' | 'category' | 'popular' | 'featured';
type WebsocketVideoFeedType = 'discovery' | 'home' | 'trending' | 'hashtag' | 'profile' | 'recent';

interface UseVideoProviderOptions {
  feedType: VideoFeedType;
  sortMode?: SortMode;
  popularSource?: PopularSource;
  popularPeriod?: PopularPeriod;
  hashtag?: string;
  category?: string;
  featuredTabId?: string;
  pubkey?: string;
  pageSize?: number;
  /** Keep moderated tiles if an optional creator preview continuation fails. */
  creatorPreview?: boolean;
  enabled?: boolean;
}

interface VideoProviderResult {
  data: ReturnType<typeof useInfiniteVideos>['data'];
  fetchNextPage: () => void;
  hasNextPage: boolean | undefined;
  isLoading: boolean;
  isFetchingNextPage: boolean;
  error: Error | null;
  refetch: () => void;
  /**
   * Rows fetched across every loaded page, as the API returned them — before
   * transform failures, dedup, and block filtering take any of them out.
   * Infinite-scroll triggers must key off this rather than the rendered length,
   * which can stay flat when a page collapses and would stall pagination.
   */
  fetchedCount: number;
  // Additional metadata
  dataSource: 'funnelcake' | 'websocket';
  apiUrl?: string;
}

interface VideoSourceDecision {
  dataSource: 'funnelcake' | 'websocket';
  apiUrl?: string;
  websocketFeedType?: WebsocketVideoFeedType;
  reason: string;
}

function canServeFeedViaFunnelcake(feedType: VideoFeedType): boolean {
  switch (feedType) {
    case 'discovery':
    case 'home':
    case 'trending':
    case 'hashtag':
    case 'profile':
    case 'recent':
    case 'classics':
    case 'foryou':
    case 'category':
    case 'popular':
    case 'featured':
      return true;
  }
}

/**
 * Map VideoFeedType to FunnelcakeFeedType
 */
function mapToFunnelcakeFeedType(feedType: VideoFeedType): FunnelcakeFeedType {
  switch (feedType) {
    case 'discovery':
      return 'trending';
    case 'classics':
      return 'classics';
    case 'trending':
      return 'trending';
    case 'recent':
      return 'recent';
    case 'hashtag':
      return 'hashtag';
    case 'profile':
      return 'profile';
    case 'home':
      return 'home';
    case 'foryou':
      return 'recommendations';
    case 'category':
      return 'category';
    case 'popular':
      return 'popular';
    default:
      return 'trending';
  }
}

function mapToWebsocketFeedType(feedType: VideoFeedType): WebsocketVideoFeedType | undefined {
  switch (feedType) {
    case 'discovery':
    case 'home':
    case 'trending':
    case 'hashtag':
    case 'profile':
    case 'recent':
      return feedType;
    default:
      return undefined;
  }
}

export function canServeFeedViaWebsocket(
  feedType: VideoFeedType,
  sortMode: SortMode | undefined,
  capabilities: Pick<RelayCapabilities, 'supportsVideoSorts'>
): boolean {
  switch (feedType) {
    case 'classics':
    case 'foryou':
    case 'category':
    case 'popular':
    case 'featured':
      return false;

    case 'discovery':
    case 'trending':
      return !sortMode || capabilities.supportsVideoSorts;

    case 'recent':
    case 'hashtag':
    case 'profile':
    case 'home':
      return true;
  }
}

export function chooseVideoDataSource({
  feedType,
  sortMode,
  relayUrl,
  relayCapabilities,
}: {
  feedType: VideoFeedType;
  sortMode?: SortMode;
  relayUrl: string;
  relayCapabilities: RelayCapabilities;
}): VideoSourceDecision {
  const relayHasFunnelcake = hasFunnelcake(relayUrl);
  const relayFunnelcakeUrl = getFunnelcakeUrl(relayUrl) || undefined;
  const websocketFeedType = mapToWebsocketFeedType(feedType);
  const websocketSupported = websocketFeedType
    ? canServeFeedViaWebsocket(feedType, sortMode, relayCapabilities)
    : false;
  const apiUrl = relayFunnelcakeUrl || getFunnelcakeBaseUrl();

  // Feed reads prefer Funnelcake REST. Keep a websocket route available as a
  // recovery path for feeds the selected relay can still serve directly.
  if (canServeFeedViaFunnelcake(feedType) && apiUrl) {
    return {
      dataSource: 'funnelcake',
      apiUrl,
      websocketFeedType: websocketSupported ? (websocketFeedType ?? undefined) : undefined,
      reason: relayHasFunnelcake
        ? 'prefer-selected-relay-funnelcake-rest-api'
        : 'prefer-canonical-funnelcake-rest-api',
    };
  }

  if (websocketFeedType && websocketSupported) {
    return {
      dataSource: 'websocket',
      websocketFeedType,
      reason: 'relay-websocket-supports-feed',
    };
  }

  return {
    dataSource: 'websocket',
    websocketFeedType: websocketFeedType || 'recent',
    reason: 'websocket-last-resort',
  };
}

/**
 * Unified video provider hook
 *
 * Automatically selects the best data source:
 * 1. Prefer Funnelcake REST for feed reads
 * 2. Use the selected relay's Funnelcake host when available
 * 3. Fall back to Divine's canonical Funnelcake when the selected relay has no REST endpoint
 * 4. Only use WebSocket after a Funnelcake failure
 *
 * The hook exposes `dataSource` to indicate which backend is being used.
 */
export function useVideoProvider({
  feedType,
  sortMode,
  popularSource,
  popularPeriod,
  hashtag,
  category,
  featuredTabId,
  pubkey,
  pageSize = FEED_PAGE_SIZE,
  creatorPreview = false,
  enabled = true,
}: UseVideoProviderOptions): VideoProviderResult {
  const { config } = useAppContext();
  const relayUrl = config.relayUrl;
  const isFeaturedFeed = feedType === 'featured';
  const funnelcakeApiUrl = getFunnelcakeUrl(relayUrl) || getFunnelcakeBaseUrl();
  const prefersFunnelcake = canServeFeedViaFunnelcake(feedType) && !!funnelcakeApiUrl;

  // Funnelcake query (enabled only when prefersFunnelcake is true)
  const funnelcakeQuery = useInfiniteVideosFunnelcake({
    feedType: mapToFunnelcakeFeedType(feedType),
    apiUrl: funnelcakeApiUrl,
    sortMode: mapToFunnelcakeSortMode(sortMode),
    popularSource,
    popularPeriod,
    hashtag,
    category,
    pubkey,
    pageSize,
    enabled: enabled && prefersFunnelcake && !isFeaturedFeed,
  });

  const featuredQuery = useFeaturedTabVideos({
    configId: featuredTabId,
    apiUrl: funnelcakeApiUrl,
    pageSize,
    enabled: enabled && prefersFunnelcake && isFeaturedFeed && !!featuredTabId,
  });

  // A failed profile continuation still has moderated results. Keep those
  // visible instead of replacing them with a new relay feed.
  const keepProfilePage = creatorPreview && feedType === 'profile' && funnelcakeQuery.isFetchNextPageError
    && !!funnelcakeQuery.data?.pages.length;
  const needsFallback = !!funnelcakeQuery.error && !keepProfilePage;

  // Skip the NIP-11 HTTP capability probe while Funnelcake is serving the feed
  // cleanly; optimistic defaults are still returned, and live detection runs if
  // Funnelcake cannot serve the feed or errors and WebSocket fallback is needed.
  const shouldDetectRelayCapabilities =
    enabled && (!canServeFeedViaFunnelcake(feedType) || (!isFeaturedFeed && needsFallback));
  const relayCapabilities = useResolvedRelayCapabilities(relayUrl, {
    enabled: shouldDetectRelayCapabilities,
  });

  const decision = chooseVideoDataSource({
    feedType,
    sortMode,
    relayUrl,
    relayCapabilities,
  });

  const shouldUseFunnelcake = decision.dataSource === 'funnelcake';

  debugLog(`[useVideoProvider] Feed: ${feedType}, Relay: ${relayUrl}, Source: ${decision.dataSource}, Reason: ${decision.reason}`);

  const shouldEnableWebsocket =
    enabled &&
    !isFeaturedFeed &&
    !!decision.websocketFeedType &&
    (!shouldUseFunnelcake || needsFallback);

  const websocketQuery = useInfiniteVideos({
    feedType: decision.websocketFeedType || 'recent',
    sortMode,
    hashtag,
    pubkey,
    pageSize,
    enabled: shouldEnableWebsocket,
  });

  const usingWebsocketFallback = shouldUseFunnelcake && needsFallback && !!decision.websocketFeedType && !isFeaturedFeed;
  const activeQuery = usingWebsocketFallback
    ? websocketQuery
    : (isFeaturedFeed ? featuredQuery : (shouldUseFunnelcake ? funnelcakeQuery : websocketQuery));
  const activeDataSource = usingWebsocketFallback
    ? 'websocket'
    : (shouldUseFunnelcake ? 'funnelcake' : 'websocket');

  // Per-viewer block/mute filtering (divine-web#399). Funnelcake REST applies
  // platform moderation only, so blocked/muted authors are dropped here at the
  // hook boundary — every feed surface (hashtag/discovery/profile/home)
  // inherits it. Pagination cursors are unaffected: they derive from the
  // unfiltered pages inside the underlying query hooks.
  const blockedPubkeys = useFeedBlocklist();
  const rawData = activeQuery.data;
  const filteredData = useMemo(
    () => filterBlockedVideoPages(rawData, blockedPubkeys),
    [rawData, blockedPubkeys]
  );
  // Counted from the unfiltered pages on purpose (divine-web#380).
  const fetchedCount = useMemo(() => countFetchedVideos(rawData?.pages), [rawData]);
  // Skip only while a next page is already loading. `cancelRefetch: false` would
  // also skip during a background refetch, and InfiniteScroll never calls next()
  // again until dataLength grows, so the feed would stall on its loader.
  const { fetchNextPage: fetchActiveNextPage, isFetchingNextPage } = activeQuery;
  const fetchNextPage = useCallback(
    () => (isFetchingNextPage ? undefined : fetchActiveNextPage()),
    [fetchActiveNextPage, isFetchingNextPage]
  );

  return {
    data: filteredData,
    fetchedCount,
    fetchNextPage,
    hasNextPage: activeQuery.hasNextPage,
    isLoading: activeQuery.isLoading,
    isFetchingNextPage,
    error: activeQuery.error,
    refetch: activeQuery.refetch,
    dataSource: activeDataSource,
    apiUrl: shouldUseFunnelcake ? decision.apiUrl : undefined,
  };
}

/**
 * Hook to check if current relay supports Funnelcake
 */
export function useFunnelcakeSupport(): {
  supported: boolean;
  apiUrl: string;
  enabled: boolean;
} {
  const { config } = useAppContext();
  const relayUrl = config.relayUrl;

  const funnelcakeUrl = getFunnelcakeUrl(relayUrl) || getFunnelcakeBaseUrl();
  const supported = true;
  const enabled = true;

  return {
    supported,
    apiUrl: funnelcakeUrl,
    enabled,
  };
}
