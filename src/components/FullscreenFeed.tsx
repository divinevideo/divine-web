// ABOUTME: Fullscreen TikTok-style vertical swipe video feed
// ABOUTME: Uses CSS scroll-snap for native momentum scrolling between videos

import { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { FullscreenVideoItem } from '@/components/FullscreenVideoItem';
import { useVideoPlayback } from '@/hooks/useVideoPlayback';
import { useVideoPrefetch } from '@/hooks/useVideoPrefetch';
import { useDeferredVideoMetrics } from '@/hooks/useDeferredVideoMetrics';
import { useOptimisticLike } from '@/hooks/useOptimisticLike';
import { useOptimisticRepost } from '@/hooks/useOptimisticRepost';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useLoginDialog } from '@/contexts/LoginDialogContext';
import { useToast } from '@/hooks/useToast';
import { useShortLinkShare } from '@/hooks/useShortLinkShare';
import { getVideoShareData } from '@/lib/shareUtils';
import { debugLog } from '@/lib/debug';
import { getVisiblePlaybackCount } from '@/lib/playbackCount';
import { supportsDivineVideoInteractions, type ParsedVideoData } from '@/types/video';

interface FullscreenFeedProps {
  videos: ParsedVideoData[];
  startIndex: number;
  onClose: () => void;
  onLoadMore?: () => void;
  hasMore?: boolean;
  autoAdvance?: boolean;
  onVideoChange?: (videoId: string) => void;
}

const FULLSCREEN_RENDER_WINDOW = 1;

// Wrapper component to provide metrics for each video
function FullscreenVideoWithMetrics({
  video,
  index: _index,
  isActive,
  onBack,
  onEnded,
  onPlaybackStarted,
  loopPlayback = true,
}: {
  video: ParsedVideoData;
  index: number;
  isActive: boolean;
  onBack: () => void;
  onEnded?: () => void;
  onPlaybackStarted?: () => void;
  loopPlayback?: boolean;
}) {
  const { t } = useTranslation();
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const { share, prepare } = useShortLinkShare();
  const { toggleLike } = useOptimisticLike();
  const { toggleRepost } = useOptimisticRepost();
  const { openLoginDialog } = useLoginDialog();

  // Only load per-video metrics and interactions for the active fullscreen video
  const { socialMetrics, userInteractions } = useDeferredVideoMetrics({
    enabled: isActive && supportsDivineVideoInteractions(video),
    videoId: video.id,
    videoPubkey: video.pubkey,
    vineId: video.vineId,
    userPubkey: user?.pubkey,
    delay: 0,
    immediate: true,
  });

  const handleLike = async () => {
    if (!user) {
      openLoginDialog();
      return;
    }

    debugLog('Fullscreen: Toggle like for video:', video.id);
    await toggleLike({
      videoId: video.id,
      videoPubkey: video.pubkey,
      vineId: video.vineId,
      userPubkey: user.pubkey,
      isCurrentlyLiked: userInteractions.data?.hasLiked || false,
      currentLikeEventId: userInteractions.data?.likeEventId || null,
    });
  };

  const handleRepost = async () => {
    if (!user) {
      openLoginDialog();
      return;
    }

    if (!video.vineId) {
      toast({
        title: t('fullscreenFeed.repostBlockedTitle'),
        description: t('fullscreenFeed.repostBlockedDescription'),
        variant: 'destructive',
      });
      return;
    }

    debugLog('Fullscreen: Toggle repost for video:', video.id);
    await toggleRepost({
      videoId: video.id,
      videoPubkey: video.pubkey,
      vineId: video.vineId,
      userPubkey: user.pubkey,
      isCurrentlyReposted: userInteractions.data?.hasReposted || false,
      currentRepostEventId: userInteractions.data?.repostEventId || null,
    });
  };

  const handleShare = () => share(getVideoShareData(video));

  const handleDownload = async () => {
    if (!video.videoUrl) {
      toast({
        title: t('fullscreenFeed.downloadMissingTitle'),
        description: t('fullscreenFeed.downloadMissingDescription'),
        variant: 'destructive',
      });
      return;
    }

    try {
      const response = await fetch(video.videoUrl);
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${video.title || video.id}.mp4`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);

      toast({
        title: t('fullscreenFeed.downloadingTitle'),
        description: t('fullscreenFeed.downloadingDescription'),
      });
    } catch {
      window.open(video.videoUrl, '_blank');
    }
  };

  const loopCount = video.isVineMigrated
    ? (video.loopCount ?? 0)
    : Math.max(video.loopCount ?? 0, socialMetrics.data?.loopCount ?? 0);
  const viewStartCount = Math.max(video.divineViewCount ?? 0, socialMetrics.data?.viewCount ?? 0);
  const displayCount = getVisiblePlaybackCount({
    isVineMigrated: video.isVineMigrated,
    loopCount,
    viewStartCount,
  });
  const videoForItem = useMemo(
    () => loopCount !== (video.loopCount ?? 0)
      ? { ...video, loopCount }
      : video,
    [loopCount, video]
  );

  return (
    <FullscreenVideoItem
      video={videoForItem}
      isActive={isActive}
      onBack={onBack}
      onLike={handleLike}
      onRepost={handleRepost}
      onShare={handleShare}
      onShareIntent={() => { void prepare(getVideoShareData(video).url); }}
      onDownload={handleDownload}
      isLiked={userInteractions.data?.hasLiked || false}
      isReposted={userInteractions.data?.hasReposted || false}
      likeCount={(video.likeCount ?? 0) + (socialMetrics.data?.likeCount ?? 0)}
      repostCount={(video.repostCount ?? 0) + (socialMetrics.data?.repostCount ?? 0)}
      commentCount={(video.commentCount ?? 0) + (socialMetrics.data?.commentCount ?? 0)}
      viewCount={displayCount}
      onEnded={onEnded}
      onPlaybackStarted={onPlaybackStarted}
      loopPlayback={loopPlayback}
      playbackId={`fullscreen:${video.id}`}
    />
  );
}

export function FullscreenFeed({
  videos,
  startIndex,
  onClose,
  onLoadMore,
  hasMore,
  autoAdvance = false,
  onVideoChange,
}: FullscreenFeedProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [currentIndex, setCurrentIndex] = useState(startIndex);
  const [mounted, setMounted] = useState(false);
  const [lastPlayedVideoId, setLastPlayedVideoId] = useState<string | null>(null);
  const [awaitingNextPage, setAwaitingNextPage] = useState(false);
  const { setGlobalMuted, globalMuted, setVisibilitySuspended } = useVideoPlayback();
  const previousMutedState = useRef(globalMuted);
  const onVideoChangeRef = useRef(onVideoChange);
  const lastReportedVideoIdRef = useRef<string>();
  const scrollToIndex = useCallback((index: number, behavior: ScrollBehavior = 'instant') => {
    const targetElement = containerRef.current?.children[index] as HTMLElement | undefined;
    targetElement?.scrollIntoView({ behavior });
  }, []);

  useEffect(() => {
    onVideoChangeRef.current = onVideoChange;
  }, [onVideoChange]);

  // Suspend background feed IntersectionObserver switching while fullscreen owns playback
  useEffect(() => {
    setVisibilitySuspended?.(true);
    return () => {
      setVisibilitySuspended?.(false);
    };
  }, [setVisibilitySuspended]);

  // Warm the next upcoming fullscreen videos into the HTTP cache once playback begins
  const activeVideoId = videos[currentIndex]?.id ?? null;
  useVideoPrefetch(activeVideoId, videos, { prefetchVideos: activeVideoId !== null && lastPlayedVideoId === activeVideoId });


  // Unmute when entering fullscreen, restore on exit
  useEffect(() => {
    // Store previous state and unmute
    previousMutedState.current = globalMuted;
    setGlobalMuted(false);

    return () => {
      // Restore previous mute state when exiting fullscreen
      setGlobalMuted(previousMutedState.current);
    };
  }, []); // Only run on mount/unmount

  // Mount animation
  useEffect(() => {
    setMounted(true);
    // Lock body scroll when fullscreen is open
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  // Scroll to start index on mount
  useEffect(() => {
    if (containerRef.current && mounted) {
      scrollToIndex(startIndex, 'instant');
    }
  }, [mounted, scrollToIndex, startIndex]);

  useEffect(() => {
    const activeVideo = videos[currentIndex];
    if (!activeVideo) {
      return;
    }

    if (lastReportedVideoIdRef.current === activeVideo.id) {
      return;
    }

    lastReportedVideoIdRef.current = activeVideo.id;
    onVideoChangeRef.current?.(activeVideo.id);
  }, [currentIndex, videos]);

  // Handle scroll to detect current video
  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;

    const container = containerRef.current;
    const scrollTop = container.scrollTop;
    const viewportHeight = container.clientHeight;

    // Calculate which video is most visible
    const newIndex = Math.round(scrollTop / viewportHeight);

    if (newIndex !== currentIndex && newIndex >= 0 && newIndex < videos.length) {
      setCurrentIndex(newIndex);

      // Load more videos when near the end
      if (!awaitingNextPage && hasMore && onLoadMore && newIndex >= videos.length - 3) {
        onLoadMore();
      }
    }
  }, [awaitingNextPage, currentIndex, videos.length, hasMore, onLoadMore]);

  useEffect(() => {
    if (!awaitingNextPage || currentIndex >= videos.length - 1) {
      return;
    }

    setAwaitingNextPage(false);
    setCurrentIndex(index => Math.min(index + 1, videos.length - 1));
    scrollToIndex(currentIndex + 1);
  }, [awaitingNextPage, currentIndex, scrollToIndex, videos.length]);

  const handleAdvance = useCallback(() => {
    if (!autoAdvance) {
      return;
    }

    if (currentIndex < videos.length - 1) {
      setCurrentIndex(index => Math.min(index + 1, videos.length - 1));
      scrollToIndex(currentIndex + 1);
      return;
    }

    if (hasMore && onLoadMore && !awaitingNextPage) {
      setAwaitingNextPage(true);
      onLoadMore();
    }
  }, [autoAdvance, awaitingNextPage, currentIndex, hasMore, onLoadMore, scrollToIndex, videos.length]);

  // Handle keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented || e.isComposing ||
        (e.target instanceof HTMLElement && (
          e.target.isContentEditable || e.target.closest('input, textarea, select, [role="dialog"], [role="textbox"]')
        ))
      ) {
        return;
      }
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowDown' || e.key === 'j') {
        // Next video
        if (currentIndex < videos.length - 1) {
          e.preventDefault();
          const nextIndex = currentIndex + 1;
          setCurrentIndex(nextIndex);
          scrollToIndex(nextIndex, 'instant');
          if (!awaitingNextPage && hasMore && onLoadMore && nextIndex >= videos.length - 3) {
            onLoadMore();
          }
        }
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        // Previous video
        if (currentIndex > 0) {
          e.preventDefault();
          const prevIndex = currentIndex - 1;
          setCurrentIndex(prevIndex);
          scrollToIndex(prevIndex, 'instant');
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [awaitingNextPage, currentIndex, hasMore, onClose, onLoadMore, scrollToIndex, videos.length]);

  // Portal content
  const content = (
    <div
      className={`fixed inset-0 z-[100] bg-black transition-opacity duration-200 ${
        mounted ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <div
        ref={containerRef}
        className="h-screen w-full overflow-y-scroll snap-y snap-mandatory scrollbar-hide"
        onScroll={handleScroll}
        style={{
          scrollbarWidth: 'none',
          msOverflowStyle: 'none',
        }}
      >
        {videos.map((video, index) => (
          Math.abs(index - currentIndex) <= FULLSCREEN_RENDER_WINDOW ? (
            <FullscreenVideoWithMetrics
              key={video.id}
              video={video}
              index={index}
              isActive={index === currentIndex}
              onBack={onClose}
              onEnded={handleAdvance}
              onPlaybackStarted={() => setLastPlayedVideoId(video.id)}
              loopPlayback={!autoAdvance}
            />
          ) : (
            <div
              key={video.id}
              className="h-screen w-full snap-start snap-always relative bg-black flex items-center justify-center"
              data-testid={`fullscreen-placeholder-${video.id}`}
            />
          )
        ))}
      </div>
    </div>
  );

  // Render as portal to escape any parent stacking contexts
  return createPortal(content, document.body);
}
