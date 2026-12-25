import { useEffect, useMemo, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useFullscreenFeed, type FullscreenSeriesContext } from '@/contexts/FullscreenFeedContext';
import {
  getCompilationStartIndex,
  needsMoreVideosForCompilationStart,
  parseCompilationPlaybackParams,
} from '@/lib/compilationPlayback';
import type { ParsedVideoData } from '@/types/video';

interface UseCompilationFullscreenOptions {
  videos: ReadonlyArray<ParsedVideoData>;
  fetchNextPage?: () => void | Promise<unknown>;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  pageProgress?: number;
  enabled?: boolean;
  seriesContext?: FullscreenSeriesContext;
  /** Only the requested detail slot may follow its verified revision. */
  replacement?: { original: string; current: string };
}

export function useCompilationFullscreen({
  videos,
  fetchNextPage,
  hasNextPage = false,
  isFetchingNextPage = false,
  pageProgress = videos.length,
  enabled = true,
  seriesContext,
  replacement,
}: UseCompilationFullscreenOptions) {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const original = replacement?.original;
  const current = replacement?.current;
  const request = useMemo(() => {
    const parsed = parseCompilationPlaybackParams(searchParams, location);
    return current && parsed.exactEventId && parsed.videoId === original
      ? { ...parsed, videoId: current }
      : parsed;
  }, [current, location, original, searchParams]);
  const {
    state: fullscreenState,
    setVideosForFullscreen,
    updateVideos,
    enterFullscreen,
    exitFullscreen,
  } = useFullscreenFeed();
  const hasOpenedRef = useRef(false);
  const releaseFeedRef = useRef<() => boolean>();
  const fetchedAtProgressRef = useRef<number | null>(null);
  const fetchNextPageRef = useRef(fetchNextPage);
  fetchNextPageRef.current = fetchNextPage;
  const fullscreenStateRef = useRef(fullscreenState);
  fullscreenStateRef.current = fullscreenState;

  useEffect(() => {
    if (!enabled || videos.length === 0) {
      const released = releaseFeedRef.current?.();
      releaseFeedRef.current = undefined;
      if (released) {
        const live = fullscreenStateRef.current;
        if (live.isOpen) {
          exitFullscreen(live.requestId);
        }
      }
      return;
    }

    releaseFeedRef.current = setVideosForFullscreen([...videos], fetchNextPage, hasNextPage, seriesContext);
  }, [enabled, exitFullscreen, fetchNextPage, hasNextPage, seriesContext, setVideosForFullscreen, videos]);

  useEffect(() => {
    if (!enabled || videos.length === 0) {
      return;
    }

    updateVideos([...videos], seriesContext);
  }, [enabled, seriesContext, updateVideos, videos]);

  useEffect(() => {
    if (!enabled || !request.play) {
      hasOpenedRef.current = false;
      fetchedAtProgressRef.current = null;
      return;
    }

    if (hasOpenedRef.current) return;

    if (videos.length === 0 || needsMoreVideosForCompilationStart(request, videos)) {
      if (hasNextPage && !isFetchingNextPage && fetchedAtProgressRef.current !== pageProgress) {
        fetchedAtProgressRef.current = pageProgress;
        void fetchNextPageRef.current?.();
      }
      if (hasNextPage || videos.length === 0 || request.videoId) return;
    }

    const startIndex = getCompilationStartIndex(request, videos);
    enterFullscreen([...videos], Math.max(startIndex, 0), seriesContext);
    hasOpenedRef.current = true;
  }, [enabled, enterFullscreen, hasNextPage, isFetchingNextPage, pageProgress, request, seriesContext, videos]);
}
