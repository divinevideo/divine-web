// ABOUTME: Context for managing fullscreen feed state across components
// ABOUTME: Allows VideoFeed and BottomNav to coordinate fullscreen mode

import { createContext, useContext, useState, ReactNode, useCallback, useMemo, useRef } from 'react';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import type { ParsedVideoData } from '@/types/video';

export interface FullscreenSeriesContext {
  series: VideoList;
  seriesCoordinate: string;
}

interface FullscreenFeedState {
  isOpen: boolean;
  requestId: number;
  videos: ParsedVideoData[];
  startIndex: number;
  seriesContext?: FullscreenSeriesContext;
}

interface FullscreenFeedContextType {
  state: FullscreenFeedState;
  enterFullscreen: (videos: ParsedVideoData[], startIndex: number, seriesContext?: FullscreenSeriesContext) => void;
  exitFullscreen: (requestId: number) => void;
  // For BottomNav to trigger fullscreen on current feed
  requestFullscreen: () => void;
  setVideosForFullscreen: (
    videos: ParsedVideoData[],
    onLoadMore?: () => void,
    hasMore?: boolean,
    seriesContext?: FullscreenSeriesContext,
  ) => () => boolean;
  // For load more functionality
  onLoadMore?: () => void;
  hasMore?: boolean;
  // Update videos when more are loaded
  updateVideos: (videos: ParsedVideoData[], seriesContext?: FullscreenSeriesContext) => void;
}

const FullscreenFeedContext = createContext<FullscreenFeedContextType | undefined>(undefined);

const NOOP_FULLSCREEN_FEED: FullscreenFeedContextType = {
  state: {
    isOpen: false,
    requestId: 0,
    videos: [],
    startIndex: 0,
  },
  enterFullscreen: () => {},
  exitFullscreen: () => {},
  requestFullscreen: () => {},
  setVideosForFullscreen: () => () => false,
  onLoadMore: undefined,
  hasMore: false,
  updateVideos: () => {},
};

export function FullscreenFeedProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<FullscreenFeedState>({
    isOpen: false,
    requestId: 0,
    videos: [],
    startIndex: 0,
  });

  // Store current feed videos in a ref so registering feeds does not re-render consumers
  const feedVideosRef = useRef<ParsedVideoData[]>([]);
  const feedSeriesContextRef = useRef<FullscreenSeriesContext | undefined>(undefined);
  const registrationRef = useRef<symbol>();
  const onLoadMoreRef = useRef<(() => void) | undefined>();
  const [hasMore, setHasMore] = useState<boolean>(false);

  const enterFullscreen = useCallback((
    videos: ParsedVideoData[],
    startIndex: number,
    seriesContext?: FullscreenSeriesContext,
  ) => {
    setState(previous => ({
      isOpen: true,
      requestId: previous.requestId + 1,
      videos,
      startIndex,
      seriesContext,
    }));
  }, []);

  const exitFullscreen = useCallback((requestId: number) => {
    setState(previous => previous.requestId === requestId && previous.isOpen
      ? { ...previous, isOpen: false }
      : previous);
  }, []);

  // Called by BottomNav to request fullscreen mode
  const requestFullscreen = useCallback(() => {
    if (feedVideosRef.current.length > 0) {
      enterFullscreen(feedVideosRef.current, 0, feedSeriesContextRef.current);
    }
  }, [enterFullscreen]);

  // Called by VideoFeed/pages to register their videos
  const setVideosForFullscreen = useCallback((
    videos: ParsedVideoData[],
    onLoadMore?: () => void,
    hasMoreVideos?: boolean,
    seriesContext?: FullscreenSeriesContext,
  ) => {
    const registration = Symbol();
    registrationRef.current = registration;
    feedVideosRef.current = videos;
    feedSeriesContextRef.current = seriesContext;
    onLoadMoreRef.current = onLoadMore;
    const nextHasMore = hasMoreVideos ?? false;
    setHasMore(prev => (prev === nextHasMore ? prev : nextHasMore));

    // A child feed can register before the outgoing parent grid is disabled.
    return () => {
      if (registrationRef.current !== registration) return false;
      registrationRef.current = undefined;
      feedVideosRef.current = [];
      feedSeriesContextRef.current = undefined;
      onLoadMoreRef.current = undefined;
      setHasMore(false);
      return true;
    };
  }, []);

  // Update videos when more are loaded (called by VideoFeed/pages after fetchNextPage)
  const updateVideos = useCallback((videos: ParsedVideoData[], seriesContext?: FullscreenSeriesContext) => {
    feedVideosRef.current = videos;
    if (seriesContext !== undefined) {
      feedSeriesContextRef.current = seriesContext;
    }
    // Also update state if fullscreen is open and the queue actually changed
    setState(prev => {
      if (!prev.isOpen) return prev;
      const nextSeriesContext = seriesContext !== undefined ? seriesContext : prev.seriesContext;
      if (
        prev.videos.length === videos.length
        && prev.videos.every((item, index) => item === videos[index])
        && prev.seriesContext === nextSeriesContext
      ) {
        return prev;
      }
      return { ...prev, videos, seriesContext: nextSeriesContext };
    });
  }, []);

  const triggerLoadMore = useCallback(() => {
    onLoadMoreRef.current?.();
  }, []);

  const value = useMemo(() => ({
    state,
    enterFullscreen,
    exitFullscreen,
    requestFullscreen,
    setVideosForFullscreen,
    onLoadMore: triggerLoadMore,
    hasMore,
    updateVideos,
  }), [
    enterFullscreen,
    exitFullscreen,
    hasMore,
    requestFullscreen,
    setVideosForFullscreen,
    state,
    triggerLoadMore,
    updateVideos,
  ]);

  return (
    <FullscreenFeedContext.Provider value={value}>
      {children}
    </FullscreenFeedContext.Provider>
  );
}

export function useFullscreenFeed() {
  const context = useContext(FullscreenFeedContext);
  return context ?? NOOP_FULLSCREEN_FEED;
}
