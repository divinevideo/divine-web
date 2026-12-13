// ABOUTME: Context for managing video playback state across the feed
// ABOUTME: Ensures only one video plays at a time based on viewport visibility

import { createContext, useCallback, useEffect, useMemo, useState, useRef, ReactNode } from 'react';
import { verboseLog } from '@/lib/debug';

// Maximum number of video references to keep in memory
// Older entries are pruned when this limit is exceeded
const MAX_VIDEO_REFS = 30;
const VISIBILITY_DEBOUNCE_MS = 40;
type VisibilitySuspensionOwner = 'fullscreen' | 'inline-auto-play';

export interface VideoPlaybackContextType {
  activeVideoId: string | null;
  userPausedVideoId: string | null;
  getActiveVideoId?: () => string | null;
  setActiveVideo: (videoId: string | null) => void;
  handOffPlayback?: (videoId: string) => boolean;
  setUserPaused: (videoId: string, paused: boolean) => void;
  registerVideo: (videoId: string, element: HTMLVideoElement) => void;
  unregisterVideo: (videoId: string) => void;
  updateVideoVisibility: (videoId: string, visibilityRatio: number) => void;
  setVisibilitySuspended: (suspended: boolean, owner?: VisibilitySuspensionOwner) => void;
  globalMuted: boolean;
  setGlobalMuted: (muted: boolean) => void;
}

export const VideoPlaybackContext = createContext<VideoPlaybackContextType | undefined>(undefined);

export function VideoPlaybackProvider({ children }: { children: ReactNode }) {
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [userPausedVideoId, setUserPausedVideoId] = useState<string | null>(null);
  const [globalMuted, setGlobalMuted] = useState(true); // Start muted by default
  const videoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const videoVisibility = useRef<Map<string, number>>(new Map());
  // Track registration order for LRU-style pruning
  const registrationOrder = useRef<string[]>([]);
  const visibilityUpdateTimer = useRef<NodeJS.Timeout | null>(null);
  const visibilitySuspensions = useRef(new Set<VisibilitySuspensionOwner>());
  // Track activeVideoId and globalMuted in refs to avoid stale closure issues
  const activeVideoIdRef = useRef<string | null>(null);
  activeVideoIdRef.current = activeVideoId;
  const globalMutedRef = useRef(globalMuted);
  globalMutedRef.current = globalMuted;

  const getActiveVideoId = useCallback(() => activeVideoIdRef.current, []);

  const activateVideo = useCallback((videoId: string | null) => {
    if (visibilityUpdateTimer.current) {
      clearTimeout(visibilityUpdateTimer.current);
      visibilityUpdateTimer.current = null;
    }
    activeVideoIdRef.current = videoId;
    setUserPausedVideoId((pausedVideoId) => pausedVideoId === videoId ? pausedVideoId : null);
    setActiveVideoId(videoId);
  }, []);

  const handOffPlayback = useCallback((nextVideoId: string): boolean => {
    const previousId = activeVideoIdRef.current;
    activateVideo(nextVideoId);

    if (previousId && previousId !== nextVideoId) {
      const previousEl = videoRefs.current.get(previousId);
      if (previousEl && !previousEl.paused) {
        previousEl.pause();
      }
    }

    const nextEl = videoRefs.current.get(nextVideoId);
    if (!nextEl || nextEl.readyState < 2) {
      return false;
    }

    nextEl.muted = globalMutedRef.current;
    if (nextEl.currentTime > 0.05) {
      nextEl.currentTime = 0;
    }

    if (nextEl.paused) {
      const playPromise = nextEl.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // VideoPlayer's active effect handles fallback / refusal reporting.
        });
      }
    }

    return true;
  }, [activateVideo]);

  const pickMostVisibleVideo = useCallback(() => {
    let mostVisibleId: string | null = null;
    let maxVisibility = 0;

    videoVisibility.current.forEach((ratio, id) => {
      if (
        ratio > maxVisibility ||
        (ratio === maxVisibility && id === activeVideoIdRef.current)
      ) {
        maxVisibility = ratio;
        mostVisibleId = id;
      }
    });

    if (mostVisibleId !== activeVideoIdRef.current) {
      verboseLog(`Switching to most visible video: ${mostVisibleId} (${(maxVisibility * 100).toFixed(1)}% visible)`);
      activateVideo(mostVisibleId);
    }
  }, [activateVideo]);

  const setVisibilitySuspended = useCallback((suspended: boolean, owner: VisibilitySuspensionOwner = 'fullscreen') => {
    const holds = visibilitySuspensions.current;
    const wasSuspended = holds.size > 0;
    if (suspended) {
      holds.add(owner);
    } else {
      holds.delete(owner);
    }
    const isSuspended = holds.size > 0;
    if (wasSuspended === isSuspended) return;

    if (visibilityUpdateTimer.current) {
      clearTimeout(visibilityUpdateTimer.current);
      visibilityUpdateTimer.current = null;
    }
    if (!isSuspended) {
      pickMostVisibleVideo();
    }
  }, [pickMostVisibleVideo]);

  const setActiveVideo = useCallback((videoId: string | null) => {
    verboseLog(`setActiveVideo called with: ${videoId}, current: ${activeVideoIdRef.current}`);
    verboseLog(`Registered videos: ${Array.from(videoRefs.current.keys()).join(', ')}`);
    activateVideo(videoId);
  }, [activateVideo]);

  const setUserPaused = useCallback((videoId: string, paused: boolean) => {
    setUserPausedVideoId((pausedVideoId) => {
      if (paused) return videoId;
      return pausedVideoId === videoId ? null : pausedVideoId;
    });
  }, []);

  const registerVideo = useCallback((videoId: string, element: HTMLVideoElement) => {
    verboseLog(`Registering video: ${videoId}`);

    // Add to registration order (move to end if already exists)
    const orderIndex = registrationOrder.current.indexOf(videoId);
    if (orderIndex !== -1) {
      registrationOrder.current.splice(orderIndex, 1);
    }
    registrationOrder.current.push(videoId);

    videoRefs.current.set(videoId, element);

    // Prune oldest entries if we exceed the limit
    while (registrationOrder.current.length > MAX_VIDEO_REFS) {
      const oldestId = registrationOrder.current.shift();
      if (oldestId && oldestId !== activeVideoIdRef.current) {
        verboseLog(`Pruning old video ref: ${oldestId}`);
        videoRefs.current.delete(oldestId);
        videoVisibility.current.delete(oldestId);
      }
    }
  }, []);

  const unregisterVideo = useCallback((videoId: string) => {
    verboseLog(`Unregistering video: ${videoId}`);
    videoRefs.current.delete(videoId);
    videoVisibility.current.delete(videoId);
    setUserPausedVideoId((pausedVideoId) => pausedVideoId === videoId ? null : pausedVideoId);

    // Remove from registration order
    const orderIndex = registrationOrder.current.indexOf(videoId);
    if (orderIndex !== -1) {
      registrationOrder.current.splice(orderIndex, 1);
    }
  }, []);

  const updateVideoVisibility = useCallback((videoId: string, visibilityRatio: number) => {
    // Update visibility for this video
    if (visibilityRatio > 0) {
      videoVisibility.current.set(videoId, visibilityRatio);
    } else {
      videoVisibility.current.delete(videoId);
    }

    if (visibilitySuspensions.current.size > 0) {
      return;
    }

    // If no video is active yet and this one is fully visible, activate immediately
    // This skips the debounce for the first video on page load (priority video)
    if (activeVideoIdRef.current === null && visibilityRatio >= 0.5) {
      verboseLog(`Immediately activating first visible video: ${videoId} (${(visibilityRatio * 100).toFixed(1)}% visible)`);
      activateVideo(videoId);
      return;
    }

    // Debounce the selection of most visible video
    if (visibilityUpdateTimer.current) {
      clearTimeout(visibilityUpdateTimer.current);
    }

    visibilityUpdateTimer.current = setTimeout(() => {
      visibilityUpdateTimer.current = null;
      if (visibilitySuspensions.current.size > 0) return;
      pickMostVisibleVideo();
    }, VISIBILITY_DEBOUNCE_MS);
  }, [activateVideo, pickMostVisibleVideo]);

  useEffect(() => () => {
    if (visibilityUpdateTimer.current) clearTimeout(visibilityUpdateTimer.current);
  }, []);

  const value = useMemo(() => ({
    activeVideoId,
    userPausedVideoId,
    getActiveVideoId,
    setActiveVideo,
    handOffPlayback,
    setUserPaused,
    registerVideo,
    unregisterVideo,
    updateVideoVisibility,
    setVisibilitySuspended,
    globalMuted,
    setGlobalMuted,
  }), [
    activeVideoId,
    getActiveVideoId,
    globalMuted,
    handOffPlayback,
    registerVideo,
    setActiveVideo,
    setUserPaused,
    setVisibilitySuspended,
    unregisterVideo,
    updateVideoVisibility,
    userPausedVideoId,
  ]);

  return (
    <VideoPlaybackContext.Provider
      value={value}
    >
      {children}
    </VideoPlaybackContext.Provider>
  );
}
