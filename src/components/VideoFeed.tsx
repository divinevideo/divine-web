// ABOUTME: Video feed component for displaying scrollable lists of videos with infinite scroll
// ABOUTME: Uses video provider hook with automatic Funnelcake/WebSocket selection

import { usePageContentReady } from '@/hooks/usePageContentReady';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { performanceMonitor } from '@/lib/performanceMonitoring';
import { VideoCamera as Video, CircleNotch as Loader2, Play } from '@phosphor-icons/react';
import { VideoCardWithMetrics } from '@/components/VideoCardWithMetrics';
import { MobileAppLink } from '@/components/MobileAppLink';
import { VideoGrid } from '@/components/VideoGrid';
const AddToListDialog = lazy(() =>
  import('@/components/AddToListDialog').then((m) => ({ default: m.AddToListDialog }))
);
import { useVideoProvider } from '@/hooks/useVideoProvider';
import { FEED_PAGE_SIZE } from '@/config/feed';
import { useBatchedAuthors } from '@/hooks/useBatchedAuthors';
import { useContentModeration } from '@/hooks/useModeration';
import { useAgeRestrictedPreference } from '@/hooks/useAgeRestrictedPreference';
import { useFeedPerformanceInstrumentation } from '@/hooks/useFeedPerformanceInstrumentation';
import { useProofModeEnrichment } from '@/hooks/useProofModeEnrichment';
import { Card, CardContent, type CardAccent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import InfiniteScroll from 'react-infinite-scroll-component';
import type { ParsedVideoData } from '@/types/video';
import { debugLog, debugWarn } from '@/lib/debug';
import type { SortMode } from '@/types/nostr';
import { useSubdomainNavigate } from '@/hooks/useSubdomainNavigate';
import { useCallback } from 'react';
import { useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import { useVideoPlayback } from '@/hooks/useVideoPlayback';
import { useVideoPrefetch } from '@/hooks/useVideoPrefetch';
import { useCompilationFullscreen } from '@/hooks/useCompilationFullscreen';
import { buildCompilationPlaybackUrl } from '@/lib/compilationPlayback';
import type { PopularPeriod, PopularSource } from '@/hooks/useInfiniteVideosFunnelcake';
import { trackEvent } from '@/lib/analytics';
import { readWatchedVideos } from '@/lib/watchHistory';
import { videoAddress } from '@/lib/videoAddress';

type ViewMode = 'feed' | 'grid';

interface VideoFeedProps {
  feedType?: 'discovery' | 'home' | 'trending' | 'hashtag' | 'profile' | 'recent' | 'classics' | 'foryou' | 'category' | 'popular' | 'featured';
  hashtag?: string;
  category?: string;
  featuredTabId?: string;
  pubkey?: string;
  limit?: number;
  sortMode?: SortMode; // NIP-50 sort mode (hot, top, rising, controversial)
  popularSource?: PopularSource;
  popularPeriod?: PopularPeriod;
  unwatchedOnly?: boolean;
  watchHistoryScope?: string;
  viewMode?: ViewMode; // Display mode: feed (full cards) or grid (thumbnails)
  className?: string;
  verifiedOnly?: boolean; // Filter to show only ProofMode verified videos
  mode?: 'auto-play' | 'thumbnail'; // Display mode for video cards
  /**
   * Brand accent color applied to each VideoCard's offset shadow.
   * Used to give each feed type a distinct visual identity
   * (e.g. pink = trending, violet = classics). Defaults to green.
   */
  accent?: CardAccent;
  'data-testid'?: string;
  'data-hashtag-testid'?: string;
  'data-profile-testid'?: string;
}

export function VideoFeed({
  feedType = 'discovery',
  hashtag,
  category,
  featuredTabId,
  pubkey,
  limit = FEED_PAGE_SIZE, // Smaller first page improves initial paint on REST-backed feeds
  sortMode,
  popularSource,
  popularPeriod,
  unwatchedOnly = false,
  watchHistoryScope,
  viewMode = 'feed',
  className,
  verifiedOnly = false,
  mode = 'auto-play',
  accent,
  'data-testid': testId,
  'data-hashtag-testid': hashtagTestId,
  'data-profile-testid': profileTestId,
}: VideoFeedProps) {
  const { t } = useTranslation();
  const location = useLocation();
  const [showCommentsForVideo, setShowCommentsForVideo] = useState<string | null>(null);
  const [showListDialog, setShowListDialog] = useState<{ videoId: string; videoPubkey: string } | null>(null);
  const [lastPlayedVideoId, setLastPlayedVideoId] = useState<string | null>(null);
  const [firstPlayedVideoId, setFirstPlayedVideoId] = useState<string | null>(null);
  const mountTimeRef = useRef<number | null>(null);
  // The impression effect re-runs on every appended page; this keeps the
  // featured-tab event to one per feed mount, like trackInitialRender.
  const featuredImpressionSentRef = useRef<string | null>(null);

  const { checkContent } = useContentModeration();
  const { hideAgeRestricted, setHideAgeRestricted, shouldHideVideo } = useAgeRestrictedPreference();
  const navigate = useSubdomainNavigate();
  const { enterFullscreen } = useFullscreenFeed();

  // Use video provider hook - automatically selects Funnelcake or WebSocket
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isLoading,
    isFetchingNextPage,
    error,
    refetch,
    fetchedCount,
    dataSource,
  } = useVideoProvider({
    feedType,
    hashtag,
    category,
    featuredTabId,
    pubkey,
    pageSize: limit,
    sortMode,
    popularSource,
    popularPeriod,
  });
  const { feedRootRef, trackInitialRender, trackFirstPlayback } = useFeedPerformanceInstrumentation({
    feedType,
    dataSource,
    sortMode,
    verifiedOnly,
  });

  // Log data source for debugging
  useEffect(() => {
    debugLog(`[VideoFeed] Using ${dataSource} for ${feedType} feed`);
  }, [dataSource, feedType]);

  // Flatten all pages into single array, deduplicating by pubkey:kind:d-tag
  // (addressable event key per NIP-33, not just event ID)
  const dedupedVideos = useMemo(() => {
    const videos = data?.pages.flatMap(page => page.videos) ?? [];
    const seen = new Set<string>();
    return videos.filter(video => {
      const key = `${video.pubkey}:${video.kind}:${video.vineId || video.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [data]);

  // Enrich Funnelcake feed videos with ProofMode data via WebSocket
  // Feed videos from REST API don't have event tags, so proofMode is always undefined
  const allVideos = useProofModeEnrichment(dedupedVideos);
  const navigationIndices = useMemo(() => new Map(allVideos.map((video, index) => [video.id, index])), [allVideos]);

  // Filter videos based on mute list and verification status
  const moderationVideos = useMemo(() => {
    if (!allVideos || allVideos.length === 0) return [];

    return allVideos.filter(video => {
      // Check moderation filters
      const moderationResult = checkContent({
        pubkey: video.pubkey,
        eventId: video.id,
        hashtags: video.hashtags,
        text: video.content
      });

      // Filter out muted content
      if (moderationResult.shouldFilter) {
        return false;
      }

      // Filter for verified-only if enabled
      if (verifiedOnly) {
        return video.proofMode &&
               (video.proofMode.level === 'verified_mobile' ||
                video.proofMode.level === 'verified_web' ||
                video.proofMode.level === 'basic_proof');
      }

      return true;
    });
  }, [allVideos, checkContent, verifiedOnly]);
  const watchedVideos = useMemo(() => unwatchedOnly ? readWatchedVideos(watchHistoryScope) : new Set<string>(), [unwatchedOnly, watchHistoryScope]);
  const shownVideos = useMemo(() => moderationVideos.filter(video => !shouldHideVideo(video)), [moderationVideos, shouldHideVideo]);
  const filteredVideos = useMemo(() => shownVideos.filter(video => !watchedVideos.has(videoAddress(video))), [shownVideos, watchedVideos]);

  // A page counts as skippable only when watch history emptied it: nothing on it
  // is visible, and history hid at least one video every other filter allowed.
  // Pages emptied by other filters (e.g. Human Made) wait for the explicit
  // next-page control instead of chaining through the catalog.
  // Only videos the page added count: offset paging can repeat an earlier
  // page's video, which neither keeps this page visible nor was hidden here.
  const lastPageEmptiedByHistory = useMemo(() => {
    const pages = data?.pages ?? [];
    const lastPage = pages[pages.length - 1];
    if (!unwatchedOnly || !lastPage) return false;
    const earlier = new Set(pages.slice(0, -1).flatMap(page => page.videos.map(videoAddress)));
    const added = lastPage.videos.map(videoAddress).filter(address => !earlier.has(address));
    const visible = new Set(filteredVideos.map(videoAddress));
    const shown = new Set(shownVideos.map(videoAddress));
    return !added.some(address => visible.has(address)) &&
      added.some(address => shown.has(address) && watchedVideos.has(address));
  }, [unwatchedOnly, data, shownVideos, filteredVideos, watchedVideos]);

  useEffect(() => {
    if (!lastPageEmptiedByHistory || isLoading || isFetchingNextPage || error || !hasNextPage) return;
    void fetchNextPage();
  }, [lastPageEmptiedByHistory, isLoading, isFetchingNextPage, error, hasNextPage, fetchNextPage]);

  useEffect(() => {
    if (!isLoading && filteredVideos.length > 0) {
      trackInitialRender({
        renderedVideos: filteredVideos.length,
        totalVideos: allVideos.length,
      });

      if (
        feedType === 'featured' &&
        featuredTabId &&
        featuredImpressionSentRef.current !== featuredTabId
      ) {
        featuredImpressionSentRef.current = featuredTabId;
        trackEvent('featured_tab_video_impression', {
          featured_tab_id: featuredTabId,
          rendered_videos: filteredVideos.length,
        });
      }
    }
  }, [allVideos.length, featuredTabId, feedType, filteredVideos.length, isLoading, trackInitialRender]);

  // Track perceived first-render time for the Recent feed
  useEffect(() => {
    if (feedType === 'recent') {
      if (mountTimeRef.current === null) {
        mountTimeRef.current = performance.now();
      }
      if (!isLoading && filteredVideos.length > 0 && mountTimeRef.current !== null) {
        const duration = performance.now() - mountTimeRef.current;
        performanceMonitor.recordMetric('recent_feed_first_render', duration, {
          videos: filteredVideos.length,
        });
        console.log(`[Performance] Recent feed first render in ${duration.toFixed(0)}ms (${filteredVideos.length} videos)`);
        // Only measure once per mount
        mountTimeRef.current = null;
      }
    }
  }, [feedType, isLoading, filteredVideos.length]);

  // Collect all unique pubkeys for batched author fetching
  const authorPubkeys = useMemo(() => {
    if (moderationVideos.length === 0) return [];
    const pubkeys = new Set<string>();
    moderationVideos.forEach(video => {
      // Videos hidden by watch history never render, including every page
      // skipped automatically, so their authors aren't needed.
      if (watchedVideos.has(videoAddress(video))) return;
      pubkeys.add(video.pubkey);
      // Add all reposters' pubkeys
      if (video.reposts) {
        video.reposts.forEach(repost => pubkeys.add(repost.reposterPubkey));
      }
    });
    return Array.from(pubkeys);
  }, [moderationVideos, watchedVideos]);

  // Prefetch all authors in a single query
  useBatchedAuthors(authorPubkeys);

  // Prefetch upcoming media after the first video is actually playing.
  // FullscreenFeed runs its own prefetcher while open, so skip duplicate work here.
  const { activeVideoId } = useVideoPlayback();
  const feedActiveVideoId = activeVideoId?.startsWith('fullscreen:') ? null : activeVideoId;
  useVideoPrefetch(feedActiveVideoId, filteredVideos, {
    prefetchVideos: feedActiveVideoId !== null && lastPlayedVideoId === feedActiveVideoId,
  });

  // Auto-navigate to discovery if home feed is empty
  useEffect(() => {
    // Only navigate if we have empty filtered videos but we're done loading
    const noFilteredVideos = !filteredVideos || filteredVideos.length === 0;
    const allFiltered = allVideos && allVideos.length > 0 && filteredVideos.length === 0;
    if (!isLoading && feedType === 'home' && noFilteredVideos && !allFiltered) {
      navigate('/discovery/');
    }
  }, [isLoading, feedType, filteredVideos, allVideos, navigate]);

  // Log video data when it changes
  useEffect(() => {
    const filtered = filteredVideos.length;
    const total = allVideos.length;
    debugLog(`[VideoFeed] Feed type: ${feedType}, Videos: ${filtered} shown / ${total} total (${total - filtered} filtered)`);
    if (filteredVideos.length > 0) {
      debugLog('[VideoFeed] First few videos:', filteredVideos.slice(0, 3).map(v => ({
        id: v.id,
        videoUrl: v.videoUrl,
        thumbnailUrl: v.thumbnailUrl,
        hasUrl: !!v.videoUrl
      })));

      // Check if any videos are missing URLs
      const missingUrls = filteredVideos.filter(v => !v.videoUrl);
      if (missingUrls.length > 0) {
        debugWarn(`[VideoFeed] ${missingUrls.length} videos missing URLs`);
      }
    }
  }, [filteredVideos, allVideos, feedType]);

  // Check if we have videos but they're all filtered (before early return)
  const allFiltered = allVideos && allVideos.length > 0 && (!filteredVideos || filteredVideos.length === 0);
  const currentSurface = `${location.pathname}${location.search}`;
  const compilationUrl = filteredVideos.length > 0
    ? buildCompilationPlaybackUrl(currentSurface, {
        start: 0,
        extraParams: {
          sort: sortMode,
        },
      })
    : null;
  const compilationLauncher = compilationUrl ? (
    <div className="mb-4 flex justify-end">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => navigate(compilationUrl)}
        className="gap-2"
      >
        <Play className="h-4 w-4" />
        {t('common.playAll')}
      </Button>
    </div>
  ) : null;

  const showHiddenVideosControl = hideAgeRestricted ? (
    <Button
      type="button"
      variant="outline"
      onClick={() => setHideAgeRestricted(false)}
      className="mb-4"
    >
      {t('moderationSettings.showAgeRestrictedVideos')}
    </Button>
  ) : null;
  const recoveryPagingControl = hasNextPage && filteredVideos.length > 0 && (filteredVideos.length < moderationVideos.length || (unwatchedOnly && !!error)) ? (
    <Button type="button" variant="outline" disabled={isFetchingNextPage} aria-busy={isFetchingNextPage} onClick={() => void fetchNextPage()} className="mt-4">
      {isFetchingNextPage ? t('profilePage.loadingMore') : t('uiPagination.goToNext')}
    </Button>
  ) : null;

  // Redirect empty home feed to discovery (must be before ALL early returns)
  useEffect(() => {
    if (!isLoading && feedType === 'home' && !allFiltered && (!filteredVideos || filteredVideos.length === 0)) {
      navigate('/discovery/');
    }
  }, [isLoading, feedType, allFiltered, navigate, filteredVideos]);

  // Register videos for fullscreen mode
  useCompilationFullscreen({
    videos: filteredVideos,
    fetchNextPage,
    hasNextPage: hasNextPage ?? false,
  });

  // Stable callbacks for comment handling - MUST be before any early returns
  // to ensure hooks are called in the same order on every render
  const handleOpenComments = useCallback((video: ParsedVideoData) => {
    setShowCommentsForVideo(video.id);
  }, []);

  const handleCloseComments = useCallback(() => {
    setShowCommentsForVideo(null);
  }, []);

  // Enter fullscreen at a specific video index
  const handleEnterFullscreen = useCallback((index: number) => {
    enterFullscreen(filteredVideos, index);
  }, [filteredVideos, enterFullscreen]);

  const handlePlaybackStarted = useCallback((video: ParsedVideoData) => {
    setLastPlayedVideoId(video.id);
    setFirstPlayedVideoId((current) =>
      current && filteredVideos.some((visibleVideo) => visibleVideo.id === current) ? current : video.id
    );
    trackFirstPlayback({
      renderedVideos: filteredVideos.length,
      totalVideos: allVideos.length,
      videoId: video.id,
    });
  }, [allVideos.length, filteredVideos, trackFirstPlayback]);

  // With the unwatched filter on, a failed next page (automatic skip or scroll) must not
  // tear down cards already on screen; the next-page control lets the viewer retry.
  const blockingError = unwatchedOnly && filteredVideos.length > 0 ? null : error;

  usePageContentReady(isLoading || (!data && !error) ? null : blockingError ? 'error' : filteredVideos.length ? 'ready' : 'empty');

  // Loading state (initial load only)
  if (isLoading && !data) {
    return (
      <div
        ref={feedRootRef}
        className={`feed-root ${className || ''}`}
        data-testid={testId}
        data-hashtag-testid={hashtagTestId}
        data-profile-testid={profileTestId}
      >
        <div className="grid grid-cols-1 gap-6">
          {[...Array(3)].map((_, i) => (
            <Card key={i} className="overflow-hidden" data-testid="video-skeleton">
              <div className="flex items-center gap-3 p-4">
                <div className="h-10 w-10 rounded-2xl bg-muted animate-pulse" />
                <div className="space-y-2">
                  <div className="h-4 w-24 bg-muted rounded animate-pulse" />
                  <div className="h-3 w-16 bg-muted rounded animate-pulse" />
                </div>
              </div>
              <div className="aspect-square w-full bg-brand-light-green dark:bg-brand-dark-green flex items-center justify-center">
                <div className="relative w-12 h-12">
                  <div className="absolute inset-0 border-4 border-brand-light-green dark:border-brand-dark-green rounded-full" />
                  <div className="absolute inset-0 border-4 border-transparent border-t-primary rounded-full animate-spin" />
                </div>
              </div>
              <div className="p-4 space-y-2">
                <div className="h-4 w-full bg-muted rounded animate-pulse" />
                <div className="h-4 w-4/5 bg-muted rounded animate-pulse" />
              </div>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  // Error state
  if (blockingError) {
    return (
      <div
        ref={feedRootRef}
        className={`feed-root ${className || ''}`}
        data-testid={testId}
        data-hashtag-testid={hashtagTestId}
        data-profile-testid={profileTestId}
      >
        <Card className="border-destructive">
          <CardContent className="py-12 text-center">
            <p className="text-destructive mb-4">Failed to load videos</p>
            <button
              onClick={() => refetch()}
              className="text-primary hover:underline"
            >
              Try again
            </button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Empty state (check filteredVideos instead of allVideos)
  if (!filteredVideos || filteredVideos.length === 0) {
    // Check if we have videos but they're all filtered
    const allFiltered = allVideos && allVideos.length > 0 && filteredVideos.length === 0;
    // The unwatched copy applies only when history emptied the page: with
    // nothing loaded, history hid nothing and the usual empty state stands.
    const showUnwatchedEmptyCopy = lastPageEmptiedByHistory;

    return (
      <div
        ref={feedRootRef}
        className={`feed-root ${className || ''}`}
        data-testid={testId}
        data-hashtag-testid={hashtagTestId}
        data-profile-testid={profileTestId}
      >
        {showHiddenVideosControl}
        {hasNextPage && (
          <Button type="button" variant="outline" disabled={isFetchingNextPage} aria-busy={isFetchingNextPage} onClick={() => void fetchNextPage()} className="mb-4">
            {isFetchingNextPage ? t('profilePage.loadingMore') : t('uiPagination.goToNext')}
          </Button>
        )}
        <Card className="border-dashed border-2 border-brand-light-green dark:border-brand-dark-green bg-brand-light-green dark:bg-brand-dark-green">
          <CardContent className="py-16 px-8 text-center">
            <div className="max-w-md mx-auto space-y-6">
              {/* Show reclining Divine image for discovery/trending/classics feeds when no videos */}
              {(feedType === 'discovery' || feedType === 'trending' || feedType === 'classics') && !allFiltered && !showUnwatchedEmptyCopy ? (
                <>
                  <div className="mx-auto -mx-8 -mt-16">
                    <img
                      src="/divine_reclining.avif"
                      alt="Divine reclining"
                      className="w-full rounded-t-lg shadow-lg"
                    />
                  </div>
                  <div className="space-y-2 mt-6">
                    <p className="text-lg font-medium text-foreground">
                      Divine needs a rest
                    </p>
                    <p className="text-sm text-muted-foreground">
                      Check back soon for new videos
                    </p>
                    <p className="text-xs text-muted-foreground font-light italic mt-4">
                      Photo by Marcus Leatherdale
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div className="w-16 h-16 rounded-full bg-brand-light-green dark:bg-brand-dark-green flex items-center justify-center mx-auto">
                    <Video className="h-8 w-8 text-primary" />
                  </div>
                  <div className="space-y-2">
                    <p className="text-lg font-medium text-foreground">
                      {showUnwatchedEmptyCopy
                        ? t('discovery.noUnwatchedClassics')
                        : allFiltered
                        ? "All videos filtered"
                        : feedType === 'home'
                        ? "Your feed is empty"
                        : feedType === 'hashtag'
                        ? `No videos with #${hashtag}`
                        : feedType === 'profile'
                        ? "No videos yet"
                        : feedType === 'recent'
                        ? "No recent videos"
                        : "No videos found"}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {showUnwatchedEmptyCopy
                        ? t(hasNextPage ? 'discovery.findingUnwatchedClassics' : 'discovery.unwatchedClassicsEnd')
                        : allFiltered
                        ? "All videos from this feed match your filters. Adjust your viewing preferences in moderation settings to see them."
                        : feedType === 'home'
                        ? "Follow some creators to see their videos here!"
                        : feedType === 'hashtag'
                        ? "Be the first to post with this hashtag!"
                        : feedType === 'profile'
                        ? "Check back later for new content"
                        : "Check back soon for new videos"}
                    </p>
                  </div>
                </>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Reaching the cards with an error means a next page failed under Unwatched
  // only. InfiniteScroll keeps its loader up until dataLength changes, so drop
  // it while the next-page control offers the retry.
  const showScrollLoader = !error;

  // Only create VideoCard components for videos in the visible range
  // Use infinite scroll component for smooth pagination
  // Grid mode uses VideoGrid component for thumbnail display
  if (viewMode === 'grid') {
    return (
      <div
        ref={feedRootRef}
        className={`feed-root ${className || ''}`}
        data-testid={testId}
        data-hashtag-testid={hashtagTestId}
        data-profile-testid={profileTestId}
      >
        {showHiddenVideosControl}
        {compilationLauncher}
        <InfiniteScroll
          dataLength={fetchedCount}
          next={fetchNextPage}
          hasMore={hasNextPage ?? false}
          loader={showScrollLoader ? (
            <div className="h-16 flex items-center justify-center col-span-full">
              <div className="flex items-center gap-3">
                <Loader2 className="h-8 w-8 animate-spin text-primary" />
                <span className="text-sm text-muted-foreground">Loading more videos...</span>
              </div>
            </div>
          ) : null}
          endMessage={
            filteredVideos.length > 10 ? (
              <div className="py-8 text-center text-sm text-muted-foreground col-span-full">
                <p>You've reached the end</p>
              </div>
            ) : null
          }
        >
          <VideoGrid
            videos={filteredVideos}
            navigationIndices={navigationIndices}
            loading={false}
            navigationContext={{
              source: feedType,
              hashtag,
              pubkey,
              featuredTabId,
            }}
          />
        </InfiniteScroll>
        {recoveryPagingControl}

        {/* Add to List Dialog */}
        {showListDialog && (
          <Suspense fallback={null}>
            <AddToListDialog
              videoId={showListDialog.videoId}
              videoPubkey={showListDialog.videoPubkey}
              open={true}
              onClose={() => setShowListDialog(null)}
            />
          </Suspense>
        )}
      </div>
    );
  }

  // Feed mode uses full VideoCard components
  return (
    <div
      ref={feedRootRef}
      className={className}
      data-testid={testId}
      data-hashtag-testid={hashtagTestId}
      data-profile-testid={profileTestId}
    >
      {showHiddenVideosControl}
      {compilationLauncher}
      <InfiniteScroll
        dataLength={fetchedCount}
        next={fetchNextPage}
        hasMore={hasNextPage ?? false}
        loader={showScrollLoader ? (
          <div className="h-16 flex items-center justify-center">
            <div className="flex items-center gap-3">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
              <span className="text-sm text-muted-foreground">Loading more videos...</span>
            </div>
          </div>
        ) : null}
        endMessage={
          filteredVideos.length > 10 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              <p>You've reached the end</p>
            </div>
          ) : null
        }
      >
        <div className="grid grid-cols-1 gap-6">
          {filteredVideos.map((video, index) => (
            <div key={video.id}>
              <VideoCardWithMetrics
                video={video}
                index={index}
                navigationIndex={navigationIndices.get(video.id)}
                mode={mode}
                isPriority={index === 0}
                skipStatsFetch={dataSource === 'funnelcake' && feedType !== 'profile'}
                showComments={showCommentsForVideo === video.id}
                onOpenComments={() => handleOpenComments(video)}
                onCloseComments={handleCloseComments}
                onEnterFullscreen={() => handleEnterFullscreen(index)}
                onPlaybackStarted={() => handlePlaybackStarted(video)}
                accent={accent}
                navigationContext={{
                  source: feedType,
                  hashtag,
                  pubkey,
                  featuredTabId,
                }}
              />
              {firstPlayedVideoId === video.id && <MobileAppLink />}
            </div>
          ))}
        </div>
      </InfiniteScroll>
      {recoveryPagingControl}

      {/* Add to List Dialog */}
      {showListDialog && (
        <Suspense fallback={null}>
          <AddToListDialog
            videoId={showListDialog.videoId}
            videoPubkey={showListDialog.videoPubkey}
            open={true}
            onClose={() => setShowListDialog(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
