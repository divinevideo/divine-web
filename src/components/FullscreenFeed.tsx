// ABOUTME: Fullscreen TikTok-style vertical swipe video feed
// ABOUTME: Uses CSS scroll-snap for native momentum scrolling between videos

import { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Play, Repeat, Share, SkipBack, SkipForward } from '@phosphor-icons/react';
import { FullscreenVideoItem } from '@/components/FullscreenVideoItem';
import { SeriesEpisodeStrip } from '@/components/series/SeriesEpisodeStrip';
import type { FullscreenSeriesContext } from '@/contexts/FullscreenFeedContext';
import { useVideoPlayback } from '@/hooks/useVideoPlayback';
import { useVideoPrefetch } from '@/hooks/useVideoPrefetch';
import { useDeferredVideoMetrics } from '@/hooks/useDeferredVideoMetrics';
import { useOptimisticLike } from '@/hooks/useOptimisticLike';
import { useOptimisticRepost } from '@/hooks/useOptimisticRepost';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useLoginDialog } from '@/contexts/LoginDialogContext';
import { useToast } from '@/hooks/useToast';
import { useShare } from '@/hooks/useShare';
import { useShortLinkShare } from '@/hooks/useShortLinkShare';
import {
  buildCompilationPlaybackUrl,
  parseCompilationPlaybackParams,
  supportsCompilationPlayPath,
} from '@/lib/compilationPlayback';
import { getVideoShareData } from '@/lib/shareUtils';
import { debugLog } from '@/lib/debug';
import { getVisiblePlaybackCount } from '@/lib/playbackCount';
import { isSaveDataEnabled } from '@/lib/videoPreloader';
import { cn } from '@/lib/utils';
import { supportsDivineVideoInteractions, type ParsedVideoData } from '@/types/video';

interface FullscreenFeedProps {
  videos: ParsedVideoData[];
  startIndex: number;
  onClose: () => void;
  onLoadMore?: () => void;
  hasMore?: boolean;
  autoAdvance?: boolean;
  onAutoAdvanceChange?: (enabled: boolean, activeIndex?: number, activeVideoId?: string) => void;
  onVideoChange?: (videoId: string, index: number) => void;
  seriesContext?: FullscreenSeriesContext;
}

const FULLSCREEN_RENDER_WINDOW = 1;

// Wrapper component to provide metrics for each video
function FullscreenVideoWithMetrics({
  video,
  index: _index,
  isActive,
  prepareMedia = false,
  shareUrlOverride,
  onBack,
  onEnded,
  onPlaybackReady,
  loopPlayback = true,
  activeSeriesCoordinate,
  hasSeriesStrip = false,
}: {
  video: ParsedVideoData;
  index: number;
  isActive: boolean;
  prepareMedia?: boolean;
  shareUrlOverride?: string;
  onBack: () => void;
  onEnded?: () => void;
  onPlaybackReady?: () => void;
  loopPlayback?: boolean;
  activeSeriesCoordinate?: string;
  hasSeriesStrip?: boolean;
}) {
  const { t } = useTranslation();
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const { share: shareDirect } = useShare();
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

  const handleShare = () => {
    if (shareUrlOverride) {
      return shareDirect({ url: shareUrlOverride });
    }
    return share(getVideoShareData(video));
  };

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
      prepareMedia={prepareMedia}
      retryMutedAutoplay={!loopPlayback}
      onBack={onBack}
      onLike={handleLike}
      onRepost={handleRepost}
      onShare={handleShare}
      onShareIntent={() => {
        if (!shareUrlOverride) {
          void prepare(getVideoShareData(video).url);
        }
      }}
      onDownload={handleDownload}
      isLiked={userInteractions.data?.hasLiked || false}
      isReposted={userInteractions.data?.hasReposted || false}
      likeCount={(video.likeCount ?? 0) + (socialMetrics.data?.likeCount ?? 0)}
      repostCount={(video.repostCount ?? 0) + (socialMetrics.data?.repostCount ?? 0)}
      commentCount={(video.commentCount ?? 0) + (socialMetrics.data?.commentCount ?? 0)}
      viewCount={displayCount}
      onEnded={onEnded}
      onPlaybackReady={onPlaybackReady}
      loopPlayback={loopPlayback}
      playbackId={getFullscreenPlaybackId(video.id)}
      activeSeriesCoordinate={activeSeriesCoordinate}
      hasSeriesStrip={hasSeriesStrip}
    />
  );
}

function getFullscreenPlaybackId(videoId: string): string {
  return `fullscreen:${videoId}`;
}

function getCompilationShareUrl(
  activeIndex: number,
  activeVideoId?: string,
  preserveExactEventId = false,
): string | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }

  const { origin, pathname, search, hash } = window.location;
  const params = new URLSearchParams(search);
  const unwatched = params.get('unwatched') === '1';
  const currentRequest = parseCompilationPlaybackParams(params, { pathname, hash });
  const exactEventId = Boolean(preserveExactEventId || currentRequest.exactEventId || params.has('event'));
  const start = unwatched
    ? { videoId: activeVideoId, ...(exactEventId ? { exactEventId: true } : {}), extraParams: { unwatched: undefined } }
    : supportsCompilationPlayPath(pathname)
      ? (exactEventId && activeVideoId ? { videoId: activeVideoId, exactEventId: true } : { start: activeIndex })
      : { videoId: activeVideoId, ...(exactEventId ? { exactEventId: true } : {}), start: activeIndex };
  return `${origin}${buildCompilationPlaybackUrl(`${pathname}${search}`, start)}`;
}

export function FullscreenFeed({
  videos,
  startIndex,
  onClose,
  onLoadMore,
  hasMore,
  autoAdvance = false,
  onAutoAdvanceChange,
  onVideoChange,
  seriesContext,
}: FullscreenFeedProps) {
  const { t } = useTranslation();
  const { share: shareDirect } = useShare();
  const containerRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<{ index: number; videoId: string | null }>(() => ({
    index: startIndex,
    videoId: videos[startIndex]?.id ?? null,
  }));
  const currentIndex = useMemo(() => {
    if (videos.length === 0) return 0;
    if (selection.videoId) {
      const survivingIndex = videos.findIndex((video) => video.id === selection.videoId);
      if (survivingIndex >= 0) return survivingIndex;
    }
    return Math.min(Math.max(selection.index, 0), videos.length - 1);
  }, [selection.index, selection.videoId, videos]);
  const [isAutoAdvance, setIsAutoAdvance] = useState(autoAdvance);
  const [preserveExactEventId] = useState(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    const { pathname, search, hash } = window.location;
    const params = new URLSearchParams(search);
    const currentRequest = parseCompilationPlaybackParams(params, { pathname, hash });
    return Boolean(currentRequest.exactEventId || params.has('event') || /^\/v\//i.test(pathname));
  });
  // The clip that reported it loaded or started while it was the active one.
  const [readyClipId, setReadyClipId] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const [awaitingNextPageFromId, setAwaitingNextPageFromId] = useState<string | null>(null);
  const { setGlobalMuted, globalMuted, setVisibilitySuspended, handOffPlayback, getActiveVideoId } = useVideoPlayback();
  const previousMutedState = useRef(globalMuted);
  const onVideoChangeRef = useRef(onVideoChange);
  const lastReportedRef = useRef<{ id: string; index: number } | null>(null);
  const programmaticScrollIndexRef = useRef<number | null>(null);
  const programmaticScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (videos.length === 0) {
      onClose();
      return;
    }
    const nextId = videos[currentIndex]?.id ?? null;
    if (selection.index !== currentIndex || selection.videoId !== nextId) {
      setSelection({ index: currentIndex, videoId: nextId });
    }
  }, [currentIndex, onClose, selection.index, selection.videoId, videos]);

  useEffect(() => {
    setIsAutoAdvance(autoAdvance);
  }, [autoAdvance]);

  useEffect(() => () => {
    if (programmaticScrollTimerRef.current) {
      clearTimeout(programmaticScrollTimerRef.current);
    }
  }, []);

  const scrollToIndex = useCallback((index: number) => {
    programmaticScrollIndexRef.current = index;
    if (programmaticScrollTimerRef.current) {
      clearTimeout(programmaticScrollTimerRef.current);
    }
    programmaticScrollTimerRef.current = setTimeout(() => {
      programmaticScrollIndexRef.current = null;
      programmaticScrollTimerRef.current = null;
    }, 120);
    const targetElement = containerRef.current?.children[index] as HTMLElement | undefined;
    targetElement?.scrollIntoView({ behavior: 'instant' });
  }, []);

  useEffect(() => {
    onVideoChangeRef.current = onVideoChange;
  }, [onVideoChange]);

  // Suspend background feed IntersectionObserver switching while fullscreen owns playback
  useEffect(() => {
    setVisibilitySuspended(true);
    return () => {
      setVisibilitySuspended(false);
    };
  }, [setVisibilitySuspended]);

  const activeVideoId = videos[currentIndex]?.id ?? null;
  const prefetchOptions = useMemo(
    () => (isAutoAdvance ? { prefetchCount: 3, resolveBunny: true } : undefined),
    [isAutoAdvance],
  );
  useVideoPrefetch(
    activeVideoId,
    videos,
    activeVideoId ? getFullscreenPlaybackId(activeVideoId) : null,
    prefetchOptions,
  );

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
      scrollToIndex(startIndex);
    }
  }, [mounted, scrollToIndex, startIndex]);

  useEffect(() => {
    const activeVideo = videos[currentIndex];
    if (!activeVideo) {
      return;
    }

    if (
      lastReportedRef.current?.id === activeVideo.id
      && lastReportedRef.current?.index === currentIndex
    ) {
      return;
    }

    lastReportedRef.current = { id: activeVideo.id, index: currentIndex };
    onVideoChangeRef.current?.(activeVideo.id, currentIndex);
  }, [currentIndex, videos]);

  const selectIndex = useCallback((index: number) => {
    setSelection({ index, videoId: videos[index]?.id ?? null });
    const prefetchThreshold = isAutoAdvance ? 5 : 3;
    if (!awaitingNextPageFromId && hasMore && onLoadMore && index >= videos.length - prefetchThreshold) {
      onLoadMore();
    }
  }, [awaitingNextPageFromId, hasMore, isAutoAdvance, onLoadMore, videos]);

  const jumpToIndex = useCallback((targetIndex: number) => {
    if (targetIndex < 0 || targetIndex >= videos.length) {
      return;
    }
    const targetVideo = videos[targetIndex];
    if (targetVideo) {
      handOffPlayback?.(getFullscreenPlaybackId(targetVideo.id));
    }
    selectIndex(targetIndex);
    scrollToIndex(targetIndex);
  }, [handOffPlayback, scrollToIndex, selectIndex, videos]);

  // Handle scroll to detect current video
  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;

    const container = containerRef.current;
    const scrollTop = container.scrollTop;
    const viewportHeight = container.clientHeight;
    if (viewportHeight <= 0) return;

    // Calculate which video is most visible
    const newIndex = Math.round(scrollTop / viewportHeight);

    if (programmaticScrollIndexRef.current !== null) {
      if (newIndex === programmaticScrollIndexRef.current) {
        programmaticScrollIndexRef.current = null;
      } else {
        return;
      }
    }

    if (newIndex !== currentIndex && newIndex >= 0 && newIndex < videos.length) {
      selectIndex(newIndex);
    }
  }, [currentIndex, selectIndex, videos.length]);

  useEffect(() => {
    if (!awaitingNextPageFromId) {
      return;
    }
    const activeVideo = videos[currentIndex];
    if (!activeVideo || activeVideo.id !== awaitingNextPageFromId) {
      // The clip that triggered pagination disappeared; selection already moved to a surviving clip.
      setAwaitingNextPageFromId(null);
      return;
    }
    if (currentIndex >= videos.length - 1) {
      return;
    }

    setAwaitingNextPageFromId(null);
    jumpToIndex(currentIndex + 1);
  }, [awaitingNextPageFromId, currentIndex, jumpToIndex, videos]);

  const handleNext = useCallback(() => {
    if (currentIndex < videos.length - 1) {
      jumpToIndex(currentIndex + 1);
      return;
    }

    if (hasMore && onLoadMore && !awaitingNextPageFromId) {
      setAwaitingNextPageFromId(videos[currentIndex]?.id ?? null);
      onLoadMore();
    }
  }, [awaitingNextPageFromId, currentIndex, hasMore, jumpToIndex, onLoadMore, videos]);

  const handlePrevious = useCallback(() => {
    if (currentIndex > 0) {
      jumpToIndex(currentIndex - 1);
    }
  }, [currentIndex, jumpToIndex]);

  const handleAdvance = useCallback(() => {
    if (!isAutoAdvance) {
      return;
    }
    handleNext();
  }, [handleNext, isAutoAdvance]);

  const handleToggleAutoAdvance = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !isAutoAdvance;
    setIsAutoAdvance(next);
    onAutoAdvanceChange?.(next, currentIndex, activeVideoId ?? undefined);
  }, [activeVideoId, currentIndex, isAutoAdvance, onAutoAdvanceChange]);

  const compilationShareUrl = isAutoAdvance
    ? getCompilationShareUrl(currentIndex, activeVideoId ?? undefined, preserveExactEventId)
    : undefined;
  const handleShareCompilation = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const url = getCompilationShareUrl(currentIndex, activeVideoId ?? undefined, preserveExactEventId);
    if (url) {
      void shareDirect({ url });
    }
  }, [activeVideoId, currentIndex, preserveExactEventId, shareDirect]);

  // Only the active clip's report counts. Read the live id rather than
  // currentIndex: a handoff starts the next clip before its index renders.
  const handleClipReady = useCallback((videoId: string) => {
    if (getActiveVideoId?.() === getFullscreenPlaybackId(videoId)) {
      setReadyClipId(videoId);
    }
  }, [getActiveVideoId]);

  // With Auto-play on, buffer the next clip once the active one has loaded or
  // started, so the advance is instant. Not otherwise, and not under Save-Data.
  const bufferNextClip = isAutoAdvance && readyClipId === activeVideoId && !isSaveDataEnabled();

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
        if (currentIndex < videos.length - 1) {
          e.preventDefault();
          jumpToIndex(currentIndex + 1);
        }
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        if (currentIndex > 0) {
          e.preventDefault();
          jumpToIndex(currentIndex - 1);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentIndex, jumpToIndex, onClose, videos.length]);

  const showCompilationHud = videos.length > 1 || isAutoAdvance || Boolean(hasMore);
  const hasPreviousClip = currentIndex > 0;
  const hasNextClip = currentIndex < videos.length - 1 || Boolean(hasMore);

  // Portal content
  const content = (
    <div
      className={`fixed inset-0 z-[100] bg-black transition-opacity duration-200 ${
        mounted ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {/* Below the clip's back, subtitles and mute buttons, which sit at top-safe-offset-4. */}
      {showCompilationHud && (
        <div
          className="absolute top-safe-offset-16 left-1/2 -translate-x-1/2 z-[60] flex w-max max-w-[calc(100%-2rem)] items-center gap-1 rounded-full bg-black/65 px-2 py-1 text-white backdrop-blur-sm border border-white/15"
          onClick={(e) => e.stopPropagation()}
        >
          {videos.length > 1 && (
            <button
              type="button"
              onClick={handlePrevious}
              disabled={!hasPreviousClip}
              aria-label={t('videoPage.previousVideoAria')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-35 disabled:pointer-events-none"
            >
              <SkipBack className="h-4 w-4" weight="fill" />
            </button>
          )}
          <span
            className="whitespace-nowrap px-1.5 text-xs font-medium tabular-nums text-white/90"
            data-testid="fullscreen-clip-counter"
          >
            {currentIndex + 1} / {videos.length}{hasMore ? '+' : ''}
          </span>
          {(videos.length > 1 || hasMore) && (
            <button
              type="button"
              onClick={handleNext}
              disabled={!hasNextClip}
              aria-label={t('videoPage.nextVideoAria')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-35 disabled:pointer-events-none"
            >
              <SkipForward className="h-4 w-4" weight="fill" />
            </button>
          )}
          <span className="mx-0.5 h-4 w-px bg-white/20" aria-hidden="true" />
          <button
            type="button"
            aria-pressed={isAutoAdvance}
            onClick={handleToggleAutoAdvance}
            className={cn(
              'inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors',
              isAutoAdvance
                ? 'bg-brand-green text-brand-dark-green hover:bg-brand-green/90'
                : 'text-white/90 hover:bg-white/15',
            )}
          >
            {isAutoAdvance ? (
              <Play className="h-3.5 w-3.5" weight="fill" />
            ) : (
              <Repeat className="h-3.5 w-3.5" />
            )}
            <span className="truncate">{t('common.autoPlay')}</span>
          </button>
          <button
            type="button"
            onClick={handleShareCompilation}
            aria-label={t('listDetailPage.share')}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15"
          >
            <Share className="h-4 w-4" />
          </button>
        </div>
      )}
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
              prepareMedia={bufferNextClip && index === currentIndex + 1}
              shareUrlOverride={compilationShareUrl}
              onBack={onClose}
              onEnded={handleAdvance}
              onPlaybackReady={() => handleClipReady(video.id)}
              loopPlayback={!isAutoAdvance}
              activeSeriesCoordinate={seriesContext?.seriesCoordinate}
              hasSeriesStrip={Boolean(seriesContext)}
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
      {seriesContext && (
        <SeriesEpisodeStrip
          series={seriesContext.series}
          seriesCoordinate={seriesContext.seriesCoordinate}
          videos={videos}
          currentIndex={currentIndex}
          onSelectEpisode={jumpToIndex}
        />
      )}
    </div>
  );

  // Render as portal to escape any parent stacking contexts
  return createPortal(content, document.body);
}
