// ABOUTME: Video player component for short-form feeds with configurable loop behavior
// ABOUTME: Supports MP4 and GIF formats with preloading, seamless playback, and blurhash placeholders

import { useRef, useEffect, useLayoutEffect, useMemo, useState, forwardRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { useInView } from 'react-intersection-observer';
import { useVideoPlayback } from '@/hooks/useVideoPlayback';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useAdultVerification, checkMediaAuth } from '@/hooks/useAdultVerification';
import { debugError, verboseLog } from '@/lib/debug';
import { trackFirstVideoPlayback } from '@/lib/analytics';
import { useVideoMetricsTracker } from '@/hooks/useVideoMetricsTracker';
import type { ViewTrafficSource } from '@/hooks/useViewEventPublisher';
import type { ParsedVideoData } from '@/types/video';
import type { VttCue } from '@/lib/vttParser';
import { BlurhashPlaceholder, isValidBlurhash } from '@/components/BlurhashImage';
import { AgeVerificationOverlay } from '@/components/AgeVerificationOverlay';
import { markAgeRestricted } from '@/hooks/useAgeRestrictedPreference';
import { Button } from '@/components/ui/button';
import { AgeRestrictedMediaPlaceholder } from '@/components/AgeRestrictedMediaPlaceholder';
import { SubtitleOverlay } from '@/components/SubtitleOverlay';
import { VideoStickerOverlay } from '@/components/VideoStickerOverlay';
import { isInteractiveVideoSticker } from '@/lib/videoStickerActions';
import { bandwidthTracker } from '@/lib/bandwidthTracker';
import {
  buildPlaybackUrls,
  isDivineMediaOrigin,
  isHlsUnavailable,
  isProgressiveRenditionOf,
  markHlsUnavailable,
  markProgressiveUnavailable,
} from '@/lib/divineMediaUrls';
import { isHlsVideoUrl } from '@/lib/videoParser';
import {
  applyBunnyHlsUrl,
  applyBunnyPlaybackSelection,
  EMPTY_BUNNY_PATHS,
  extractBunnyParentHash,
  getCachedBunnyPlaybackPaths,
  isBunnyPlaybackSelectionEnabled,
  isBunnyPlaybackUrl,
  isBunnySelectionCircuitOpen,
  selectBunnyPlaybackPaths,
} from '@/lib/bunnyPlayback';
import { clearActiveVideoBuffering, notifyActiveVideoBuffering } from '@/lib/videoPreloader';
import { isProtectedDivineMediaUrl, useAuthenticatedMediaUrl } from '@/hooks/useAuthenticatedMediaUrl';
import {
  claimSsrVideoHandoff,
  cleanupEmptyParkingHost,
  findMatchingSsrHandoffIndex,
  moveDomNode,
  peekSsrVideoHandoff,
  reparkSsrVideoElement,
  type SsrVideoHandoff,
} from '@/lib/ssrVideoHandoff';
import type Hls from 'hls.js';

// Maximum playback duration limit - videos loop back to start after this many seconds
const MAX_PLAYBACK_DURATION = 6.3;

// Cache the dynamic import of hls.js so short-form MP4 feeds never download it
// in the entry chunk, and HLS consumers only resolve the module once.
let cachedHlsModulePromise: Promise<typeof Hls> | null = null;
function loadHlsModule(): Promise<typeof Hls> {
  if (!cachedHlsModulePromise) {
    cachedHlsModulePromise = import('hls.js')
      .then((mod) => mod.default ?? (mod as unknown as typeof Hls))
      .catch((err) => {
        cachedHlsModulePromise = null;
        throw err;
      });
  }
  return cachedHlsModulePromise;
}

/**
 * Handles a rejected play(). An unsupported source moves on to the next URL. Blocked
 * playback never fires `playing`, so an active player reopens next-video warming.
 * AbortError is left alone: the new load or pause that caused it owns the gate.
 */
function handlePlayRejection(error: unknown, onBlocked: () => void, onUnsupportedSource: () => void): void {
  const name = (error as { name?: string } | null | undefined)?.name;
  if (name === 'NotSupportedError') onUnsupportedSource();
  if (name === 'NotAllowedError') onBlocked();
}

/** True when the media auth probe says the server refused the request (401/403). */
function isAuthRefusal(
  authResult: { authorized: boolean; status: number } | undefined,
): authResult is { authorized: false; status: 401 | 403 } {
  return !!authResult && !authResult.authorized && (authResult.status === 401 || authResult.status === 403);
}

/** The media server's answer for a video it cannot convert to HLS. Asking again does not help. */
const HLS_UNAVAILABLE_STATUS = 422;

interface VideoPlayerProps {
  videoId: string;
  playbackId?: string;
  src: string;
  hlsUrl?: string; // HLS manifest URL for adaptive bitrate streaming
  fallbackUrls?: string[];
  poster?: string;
  blurhash?: string; // Blurhash for progressive loading placeholder
  isPriority?: boolean; // First video in feed - skip observer wait, preload immediately
  prepareMedia?: boolean; // Pre-resolve and buffer media while inactive for instant handoff
  className?: string;
  autoPlay?: boolean;
  retryMutedAutoplay?: boolean;
  muted?: boolean;
  loopPlayback?: boolean;
  maxPlaybackDuration?: number; // Seconds before looping back to start (default: MAX_PLAYBACK_DURATION)
  refusedPlaybackUrl?: string;
  onAuthRequired?: (url: string) => void;
  onRetryVisibleChange?: (visible: boolean) => void;
  onLoadStart?: () => void;
  onLoadedData?: () => void;
  onPlaybackStarted?: () => void;
  onEnded?: () => void;
  onError?: () => void;
  preload?: 'none' | 'metadata' | 'auto';
  onVideoDimensions?: (dimensions: { width: number; height: number; isVertical: boolean }) => void;
  // Mobile-specific props
  onDoubleTap?: () => void;
  onLongPress?: () => void;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  onPinch?: (data: { scale: number; direction: 'in' | 'out' }) => void;
  onVolumeGesture?: (data: { direction: 'up' | 'down'; delta: number }) => void;
  onBrightnessGesture?: (data: { direction: 'up' | 'down'; delta: number }) => void;
  onOrientationChange?: (orientation: string) => void;
  // Subtitle support
  subtitleCues?: VttCue[];
  subtitlesVisible?: boolean;
  // View event tracking
  videoData?: ParsedVideoData;
  trafficSource?: ViewTrafficSource;
  analyticsPosition?: number;
  // Object-fit mode for the video element (default: 'contain')
  objectFit?: 'contain' | 'cover';
  // Buttons over the video's clickable stickers (default: true). Off where a
  // parent lays its own over the player, such as the fullscreen feed's tap layer.
  showStickers?: boolean;
  // Report IntersectionObserver visibility into VideoPlaybackContext (default: true).
  // Off when a parent (such as FullscreenFeed) explicitly owns active video selection.
  manageVisibility?: boolean;
}

// GIFs have no HTMLMediaElement to report an error. Probe a failed public
// image once, then use the same authenticated blob path as protected posters.
function GifPlayer({ src, className, restricted, active, onStarted, onRefusal, onRetry, onRetryVisibleChange }: {
  src: string;
  className?: string;
  restricted: boolean;
  active: boolean;
  onStarted: () => void;
  onRefusal: () => void;
  onRetry: () => void;
  onRetryVisibleChange?: (visible: boolean) => void;
}) {
  const { t } = useTranslation();
  const { isVerified } = useAdultVerification();
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const { mediaUrl, isLoading } = useAuthenticatedMediaUrl(src, { ageRestricted: restricted });
  useEffect(() => {
    if (active && loaded) onStarted();
  }, [active, loaded, onStarted]);
  const locked = restricted && !isVerified;
  const error = failed || (!locked && !mediaUrl && !isLoading);
  useEffect(() => {
    if (!error || !onRetryVisibleChange) return;
    onRetryVisibleChange(true);
    return () => onRetryVisibleChange(false);
  }, [error, onRetryVisibleChange]);

  async function handleImageError(image: HTMLImageElement) {
    if (!restricted && isDivineMediaOrigin(src)) {
      const result = await checkMediaAuth(src);
      if (!image.isConnected) return;
      if (isAuthRefusal(result)) return onRefusal();
    }
    setFailed(true);
  }

  return (
    <div className={cn('relative overflow-hidden', className)}>
      {locked ? <AgeVerificationOverlay onVerified={onRetry} /> : error ? (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-neutral-950 text-white">
          <p>{t('videoPlayer.gifLoadFailed')}</p>
          <Button type="button" variant="secondary" onClick={event => {
            event.stopPropagation();
            onRetry();
          }}>{t('videoPlayer.retry')}</Button>
        </div>
      ) : (
        <>
          {mediaUrl && (!restricted || mediaUrl !== src) && (
            <img src={mediaUrl} alt={t('videoPlayer.gifAlt')} className="w-full h-full object-contain"
              onLoad={() => setLoaded(true)} onError={event => void handleImageError(event.currentTarget)} />
          )}
          {!loaded && <div className="absolute inset-0 flex items-center justify-center bg-black/80">
            <div className="w-8 h-8 border-2 border-brand-light-green border-t-brand-green rounded-full animate-spin" />
          </div>}
        </>
      )}
    </div>
  );
}

interface TouchState {
  startX: number;
  startY: number;
  startTime: number;
  touches: number;
  identifier: number;
}

export const VideoPlayer = forwardRef<HTMLVideoElement, VideoPlayerProps>(
  (
    {
      videoId,
      playbackId,
      src,
      hlsUrl,
      fallbackUrls,
      poster,
      blurhash,
      isPriority,
      prepareMedia = false,
      className,
      autoPlay: _autoPlay = true,
      muted: _muted = true,
      loopPlayback = true,
      retryMutedAutoplay = false,
      maxPlaybackDuration = MAX_PLAYBACK_DURATION,
      refusedPlaybackUrl,
      onAuthRequired,
      onRetryVisibleChange,
      onLoadStart,
      onLoadedData,
      onPlaybackStarted,
      onEnded,
      onError,
      preload = 'none',
      onVideoDimensions,
      // Mobile-specific props
      onDoubleTap,
      onLongPress,
      onSwipeLeft,
      onSwipeRight,
      onPinch,
      onVolumeGesture,
      onBrightnessGesture,
      onOrientationChange,
      subtitleCues,
      subtitlesVisible,
      videoData,
      trafficSource,
      analyticsPosition = 0,
      objectFit = 'contain',
      showStickers = true,
      manageVisibility = true,
    },
    ref
  ) => {
    const { t } = useTranslation();
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const adoptedHostRef = useRef<HTMLDivElement | null>(null);
    const adoptedVideoRef = useRef<HTMLVideoElement | null>(null);
    const hlsRef = useRef<Hls | null>(null);
    const hlsMediaErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const containerRef = useRef<HTMLDivElement | null>(null);
    // The <video> the sticker buttons follow, kept in state so they re-measure
    // once it is mounted. Only held for a video with stickers to open.
    const hasClickableStickers = showStickers && !!videoData?.stickers?.some(isInteractiveVideoSticker);
    const [stickerVideoElement, setStickerVideoElement] = useState<HTMLVideoElement | null>(null);

    const fallbackUrlsKey = fallbackUrls?.join('\0') ?? '';
    const [ssrHandoffUrl] = useState<string | undefined>(() => {
      if (!isPriority || videoData?.ageRestricted === true || hlsUrl || !src) return undefined;
      const handoff = peekSsrVideoHandoff();
      if (handoff?.src && isProgressiveRenditionOf(handoff.src, src)) {
        return handoff.src;
      }
      return undefined;
    });
    // The rendition the edge already started counts as advertised, so it is kept.
    const effectiveFallbackUrls = useMemo(() => {
      const fallbacks = fallbackUrlsKey ? fallbackUrlsKey.split('\0') : [];
      return ssrHandoffUrl && !fallbacks.includes(ssrHandoffUrl)
        ? [ssrHandoffUrl, ...fallbacks]
        : fallbacks;
    }, [fallbackUrlsKey, ssrHandoffUrl]);
    // The server may already be playing the .mp4 alias. Keep the exact URL
    // through adoption, even after React claims and clears the handoff.
    const [handoffOriginal] = useState(() => {
      const handoff = isPriority ? peekSsrVideoHandoff() : null;
      const urls = [src ?? '', ...effectiveFallbackUrls];
      return findMatchingSsrHandoffIndex(handoff, urls, videoId) >= 0 ? handoff?.src : undefined;
    });
    const canonicalizeOriginal = !videoData?.ageRestricted && !videoData?.inheritedAgeRestriction &&
      !(handoffOriginal && (handoffOriginal === src || effectiveFallbackUrls.includes(handoffOriginal)));
    const baseUrls = useMemo(
      () => buildPlaybackUrls(src, effectiveFallbackUrls, { isVineMigrated: videoData?.isVineMigrated, canonicalizeOriginal }),
      [src, effectiveFallbackUrls, videoData?.isVineMigrated, canonicalizeOriginal]
    );

    const [initialSsrMatch] = useState(() => {
      if (!isPriority || videoData?.ageRestricted === true || refusedPlaybackUrl || hlsUrl) {
        return { urlIndex: -1, hasElement: false, hasLoadedFrame: false, isPlayingNow: false };
      }
      const handoff = peekSsrVideoHandoff();
      const urlIndex = findMatchingSsrHandoffIndex(handoff, baseUrls, videoId);
      if (urlIndex < 0 || !handoff) {
        return { urlIndex: -1, hasElement: false, hasLoadedFrame: false, isPlayingNow: false };
      }
      const el = handoff.element;
      const hasLoadedFrame = Boolean(el && el.readyState >= 2);
      const isPlayingNow = Boolean(el && hasLoadedFrame && !el.paused);
      return { urlIndex, hasElement: Boolean(el), hasLoadedFrame, isPlayingNow };
    });

    const [useAdoptedSlot, setUseAdoptedSlot] = useState(() => initialSsrMatch.hasElement);
    const [isPlaying, setIsPlaying] = useState(() => initialSsrMatch.isPlayingNow);
    const [isLoading, setIsLoading] = useState(() => !initialSsrMatch.hasLoadedFrame);
    const [showSlowSpinner, setShowSlowSpinner] = useState(false);
    const [hasLoadedOnce, setHasLoadedOnce] = useState(() => initialSsrMatch.hasLoadedFrame);
    const [posterLoadFailed, setPosterLoadFailed] = useState(false);
    const [hasError, setHasError] = useState(false);
    const [authRequiredUrl, setAuthRequiredUrl] = useState<string>();
    const requiresAuth = !!authRequiredUrl;
    const [denial, setDenial] = useState<'protected' | 'external' | null>(null);
    const authDeniedAfterVerification = denial !== null;
    useEffect(() => {
      if (!authDeniedAfterVerification || !onRetryVisibleChange) return;
      onRetryVisibleChange(true);
      return () => onRetryVisibleChange(false);
    }, [authDeniedAfterVerification, onRetryVisibleChange]);
    const [authCheckPending, setAuthCheckPending] = useState(() => videoData?.ageRestricted === true); // Only block poster while probing known age-restricted media
    const [authRetryCount, setAuthRetryCount] = useState(0);
    const [discoveredUrl, setDiscoveredUrl] = useState<string>();
    const retryUrl = discoveredUrl ?? refusedPlaybackUrl;
    const isChangingMuteState = useRef(false);
    const preservePreHydrationUnmuteRef = useRef(false);
    const adoptedResumeInFlightRef = useRef(false);
    const authenticatedDownloadRef = useRef<AbortController | null>(null);
    const blobUrlRef = useRef<string | null>(null); // Track blob URL for cleanup to prevent memory leaks

    useEffect(() => {
      setStickerVideoElement(hasClickableStickers ? videoRef.current : null);
    }, [hasClickableStickers, useAdoptedSlot]);

    // Adult verification hook
    const { isVerified: isAdultVerified, getAuthHeader } = useAdultVerification();
    useEffect(() => {
      if (authRequiredUrl) onAuthRequired?.(authRequiredUrl);
      if (authRequiredUrl || discoveredUrl || denial === 'protected') markAgeRestricted(videoData ?? videoId);
    }, [authRequiredUrl, discoveredUrl, denial, onAuthRequired, videoData, videoId]);
    // Keep the latest auth-header generator in a ref. getAuthHeader is keyed on the
    // signer, so a late-resolving signer (e.g. a browser extension that injects after
    // load) hands us a new reference. Reading it through a ref keeps it out of the load
    // effect's dependency array, so resolving auth never aborts an in-flight video load.
    const getAuthHeaderRef = useRef(getAuthHeader);
    getAuthHeaderRef.current = getAuthHeader;
    const isKnownAgeRestricted = videoData?.ageRestricted === true || !!retryUrl;

    const bunnyParentHash = useMemo(() => {
      if (!isBunnyPlaybackSelectionEnabled() || isKnownAgeRestricted || requiresAuth) return null;
      // HLS attaches first whenever it is set, and only a canonical master playlist
      // has a Bunny copy, so an MP4 hash alone must not hold back a stream the
      // lookup cannot rewrite (such as the low-bandwidth 480p variant).
      if (hlsUrl) return extractBunnyParentHash(hlsUrl);
      return baseUrls.map(extractBunnyParentHash).find((hash): hash is string => hash !== null) ?? null;
    }, [isKnownAgeRestricted, requiresAuth, hlsUrl, baseUrls]);

    const [bunnySelection, setBunnySelection] = useState<{
      parent: string | null;
      paths: ReadonlySet<string>;
      settled: boolean;
    }>(() => {
      if (!bunnyParentHash) {
        return { parent: null, paths: EMPTY_BUNNY_PATHS, settled: true };
      }
      if (initialSsrMatch.urlIndex >= 0) {
        // Latch SSR handoff once on mount so deleting the global handoff object
        // on the first effect run cannot flip selection back to pending.
        return { parent: bunnyParentHash, paths: EMPTY_BUNNY_PATHS, settled: true };
      }
      const cached = getCachedBunnyPlaybackPaths(bunnyParentHash);
      if (cached !== undefined) {
        return { parent: bunnyParentHash, paths: cached, settled: true };
      }
      if (isBunnySelectionCircuitOpen()) {
        return { parent: bunnyParentHash, paths: EMPTY_BUNNY_PATHS, settled: true };
      }
      return { parent: bunnyParentHash, paths: EMPTY_BUNNY_PATHS, settled: false };
    });
    const [failedBunnyHlsUrl, setFailedBunnyHlsUrl] = useState<string | null>(null);
    const bunnyHlsFailed = !!hlsUrl && failedBunnyHlsUrl === hlsUrl;

    // Only use latched component state so 30s cache TTL expiry or LRU eviction
    // cannot mutate URLs underneath an already-playing video element.
    const activeBunnyPaths = bunnyParentHash && bunnySelection.parent === bunnyParentHash
      ? bunnySelection.paths
      : EMPTY_BUNNY_PATHS;

    const playbackUrls = useMemo(() => {
      if (activeBunnyPaths.size === 0) return baseUrls;
      const confirmedBaseUrls = buildPlaybackUrls(src, effectiveFallbackUrls, {
        isVineMigrated: videoData?.isVineMigrated,
        confirmedPaths: activeBunnyPaths,
        canonicalizeOriginal,
      });
      return applyBunnyPlaybackSelection(confirmedBaseUrls, activeBunnyPaths);
    }, [baseUrls, activeBunnyPaths, src, effectiveFallbackUrls, videoData?.isVineMigrated, canonicalizeOriginal]);
    const availableHlsUrl = useMemo(
      () => (bunnyHlsFailed ? hlsUrl : applyBunnyHlsUrl(hlsUrl, activeBunnyPaths)),
      [bunnyHlsFailed, hlsUrl, activeBunnyPaths]
    );
    const [refusedHlsUrl, setRefusedHlsUrl] = useState<string | null>(null);
    const directUrls = useMemo(
      () => playbackUrls.filter((url) => url !== hlsUrl && !isHlsVideoUrl(url)),
      [playbackUrls, hlsUrl]
    );
    const hasDirectUrl = directUrls.length > 0;
    const allUrls = hlsUrl && hasDirectUrl ? directUrls : playbackUrls;
    const [currentUrlIndex, setCurrentUrlIndex] = useState(() =>
      refusedPlaybackUrl ? Math.max(0, allUrls.indexOf(refusedPlaybackUrl)) : Math.max(0, initialSsrMatch.urlIndex)
    );
    // Without a direct URL the stream is all there is, so it is always tried.
    const skipHls = hasDirectUrl && !!hlsUrl && availableHlsUrl === hlsUrl &&
      (refusedHlsUrl === hlsUrl || (!!retryUrl && directUrls.includes(retryUrl)));
    const effectiveHlsUrl = skipHls ? undefined : availableHlsUrl;
    const [protectedManifest, setProtectedManifest] = useState<string>();
    const manifestRefused = !!effectiveHlsUrl && protectedManifest === effectiveHlsUrl;
    const needsHlsAuth = isKnownAgeRestricted || manifestRefused;
    useEffect(() => {
      if (manifestRefused) markAgeRestricted(videoData ?? videoId);
    }, [manifestRefused, videoData, videoId]);

    // Mobile-specific state
    const [touchState, setTouchState] = useState<TouchState | null>(null);
    const [lastTapTime, setLastTapTime] = useState(0);
    const longPressTimerRef = useRef<NodeJS.Timeout | null>(null);

    const resolvedPlaybackId = playbackId ?? videoId;
    const {
      activeVideoId,
      getActiveVideoId,
      globalMuted,
      setGlobalMuted,
      registerVideo,
      setUserPaused,
      unregisterVideo,
      updateVideoVisibility,
      userPausedVideoId,
    } = useVideoPlayback();
    const isActive = activeVideoId === resolvedPlaybackId;
    const isUserPaused = userPausedVideoId === resolvedPlaybackId;
    const shouldBePlayingRef = useRef(isActive && !isUserPaused && !hasError);
    shouldBePlayingRef.current = isActive && !isUserPaused && !hasError;
    const isActiveRef = useRef(isActive);
    isActiveRef.current = isActive;

    // Store context functions in refs to avoid unstable dependencies in setRefs callback
    // This prevents infinite loops when context functions change reference
    const registerVideoRef = useRef(registerVideo);
    const unregisterVideoRef = useRef(unregisterVideo);
    const updateVideoVisibilityRef = useRef(updateVideoVisibility);
    const getActiveVideoIdRef = useRef(getActiveVideoId);
    const resolvedPlaybackIdRef = useRef(resolvedPlaybackId);
    const globalMutedRef = useRef(globalMuted);
    const manageVisibilityRef = useRef(manageVisibility);

    // Keep refs updated with latest values
    registerVideoRef.current = registerVideo;
    unregisterVideoRef.current = unregisterVideo;
    updateVideoVisibilityRef.current = updateVideoVisibility;
    getActiveVideoIdRef.current = getActiveVideoId;
    resolvedPlaybackIdRef.current = resolvedPlaybackId;
    globalMutedRef.current = globalMuted;
    manageVisibilityRef.current = manageVisibility;

    const allowWarming = useCallback(() => {
      if (isActiveRef.current || getActiveVideoIdRef.current?.() === resolvedPlaybackIdRef.current) {
        notifyActiveVideoBuffering(resolvedPlaybackIdRef.current, false);
      }
    }, []);

    const allowWarmingAfterPlayRefusal = useCallback(() => {
      if (videoRef.current && !authenticatedDownloadRef.current) allowWarming();
    }, [allowWarming]);

    const retryMutedAutoplayRef = useRef(retryMutedAutoplay);
    retryMutedAutoplayRef.current = retryMutedAutoplay;

    const handleAutoplayBlocked = useCallback((onUnsupportedSource: () => void) => {
      const video = videoRef.current;
      if (retryMutedAutoplayRef.current && video && !video.muted && shouldBePlayingRef.current) {
        video.muted = true;
        setGlobalMuted?.(true);
        video.play().catch(error => {
          handlePlayRejection(error, allowWarmingAfterPlayRefusal, onUnsupportedSource);
        });
        return;
      }
      allowWarmingAfterPlayRefusal();
    }, [allowWarmingAfterPlayRefusal, setGlobalMuted]);

    // Get responsive layout class
    const getLayoutClass = useCallback(() => {
      if (typeof window === 'undefined') return 'desktop-layout';

      const width = window.innerWidth;
      if (width < 480) return 'phone-layout';
      if (width < 1024) return 'tablet-layout'; // Changed from 768 to 1024
      return 'desktop-layout';
    }, []);

    const [layoutClass] = useState(getLayoutClass);

    const isMobile = useIsMobile();

    // Use intersection observer to detect when video is in viewport
    // Use multiple thresholds to get more granular visibility updates
    const { ref: inViewRef, inView, entry } = useInView({
      threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0], // Multiple thresholds for granular tracking
      rootMargin: '0px', // No margin, we want exact visibility
      triggerOnce: false, // Allow re-triggering when scrolling
      skip: !manageVisibility && !isActive,
    });
    const canStartBeforeActivation = Boolean(
      isPriority && manageVisibility && !entry && activeVideoId === null && !isUserPaused && !hasError,
    );
    const isEffectivelyActive = isActive || canStartBeforeActivation;
    const shouldStartPriorityPlayback = Boolean(isPriority && isEffectivelyActive && !isUserPaused && !hasError);
    const shouldStartPriorityPlaybackRef = useRef(shouldStartPriorityPlayback);
    shouldStartPriorityPlaybackRef.current = shouldStartPriorityPlayback;

    // Defer auth probes, poster fetches, and src attachment for off-screen cards so
    // initial page load gives the first video uncontested bandwidth on media.divine.video.
    const { ref: nearViewRef, inView: isNearView } = useInView({
      rootMargin: '300px 0px',
      triggerOnce: true,
      skip: !manageVisibility,
    });
    const shouldPrepareMedia = Boolean(isPriority || isActive || prepareMedia || hasLoadedOnce || (manageVisibility && (inView || isNearView)));
    const isVisibleForLoading = isPriority || isActive || (manageVisibility && inView);

    const isBunnySelectionPending = Boolean(
      bunnyParentHash &&
      shouldPrepareMedia &&
      !(bunnySelection.parent === bunnyParentHash && bunnySelection.settled)
    );
    const isBunnySelectionPendingRef = useRef(isBunnySelectionPending);
    isBunnySelectionPendingRef.current = isBunnySelectionPending;
    // Also set when HLS is refused and the MP4 takes over.
    const deferredPlayForBunnyRef = useRef(false);

    useEffect(() => {
      if (!isBunnySelectionPending || !bunnyParentHash) return;
      const cached = getCachedBunnyPlaybackPaths(bunnyParentHash);
      if (cached !== undefined) {
        setBunnySelection({ parent: bunnyParentHash, paths: cached, settled: true });
        return;
      }
      if (isBunnySelectionCircuitOpen()) {
        setBunnySelection({ parent: bunnyParentHash, paths: EMPTY_BUNNY_PATHS, settled: true });
        return;
      }
      let cancelled = false;
      void selectBunnyPlaybackPaths(bunnyParentHash)
        .catch(() => EMPTY_BUNNY_PATHS)
        .then((paths) => {
          if (!cancelled) {
            setBunnySelection({ parent: bunnyParentHash, paths, settled: true });
          }
        });
      return () => {
        cancelled = true;
      };
    }, [isBunnySelectionPending, bunnyParentHash]);

    const { mediaUrl: authenticatedPosterUrl } = useAuthenticatedMediaUrl(poster, {
      enabled: shouldPrepareMedia && !!poster && !requiresAuth && !authCheckPending,
      ageRestricted: videoData?.ageRestricted === true && !!poster && isDivineMediaOrigin(poster),
    });
    const overlayPosterUrl = authenticatedPosterUrl ||
      (poster && !isProtectedDivineMediaUrl(poster) ? poster : undefined);
    const canShowPoster = shouldPrepareMedia && !requiresAuth && !authCheckPending && !authDeniedAfterVerification && !hasError;

    useEffect(() => {
      setPosterLoadFailed(false);
    }, [overlayPosterUrl]);

    useEffect(() => {
      if (!isVisibleForLoading || !isLoading || hasLoadedOnce || hasError || requiresAuth || authDeniedAfterVerification) {
        setShowSlowSpinner(false);
        return;
      }
      const timer = setTimeout(() => {
        setShowSlowSpinner(true);
      }, 250);
      return () => clearTimeout(timer);
    }, [isVisibleForLoading, isLoading, hasLoadedOnce, hasError, requiresAuth, authDeniedAfterVerification]);

    // View event tracking state (throttled to 1 update/sec)
    const [playbackSecond, setPlaybackSecond] = useState(0);
    const [videoDuration, setVideoDuration] = useState(0);
    const playbackSecondRef = useRef(0);
    const playbackStartedRef = useRef(false);
    // Tracks whether HLS.js is currently being dynamically imported so the active-
    // playback effect does not call video.play() before any source is attached.
    const isHlsLoadingRef = useRef(false);

    // Track video view metrics and publish Kind 22236 events
    useVideoMetricsTracker({
      video: videoData ?? null,
      isPlaying,
      currentTime: playbackSecond,
      duration: videoDuration,
      source: trafficSource,
      enabled: !!videoData,
      visibilityRatio: manageVisibility || isActive ? entry?.intersectionRatio ?? 0 : 0,
      position: analyticsPosition,
    });

    // Combine refs - minimize dependencies for stability
    // IMPORTANT: Use refs for context functions to keep this callback stable
    // and prevent infinite loops when context functions change reference
    const setRefs = useCallback(
      (node: HTMLVideoElement | null) => {
        verboseLog(`[VideoPlayer ${videoId}] setRefs called with node:`, node ? 'HTMLVideoElement' : 'null');

        // Set video ref
        videoRef.current = node;

        // Set intersection observer refs
        inViewRef(node);
        nearViewRef(node);

        // Set forwarded ref
        if (ref) {
          if (typeof ref === 'function') {
            ref(node);
          } else if ('current' in ref) {
            (ref as React.MutableRefObject<HTMLVideoElement | null>).current = node;
          }
        }

        // Register/unregister video with context using refs (stable references)
        if (node) {
          verboseLog(`[VideoPlayer ${videoId}] Registering video element`);
          // Preserve a viewer's pre-hydration unmute choice until globalMuted commits
          if (!preservePreHydrationUnmuteRef.current) {
            node.muted = globalMutedRef.current;
          }
          registerVideoRef.current(resolvedPlaybackId, node);
        } else {
          verboseLog(`[VideoPlayer ${videoId}] Unregistering video element`);
          unregisterVideoRef.current(resolvedPlaybackId);
        }
      },
      [resolvedPlaybackId, videoId, inViewRef, nearViewRef, ref] // Removed registerVideo, unregisterVideo, globalMuted - use refs instead
    );

    const observeGif = useCallback((node: HTMLDivElement | null) => {
      inViewRef(node);
      nearViewRef(node);
    }, [inViewRef, nearViewRef]);

    // Set container ref
    const setContainerRef = useCallback((node: HTMLDivElement | null) => {
      containerRef.current = node;
    }, []);

    // Handle visibility changes - report visibility ratio to context
    // Priority videos report full visibility immediately to skip observer wait
    useEffect(() => {
      if (!manageVisibility) {
        return;
      }
      if (isPriority && !entry && !hasError) {
        // Priority video: report as fully visible before observer fires
        verboseLog(`[VideoPlayer ${videoId}] Priority video: reporting immediate full visibility`);
        updateVideoVisibility(resolvedPlaybackId, 1.0);
      } else if (entry && !hasError) {
        const visibilityRatio = entry.intersectionRatio;
        verboseLog(`[VideoPlayer ${videoId}] Visibility: ${(visibilityRatio * 100).toFixed(1)}%`);
        updateVideoVisibility(resolvedPlaybackId, visibilityRatio);
      } else if (!entry || !inView) {
        // Not visible at all
        updateVideoVisibility(resolvedPlaybackId, 0);
      }
    }, [entry, inView, manageVisibility, resolvedPlaybackId, videoId, hasError, updateVideoVisibility, isPriority]);

    // Update playing state based on active status and control video playback
    useEffect(() => {
      verboseLog(`[VideoPlayer ${videoId}] Active status changed: ${isActive}`);
      setIsPlaying(isEffectivelyActive && !isUserPaused);
      if (!isEffectivelyActive) playbackStartedRef.current = false;

      // Actually control the video element
      if (videoRef.current) {
        if (isActive && !isUserPaused && !hasError) {
          if (isHlsLoadingRef.current) {
            verboseLog(`[VideoPlayer ${videoId}] Deferring play() while HLS.js chunk loads`);
            return;
          }
          if (isBunnySelectionPendingRef.current) {
            verboseLog(`[VideoPlayer ${videoId}] Deferring play() while Bunny selection resolves`);
            deferredPlayForBunnyRef.current = true;
            return;
          }
          verboseLog(`[VideoPlayer ${videoId}] Starting playback`);
          // Ensure video is not already playing before calling play()
          if (videoRef.current.paused) {
            notifyActiveVideoBuffering(resolvedPlaybackId, true);
            videoRef.current.play().catch((error) => {
              debugError(`[VideoPlayer ${videoId}] Failed to start playback:`, error);
              handlePlayRejection(error, () => handleAutoplayBlocked(handleError), handleError);
            });
          }
        } else if (!isEffectivelyActive && getActiveVideoIdRef.current?.() !== resolvedPlaybackId) {
          // ALWAYS pause when not active, regardless of loading state
          // This ensures only one video can play at a time
          verboseLog(`[VideoPlayer ${videoId}] Stopping playback`);
          videoRef.current.pause();
          if (videoRef.current.currentTime > 0) {
            videoRef.current.currentTime = 0;
          }
        }
      }
    }, [isActive, isEffectivelyActive, isUserPaused, videoId, hasError]);

    // Paused, failed, and gated clips can warm their neighbors without firing `playing`.
    useEffect(() => {
      if (isActive && (isUserPaused || hasError || requiresAuth || authDeniedAfterVerification)) {
        allowWarming();
      }
    }, [isActive, isUserPaused, hasError, requiresAuth, authDeniedAfterVerification, allowWarming]);

    // Sync video muted state with global muted state
    useEffect(() => {
      if (videoRef.current) {
        if (preservePreHydrationUnmuteRef.current) {
          if (globalMuted) {
            return;
          }
          preservePreHydrationUnmuteRef.current = false;
        }
        const video = videoRef.current;
        const shouldBePlayingCheck = isActive && !isUserPaused && !hasError;
        let outerFrame: number | undefined;
        let innerFrame: number | undefined;
        let settleTimer: ReturnType<typeof setTimeout> | undefined;

        verboseLog(`[VideoPlayer ${videoId}] Syncing muted state to: ${globalMuted}, isActive: ${isActive}, shouldBePlaying: ${shouldBePlayingCheck}`);

        // Set flag to ignore pause events during mute state change
        isChangingMuteState.current = true;

        // Change muted state
        video.muted = globalMuted;

        // If this video should be playing (is active and ready), ensure it stays playing
        if (shouldBePlayingCheck) {
          // Use requestAnimationFrame to let browser process the mute change first
          outerFrame = requestAnimationFrame(() => {
            outerFrame = undefined;
            if (videoRef.current !== video) return;
            // Then use another one to ensure we're after any browser-triggered events
            innerFrame = requestAnimationFrame(() => {
              innerFrame = undefined;
              if (videoRef.current !== video) return;
              if (
                video.paused &&
                shouldBePlayingRef.current &&
                !isHlsLoadingRef.current &&
                !isBunnySelectionPendingRef.current
              ) {
                verboseLog(`[VideoPlayer ${videoId}] Video paused after mute change, resuming...`);
                video.play().catch(error => {
                  verboseLog(`[VideoPlayer ${videoId}] Failed to resume after mute change:`, error);
                  handlePlayRejection(error, () => handleAutoplayBlocked(handleError), handleError);
                });
              }
              // Clear flag after we've handled playback
              isChangingMuteState.current = false;
            });
          });
        } else {
          // Not active, just clear the flag after events settle
          settleTimer = setTimeout(() => {
            settleTimer = undefined;
            isChangingMuteState.current = false;
          }, 100);
        }
        return () => {
          if (outerFrame !== undefined) cancelAnimationFrame(outerFrame);
          if (innerFrame !== undefined) cancelAnimationFrame(innerFrame);
          if (settleTimer !== undefined) clearTimeout(settleTimer);
          isChangingMuteState.current = false;
        };
      }
    }, [globalMuted, videoId, isActive, isUserPaused, hasError]);

    // Handle play/pause
    const togglePlay = useCallback(() => {
      verboseLog(`[VideoPlayer ${videoId}] togglePlay called, isPlaying: ${isPlaying}`);
      if (!videoRef.current) {
        verboseLog(`[VideoPlayer ${videoId}] No video ref available`);
        return;
      }

      if (isPlaying) {
        verboseLog(`[VideoPlayer ${videoId}] Pausing video`);
        setUserPaused(resolvedPlaybackId, true);
        videoRef.current.pause();
      } else {
        verboseLog(`[VideoPlayer ${videoId}] Attempting to play video`);
        setUserPaused(resolvedPlaybackId, false);
        // While the Bunny lookup holds back src, play() stays pending and settles
        // against whichever source the load effect attaches next. That source's
        // error event reaches the current handleError; this closure's URL list
        // predates the selection and would mark the canonical rendition failed.
        const playedBeforeSource = isBunnySelectionPendingRef.current;
        videoRef.current.play().catch((error) => {
          debugError(`[VideoPlayer ${videoId}] Play failed:`, error);
          handlePlayRejection(error, allowWarmingAfterPlayRefusal, playedBeforeSource ? () => {} : handleError);
          setIsPlaying(false);
        });
      }
      setIsPlaying(!isPlaying);
    }, [videoId, isPlaying, resolvedPlaybackId, setUserPaused, allowWarmingAfterPlayRefusal]);







    // Touch gesture handlers
    const handleTouchStart = useCallback((e: React.TouchEvent) => {
      if (!isMobile) return;

      // Check if touch started on a button (ignore control buttons)
      const target = e.target as HTMLElement;
      const isButton = target.closest('button');
      if (isButton) {
        return; // Don't handle touch gestures if touching a button
      }

      const touch = e.touches[0];
      const currentTime = Date.now();

      // Clear any existing long press timer
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
      }

      // Set up touch state
      setTouchState({
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: currentTime,
        touches: e.touches.length,
        identifier: touch.identifier,
      });

      // Start long press timer
      const timer = setTimeout(() => {
        onLongPress?.();
      }, 500);
      longPressTimerRef.current = timer;

    }, [isMobile, onLongPress]);

    const handleTouchMove = useCallback((e: React.TouchEvent) => {
      if (!isMobile || !touchState) return;

      // Check if touch is on a button (ignore control buttons)
      const target = e.target as HTMLElement;
      const isButton = target.closest('button');
      if (isButton) {
        return; // Don't handle touch gestures if touching a button
      }

      const touch = e.touches[0];
      const deltaX = touch.clientX - touchState.startX;
      const deltaY = touch.clientY - touchState.startY;

      // Clear long press timer on movement
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }

      // Handle pinch gesture
      if (e.touches.length === 2 && touchState.touches === 1) {
        const touch1 = e.touches[0];
        const touch2 = e.touches[1];
        const distance = Math.sqrt(
          Math.pow(touch2.clientX - touch1.clientX, 2) +
          Math.pow(touch2.clientY - touch1.clientY, 2)
        );

        // Calculate scale direction (simplified)
        const direction = distance > 100 ? 'out' : 'in';
        onPinch?.({ scale: distance / 100, direction });
      }

      // Handle volume/brightness gestures (vertical swipes)
      if (Math.abs(deltaY) > Math.abs(deltaX) && Math.abs(deltaY) > 30) {
        const containerWidth = containerRef.current?.clientWidth || 300;
        const isRightSide = touchState.startX > containerWidth / 2;
        const direction = deltaY > 0 ? 'down' : 'up';

        if (isRightSide) {
          onVolumeGesture?.({ direction, delta: Math.abs(deltaY) });
        } else {
          onBrightnessGesture?.({ direction, delta: Math.abs(deltaY) });
        }
      }
    }, [isMobile, touchState, onPinch, onVolumeGesture, onBrightnessGesture]);

    const handleTouchEnd = useCallback((e: React.TouchEvent) => {
      if (!isMobile || !touchState) return;

      // Check if touch target is a button FIRST (ignore taps on control buttons)
      const target = e.target as HTMLElement;
      const isButton = target.closest('button');
      if (isButton) {
        // Clear any state and timers, but don't process any gestures
        if (longPressTimerRef.current) {
          clearTimeout(longPressTimerRef.current);
          longPressTimerRef.current = null;
        }
        setTouchState(null);
        return; // Don't handle tap/swipe gestures if touching a button
      }

      // Clear long press timer
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }

      const currentTime = Date.now();
      const duration = currentTime - touchState.startTime;
      const deltaX = (e.changedTouches[0]?.clientX || touchState.startX) - touchState.startX;
      const deltaY = (e.changedTouches[0]?.clientY || touchState.startY) - touchState.startY;

      // Handle tap gesture
      if (duration < 300 && Math.abs(deltaX) < 10 && Math.abs(deltaY) < 10) {
        const timeSinceLastTap = currentTime - lastTapTime;

        if (timeSinceLastTap < 300) {
          // Double tap
          onDoubleTap?.();
        } else {
          // Single tap - toggle play/pause
          togglePlay();
        }
        setLastTapTime(currentTime);
      }

      // Handle swipe gestures
      if (Math.abs(deltaX) > 50 && Math.abs(deltaX) > Math.abs(deltaY)) {
        if (deltaX > 0) {
          onSwipeRight?.();
        } else {
          onSwipeLeft?.();
        }
      }

      setTouchState(null);
    }, [isMobile, touchState, lastTapTime, togglePlay, onDoubleTap, onSwipeLeft, onSwipeRight]);

    // Track load timing
    const loadStartTime = useRef<number | null>(null);

    // Handle video events
    const handleLoadStart = () => {
      loadStartTime.current = performance.now();
      if (shouldBePlayingRef.current) notifyActiveVideoBuffering(resolvedPlaybackId, true);
      verboseLog(`[VideoPlayer ${videoId}] Load started at ${loadStartTime.current.toFixed(2)}ms`);
      // Only show loading state if video hasn't loaded once yet
      if (!hasLoadedOnce) {
        setIsLoading(true);
      }
      setHasError(false);
      setDenial(null);
      onLoadStart?.();
    };


    const handleLoadedData = () => {
      const loadEndTime = performance.now();
      const loadDuration = loadStartTime.current ? loadEndTime - loadStartTime.current : 0;
      verboseLog(`[VideoPlayer ${videoId}] Data loaded after ${loadDuration.toFixed(2)}ms`);
      verboseLog(`[VideoPlayer ${videoId}] Video URL: ${src}`);
      if (videoRef.current) {
        const width = videoRef.current.videoWidth;
        const height = videoRef.current.videoHeight;
        const isVertical = height > width;
        verboseLog(`[VideoPlayer ${videoId}] Video dimensions: ${width}x${height} (${isVertical ? 'vertical' : 'horizontal'})`);
        verboseLog(`[VideoPlayer ${videoId}] Video duration: ${videoRef.current.duration}s`);

        // Set duration for view metrics tracking
        setVideoDuration(videoRef.current.duration || 0);

        // Report dimensions to parent component
        onVideoDimensions?.({ width, height, isVertical });

        // Record bandwidth sample for adaptive quality selection
        // Try to get actual transfer size from Performance API first
        const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
        const playedUrl = allUrls[currentUrlIndex] || src;
        const videoEntry = entries.find(e =>
          (playedUrl && e.name.includes(playedUrl)) ||
          (effectiveHlsUrl && e.name.includes(effectiveHlsUrl))
        );

        if (videoEntry && videoEntry.transferSize > 0 && loadDuration > 0) {
          // Use actual transfer size from Performance API
          verboseLog(`[VideoPlayer ${videoId}] Recording bandwidth: ${videoEntry.transferSize} bytes in ${loadDuration.toFixed(0)}ms`);
          bandwidthTracker.recordLoad(videoEntry.transferSize, loadDuration);
        } else if (loadDuration > 0 && videoRef.current.duration > 0) {
          // Estimate based on video duration and typical bitrate
          // 720p ~2.5 Mbps = 312.5 KB/s, 480p ~1.5 Mbps = 187.5 KB/s
          // Use conservative estimate (480p) to avoid overestimating bandwidth
          const estimatedBytes = Math.round(videoRef.current.duration * 187500);
          verboseLog(`[VideoPlayer ${videoId}] Recording bandwidth (estimated): ${estimatedBytes} bytes in ${loadDuration.toFixed(0)}ms`);
          bandwidthTracker.recordLoad(estimatedBytes, loadDuration);
        }
      }

      // Mark as loaded and hide blurhash permanently
      setIsLoading(false);
      setHasLoadedOnce(true);
      setDenial(null);

      if (isActive && !isUserPaused && !hasError && videoRef.current?.paused) {
        videoRef.current.play().catch((error) => {
          debugError(`[VideoPlayer ${videoId}] Failed to resume after load:`, error);
          handlePlayRejection(error, allowWarmingAfterPlayRefusal, handleError);
        });
      }

      // Emit first video load metric (only once)
      if (loadDuration > 0 && typeof window !== 'undefined') {
        trackFirstVideoPlayback();
        window.dispatchEvent(new CustomEvent('performance-metric', {
          detail: {
            firstVideoLoad: Math.round(loadDuration),
          }
        }));
      }

      setIsLoading(false);
      onLoadedData?.();
    };

    /**
     * Drops a refused or failed HLS stream so the source effect loads the MP4 instead.
     * A refusal of the playlist itself can also be remembered for later players.
     * Returns false if the stream is all this video has.
     */
    const leaveRefusedHls = useCallback((refusedUrl: string, rememberRefusal = true): boolean => {
      if (rememberRefusal) markHlsUnavailable(refusedUrl);
      if (!hasDirectUrl) return false;
      verboseLog(`[VideoPlayer ${videoId}] Leaving HLS for this player, playing the MP4`);
      // Without this the MP4 would load but wait for another play request.
      deferredPlayForBunnyRef.current = shouldBePlayingRef.current;
      setRefusedHlsUrl(refusedUrl);
      setIsLoading(true);
      setHasError(false);
      return true;
    }, [videoId, hasDirectUrl]);

    const handleError = useCallback(async () => {
      debugError(`[VideoPlayer ${videoId}] Error loading video from URL index ${currentUrlIndex}: ${allUrls[currentUrlIndex]}`);

      const failedUrl = allUrls[currentUrlIndex] || effectiveHlsUrl || src;
      const hasImmediateOriginalFallback =
        !!failedUrl &&
        allUrls.slice(currentUrlIndex + 1).some((candidate) => isProgressiveRenditionOf(failedUrl, candidate));
      // Native HLS attaches the manifest to the element directly, so probe the
      // manifest that actually failed rather than the direct-URL fallback list.
      const failedElement = videoRef.current;
      // Read before the auth probe below: hls.js may hand over to the MP4 while it runs.
      const attachedHls = hlsRef.current;
      const nativeHlsFailed = !!effectiveHlsUrl && !!failedElement &&
        (failedElement.currentSrc === effectiveHlsUrl || failedElement.getAttribute('src') === effectiveHlsUrl);
      if (nativeHlsFailed && isBunnyPlaybackUrl(effectiveHlsUrl) && hlsUrl && effectiveHlsUrl !== hlsUrl) {
        verboseLog(`[VideoPlayer ${videoId}] Bunny native HLS failed, falling back to canonical HLS`);
        setFailedBunnyHlsUrl(hlsUrl);
        setIsLoading(true);
        setHasError(false);
        return;
      }
      const authProbeUrl = nativeHlsFailed ? effectiveHlsUrl : failedUrl;
      const shouldProbeAuth = authProbeUrl &&
        isDivineMediaOrigin(authProbeUrl) &&
        (nativeHlsFailed || !hasImmediateOriginalFallback);
      const waitForHls = attachedHls && effectiveHlsUrl && failedElement && currentUrlIndex === allUrls.length - 1;
      if (waitForHls) {
        // Give hls.js a chance to handle the error. A media element error
        // alone does not guarantee a fatal callback from hls.js. Give
        // protected media time to report an age-check refusal too.
        if (hlsMediaErrorTimer.current !== null) return;
        hlsMediaErrorTimer.current = setTimeout(() => {
          hlsMediaErrorTimer.current = null;
          if (
            hlsRef.current !== attachedHls ||
            videoRef.current !== failedElement ||
            (!failedElement.error && failedElement.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
          ) return;

          hlsRef.current = null;
          attachedHls.destroy();
          if (isBunnyPlaybackUrl(effectiveHlsUrl) && hlsUrl && effectiveHlsUrl !== hlsUrl) {
            setFailedBunnyHlsUrl(hlsUrl);
            return;
          }
          if (leaveRefusedHls(effectiveHlsUrl, false)) return;
          setIsLoading(false);
          setHasError(true);
          onError?.();
        }, shouldProbeAuth ? 3000 : 1000);
        setIsLoading(true);
        setHasError(false);
      }

      if (shouldProbeAuth) {
        const authResult = await checkMediaAuth(authProbeUrl);
        if (attachedHls && hlsRef.current !== attachedHls) return;
        if (isAuthRefusal(authResult)) {
          if (waitForHls && hlsMediaErrorTimer.current !== null) {
            clearTimeout(hlsMediaErrorTimer.current);
            hlsMediaErrorTimer.current = null;
          }
          debugError(`[VideoPlayer ${videoId}] Media auth required after load failure (${authResult.status})`);

          setHasError(false);
          if (isAdultVerified && nativeHlsFailed) {
            // Native HLS cannot attach an auth header, so a retry would reload the
            // same unsigned manifest. Stop here, as the hls.js auth handler does.
            setDenial('protected');
            setIsLoading(false);
          } else if (isAdultVerified) {
            setDiscoveredUrl(authProbeUrl);
            setIsLoading(true);
            setDenial(null);
            setAuthRetryCount(prev => prev + 1);
          } else {
            setAuthRequiredUrl(authProbeUrl);
            setIsLoading(false);
          }
          return;
        }

        if (nativeHlsFailed && authResult?.status === HLS_UNAVAILABLE_STATUS && leaveRefusedHls(effectiveHlsUrl)) {
          return;
        }
      }

      if (nativeHlsFailed) {
        // The source effect attaches the stream whatever the URL index is, so moving
        // down the list would only load it again. Leave the stream so the MP4 loads instead.
        if (leaveRefusedHls(effectiveHlsUrl, false)) return;
        debugError(`[VideoPlayer ${videoId}] HLS failed and this video has nothing else to play`);
        setIsLoading(false);
        setHasError(true);
        onError?.();
        return;
      }

      if (waitForHls) return;

      if (hasImmediateOriginalFallback) {
        // The fallback doesn't wait for this probe, but the rendition is only hidden
        // for later mounts once the probe rules out an auth refusal.
        void checkMediaAuth(failedUrl).then((authResult) => {
          if (authResult && authResult.status !== 0 && !isAuthRefusal(authResult)) {
            markProgressiveUnavailable(failedUrl);
          }
        });
      } else if (failedUrl) {
        markProgressiveUnavailable(failedUrl);
      }

      // Try next fallback URL if available
      if (currentUrlIndex < allUrls.length - 1) {
        verboseLog(`[VideoPlayer ${videoId}] Trying fallback URL ${currentUrlIndex + 1}/${allUrls.length - 1}`);
        setCurrentUrlIndex(currentUrlIndex + 1);
        setIsLoading(true);
        setHasError(false);
      } else {
        debugError(`[VideoPlayer ${videoId}] All URLs failed, no more fallbacks`);
        setIsLoading(false);
        setHasError(true);
        onError?.();
      }
    }, [videoId, currentUrlIndex, allUrls, effectiveHlsUrl, hlsUrl, leaveRefusedHls, src, isAdultVerified, onError]);

    const handleEnded = () => {
      verboseLog(
        `[VideoPlayer ${videoId}] Video ended${loopPlayback ? ', auto-looping' : ''}`
      );
      onEnded?.();
      // Default feed behavior loops short-form videos in place.
      if (loopPlayback && videoRef.current) {
        videoRef.current.currentTime = 0;
        videoRef.current.play().catch((error) => {
          debugError(`[VideoPlayer ${videoId}] Failed to loop video:`, error);
          handlePlayRejection(error, allowWarmingAfterPlayRefusal, handleError);
          setIsPlaying(false);
        });
      }
    };

    const handleTimeUpdate = useCallback(() => {
      const video = videoRef.current;
      if (!video) return;

      if (loopPlayback && video.currentTime >= maxPlaybackDuration) {
        video.currentTime = 0;
      }

      // Update playback second for metrics tracking (throttled to 1/sec)
      const sec = Math.floor(video.currentTime);
      if (sec !== playbackSecondRef.current) {
        playbackSecondRef.current = sec;
        setPlaybackSecond(sec);
      }
    }, [loopPlayback, maxPlaybackDuration]);

    // Handle age verification completion - retry video load
    const handleAgeVerified = useCallback(() => {
      verboseLog(`[VideoPlayer ${videoId}] Age verified, retrying video load`);
      setDiscoveredUrl(authRequiredUrl ?? effectiveHlsUrl ?? allUrls[currentUrlIndex]);
      setAuthRequiredUrl(undefined);
      setAuthCheckPending(false); // No need to re-check, user just verified
      setIsLoading(true);
      setHasError(false);
      setDenial(null);
      setAuthRetryCount(prev => prev + 1);
    }, [videoId, authRequiredUrl, effectiveHlsUrl, allUrls, currentUrlIndex]);

    // Handle play/pause state changes
    const handlePlay = () => {
      verboseLog(`[VideoPlayer ${videoId}] Play event fired, isActive: ${isActive}`);
      // If this video started playing but it's not the active video, pause it immediately
      // This prevents multiple videos from playing simultaneously
      const isCurrentlyActive = isEffectivelyActive || getActiveVideoIdRef.current?.() === resolvedPlaybackId;
      if (!isCurrentlyActive && videoRef.current) {
        verboseLog(`[VideoPlayer ${videoId}] Not active, pausing immediately`);
        videoRef.current.pause();
        return;
      }
      setIsPlaying(true);
    };

    // Report playback start on `playing` (actual frame rendering after buffering),
    // not `play` (which fires synchronously when .play() is invoked at readyState 0
    // and would kick off next-video prefetches while video #1 is still loading).
    const handlePlaying = () => {
      verboseLog(`[VideoPlayer ${videoId}] Playing event fired, isActive: ${isActive}`);
      const isCurrentlyActive = isEffectivelyActive || getActiveVideoIdRef.current?.() === resolvedPlaybackId;
      if (!isCurrentlyActive) {
        verboseLog(`[VideoPlayer ${videoId}] Not active on playing, pausing immediately`);
        videoRef.current?.pause();
        return;
      }
      setIsPlaying(true);
      setIsLoading(false);
      setHasLoadedOnce(true);
      allowWarming();
      if (!playbackStartedRef.current) {
        playbackStartedRef.current = true;
        onPlaybackStarted?.();
      }
    };
    const handleWaiting = () => {
      if (shouldBePlayingRef.current) {
        notifyActiveVideoBuffering(resolvedPlaybackId, true);
      }
    };
    const handlePause = () => {
      // Ignore pause events that occur during mute state changes
      if (isChangingMuteState.current) {
        verboseLog(`[VideoPlayer ${videoId}] Pause event fired (ignored - changing mute state)`);
        return;
      }
      verboseLog(`[VideoPlayer ${videoId}] Pause event fired`);
      setIsPlaying(false);
      // A paused active video no longer needs the bandwidth; let the warmer resume.
      allowWarming();
    };

    // Handle orientation changes
    useEffect(() => {
      if (!isMobile || !onOrientationChange) return;

      const handleOrientationChange = () => {
        const orientation = screen.orientation?.type || 'portrait-primary';
        onOrientationChange(orientation);
      };

      window.addEventListener('orientationchange', handleOrientationChange);

      return () => {
        window.removeEventListener('orientationchange', handleOrientationChange);
      };
    }, [isMobile, onOrientationChange]);



    // Reset URL index / error state when the computed URL list changes
    const didInitUrlsRef = useRef(false);
    useEffect(() => {
      if (allUrls.length === 0) {
        debugError(`[VideoPlayer ${videoId}] No valid URLs provided!`);
        setHasError(true);
        return;
      }
      if (!didInitUrlsRef.current) {
        didInitUrlsRef.current = true;
        verboseLog(`[VideoPlayer ${videoId}] Initialized with ${allUrls.length} URLs (primary: ${!!src}, fallbacks: ${fallbackUrls?.length || 0})`);
        return;
      }
      const adoptedEl = adoptedVideoRef.current;
      if (adoptedEl) {
        const adoptedSrc = adoptedEl.currentSrc || adoptedEl.src;
        const matchingIndex = adoptedSrc ? allUrls.indexOf(adoptedSrc) : -1;
        if (matchingIndex >= 0) {
          setCurrentUrlIndex(matchingIndex);
          return;
        }
      }
      setCurrentUrlIndex(retryUrl ? Math.max(0, allUrls.indexOf(retryUrl)) : 0);
      verboseLog(`[VideoPlayer ${videoId}] Initialized with ${allUrls.length} URLs (primary: ${!!src}, fallbacks: ${fallbackUrls?.length || 0})`);
    }, [allUrls, videoId, src, fallbackUrls?.length, retryUrl]);

    const adoptedEventHandlersRef = useRef({
      handleLoadStart,
      handleLoadedData,
      handleError,
      handleEnded,
      handleTimeUpdate,
      handlePlay,
      handlePlaying,
      handleWaiting,
      handlePause,
      togglePlay,
      isMobile,
      allowWarming,
      allowWarmingAfterPlayRefusal,
      handleAutoplayBlocked,
      onPlaybackStarted,
      onVideoDimensions,
      setGlobalMuted,
      isEffectivelyActive,
    });
    adoptedEventHandlersRef.current = {
      handleLoadStart,
      handleLoadedData,
      handleError,
      handleEnded,
      handleTimeUpdate,
      handlePlay,
      handlePlaying,
      handleWaiting,
      handlePause,
      togglePlay,
      isMobile,
      allowWarming,
      allowWarmingAfterPlayRefusal,
      handleAutoplayBlocked,
      onPlaybackStarted,
      onVideoDimensions,
      setGlobalMuted,
      isEffectivelyActive,
    };

    const videoClassName = cn(
      'w-full h-full relative z-10 bg-transparent',
      objectFit === 'cover' ? 'object-cover' : 'object-contain',
    );

    const adoptionConfigRef = useRef({
      allUrls,
      videoId,
      videoClassName,
      loopPlayback,
      hasClickableStickers,
      currentUrlIndex,
    });
    adoptionConfigRef.current = {
      allUrls,
      videoId,
      videoClassName,
      loopPlayback,
      hasClickableStickers,
      currentUrlIndex,
    };

    const assignForwardedRef = (
      forwardedRef: React.ForwardedRef<HTMLVideoElement> | null | undefined,
      node: HTMLVideoElement | null,
    ) => {
      if (!forwardedRef) return;
      if (typeof forwardedRef === 'function') {
        forwardedRef(node);
      } else if ('current' in forwardedRef) {
        (forwardedRef as React.MutableRefObject<HTMLVideoElement | null>).current = node;
      }
    };

    const refRef = useRef(ref);
    refRef.current = ref;
    const setRefsRef = useRef(setRefs);
    setRefsRef.current = setRefs;
    const registeredAdoptedRef = useRef(false);
    const lastSyncedSetRefsRef = useRef<typeof setRefs | null>(null);
    const lastForwardedRefRef = useRef<React.ForwardedRef<HTMLVideoElement> | null>(null);

    useLayoutEffect(() => {
      if (!useAdoptedSlot) return;
      const host = adoptedHostRef.current;
      if (!host) return;

      const {
        allUrls: initialUrls,
        videoId: initialVideoId,
        videoClassName: initialClassName,
        loopPlayback: initialLoopPlayback,
        hasClickableStickers: initialHasStickers,
        currentUrlIndex: initialUrlIndex,
      } = adoptionConfigRef.current;

      const claimed = claimSsrVideoHandoff(initialUrls, initialVideoId);
      const adoptedEl = claimed?.handoff.element;
      if (!claimed || !adoptedEl) {
        setHasLoadedOnce(false);
        setIsLoading(true);
        setIsPlaying(false);
        setCurrentUrlIndex(0);
        setUseAdoptedSlot(false);
        return;
      }

      const handoff: SsrVideoHandoff = claimed.handoff;
      adoptedVideoRef.current = adoptedEl;

      adoptedEl.removeAttribute('id');
      adoptedEl.autoplay = false;
      adoptedEl.removeAttribute('autoplay');
      adoptedEl.style.objectFit = '';
      adoptedEl.className = initialClassName;
      adoptedEl.loop = initialLoopPlayback;
      adoptedEl.playsInline = true;
      adoptedEl.disableRemotePlayback = true;
      adoptedEl.crossOrigin = 'anonymous';
      if (
        (adoptedEl.muted === false || handoff.unmutedBeforeHandoff === true) &&
        globalMutedRef.current === true &&
        typeof adoptedEventHandlersRef.current.setGlobalMuted === 'function'
      ) {
        adoptedEl.muted = false;
        globalMutedRef.current = false;
        preservePreHydrationUnmuteRef.current = true;
        adoptedEventHandlersRef.current.setGlobalMuted(false);
      } else {
        adoptedEl.muted = globalMutedRef.current;
      }

      moveDomNode(host, adoptedEl);
      cleanupEmptyParkingHost();

      const onLoadStartEv = () => adoptedEventHandlersRef.current.handleLoadStart();
      const onLoadedDataEv = () => adoptedEventHandlersRef.current.handleLoadedData();
      const onErrorEv = () => { void adoptedEventHandlersRef.current.handleError(); };
      const onEndedEv = () => adoptedEventHandlersRef.current.handleEnded();
      const onTimeUpdateEv = () => adoptedEventHandlersRef.current.handleTimeUpdate();
      const onPlayEv = () => adoptedEventHandlersRef.current.handlePlay();
      const onPlayingEv = () => adoptedEventHandlersRef.current.handlePlaying();
      const onWaitingEv = () => adoptedEventHandlersRef.current.handleWaiting();
      const onPauseEv = () => adoptedEventHandlersRef.current.handlePause();
      const onClickEv = () => {
        if (!adoptedEventHandlersRef.current.isMobile) {
          adoptedEventHandlersRef.current.togglePlay();
        }
      };

      adoptedEl.addEventListener('loadstart', onLoadStartEv);
      adoptedEl.addEventListener('loadeddata', onLoadedDataEv);
      adoptedEl.addEventListener('error', onErrorEv);
      adoptedEl.addEventListener('ended', onEndedEv);
      adoptedEl.addEventListener('timeupdate', onTimeUpdateEv);
      adoptedEl.addEventListener('play', onPlayEv);
      adoptedEl.addEventListener('playing', onPlayingEv);
      adoptedEl.addEventListener('waiting', onWaitingEv);
      adoptedEl.addEventListener('pause', onPauseEv);
      adoptedEl.addEventListener('click', onClickEv);

      setRefsRef.current(adoptedEl);
      lastSyncedSetRefsRef.current = setRefsRef.current;
      lastForwardedRefRef.current = refRef.current;
      registeredAdoptedRef.current = true;
      if (initialHasStickers) {
        setStickerVideoElement(adoptedEl);
      }

      if (claimed.urlIndex !== initialUrlIndex) {
        setCurrentUrlIndex(claimed.urlIndex);
      }

      if (adoptedEl.readyState >= 2) {
        setIsLoading(false);
        setHasLoadedOnce(true);
        if (adoptedEl.duration && Number.isFinite(adoptedEl.duration)) {
          setVideoDuration(adoptedEl.duration);
        }
        if (adoptedEl.videoWidth > 0 && adoptedEl.videoHeight > 0) {
          adoptedEventHandlersRef.current.onVideoDimensions?.({
            width: adoptedEl.videoWidth,
            height: adoptedEl.videoHeight,
            isVertical: adoptedEl.videoHeight > adoptedEl.videoWidth,
          });
        }
      }

      const isCurrentlyActive =
        adoptedEventHandlersRef.current.isEffectivelyActive ||
        getActiveVideoIdRef.current?.() === resolvedPlaybackIdRef.current;

      const resumeAdoptedPlay = (videoEl: HTMLVideoElement) => {
        if (adoptedResumeInFlightRef.current) return;
        adoptedResumeInFlightRef.current = true;
        videoEl.play().then(() => {
          adoptedResumeInFlightRef.current = false;
        }).catch((error) => {
          const isBlocked = error instanceof Error && error.name === 'NotAllowedError';
          if (isBlocked && !videoEl.muted) {
            // Browsers without moveBefore (Safari/Firefox) pause <video> on appendChild
            // reparenting and reject unmuted play() outside a user gesture; fall back
            // to muted playback so the clip keeps playing instead of freezing.
            preservePreHydrationUnmuteRef.current = false;
            globalMutedRef.current = true;
            videoEl.muted = true;
            adoptedEventHandlersRef.current.setGlobalMuted?.(true);
            videoEl.play().catch((mutedError) => {
              debugError(`[VideoPlayer ${initialVideoId}] Failed muted fallback on adopted SSR video:`, mutedError);
              setIsPlaying(false);
              const { handleError: onErr, allowWarmingAfterPlayRefusal: onAllowWarming } = adoptedEventHandlersRef.current;
              handlePlayRejection(mutedError, onAllowWarming, onErr);
            }).finally(() => {
              adoptedResumeInFlightRef.current = false;
            });
            return;
          }
          adoptedResumeInFlightRef.current = false;
          debugError(`[VideoPlayer ${initialVideoId}] Failed to resume adopted SSR video:`, error);
          setIsPlaying(false);
          const { handleAutoplayBlocked: onBlocked, handleError: onErr } = adoptedEventHandlersRef.current;
          handlePlayRejection(error, () => onBlocked(onErr), onErr);
        });
      };

      if (!adoptedEl.paused && adoptedEl.readyState >= 2) {
        if (isCurrentlyActive) {
          setIsPlaying(true);
          adoptedEventHandlersRef.current.allowWarming();
          if (!playbackStartedRef.current) {
            playbackStartedRef.current = true;
            adoptedEventHandlersRef.current.onPlaybackStarted?.();
          }
        } else {
          adoptedEl.pause();
        }
      } else if (adoptedEl.paused && !handoff.paused && shouldStartPriorityPlaybackRef.current) {
        resumeAdoptedPlay(adoptedEl);
      }

      return () => {
        adoptedEl.removeEventListener('loadstart', onLoadStartEv);
        adoptedEl.removeEventListener('loadeddata', onLoadedDataEv);
        adoptedEl.removeEventListener('error', onErrorEv);
        adoptedEl.removeEventListener('ended', onEndedEv);
        adoptedEl.removeEventListener('timeupdate', onTimeUpdateEv);
        adoptedEl.removeEventListener('play', onPlayEv);
        adoptedEl.removeEventListener('playing', onPlayingEv);
        adoptedEl.removeEventListener('waiting', onWaitingEv);
        adoptedEl.removeEventListener('pause', onPauseEv);
        adoptedEl.removeEventListener('click', onClickEv);

        if (adoptedVideoRef.current === adoptedEl) {
          adoptedVideoRef.current = null;
        }
        registeredAdoptedRef.current = false;
        lastSyncedSetRefsRef.current = null;
        lastForwardedRefRef.current = null;
        setRefsRef.current(null);
        reparkSsrVideoElement(handoff);
      };
    }, [useAdoptedSlot]);

    // Re-sync forwarded / observer refs if setRefs identity changes without
    // detaching or reparking the live adopted <video> DOM node.
    useLayoutEffect(() => {
      const adoptedEl = adoptedVideoRef.current;
      if (!useAdoptedSlot || !adoptedEl || !registeredAdoptedRef.current) return;
      if (lastSyncedSetRefsRef.current === setRefs) return;
      const prevForwardedRef = lastForwardedRefRef.current;
      if (prevForwardedRef && prevForwardedRef !== ref) {
        assignForwardedRef(prevForwardedRef, null);
      }
      lastSyncedSetRefsRef.current = setRefs;
      lastForwardedRefRef.current = ref;
      setRefs(adoptedEl);
    }, [useAdoptedSlot, setRefs, ref]);

    useEffect(() => {
      const adoptedEl = adoptedVideoRef.current;
      if (!adoptedEl) return;
      adoptedEl.style.objectFit = '';
      adoptedEl.className = videoClassName;
      adoptedEl.loop = loopPlayback;
      if (canShowPoster && authenticatedPosterUrl) {
        adoptedEl.poster = authenticatedPosterUrl;
      } else {
        adoptedEl.removeAttribute('poster');
      }
    }, [videoClassName, loopPlayback, canShowPoster, authenticatedPosterUrl]);

    // Set video source - with HLS.js support for adaptive bitrate streaming
    useEffect(() => {
      const video = videoRef.current;
      // AbortController to cancel in-flight fetches when effect re-runs
      const abortController = new AbortController();

      if (!video) {
        verboseLog(`[VideoPlayer ${videoId}] Skipping source setup - no video element`);
        return;
      }

      // Skip off-screen cards until they approach or enter the viewport so they
      // don't flood media.divine.video with HEAD auth probes and poster fetches.
      if (!shouldPrepareMedia) {
        verboseLog(`[VideoPlayer ${videoId}] Deferring source setup until near viewport`);
        return;
      }

      // Skip if waiting for bounded Bunny playback selection so we don't start
      // a duplicate canonical download and restart the element moments later.
      if (isBunnySelectionPending) {
        verboseLog(`[VideoPlayer ${videoId}] Waiting for Bunny playback selection`);
        return;
      }

      // Skip if already showing auth required (prevent loops)
      if (requiresAuth) {
        verboseLog(`[VideoPlayer ${videoId}] Skipping source setup - auth required`);
        return;
      }

      // An off-screen player may have mounted before another player learned the
      // refusal. Consult the cache when preparing media, then latch the choice.
      if (effectiveHlsUrl && isHlsUnavailable(effectiveHlsUrl) && leaveRefusedHls(effectiveHlsUrl, false)) {
        return;
      }

      // Cleanup previous HLS instance
      if (hlsRef.current) {
        verboseLog(`[VideoPlayer ${videoId}] Destroying previous HLS instance`);
        hlsRef.current.destroy();
        hlsRef.current = null;
      }

      // Playback must never wait on the auth probe. The previous code awaited a HEAD
      // request to checkMediaAuth before setting video.src, which delayed (and on a
      // slow probe, effectively blocked) the first frame for every non-verified viewer.
      const urlToCheck = effectiveHlsUrl || allUrls[currentUrlIndex];

      const handleProbeResult = (authResult: Awaited<ReturnType<typeof checkMediaAuth>> | undefined) => {
        if (abortController.signal.aborted) return;
        setAuthCheckPending(false);
        if (isAuthRefusal(authResult)) {
          verboseLog(`[VideoPlayer ${videoId}] Auth required (${authResult.status})`);
          setAuthRequiredUrl(urlToCheck);
          setIsLoading(false);
        }
      };

      if (isKnownAgeRestricted && !isAdultVerified && urlToCheck) {
        // Known age-restricted media keeps the blocking gate: show the age check
        // before ever requesting the protected blob.
        checkMediaAuth(urlToCheck).then((authResult) => {
          if (abortController.signal.aborted) return;
          if (effectiveHlsUrl && authResult?.status === HLS_UNAVAILABLE_STATUS && leaveRefusedHls(effectiveHlsUrl)) {
            return;
          }
          handleProbeResult(authResult);
          if (!isAuthRefusal(authResult)) {
            loadVideoSource();
          }
        });
      } else {
        // Fast path: start playback immediately and allow poster display without
        // sending a redundant HEAD auth probe on unmarked public media. If an
        // unmarked blob turns out to be protected, handleError() runs
        // checkMediaAuth() on playback failure and swaps in the age gate.
        setAuthCheckPending(false);
        loadVideoSource();
      }

      function loadVideoSource() {
        if (!video) return; // Guard for TypeScript - video was checked before calling
        verboseLog(`[VideoPlayer ${videoId}] loadVideoSource called - isAdultVerified: ${isAdultVerified}, authRetryCount: ${authRetryCount}`);

      // Priority: HLS URL > fallback URLs > primary src
      // Dynamically load hls.js only when an HLS stream is actually needed (short-form
      // MP4 videos skip HLS, so keeping hls.js out of the entry bundle saves ~500 KB).
      if (effectiveHlsUrl) {
        setIsLoading(true);
        setHasError(false);
        setDenial(null);

        const tryStartIfActive = () => {
          deferredPlayForBunnyRef.current = false;
          if (shouldBePlayingRef.current && videoRef.current === video && video.paused) {
            video.play().catch((error) => {
              debugError(`[VideoPlayer ${videoId}] Failed to start HLS playback:`, error);
              handlePlayRejection(error, () => handleAutoplayBlocked(handleError), handleError);
            });
          }
        };

        // On browsers with native HLS and no MSE (e.g. iOS Safari), attach directly
        // without downloading the hls.js chunk.
        const hasMse = typeof MediaSource !== 'undefined'
          || typeof (window as { ManagedMediaSource?: unknown }).ManagedMediaSource !== 'undefined';
        if (!hasMse && video.canPlayType('application/vnd.apple.mpegurl')) {
          verboseLog(`[VideoPlayer ${videoId}] Using native HLS support without loading hls.js: ${effectiveHlsUrl}`);
          isHlsLoadingRef.current = false;
          video.src = effectiveHlsUrl;
          tryStartIfActive();
          return;
        }

        isHlsLoadingRef.current = true;

        void (async () => {
          try {
            const HlsModule = await loadHlsModule();
            if (abortController.signal.aborted || videoRef.current !== video) {
              isHlsLoadingRef.current = false;
              return;
            }

            if (HlsModule.isSupported()) {
              verboseLog(`[VideoPlayer ${videoId}] Using HLS.js for adaptive streaming: ${effectiveHlsUrl}`);

              // Use custom auth loader if adult verified - generates fresh NIP-98 signature for each request
              const hlsConfig: Partial<Hls['config']> = {
                enableWorker: true,
                lowLatencyMode: false,
                backBufferLength: 90,
                maxBufferLength: 30,
                maxMaxBufferLength: 60,
                // Start with lower quality for faster initial load
                startLevel: -1, // Auto-select starting quality
                capLevelToPlayerSize: true, // Match quality to player size
              };

              // Add custom auth loader only when the video is age-restricted.
              // Public HLS streams must not carry an Authorization header — divine-blossom
              // rejects any malformed auth header with 401 even when the blob is public.
              if (isAdultVerified && needsHlsAuth) {
                verboseLog(`[VideoPlayer ${videoId}] Using NIP-98 auth loader for each HLS request`);
                const { createAuthLoader } = await import('@/lib/hlsAuthLoader');
                if (abortController.signal.aborted || videoRef.current !== video) {
                  isHlsLoadingRef.current = false;
                  return;
                }
                hlsConfig.loader = createAuthLoader(getAuthHeaderRef.current);
              }

              const hls = new HlsModule(hlsConfig);

              hls.loadSource(effectiveHlsUrl);
              hls.attachMedia(video);
              isHlsLoadingRef.current = false;

              hls.on(HlsModule.Events.MANIFEST_PARSED, () => {
                verboseLog(`[VideoPlayer ${videoId}] HLS manifest parsed, ${hls.levels.length} quality levels available`);
                setIsLoading(false);
                tryStartIfActive();
              });

              hls.on(HlsModule.Events.ERROR, (event, data) => {
                debugError(`[VideoPlayer ${videoId}] HLS error:`, data);

                // Check for 401/403 auth errors
                if (data.response && (data.response.code === 401 || data.response.code === 403)) {
                  debugError(`[VideoPlayer ${videoId}] Auth required (${data.response.code})`);
                  if (abortController.signal.aborted || hlsRef.current !== hls) return;
                  const manifestFailed = data.details === HlsModule.ErrorDetails.MANIFEST_LOAD_ERROR;
                  // hls.js may report the original request URL for XHR errors.
                  // Classify the server that actually returned the refusal.
                  const network = data.networkDetails as { responseURL?: string; url?: string } | null | undefined;
                  const failedUrl = network?.responseURL || network?.url || data.response.url
                    || data.url || data.context?.url || data.frag?.url
                    || (manifestFailed ? effectiveHlsUrl : undefined);
                  const divineRefusal = failedUrl && isDivineMediaOrigin(failedUrl);
                  if (!divineRefusal && isBunnyPlaybackUrl(effectiveHlsUrl) && hlsUrl && effectiveHlsUrl !== hlsUrl) {
                    verboseLog(`[VideoPlayer ${videoId}] Bunny HLS returned ${data.response.code}, falling back to canonical HLS`);
                    hls.destroy();
                    hlsRef.current = null;
                    setFailedBunnyHlsUrl(hlsUrl);
                    return;
                  }
                  if (!divineRefusal) {
                    setDenial('external');
                  } else if (isAdultVerified && !hlsConfig.loader && manifestFailed && isDivineMediaOrigin(effectiveHlsUrl)) {
                    setProtectedManifest(effectiveHlsUrl);
                  } else if (isAdultVerified) {
                    setDenial('protected');
                  } else {
                    setAuthRequiredUrl(failedUrl);
                  }
                  setIsLoading(false);
                  hlsRef.current = null;
                  hls.destroy();
                  return;
                }

                if (data.fatal) {
                  if (isBunnyPlaybackUrl(effectiveHlsUrl) && hlsUrl && effectiveHlsUrl !== hlsUrl) {
                    debugError(`[VideoPlayer ${videoId}] Fatal Bunny HLS error, falling back to canonical HLS`);
                    hls.destroy();
                    hlsRef.current = null;
                    setFailedBunnyHlsUrl(hlsUrl);
                    return;
                  }
                  if (
                    data.response?.code === HLS_UNAVAILABLE_STATUS &&
                    leaveRefusedHls(effectiveHlsUrl, data.details === HlsModule.ErrorDetails.MANIFEST_LOAD_ERROR)
                  ) {
                    hls.destroy();
                    hlsRef.current = null;
                    return;
                  }
                  debugError(`[VideoPlayer ${videoId}] Fatal HLS error, falling back to direct playback`);
                  hls.destroy();
                  hlsRef.current = null;
                  // Fall back to direct src playback
                  const currentUrl = allUrls[currentUrlIndex];
                  if (currentUrl) {
                    video.src = currentUrl;
                  }
                }
              });

              hlsRef.current = hls;
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
              // Native HLS support (Safari)
              verboseLog(`[VideoPlayer ${videoId}] Using native HLS support: ${effectiveHlsUrl}`);
              isHlsLoadingRef.current = false;
              video.src = effectiveHlsUrl;
              tryStartIfActive();
            } else {
              isHlsLoadingRef.current = false;
              const currentUrl = allUrls[currentUrlIndex];
              if (currentUrl) {
                video.src = currentUrl;
                tryStartIfActive();
              }
            }
          } catch (error) {
            isHlsLoadingRef.current = false;
            debugError(`[VideoPlayer ${videoId}] Failed to initialize HLS.js:`, error);
            const currentUrl = allUrls[currentUrlIndex];
            if (currentUrl && !abortController.signal.aborted && videoRef.current === video) {
              video.src = currentUrl;
              tryStartIfActive();
            }
          }
        })();
      } else {
        isHlsLoadingRef.current = false;
        // Fall back to regular MP4 playback
        const currentUrl = allUrls[currentUrlIndex];
        verboseLog(`[VideoPlayer ${videoId}] Using direct playback - URL ${currentUrlIndex}/${allUrls.length - 1}: ${currentUrl}`);

        if (currentUrl) {
          // Only fetch with auth headers when the video is actually age-restricted.
          // Public blobs must not carry an Authorization header — divine-blossom
          // rejects any malformed auth header with 401 even when the blob is public,
          // so attaching auth optimistically locks users out of public content
          // whenever their signer produces an invalid event (e.g., JWT signer bugs).
          const needsDirectAuth = videoData?.ageRestricted === true || currentUrl === retryUrl;
          if (isAdultVerified && needsDirectAuth && isDivineMediaOrigin(currentUrl)) {
            verboseLog(`[VideoPlayer ${videoId}] Fetching MP4 with NIP-98 auth`);
            // The whole clip downloads before the element gets a src, so no `loadstart`
            // holds off next-video warming meanwhile (it may have reopened at the age gate).
            if (shouldBePlayingRef.current) notifyActiveVideoBuffering(resolvedPlaybackId, true);
            authenticatedDownloadRef.current = abortController;
            (async () => {
              try {
                // NIP-98 (not BUD-01): Blossom's viewer auth path only accepts
                // BUD-01 list events, rejecting get events with an action mismatch.
                const authHeader = await getAuthHeaderRef.current(currentUrl, 'GET');
                // Check if request was aborted while getting auth header
                if (abortController.signal.aborted) {
                  verboseLog(`[VideoPlayer ${videoId}] Fetch aborted before starting`);
                  return;
                }
                if (authHeader) {
                  const response = await fetch(currentUrl, {
                    headers: { 'Authorization': authHeader },
                    signal: abortController.signal
                  });
                  // 202 means the media server is still preparing this rendition.
                  if (response.ok && response.status !== 202) {
                    const blob = await response.blob();
                    // Check if request was aborted while getting blob
                    if (abortController.signal.aborted) {
                      verboseLog(`[VideoPlayer ${videoId}] Fetch aborted after getting blob`);
                      return;
                    }
                    // Revoke any previous blob URL before creating a new one
                    if (blobUrlRef.current) {
                      URL.revokeObjectURL(blobUrlRef.current);
                    }
                    const blobUrl = URL.createObjectURL(blob);
                    blobUrlRef.current = blobUrl; // Store for cleanup on unmount
                    video.src = blobUrl;
                    video.onloadeddata = () => {
                      verboseLog(`[VideoPlayer ${videoId}] MP4 blob loaded successfully`);
                    };
                  } else if (response.status === 401 || response.status === 403) {
                    debugError(`[VideoPlayer ${videoId}] Auth failed even with NIP-98 (${response.status})`);
                    if (abortController.signal.aborted) return;
                    const finalUrl = response.url || (response.redirected ? '' : currentUrl);
                    setDenial(isDivineMediaOrigin(finalUrl) ? 'protected' : 'external');
                    setIsLoading(false);
                  } else if (currentUrlIndex < allUrls.length - 1) {
                    debugError(`[VideoPlayer ${videoId}] Fetch failed: ${response.status}, trying next URL`);
                    markProgressiveUnavailable(currentUrl);
                    setCurrentUrlIndex(currentUrlIndex + 1);
                  } else {
                    debugError(`[VideoPlayer ${videoId}] Fetch failed: ${response.status}`);
                    setHasError(true);
                    setIsLoading(false);
                  }
                } else {
                  debugError(`[VideoPlayer ${videoId}] Missing auth header for protected media`);
                  setHasError(true);
                  setIsLoading(false);
                }
              } catch (error) {
                // Ignore abort errors, they're expected when effect re-runs
                if (error instanceof Error && error.name === 'AbortError') {
                  verboseLog(`[VideoPlayer ${videoId}] Fetch aborted`);
                  return;
                }
                debugError(`[VideoPlayer ${videoId}] Fetch error:`, error);
                setHasError(true);
                setIsLoading(false);
              } finally {
                if (authenticatedDownloadRef.current === abortController) {
                  authenticatedDownloadRef.current = null;
                }
              }
            })();
          } else {
            const isAdoptedOnCurrentUrl =
              video === adoptedVideoRef.current &&
              (video.currentSrc === currentUrl || video.src === currentUrl);

            if (isAdoptedOnCurrentUrl) {
              deferredPlayForBunnyRef.current = false;
              if (video.readyState >= 2) {
                setIsLoading(false);
                setHasLoadedOnce(true);
              }
              setHasError(false);
              setDenial(null);
              if (
                shouldStartPriorityPlaybackRef.current &&
                !isKnownAgeRestricted &&
                !requiresAuth &&
                video.paused &&
                !adoptedResumeInFlightRef.current
              ) {
                video.play().catch((error) => {
                  const isBlocked = error instanceof Error && error.name === 'NotAllowedError';
                  if (isBlocked && !video.muted) {
                    preservePreHydrationUnmuteRef.current = false;
                    globalMutedRef.current = true;
                    video.muted = true;
                    setGlobalMuted?.(true);
                    video.play().catch((mutedError) => {
                      debugError(`[VideoPlayer ${videoId}] Failed muted fallback on adopted playback:`, mutedError);
                      setIsPlaying(false);
                      handlePlayRejection(mutedError, allowWarmingAfterPlayRefusal, handleError);
                    });
                    return;
                  }
                  debugError(`[VideoPlayer ${videoId}] Failed to start adopted playback:`, error);
                  setIsPlaying(false);
                  handlePlayRejection(error, () => handleAutoplayBlocked(handleError), handleError);
                });
              }
              return;
            }

            video.src = currentUrl;
            const resumeDeferredPlay = deferredPlayForBunnyRef.current;
            deferredPlayForBunnyRef.current = false;

            // Priority direct MP4 fast-path: resume from edge SSR video handoff
            // if present and start playback immediately without waiting for an
            // extra React render round-trip from VideoPlaybackContext.
            if (
              shouldStartPriorityPlaybackRef.current &&
              !isKnownAgeRestricted &&
              !requiresAuth
            ) {
              const claimed = claimSsrVideoHandoff([currentUrl], videoId, { disposeElement: true });
              const handoff = claimed?.handoff;
              if (handoff) {
                if (Number.isFinite(handoff.currentTime) && handoff.currentTime > 0.1) {
                  const resumeTime = handoff.currentTime;
                  const applyHandoffTime = () => {
                    if (videoRef.current === video) {
                      video.currentTime = resumeTime;
                    }
                  };
                  if (video.readyState >= 1) {
                    applyHandoffTime();
                  } else {
                    video.addEventListener('loadedmetadata', applyHandoffTime, {
                      once: true,
                      signal: abortController.signal,
                    });
                  }
                }
              }

              if (video.paused) {
                video.play().catch((error) => {
                  debugError(`[VideoPlayer ${videoId}] Failed to start priority playback:`, error);
                  if (error.name === 'NotSupportedError') {
                    handleError();
                  }
                });
              }
            } else if (resumeDeferredPlay && shouldBePlayingRef.current && video.paused) {
              notifyActiveVideoBuffering(resolvedPlaybackId, true);
              video.play().catch((error) => {
                debugError(`[VideoPlayer ${videoId}] Failed to start playback after Bunny selection:`, error);
                handlePlayRejection(error, () => handleAutoplayBlocked(handleError), handleError);
              });
            }
          }
          setIsLoading(true);
          setHasError(false);
          setDenial(null);
        }
      }
      } // end loadVideoSource

      // Cleanup on effect re-run or unmount
      return () => {
        if (hlsMediaErrorTimer.current !== null) {
          clearTimeout(hlsMediaErrorTimer.current);
          hlsMediaErrorTimer.current = null;
        }
        // Abort any in-flight fetch to prevent race conditions with blob URLs
        abortController.abort();
        if (authenticatedDownloadRef.current === abortController) authenticatedDownloadRef.current = null;
        if (hlsRef.current) {
          verboseLog(`[VideoPlayer ${videoId}] Cleaning up HLS instance`);
          hlsRef.current.destroy();
          hlsRef.current = null;
        }
      };

    }, [effectiveHlsUrl, hlsUrl, leaveRefusedHls, currentUrlIndex, allUrls, videoId, requiresAuth, isAdultVerified, authRetryCount, isKnownAgeRestricted, retryUrl, videoData?.ageRestricted, needsHlsAuth, shouldPrepareMedia, isBunnySelectionPending, useAdoptedSlot]); // React to HLS URL, fallback, visibility, Bunny selection, adoption fallback, and auth changes (getAuthHeader is read via ref to avoid restarting loads on signer churn)

    // Cleanup on unmount
    useEffect(() => {
      verboseLog(`[VideoPlayer ${resolvedPlaybackIdRef.current}] Component mounting`);
      return () => {
        verboseLog(`[VideoPlayer ${resolvedPlaybackIdRef.current}] Component unmounting`);

        // Ensure video is paused before unmounting
        if (videoRef.current) {
          videoRef.current.pause();
          videoRef.current.currentTime = 0;
        }

        clearActiveVideoBuffering(resolvedPlaybackIdRef.current);

        // Clear visibility and unregister
        if (manageVisibilityRef.current) {
          updateVideoVisibilityRef.current(resolvedPlaybackIdRef.current, 0);
        }
        unregisterVideoRef.current(resolvedPlaybackIdRef.current);

        // Clean up timers
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);

        // Revoke blob URL to prevent memory leaks
        if (blobUrlRef.current) {
          verboseLog(`[VideoPlayer ${resolvedPlaybackIdRef.current}] Revoking blob URL on unmount`);
          URL.revokeObjectURL(blobUrlRef.current);
          blobUrlRef.current = null;
        }
      };
    }, []);

    // Handle GIF format (use img tag)
    const currentUrl = allUrls[currentUrlIndex] || src;
    if (/^[^?#]*\.gif(?:[?#]|$)/i.test(currentUrl)) {
      const restricted = isDivineMediaOrigin(currentUrl) && (videoData?.ageRestricted === true || retryUrl === currentUrl);
      return (
        <div ref={observeGif} className={cn('relative overflow-hidden', className)}>
          {shouldPrepareMedia && (
            <GifPlayer
              key={JSON.stringify([videoId, currentUrl, restricted, isAdultVerified, authRetryCount])}
              src={currentUrl}
              className="w-full h-full"
              restricted={restricted}
              active={isEffectivelyActive && !isUserPaused}
              onStarted={() => {
                if (playbackStartedRef.current) return;
                playbackStartedRef.current = true;
                setIsLoading(false);
                setHasLoadedOnce(true);
                allowWarming();
                onLoadedData?.();
                onPlaybackStarted?.();
              }}
              onRefusal={() => {
                markAgeRestricted(videoData ?? videoId);
                onAuthRequired?.(currentUrl);
                setDiscoveredUrl(currentUrl);
              }}
              onRetry={() => setAuthRetryCount(count => count + 1)}
              onRetryVisibleChange={onRetryVisibleChange}
            />
          )}
        </div>
      );
    }

    return (
      <div
        ref={setContainerRef}
        className={cn(
          'relative overflow-hidden group',
          layoutClass,
          className
        )}
        onTouchStart={isMobile ? handleTouchStart : undefined}
        onTouchMove={isMobile ? handleTouchMove : undefined}
        onTouchEnd={isMobile ? handleTouchEnd : undefined}
      >
        {/* Blurhash placeholder - shows behind video while loading, hidden permanently after first load */}
        {isValidBlurhash(blurhash) && !hasLoadedOnce && (
          <BlurhashPlaceholder
            blurhash={blurhash}
            className={cn(
              'transition-opacity duration-300',
              !isLoading && !hasError ? 'opacity-0' : 'opacity-100'
            )}
          />
        )}

        {useAdoptedSlot ? (
          <div ref={adoptedHostRef} className="w-full h-full relative z-10" />
        ) : (
          <video
            ref={setRefs}
            // Don't set src directly if using HLS.js - it will handle the source
            // HLS.js is used when hlsUrl is provided and Hls.isSupported()
            // Only attach poster for prepared (in-view/priority) cards after auth check passes
            poster={canShowPoster ? authenticatedPosterUrl : undefined}
            muted // Start muted, will be controlled via effect
            autoPlay={false} // Never autoplay, we control playback programmatically
            loop={loopPlayback}
            playsInline
            // Preload active/priority/in-view videos aggressively, warm MP4 headers
            // (`metadata`) when approaching the viewport, and keep far cards at `none`.
            preload={
              isPriority || isActive || prepareMedia || hasLoadedOnce || (manageVisibility && inView)
                ? 'auto'
                : (manageVisibility && isNearView ? 'metadata' : preload)
            }
            // @ts-expect-error fetchpriority is a valid HTML attribute but not yet in React types
            fetchpriority={isPriority ? 'high' : undefined}
            crossOrigin="anonymous"
            disableRemotePlayback
            className={videoClassName}
            onLoadStart={handleLoadStart}
            onLoadedData={handleLoadedData}
            onError={handleError}
            onEnded={handleEnded}
            onTimeUpdate={handleTimeUpdate}
            onPlay={handlePlay}
            onPlaying={handlePlaying}
            onWaiting={handleWaiting}
            onPause={handlePause}
            onClick={!isMobile ? togglePlay : undefined}
          />
        )}

        {/* Crisp poster overlay above <video> that crossfades out once playback renders */}
        {canShowPoster && overlayPosterUrl && !posterLoadFailed && (
          <img
            src={overlayPosterUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            onError={() => setPosterLoadFailed(true)}
            className={cn(
              'pointer-events-none absolute inset-0 z-[15] w-full h-full transition-opacity duration-100',
              objectFit === 'cover' ? 'object-cover' : 'object-contain',
              hasLoadedOnce ? 'opacity-0' : 'opacity-100'
            )}
          />
        )}

        {/* Buttons over the stickers burned into the frames */}
        {hasClickableStickers && videoData && (
          <VideoStickerOverlay
            videoElement={stickerVideoElement}
            video={videoData}
            objectFit={objectFit}
            onDoubleTap={onDoubleTap}
          />
        )}

        {/* Subtitle overlay */}
        {subtitleCues && subtitleCues.length > 0 && (
          <SubtitleOverlay
            videoElement={videoRef.current}
            cues={subtitleCues}
            visible={!!subtitlesVisible}
          />
        )}

        {/* Loading state - only shown after a brief delay so cached clips transition cleanly */}
        {isVisibleForLoading && isLoading && !hasLoadedOnce && showSlowSpinner && (
          <div
            className="absolute inset-0 flex items-center justify-center z-20 pointer-events-none"
            data-testid={isMobile ? "mobile-loading" : undefined}
          >
            {!isValidBlurhash(blurhash) && (!overlayPosterUrl || posterLoadFailed) && (
              <div className='absolute w-full h-full bg-black'></div>
            )}
            <img
              src="/ui-icons/loading-brand.svg"
              alt={t('videoPlayer.loading')}
              className="w-24 h-24 opacity-75"
            />
          </div>
        )}

        {/* Auth denied after verification */}
        {denial === 'protected' && (
          <AgeRestrictedMediaPlaceholder
            className="z-30"
            title={t('videoPlayer.ageRestrictedTitle')}
            actionLabel={t('videoPlayer.retry')}
            onAction={handleAgeVerified}
          />
        )}
        {denial === 'external' && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-neutral-950 text-white">
            <p>{t('videoPlayer.loadFailed')}</p>
            <Button type="button" variant="secondary" onClick={event => {
              event.stopPropagation();
              setDenial(null);
              setIsLoading(true);
              setAuthRetryCount(count => count + 1);
            }}>{t('videoPlayer.retry')}</Button>
          </div>
        )}

        {/* Error state */}
        {hasError && !requiresAuth && !authDeniedAfterVerification && (
          <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">
            <div className="text-center">
              <div>{t('videoPlayer.loadFailed')}</div>
              {isMobile && (
                <div className="text-sm mt-2">{t('videoPlayer.tapToRetry')}</div>
              )}
            </div>
          </div>
        )}

        {/* Age verification required (401/403) */}
        {requiresAuth && (
          <AgeVerificationOverlay
            onVerified={handleAgeVerified}
            thumbnailUrl={overlayPosterUrl}
            blurhash={blurhash}
          />
        )}
      </div>
    );
  }
);

VideoPlayer.displayName = 'VideoPlayer';

// Add CSS for responsive layouts
const styles = `
  .phone-layout {
    @apply max-w-full;
  }

  .tablet-layout {
    @apply max-w-2xl;
  }

  .desktop-layout {
    @apply max-w-4xl;
  }

  .mobile-controls.p-4 {
    padding: 1rem;
  }

  .min-h-\\[44px\\] {
    min-height: 44px;
  }
`;

// Inject styles if not already injected
if (typeof document !== 'undefined' && !document.getElementById('video-player-styles')) {
  const styleSheet = document.createElement('style');
  styleSheet.id = 'video-player-styles';
  styleSheet.textContent = styles;
  document.head.appendChild(styleSheet);
}
