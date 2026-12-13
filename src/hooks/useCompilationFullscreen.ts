import { useEffect, useMemo, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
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
}

export function useCompilationFullscreen({
  videos,
  fetchNextPage,
  hasNextPage = false,
  isFetchingNextPage = false,
  pageProgress = videos.length,
  enabled = true,
}: UseCompilationFullscreenOptions) {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const request = useMemo(
    () => parseCompilationPlaybackParams(searchParams, {
      pathname: location.pathname,
      hash: location.hash,
    }),
    [location.hash, location.pathname, searchParams]
  );
  const { setVideosForFullscreen, updateVideos, enterFullscreen } = useFullscreenFeed();
  const hasOpenedRef = useRef(false);
  const fetchedAtProgressRef = useRef<number | null>(null);
  const fetchNextPageRef = useRef(fetchNextPage);
  fetchNextPageRef.current = fetchNextPage;

  useEffect(() => {
    if (!enabled) {
      return;
    }

    setVideosForFullscreen([...videos], fetchNextPage, hasNextPage);
  }, [enabled, fetchNextPage, hasNextPage, setVideosForFullscreen, videos]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    updateVideos([...videos]);
  }, [enabled, updateVideos, videos]);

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
    enterFullscreen([...videos], Math.max(startIndex, 0));
    hasOpenedRef.current = true;
  }, [enabled, enterFullscreen, hasNextPage, isFetchingNextPage, pageProgress, request, videos]);
}
