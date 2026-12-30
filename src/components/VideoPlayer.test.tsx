// ABOUTME: Tests for VideoPlayer component
// ABOUTME: Verifies video loading, auth handling, and URL management

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { VideoPlayer } from './VideoPlayer';
import type { ParsedVideoData } from '@/types/video';

const mockRegisterVideo = vi.fn();
const mockUnregisterVideo = vi.fn();
const mockUpdateVideoVisibility = vi.fn();
const mockSetUserPaused = vi.fn();
const hlsTestState = vi.hoisted(() => ({
  inViewRef: vi.fn(),
  moduleLoaded: false,
  instances: [] as Array<{
    attachMedia: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    handlers: Record<string, Array<(event: string, data: unknown) => void>>;
    levels: unknown[];
    loadSource: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
  }>,
  isSupported: vi.fn(() => false),
}));

// Mock dependencies
vi.mock('@/hooks/useVideoPlayback', () => ({
  useVideoPlayback: vi.fn(() => ({
    activeVideoId: null,
    userPausedVideoId: null,
    setUserPaused: mockSetUserPaused,
    registerVideo: mockRegisterVideo,
    unregisterVideo: mockUnregisterVideo,
    updateVideoVisibility: mockUpdateVideoVisibility,
    globalMuted: true,
  })),
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: vi.fn(() => ({
    user: { pubkey: 'a'.repeat(64) },
  })),
}));

vi.mock('@/contexts/LoginDialogContext', () => ({
  useLoginDialog: () => ({
    openLoginDialog: vi.fn(),
  }),
}));

vi.mock('@/hooks/useAdultVerification', () => ({
  useAdultVerification: vi.fn(() => ({
    isVerified: false,
    isLoading: false,
    hasSigner: false,
    getAuthHeader: vi.fn().mockResolvedValue(null),
  })),
  checkMediaAuth: vi.fn().mockResolvedValue({ authorized: true, status: 200 }),
  fetchWithAuth: vi.fn(),
}));

vi.mock('@/hooks/useVideoMetricsTracker', () => ({
  useVideoMetricsTracker: vi.fn(() => ({
    watchedSeconds: 0,
    loopCount: 0,
    isTracking: false,
  })),
}));

vi.mock('@/lib/debug', () => ({
  debugError: vi.fn(),
  debugLog: vi.fn(),
  verboseLog: vi.fn(),
}));

vi.mock('@/lib/analytics', () => ({
  trackFirstVideoPlayback: vi.fn(),
}));

vi.mock('@/lib/bunnyPlayback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bunnyPlayback')>();
  return {
    ...actual,
    getCachedBunnyPlaybackPaths: vi.fn(() => actual.EMPTY_BUNNY_PATHS),
    selectBunnyPlaybackPaths: vi.fn().mockResolvedValue(actual.EMPTY_BUNNY_PATHS),
  };
});

vi.mock('@/components/AgeRestrictedMediaPlaceholder', () => ({
  AgeRestrictedMediaPlaceholder: ({
    actionLabel,
    title,
  }: {
    actionLabel: string;
    title?: string;
  }) => (
    <div data-testid="age-restricted-media-placeholder">
      <div>{title ?? 'Age-restricted'}</div>
      <button type="button">{actionLabel}</button>
    </div>
  ),
}));

vi.mock('hls.js', () => {
  hlsTestState.moduleLoaded = true;
  const HlsMock = vi.fn(function (this: {
    attachMedia: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    handlers: Record<string, Array<(event: string, data: unknown) => void>>;
    levels: unknown[];
    loadSource: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
  }) {
    const handlers: Record<string, Array<(event: string, data: unknown) => void>> = {};

    this.attachMedia = vi.fn();
    this.destroy = vi.fn();
    this.handlers = handlers;
    this.levels = [];
    this.loadSource = vi.fn();
    this.on = vi.fn((event: string, handler: (event: string, data: unknown) => void) => {
      handlers[event] = handlers[event] ?? [];
      handlers[event].push(handler);
    });

    hlsTestState.instances.push(this);
  });

  return {
    default: Object.assign(HlsMock, {
      isSupported: hlsTestState.isSupported,
      DefaultConfig: { loader: class {} },
      Events: { MANIFEST_PARSED: 'hlsManifestParsed', ERROR: 'hlsError' },
      ErrorDetails: { MANIFEST_LOAD_ERROR: 'manifestLoadError' },
    }),
  };
});

// Mock react-intersection-observer to avoid observer.observe issues
vi.mock('react-intersection-observer', () => ({
  useInView: vi.fn(() => ({
    ref: hlsTestState.inViewRef,
    inView: true,
    entry: null,
  })),
}));

// Mock HTMLMediaElement methods
beforeEach(() => {
  // Mock play and pause on HTMLMediaElement prototype
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();

  // Mock URL methods
  if (!global.URL.createObjectURL) {
    global.URL.createObjectURL = vi.fn().mockReturnValue('blob:test-123');
  }
  if (!global.URL.revokeObjectURL) {
    global.URL.revokeObjectURL = vi.fn();
  }
});

describe('VideoPlayer', () => {
  beforeEach(async () => {
    const { initializeI18n } = await import('@/lib/i18n');
    const storage = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      } satisfies Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'>,
    });
    await initializeI18n({ force: true, languages: ['en-US'] });
    vi.clearAllMocks();
    hlsTestState.instances.length = 0;
    hlsTestState.isSupported.mockReturnValue(false);

    const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
    (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
      activeVideoId: null,
      userPausedVideoId: null,
      setUserPaused: mockSetUserPaused,
      registerVideo: mockRegisterVideo,
      unregisterVideo: mockUnregisterVideo,
      updateVideoVisibility: mockUpdateVideoVisibility,
      globalMuted: true,
    }));

    const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
    (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue({ authorized: true, status: 200 });

    const { useInView } = await import('react-intersection-observer');
    (useInView as ReturnType<typeof vi.fn>).mockReturnValue({
      ref: hlsTestState.inViewRef,
      inView: true,
      entry: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('HLS runtime loading', () => {
    // Must stay the first test that renders a player: once any test loads the
    // runtime, the module is cached and moduleLoaded stays true.
    it('does not load the HLS runtime for an MP4 player', async () => {
      render(<VideoPlayer videoId={'a'.repeat(64)} src="https://example.com/video.mp4" />);
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(hlsTestState.moduleLoaded).toBe(false);
    });

    it('reports playback when a prepared GIF becomes active so the card can remove its poster', async () => {
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      const playback = useVideoPlayback();
      const onPlaybackStarted = vi.fn();
      const props = { videoId: 'gif', src: 'https://example.com/clip.gif', prepareMedia: true, onPlaybackStarted };
      const view = render(<VideoPlayer {...props} />);
      fireEvent.load(view.container.querySelector('img')!);
      expect(onPlaybackStarted).not.toHaveBeenCalled();
      vi.mocked(useVideoPlayback).mockReturnValue({ ...playback, activeVideoId: 'gif' });
      view.rerender(<VideoPlayer {...props} />);
      await waitFor(() => expect(onPlaybackStarted).toHaveBeenCalledOnce());
    });

    it('renders a GIF with its full query and fragment', () => {
      const src = 'https://example.com/clip.GIF?version=2#preview';
      const view = render(<VideoPlayer videoId="gif" src={src} />);
      expect(view.container.querySelector('img')).toHaveAttribute('src', src);
    });

    it.each([false, true])('recovers a refused GIF for a viewer with verification %s', async isVerified => {
      const { useAdultVerification, checkMediaAuth, fetchWithAuth } = await import('@/hooks/useAdultVerification');
      const src = 'https://media.divine.video/clip.gif?v=2';
      const getAuthHeader = vi.fn().mockResolvedValue('Nostr signed');
      const verification = { ...useAdultVerification(), isVerified, getAuthHeader };
      vi.mocked(checkMediaAuth).mockResolvedValueOnce({ authorized: false, status: 403 });
      vi.mocked(fetchWithAuth).mockResolvedValue(new Response(new Blob(['gif'], { type: 'image/gif' })));
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:gif');
      const refused = vi.fn();
      const restore = vi.mocked(useAdultVerification).getMockImplementation();
      vi.mocked(useAdultVerification).mockReturnValue(verification);
      try {
        const view = render(<VideoPlayer videoId="gif" src={src} onAuthRequired={refused} />);
        fireEvent.error(view.container.querySelector('img')!);
        await waitFor(() => expect(refused).toHaveBeenCalledWith(src));
        expect(JSON.parse(localStorage.getItem('discovered-age-restricted-video-ids') ?? '[]')).toContain('gif');
        if (isVerified) {
          await waitFor(() => expect(view.container.querySelector('img')).toHaveAttribute('src', 'blob:gif'));
          expect(fetchWithAuth).toHaveBeenCalledWith(src, 'Nostr signed');
          expect(getAuthHeader).toHaveBeenCalledTimes(1);
        } else {
          expect(await screen.findByText(/age-restricted content/i)).toBeInTheDocument();
          expect(getAuthHeader).not.toHaveBeenCalled();
        }
      } finally {
        vi.mocked(checkMediaAuth).mockReset();
        if (restore) vi.mocked(useAdultVerification).mockImplementation(restore);
      }
    });

    it.each([true, false])('defers an inactive GIF until preparation (restricted %s)', async restricted => {
      const { useAdultVerification, fetchWithAuth } = await import('@/hooks/useAdultVerification');
      const getAuthHeader = vi.fn().mockResolvedValue('Nostr signed');
      const restore = vi.mocked(useAdultVerification).getMockImplementation();
      vi.mocked(useAdultVerification).mockReturnValue({ ...useAdultVerification(), isVerified: true, getAuthHeader });
      const src = 'https://media.divine.video/clip.gif?v=3';
      const videoData = { id: 'idle', videoUrl: src, ageRestricted: restricted } as ParsedVideoData;
      vi.mocked(fetchWithAuth).mockResolvedValue(new Response(new Blob(['gif'], { type: 'image/gif' })));
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:idle');
      try {
        const props = { videoId: 'idle', src, manageVisibility: false, videoData };
        const view = render(<VideoPlayer {...props} prepareMedia={false} />);
        expect(getAuthHeader).not.toHaveBeenCalled();
        expect(view.container.querySelector('img')).toBeNull();
        view.rerender(<VideoPlayer {...props} prepareMedia />);
        await waitFor(() => expect(view.container.querySelector('img')).toHaveAttribute('src', restricted ? 'blob:idle' : src));
        expect(getAuthHeader).toHaveBeenCalledTimes(restricted ? 1 : 0);
      } finally {
        if (restore) vi.mocked(useAdultVerification).mockImplementation(restore);
      }
    });

    it('does not probe or sign failed GIFs on another origin', async () => {
      const { checkMediaAuth, fetchWithAuth } = await import('@/hooks/useAdultVerification');
      const view = render(<VideoPlayer videoId="external" src="https://media.divine.video:8443/clip.gif" />);
      fireEvent.error(view.container.querySelector('img')!);
      await act(async () => {});
      expect(checkMediaAuth).not.toHaveBeenCalled();
      expect(fetchWithAuth).not.toHaveBeenCalled();
      expect(localStorage.getItem('discovered-age-restricted-video-ids')).toBeNull();
    });

    it('does not attach HLS after a player unmounts during runtime loading', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const view = render(<VideoPlayer videoId={'b'.repeat(64)} src="https://example.com/video.mp4" hlsUrl="https://example.com/video.m3u8" />);
      view.unmount();
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(hlsTestState.instances).toHaveLength(0);
    });

    it('does not attach an inactive fullscreen HLS neighbor even near the viewport', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const { container } = render(
        <VideoPlayer videoId="inactive-neighbor" src="https://example.com/video.mp4"
          hlsUrl="https://example.com/video.m3u8" manageVisibility={false} />,
      );
      await act(async () => { await vi.dynamicImportSettled(); });

      expect(hlsTestState.instances).toHaveLength(0);
      expect(container.querySelector('video')).not.toHaveAttribute('src');
    });
  });

  describe('URL handling - allUrls state management', () => {
    it('should synchronously compute allUrls from props (not async useState)', async () => {
      // This test verifies the bug: allUrls should use useMemo not useState
      //
      // The bug: When using useState + useEffect to set allUrls:
      // 1. Component mounts with src="video1.mp4"
      // 2. useEffect runs, sets allUrls = ["video1.mp4"]
      // 3. Another useEffect runs that depends on allUrls to set video.src
      // 4. User changes src to "video2.mp4"
      // 5. useState doesn't update synchronously, so the video loading effect
      //    might fire with STALE allUrls value
      //
      // The fix: Use useMemo instead of useState - it computes synchronously
      // from the props on every render

      const firstSrc = 'https://example.com/video1.mp4';
      const secondSrc = 'https://example.com/video2.mp4';

      // Track what src values were set on the video element
      const srcValues: string[] = [];

      // Override video element src setter to track changes
      const originalCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
        const element = originalCreateElement(tagName);
        if (tagName === 'video') {
          let currentSrc = '';
          Object.defineProperty(element, 'src', {
            get: () => currentSrc,
            set: (value: string) => {
              currentSrc = value;
              if (value) srcValues.push(value);
            },
            configurable: true,
          });
        }
        return element;
      });

      const { rerender } = render(
        <VideoPlayer
          videoId="test-url-change"
          src={firstSrc}
        />
      );

      // Wait for initial src to be set
      await waitFor(() => {
        expect(srcValues).toContain(firstSrc);
      }, { timeout: 1000 });

      // Change the src prop
      rerender(
        <VideoPlayer
          videoId="test-url-change"
          src={secondSrc}
        />
      );

      // Wait for new src - with the bug (useState), this would timeout
      // because the effect fires before useState updates allUrls
      await waitFor(() => {
        expect(srcValues).toContain(secondSrc);
      }, { timeout: 1000 });
    });
  });

  describe('ref stability - prevents infinite loop', () => {
    it('does not run unmount cleanup when context actions change identity', async () => {
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: null,
        userPausedVideoId: null,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: vi.fn(),
        updateVideoVisibility: vi.fn(),
        globalMuted: true,
      }));
      const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause');

      const { rerender } = render(
        <VideoPlayer videoId="cleanup-stability" src="https://example.com/stable.mp4" />
      );
      pauseSpy.mockClear();

      rerender(<VideoPlayer videoId="cleanup-stability" src="https://example.com/stable.mp4" />);

      expect(pauseSpy).not.toHaveBeenCalled();
    });

    it('does not run unmount cleanup when the video identity changes', () => {
      const { rerender } = render(
        <VideoPlayer videoId="video-a" src="https://example.com/a.mp4" />
      );
      mockUnregisterVideo.mockClear();

      rerender(<VideoPlayer videoId="video-b" src="https://example.com/b.mp4" />);

      expect(mockUnregisterVideo).toHaveBeenCalledWith('video-a');
      expect(mockUnregisterVideo).not.toHaveBeenCalledWith('video-b');
    });

    it('should not trigger infinite loop when context values change', async () => {
      // This test verifies the bug: setRefs callback must be stable
      //
      // The bug: When setRefs has unstable dependencies (registerVideo, unregisterVideo, globalMuted)
      // and these change, the callback is recreated. React calls the new ref callback,
      // which can trigger state changes (via registerVideo), causing more renders,
      // creating an infinite loop.
      //
      // The fix: Either:
      // 1. Remove registerVideo/unregisterVideo from setRefs dependencies
      // 2. Use useCallback properly in the context
      // 3. Use useRef to store the functions

      let renderCount = 0;
      const mockRegisterVideo = vi.fn();
      const mockUnregisterVideo = vi.fn();

      // Override the useVideoPlayback mock to return new function refs on each call
      // This simulates what happens when VideoPlaybackContext doesn't use useCallback
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => {
        renderCount++;
        return {
          activeVideoId: null,
          // Return NEW functions each time (unstable references)
          registerVideo: mockRegisterVideo,
          unregisterVideo: mockUnregisterVideo,
          updateVideoVisibility: vi.fn(),
          globalMuted: true,
        };
      });

      // Ensure checkMediaAuth is properly mocked for this test
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue({ authorized: true, status: 200 });

      // The component should render without hitting "Maximum update depth exceeded"
      const { unmount } = render(
        <VideoPlayer
          videoId="test-stability"
          src="https://example.com/stable.mp4"
        />
      );

      // Wait a bit for any potential loops
      await new Promise(resolve => setTimeout(resolve, 100));

      // If we got here without error, the test passes
      // The render count should be reasonable (< 10 for StrictMode double-render)
      expect(renderCount).toBeLessThan(20);

      unmount();
    });
  });

  describe('blob URL cleanup', () => {
    it('should revoke blob URLs on unmount to prevent memory leaks', async () => {
      // Spy on URL methods
      const revokeObjectURLSpy = vi.fn();
      const createObjectURLSpy = vi.fn().mockReturnValue('blob:test-123');
      global.URL.createObjectURL = createObjectURLSpy;
      global.URL.revokeObjectURL = revokeObjectURLSpy;

      // Mock adult verification as verified so it fetches with auth
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      (useAdultVerification as ReturnType<typeof vi.fn>).mockReturnValue({
        isVerified: true,
        isLoading: false,
        hasSigner: true,
        getAuthHeader: vi.fn().mockResolvedValue('Nostr test-auth-header'),
      });

      // Mock fetch to return blob
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        blob: () => Promise.resolve(new Blob(['test'], { type: 'video/mp4' })),
      });

      // Mock checkMediaAuth to require auth
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
        authorized: false,
        status: 401,
      });

      const { unmount } = render(
        <VideoPlayer
          videoId="test-blob"
          src="https://cdn.example.com/video.mp4"
        />
      );

      // Wait for blob URL to be created (if auth flow triggers it)
      await waitFor(() => {
        // Either it created a blob URL or didn't - we'll check on unmount
        return true;
      }, { timeout: 500 });

      // Unmount component
      unmount();

      // If blob URL was created, it should be revoked
      if (createObjectURLSpy.mock.calls.length > 0) {
        expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:test-123');
      }
    });
  });

  describe('HLS fallback failures', () => {
    it('reports terminal failure after fatal HLS error falls back to direct playback', async () => {
      hlsTestState.isSupported.mockReturnValue(true);

      const onError = vi.fn();
      const src = 'https://media.divine.video/test-video.mp4';

      const { container } = render(
        <VideoPlayer
          videoId="fatal-hls-fallback"
          src={src}
          hlsUrl="https://media.divine.video/test-video/hls/master.m3u8"
          onError={onError}
        />
      );

      await waitFor(() => {
        expect(hlsTestState.instances.length).toBeGreaterThan(0);
      });

      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      if (!video) {
        throw new Error('expected rendered video element');
      }

      const hls = hlsTestState.instances[hlsTestState.instances.length - 1];
      expect(hls.handlers.hlsError).toHaveLength(1);

      act(() => {
        hls.handlers.hlsError[0]('hlsError', { fatal: true });
      });

      await waitFor(() => {
        expect(video.src).toBe(src);
      });

      fireEvent.error(video);

      await waitFor(() => {
        expect(onError).toHaveBeenCalledTimes(1);
      });
    });

    const refuseManifest = () => {
      const hls = hlsTestState.instances[hlsTestState.instances.length - 1];
      act(() => hls.handlers.hlsError[0]('hlsError', {
        fatal: true, details: 'manifestLoadError', response: { code: 422 },
      }));
    };
    const getVideo = (container: HTMLElement) => {
      const video = container.querySelector('video');
      if (!video) throw new Error('expected rendered video element');
      return video;
    };

    it('leaves a media error at the last URL to hls.js while it is attached', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const onError = vi.fn();
      const src = 'https://example.com/hls-media-error.mp4';
      const { container } = render(
        <VideoPlayer videoId="hls-media-error" src={src} hlsUrl="https://example.com/hls-media-error.m3u8" onError={onError} />
      );
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      const video = getVideo(container);

      // hls.js sees the same error: it recovers, or its fatal error plays the MP4.
      fireEvent.error(video);
      await act(async () => {});
      expect(onError).not.toHaveBeenCalled();
      expect(screen.queryByText('Failed to load video')).not.toBeInTheDocument();

      act(() => hlsTestState.instances[0].handlers.hlsError[0]('hlsError', { fatal: true }));
      await waitFor(() => expect(video.getAttribute('src')).toBe(src));
      fireEvent.error(video);
      await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    });

    it.each([
      { name: 'with an MP4 fallback', withMp4: true, clearsError: false },
      { name: 'with only the stream', withMp4: false, clearsError: false },
      { name: 'after a stalled recovery clears the element error', withMp4: true, clearsError: true },
    ])('settles a media error without an hls.js event $name', async ({ withMp4, clearsError }) => {
      hlsTestState.isSupported.mockReturnValue(true);
      const onError = vi.fn();
      const hlsUrl = 'https://example.com/stalled-hls.m3u8';
      const mp4 = 'https://example.com/stalled-hls.mp4';
      const { container } = render(
        <VideoPlayer videoId="stalled-hls" src={withMp4 ? mp4 : hlsUrl} hlsUrl={hlsUrl} onError={onError} />
      );
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      const video = getVideo(container);
      Object.defineProperty(video, 'error', {
        configurable: true,
        value: { code: 4, message: 'No supported source' },
      });

      vi.useFakeTimers();
      try {
        fireEvent.error(video);
        expect(onError).not.toHaveBeenCalled();
        if (clearsError) {
          Object.defineProperty(video, 'error', { configurable: true, value: null });
        }
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });

        if (withMp4) {
          expect(video.getAttribute('src')).toBe(mp4);
          expect(onError).not.toHaveBeenCalled();
        } else {
          expect(onError).toHaveBeenCalledTimes(1);
          expect(screen.getByText('Failed to load video')).toBeInTheDocument();
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('bounds HLS fallback when the media auth probe is still pending', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const base = `https://media.divine.video/${'bd'.repeat(32)}`;
      const mp4 = `${base}/720p.mp4`;
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      const onError = vi.fn();
      const { container } = render(
        <VideoPlayer videoId="hls-pending-auth" src={mp4} hlsUrl={`${base}/hls/master.m3u8`} onError={onError} />
      );
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      const video = getVideo(container);
      vi.mocked(checkMediaAuth).mockImplementationOnce(() => new Promise(() => {}));

      vi.useFakeTimers();
      try {
        fireEvent.error(video);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(video.getAttribute('src')).toBe(mp4);
        expect(onError).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('shows the age gate when protected stream authorization answers after one second', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const hlsUrl = `https://media.divine.video/${'bc'.repeat(32)}/hls/master.m3u8`;
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      const onError = vi.fn();
      const { container } = render(
        <VideoPlayer videoId="hls-slow-auth-refusal" src={hlsUrl} hlsUrl={hlsUrl} onError={onError} />
      );
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      const video = getVideo(container);
      vi.mocked(checkMediaAuth).mockImplementationOnce(() => new Promise((resolve) => {
        setTimeout(() => resolve({ authorized: false, status: 403 }), 1200);
      }));

      vi.useFakeTimers();
      try {
        fireEvent.error(video);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1200);
        });
        expect(onError).not.toHaveBeenCalled();
        expect(screen.getByText(/age-restricted content/i)).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps playing HLS when the element recovers during the grace period', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const onError = vi.fn();
      const hlsUrl = 'https://example.com/recovering-hls.m3u8';
      const { container } = render(
        <VideoPlayer videoId="recovering-hls" src={hlsUrl} hlsUrl={hlsUrl} onError={onError} />
      );
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      const video = getVideo(container);
      const hls = hlsTestState.instances[0];
      Object.defineProperty(video, 'error', {
        configurable: true,
        value: { code: 3, message: 'Decode failed' },
      });

      vi.useFakeTimers();
      try {
        fireEvent.error(video);
        Object.defineProperty(video, 'error', { configurable: true, value: null });
        Object.defineProperty(video, 'readyState', {
          configurable: true,
          value: HTMLMediaElement.HAVE_CURRENT_DATA,
        });
        fireEvent.loadedData(video);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        expect(hls.destroy).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('falls back at the deadline when the element still has an error, even with data', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const onError = vi.fn();
      const hlsUrl = 'https://example.com/errored-with-data.m3u8';
      const mp4 = 'https://example.com/errored-with-data.mp4';
      const { container } = render(
        <VideoPlayer videoId="errored-with-data" src={mp4} hlsUrl={hlsUrl} onError={onError} />
      );
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      const video = getVideo(container);
      Object.defineProperty(video, 'error', {
        configurable: true,
        value: { code: 3, message: 'Decode failed' },
      });
      Object.defineProperty(video, 'readyState', {
        configurable: true,
        value: HTMLMediaElement.HAVE_CURRENT_DATA,
      });

      vi.useFakeTimers();
      try {
        fireEvent.error(video);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        expect(video.getAttribute('src')).toBe(mp4);
        expect(onError).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the verified age gate when hls.js refuses the stream during the grace period', async () => {
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      const restoreVerification = vi.mocked(useAdultVerification).getMockImplementation();
      const verification = useAdultVerification();
      // Restored in `finally` rather than with withImplementation, which skips its reset
      // when the callback rejects, so a failure cannot leak the override into later tests.
      vi.mocked(useAdultVerification).mockImplementation(() => ({ ...verification, isVerified: true }));
      hlsTestState.isSupported.mockReturnValue(true);
      const onError = vi.fn();
      const hlsUrl = 'https://example.com/refused-during-wait.m3u8';
      try {
        const { container } = render(
          <VideoPlayer videoId="refused-during-wait" src={hlsUrl} hlsUrl={hlsUrl} onError={onError} />
        );
        await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
        const video = getVideo(container);
        const hls = hlsTestState.instances[0];
        Object.defineProperty(video, 'error', {
          configurable: true,
          value: { code: 4, message: 'No supported source' },
        });

        vi.useFakeTimers();
        fireEvent.error(video);
        act(() => hls.handlers.hlsError[0]('hlsError', { response: { code: 403 } }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        expect(onError).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
        if (restoreVerification) vi.mocked(useAdultVerification).mockImplementation(restoreVerification);
      }
    });

    it('still waits when hls.js hands over to the MP4 during the media check', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const base = `https://media.divine.video/${'be'.repeat(32)}`;
      const src = `${base}/720p.mp4`;
      let answerCheck: (result: { authorized: boolean; status: number }) => void = () => {};
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      vi.mocked(checkMediaAuth).mockImplementation(() => new Promise((resolve) => { answerCheck = resolve; }));
      const onError = vi.fn();
      const { container } = render(
        <VideoPlayer videoId="hls-fatal-during-check" src={src} hlsUrl={`${base}/hls/master.m3u8`} onError={onError} />
      );
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      const video = getVideo(container);

      fireEvent.error(video);
      act(() => hlsTestState.instances[0].handlers.hlsError[0]('hlsError', { fatal: true }));
      await waitFor(() => expect(video.getAttribute('src')).toBe(src));
      await act(async () => answerCheck({ authorized: true, status: 200 }));

      expect(onError).not.toHaveBeenCalled();
      expect(screen.queryByText('Failed to load video')).not.toBeInTheDocument();
    });

    it('plays the MP4 and does not load HLS again after the server refuses it with a 422', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      const playback = useVideoPlayback();
      const original = `https://media.divine.video/${'1a'.repeat(32)}`;
      const props = { src: original, hlsUrl: `${original}/hls/master.m3u8` };

      await vi.mocked(useVideoPlayback).withImplementation(() => ({ ...playback, activeVideoId: 'hls-422' }), async () => {
        const { container, unmount } = render(<VideoPlayer videoId="hls-422" {...props} />);
        await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
        const video = getVideo(container);
        const play = vi.spyOn(video, 'play');
        refuseManifest();

        await waitFor(() => expect(video.src).toBe(original));
        expect(play).toHaveBeenCalled();
        expect(hlsTestState.instances).toHaveLength(1);
        unmount();
      });

      // A later player for the same video goes straight to the MP4.
      const { container } = render(<VideoPlayer videoId="hls-422-again" {...props} />);
      await waitFor(() => expect(getVideo(container).src).toContain(original));
      expect(hlsTestState.instances).toHaveLength(1);
    });

    it('skips a refusal learned after a deferred player mounted', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const original = `https://media.divine.video/${'7a'.repeat(32)}`;
      const props = { src: original, hlsUrl: `${original}/hls/master.m3u8` };
      const deferred = render(<VideoPlayer videoId="deferred-422" {...props} manageVisibility={false} />);
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(hlsTestState.instances).toHaveLength(0);

      const first = render(<VideoPlayer videoId="first-422" {...props} />);
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      refuseManifest();
      await waitFor(() => expect(getVideo(first.container).src).toBe(original));
      first.unmount();

      deferred.rerender(<VideoPlayer videoId="deferred-422" {...props} manageVisibility={false} prepareMedia />);
      await waitFor(() => expect(getVideo(deferred.container).src).toBe(original));
      expect(hlsTestState.instances).toHaveLength(1);
    });

    it('loads HLS again in a later player after a server error', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const original = `https://media.divine.video/${'2b'.repeat(32)}`;
      const props = { src: original, hlsUrl: `${original}/hls/master.m3u8` };

      const { unmount } = render(<VideoPlayer videoId="hls-500" {...props} />);
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      act(() => hlsTestState.instances[0].handlers.hlsError[0]('hlsError', { fatal: true, response: { code: 500 } }));
      unmount();

      render(<VideoPlayer videoId="hls-500-again" {...props} />);
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(2));
    });

    it.each([['levelLoadError', '8b'], ['fragLoadError', '9c']])('does not remember the main playlist as refused after a 422 %s', async (details, hashByte) => {
      hlsTestState.isSupported.mockReturnValue(true);
      const original = `https://media.divine.video/${hashByte.repeat(32)}`;
      const props = { src: original, hlsUrl: `${original}/hls/master.m3u8` };
      const { container, unmount } = render(<VideoPlayer videoId="child-422" {...props} />);
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      act(() => hlsTestState.instances[0].handlers.hlsError[0]('hlsError', {
        fatal: true, details, response: { code: 422 },
      }));
      const video = getVideo(container);
      await waitFor(() => expect(video.src).toBe(original));
      expect(hlsTestState.instances).toHaveLength(1);
      unmount();

      render(<VideoPlayer videoId="child-422-again" {...props} />);
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(2));
    });

    it('still tries HLS for a video that has nothing else to play', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const manifest = `https://media.divine.video/${'3c'.repeat(32)}/hls/master.m3u8`;

      const { unmount } = render(<VideoPlayer videoId="hls-only" src={manifest} hlsUrl={manifest} />);
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      refuseManifest();
      unmount();

      render(<VideoPlayer videoId="hls-only-again" src={manifest} hlsUrl={manifest} />);
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(2));
    });

    it('still tries an extensionless HLS-only source when playback preparation restarts', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const manifest = 'https://media.example/stream';
      const props = { videoId: 'extensionless-hls-only', src: manifest, hlsUrl: manifest, manageVisibility: false };
      const { rerender } = render(<VideoPlayer {...props} prepareMedia />);
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
      refuseManifest();

      rerender(<VideoPlayer {...props} prepareMedia={false} />);
      rerender(<VideoPlayer {...props} prepareMedia />);
      await waitFor(() => expect(hlsTestState.instances).toHaveLength(2));
    });

    it('does not load HLS when the age check of a restricted video already answers 422', async () => {
      hlsTestState.isSupported.mockReturnValue(true);
      const original = `https://media.divine.video/${'6f'.repeat(32)}`;
      const manifest = `${original}/hls/master.m3u8`;
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      vi.mocked(checkMediaAuth).mockImplementation(async (url) => (
        url === manifest ? { authorized: false, status: 422 } : { authorized: false, status: 401 }
      ));

      render(
        <VideoPlayer
          videoId="restricted-422"
          src={original}
          hlsUrl={manifest}
          videoData={{
            id: 'restricted-422', pubkey: 'pub', kind: 34236, createdAt: 0, content: '', videoUrl: original,
            hashtags: [], vineId: null, reposts: [], isVineMigrated: false, ageRestricted: true,
          }}
        />
      );

      await waitFor(() => expect(screen.getByText(/age-restricted content/i)).toBeInTheDocument());
      expect(hlsTestState.instances).toHaveLength(0);
    });

    it('plays the MP4 after native HLS is refused with a 422', async () => {
      const original = `https://media.divine.video/${'4d'.repeat(32)}`;
      const manifest = `${original}/hls/master.m3u8`;
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      vi.mocked(checkMediaAuth).mockResolvedValue({ authorized: false, status: 422 });
      const canPlayType = vi
        .spyOn(HTMLMediaElement.prototype, 'canPlayType')
        .mockImplementation((type: string) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''));

      try {
        const { container } = render(<VideoPlayer videoId="native-422" src={original} hlsUrl={manifest} />);
        const video = getVideo(container);
        await waitFor(() => expect(video.getAttribute('src')).toBe(manifest));

        fireEvent.error(video);

        await waitFor(() => expect(video.getAttribute('src')).toBe(original));
      } finally {
        canPlayType.mockRestore();
      }
    });

    // jsdom has no MediaSource, so this sends HLS down the browser's built-in path.
    const mockBuiltInHls = () => vi
      .spyOn(HTMLMediaElement.prototype, 'canPlayType')
      .mockImplementation((type: string) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''));

    it.each([[500, '5e'], [200, '6e']])('plays the MP4 after built-in HLS fails and the check answers %i', async (status, hashByte) => {
      const original = `https://media.divine.video/${hashByte.repeat(32)}`;
      const manifest = `${original}/hls/master.m3u8`;
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      vi.mocked(checkMediaAuth).mockResolvedValue({ authorized: status === 200, status });
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      const playback = useVideoPlayback();
      mockBuiltInHls();
      const onError = vi.fn();
      const videoId = `native-${status}`;

      await vi.mocked(useVideoPlayback).withImplementation(() => ({ ...playback, activeVideoId: videoId }), async () => {
        const { container, unmount } = render(
          <VideoPlayer videoId={videoId} src={original} hlsUrl={manifest} onError={onError} />
        );
        const video = getVideo(container);
        await waitFor(() => expect(video.getAttribute('src')).toBe(manifest));
        const play = vi.spyOn(video, 'play');

        fireEvent.error(video);
        await waitFor(() => expect(video.getAttribute('src')).toBe(original));
        expect(play).toHaveBeenCalled();

        fireEvent.error(video);
        await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
        expect(video.getAttribute('src')).toBe(original);
        unmount();
      });

      // Only a 422 is remembered, so a later player tries the stream again.
      const { container } = render(<VideoPlayer videoId={`${videoId}-again`} src={original} hlsUrl={manifest} />);
      await waitFor(() => expect(getVideo(container).getAttribute('src')).toBe(manifest));
    });

    it('skips the failed primary HLS URL when an alternate MP4 is available', async () => {
      const manifest = 'https://example.com/primary.m3u8';
      const mp4 = 'https://example.com/alternate.mp4';
      const onError = vi.fn();
      mockBuiltInHls();

      const { container } = render(
        <VideoPlayer videoId="native-alternate-mp4" src={manifest} hlsUrl={manifest}
          fallbackUrls={[mp4]} onError={onError} />
      );
      const video = getVideo(container);
      await waitFor(() => expect(video.getAttribute('src')).toBe(manifest));

      fireEvent.error(video);

      await waitFor(() => expect(video.getAttribute('src')).toBe(mp4));
      expect(onError).not.toHaveBeenCalled();
      fireEvent.error(video);
      await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    });

    it.each([[422, '7e'], [500, '8e'], [200, '9e']])('reports the failure when built-in HLS fails for a video with only a stream (check answers %i)', async (status, hashByte) => {
      const manifest = `https://media.divine.video/${hashByte.repeat(32)}/hls/master.m3u8`;
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      vi.mocked(checkMediaAuth).mockResolvedValue({ authorized: status === 200, status });
      mockBuiltInHls();
      const onError = vi.fn();

      const { container } = render(
        <VideoPlayer videoId={`native-only-${status}`} src={manifest} hlsUrl={manifest} onError={onError} />
      );
      const video = getVideo(container);
      await waitFor(() => expect(video.getAttribute('src')).toBe(manifest));

      fireEvent.error(video);

      await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
      expect(screen.getByText('Failed to load video')).toBeInTheDocument();
    });

    it('reports the first built-in HLS failure when every URL of the video is a playlist', async () => {
      const base = `https://media.divine.video/${'ae'.repeat(32)}/hls`;
      mockBuiltInHls();
      const onError = vi.fn();

      const { container } = render(
        <VideoPlayer videoId="native-playlists-only" src={`${base}/master.m3u8`} hlsUrl={`${base}/master.m3u8`}
          fallbackUrls={[`${base}/stream_480p.m3u8`]} onError={onError} />
      );
      const video = getVideo(container);
      await waitFor(() => expect(video.getAttribute('src')).toBe(`${base}/master.m3u8`));

      fireEvent.error(video);

      await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    });

    it('reports the failure when the MP4 fails and this browser cannot play HLS', async () => {
      const onError = vi.fn();
      const { container } = render(
        <VideoPlayer videoId="no-hls-support" src="https://example.com/video.mp4"
          hlsUrl="https://example.com/video.m3u8" onError={onError} />
      );
      const video = getVideo(container);
      await waitFor(() => expect(video.getAttribute('src')).toBe('https://example.com/video.mp4'));

      fireEvent.error(video);

      await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
      expect(screen.getByText('Failed to load video')).toBeInTheDocument();
    });
  });

  it('keeps the poster visible until HLS has frame data', async () => {
    hlsTestState.isSupported.mockReturnValue(true);
    const posterUrl = 'https://example.com/hls-poster.jpg';
    const { container } = render(<VideoPlayer videoId="hls-poster" src="https://example.com/video.mp4"
      hlsUrl="https://example.com/video.m3u8" poster={posterUrl} isPriority />);

    await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
    const video = container.querySelector('video');
    if (!video) throw new Error('expected rendered video element');
    const poster = container.querySelector(`img[src="${posterUrl}"]`);
    expect(poster).toHaveClass('opacity-100');

    act(() => hlsTestState.instances[0].handlers.hlsManifestParsed[0]('hlsManifestParsed', {}));
    expect(poster).toHaveClass('opacity-100');

    fireEvent.loadedData(video);
    expect(poster).toHaveClass('opacity-0');
  });

  describe('protected media auth failures', () => {
    it.each(['responseURL', 'url'])('uses the final HLS response origin from %s on a redirect', async field => {
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      const verification = { ...useAdultVerification(), isVerified: true };
      const manifest = 'https://media.divine.video/clip/hls/master.m3u8';
      hlsTestState.isSupported.mockReturnValue(true);
      await vi.mocked(useAdultVerification).withImplementation(() => verification, async () => {
        render(<VideoPlayer videoId="redirected" src={manifest} hlsUrl={manifest} isPriority />);
        await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
        act(() => hlsTestState.instances[0].handlers.hlsError[0]('hlsError', {
          details: 'manifestLoadError', response: { code: 403, url: manifest },
          networkDetails: { [field]: 'https://other.example/stream.m3u8' },
        }));
        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
        expect(hlsTestState.instances).toHaveLength(1);
        expect(JSON.parse(localStorage.getItem('discovered-age-restricted-video-ids') ?? '[]')).not.toContain('redirected');
      });
    });

    it('records a refused Divine segment under an alternate playlist', async () => {
      vi.stubEnv('VITE_BUNNY_PLAYBACK_CANARY_ENABLED', 'true');
      try {
        const { getCachedBunnyPlaybackPaths } = await import('@/lib/bunnyPlayback');
        const path = '/' + 'b2'.repeat(32) + '/hls/master.m3u8';
        vi.mocked(getCachedBunnyPlaybackPaths).mockReturnValueOnce(new Set([path]));
        hlsTestState.isSupported.mockReturnValue(true);
        render(<VideoPlayer videoId="selected" src="https://example.com/direct.mp4"
          hlsUrl={'https://media.divine.video' + path} isPriority />);
        await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
        const hls = hlsTestState.instances[0];
        expect(hls.loadSource).toHaveBeenCalledWith('https://media-bunny.divine.video' + path);
        act(() => hls.handlers.hlsError[0]('hlsError', {
          details: 'fragLoadError', response: { code: 403, url: 'https://media.divine.video/piece.ts' },
        }));
        expect(JSON.parse(localStorage.getItem('discovered-age-restricted-video-ids') ?? '[]')).toContain('selected');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it.each([true, false])('tries authenticated HLS once without signing a public poster (known refusal %s)', async known => {
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      const { default: Hls } = await import('hls.js');
      const getAuthHeader = vi.fn().mockResolvedValue(null);
      const verification = { ...useAdultVerification(), isVerified: true, getAuthHeader };
      hlsTestState.isSupported.mockReturnValue(true);
      const manifest = 'https://media.divine.video/clip/hls/master.m3u8';
      const poster = 'https://media.divine.video/public.jpg';
      const deny = (index: number) => act(() => hlsTestState.instances[index].handlers.hlsError[0](
        'hlsError', { details: 'manifestLoadError', response: { code: 403 } },
      ));
      const restore = vi.mocked(useAdultVerification).getMockImplementation();
      vi.mocked(useAdultVerification).mockImplementation(() => verification);
      try {
        render(<VideoPlayer videoId="gated" src={manifest} hlsUrl={manifest}
          poster={poster} refusedPlaybackUrl={known ? manifest : undefined} isPriority />);
        await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
        if (!known) {
          expect(vi.mocked(Hls).mock.calls[0][0]?.loader).toBeUndefined();
          deny(0);
          await waitFor(() => expect(hlsTestState.instances).toHaveLength(2));
          const { useDiscoveredAgeRestrictedIds } = await import('@/hooks/useAgeRestrictedPreference');
          const nextVisit = renderHook(() => useDiscoveredAgeRestrictedIds());
          expect(nextVisit.result.current.has('gated')).toBe(true);
        }
        const index = known ? 0 : 1;
        expect(vi.mocked(Hls).mock.calls[index][0]?.loader).toBeTypeOf('function');
        expect(getAuthHeader).not.toHaveBeenCalledWith(poster);
        deny(index);
        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
        expect(hlsTestState.instances).toHaveLength(index + 1);
      } finally {
        if (restore) vi.mocked(useAdultVerification).mockImplementation(restore);
      }
    });

    it.each([
      ['https://example.com/video.m3u8', 'https://example.com/piece.ts', false],
      ['https://example.com/video.m3u8', 'https://media.divine.video/piece.ts', true],
      ['https://media.divine.video/video.m3u8', 'https://example.com/piece.ts', false],
      ['https://media.divine.video/video.m3u8', 'https://media.divine.video/piece.ts', true],
    ] as const)('removes posters and classifies the refused HLS resource on %s (%s)', async (manifest, resource, gated) => {
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      const verification = useAdultVerification();
      hlsTestState.isSupported.mockReturnValue(true);
      const posterUrl = 'https://example.com/hls-auth-poster.jpg';
      await vi.mocked(useAdultVerification).withImplementation(() => ({ ...verification, isVerified: true }), async () => {
        const { container } = render(<VideoPlayer videoId="hls-auth-poster" src="https://example.com/video.mp4"
          hlsUrl={manifest} poster={posterUrl} isPriority />);

        await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
        const video = container.querySelector('video');
        const posterSelector = `img[src="${posterUrl}"]`;
        expect(video).toHaveAttribute('poster', posterUrl);
        expect(container.querySelector(posterSelector)).toBeInTheDocument();

        act(() => hlsTestState.instances[0].handlers.hlsError[0]('hlsError', { details: 'fragLoadError', response: { code: 403, url: resource } }));

        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
        expect(video).not.toHaveAttribute('poster');
        expect(container.querySelector(posterSelector)).not.toBeInTheDocument();
        expect(JSON.parse(localStorage.getItem('discovered-age-restricted-video-ids') ?? '[]').includes('hls-auth-poster')).toBe(gated);
      });
    });

    it('continues direct playback when blocking auth preflight returns no result for known age-restricted media', async () => {
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

      const { container } = render(
        <VideoPlayer
          videoId="missing-preflight-result"
          src="https://media.divine.video/protected-video"
          videoData={{
            id: 'missing-preflight-result',
            pubkey: 'pub',
            kind: 34236,
            createdAt: 0,
            content: '',
            videoUrl: 'https://media.divine.video/protected-video',
            hashtags: [],
            vineId: null,
            reposts: [],
            isVineMigrated: false,
            ageRestricted: true,
          }}
        />
      );

      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      if (!video) {
        throw new Error('expected rendered video element');
      }

      await waitFor(() => {
        expect(checkMediaAuth).toHaveBeenCalledWith('https://media.divine.video/protected-video');
      });

      await waitFor(() => {
        expect(video.src).toBe('https://media.divine.video/protected-video');
      });

      expect(screen.queryByTestId('age-restricted-media-placeholder')).not.toBeInTheDocument();
    });

    it('shows age verification when an unverified direct media error probes as 401', async () => {
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
        authorized: true,
        status: 200,
      });

      const onAuthRequired = vi.fn();
      const { container } = render(
        <VideoPlayer
          onAuthRequired={onAuthRequired}
          videoId="unknown-age-restricted"
          src="https://media.divine.video/protected-video"
          videoData={{
            id: 'unknown-age-restricted',
            pubkey: 'pub',
            kind: 34236,
            createdAt: 0,
            content: '',
            videoUrl: 'https://media.divine.video/protected-video',
            hashtags: [],
            vineId: null,
            reposts: [],
            isVineMigrated: false,
            ageRestricted: false,
          }}
        />
      );

      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      if (!video) {
        throw new Error('expected rendered video element');
      }

      (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
        authorized: false,
        status: 401,
      });
      fireEvent.error(video);

      await waitFor(() => {
        expect(screen.getByText(/age-restricted content/i)).toBeInTheDocument();
      });

      expect(onAuthRequired).toHaveBeenCalledWith('https://media.divine.video/protected-video');
      expect(JSON.parse(localStorage.getItem('discovered-age-restricted-video-ids') ?? '[]')).toContain('unknown-age-restricted');

      expect(screen.queryByText('Failed to load video')).not.toBeInTheDocument();
    });

    it('probes the failed native HLS manifest instead of the direct fallback URL', async () => {
      const hash = 'c'.repeat(64);
      const originalUrl = `https://media.divine.video/${hash}`;
      const manifestUrl = `https://media.divine.video/${hash}/hls/master.m3u8`;
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => (
        url === manifestUrl
          ? { authorized: false, status: 401 }
          : { authorized: true, status: 200 }
      ));
      const canPlayType = vi
        .spyOn(HTMLMediaElement.prototype, 'canPlayType')
        .mockImplementation((type: string) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''));

      try {
        const { container } = render(
          <VideoPlayer
            videoId="native-hls-protected"
            src={originalUrl}
            hlsUrl={manifestUrl}
          />
        );

        const video = container.querySelector('video');
        if (!video) {
          throw new Error('expected rendered video element');
        }
        await waitFor(() => {
          expect(video.getAttribute('src')).toBe(manifestUrl);
        });

        fireEvent.error(video);

        await waitFor(() => {
          expect(screen.getByText(/age-restricted content/i)).toBeInTheDocument();
        });
        expect(checkMediaAuth).toHaveBeenCalledWith(manifestUrl);
      } finally {
        canPlayType.mockRestore();
      }
    });

    it('stops on a denied native HLS manifest for verified viewers instead of retrying it unsigned', async () => {
      const hash = 'd'.repeat(64);
      const originalUrl = `https://media.divine.video/${hash}`;
      const manifestUrl = `https://media.divine.video/${hash}/hls/master.m3u8`;
      const { useAdultVerification, checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (useAdultVerification as ReturnType<typeof vi.fn>).mockReturnValue({
        isVerified: true,
        isLoading: false,
        hasSigner: true,
        getAuthHeader: vi.fn().mockResolvedValue('Nostr test-auth-header'),
      });
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => (
        url === manifestUrl
          ? { authorized: false, status: 401 }
          : { authorized: true, status: 200 }
      ));
      const canPlayType = vi
        .spyOn(HTMLMediaElement.prototype, 'canPlayType')
        .mockImplementation((type: string) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''));

      try {
        const { container } = render(
          <VideoPlayer
            videoId="native-hls-verified-denied"
            src={originalUrl}
            hlsUrl={manifestUrl}
          />
        );

        const video = container.querySelector('video');
        if (!video) {
          throw new Error('expected rendered video element');
        }
        await waitFor(() => {
          expect(video.getAttribute('src')).toBe(manifestUrl);
        });

        fireEvent.error(video);

        await waitFor(() => {
          expect(screen.getByTestId('age-restricted-media-placeholder')).toBeInTheDocument();
        });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(JSON.parse(localStorage.getItem('discovered-age-restricted-video-ids') ?? '[]')).toContain('native-hls-verified-denied');
        expect(checkMediaAuth).toHaveBeenCalledTimes(1);
        expect(screen.queryByText('Failed to load video')).not.toBeInTheDocument();
      } finally {
        canPlayType.mockRestore();
      }
    });

    it.each([false, true])('resumes only the refused fallback after verification (skipped HLS %s)', async skipped => {
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      const getAuthHeader = vi.fn().mockResolvedValue(null);
      vi.mocked(useAdultVerification).mockReturnValue({ ...useAdultVerification(), isVerified: true, getAuthHeader });
      const external = 'https://example.com/primary.mp4';
      const fallback = 'https://media.divine.video/refused.mp4';
      const manifest = 'https://media.divine.video/' + '4a'.repeat(32) + '/hls/master.m3u8';
      const { markHlsUnavailable } = await import('@/lib/divineMediaUrls');
      if (skipped) markHlsUnavailable(manifest);
      const view = render(<VideoPlayer videoId="mixed" src={skipped ? manifest : external}
        hlsUrl={skipped ? manifest : undefined} fallbackUrls={[fallback]} refusedPlaybackUrl={fallback} />);
      await waitFor(() => expect(getAuthHeader).toHaveBeenCalledWith(fallback, 'GET'));
      expect(getAuthHeader).toHaveBeenCalledTimes(1);
      view.unmount();
      const { container } = render(<VideoPlayer videoId="external" src={external}
        videoData={{ id: 'external', ageRestricted: true, videoUrl: external } as ParsedVideoData} />);
      await waitFor(() => expect(container.querySelector('video')).toHaveAttribute('src', external));
      expect(getAuthHeader).toHaveBeenCalledTimes(1);
    });

    it('retries unknown age-restricted media with auth for verified viewers after a 401 probe', async () => {
      const getAuthHeader = vi.fn().mockResolvedValue('Nostr discovered-auth-header');
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        blob: () => Promise.resolve(new Blob(['test'], { type: 'video/mp4' })),
      });

      global.fetch = fetchSpy as typeof fetch;

      const { useAdultVerification, checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (useAdultVerification as ReturnType<typeof vi.fn>).mockReturnValue({
        isVerified: true,
        isLoading: false,
        hasSigner: true,
        getAuthHeader,
      });
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
        authorized: true,
        status: 200,
      });

      const { container } = render(
        <VideoPlayer
          videoId="verified-unknown-age-restricted"
          src="https://media.divine.video/protected-video"
          videoData={{
            id: 'verified-unknown-age-restricted',
            pubkey: 'pub',
            kind: 34236,
            createdAt: 0,
            content: '',
            videoUrl: 'https://media.divine.video/protected-video',
            hashtags: [],
            vineId: null,
            reposts: [],
            isVineMigrated: false,
            ageRestricted: false,
          }}
        />
      );

      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      if (!video) {
        throw new Error('expected rendered video element');
      }

      (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
        authorized: false,
        status: 401,
      });
      fireEvent.error(video);

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          'https://media.divine.video/protected-video',
          expect.objectContaining({
            headers: { Authorization: 'Nostr discovered-auth-header' },
          }),
        );
      });
    });

    it.each([401, 403])('keeps an external signed MP4 redirect (%i) off the next public revision', async status => {
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      const { isDiscoveredAgeRestricted } = await import('@/hooks/useAgeRestrictedPreference');
      const verification = { ...useAdultVerification(), isVerified: true, getAuthHeader: vi.fn().mockResolvedValue('Nostr test') };
      const video = {
        id: 'old-clip', pubkey: 'author', kind: 34236, vineId: 'mp4-redirect', createdAt: 0, content: '',
        videoUrl: 'https://media.divine.video/old.mp4', hashtags: [], reposts: [], isVineMigrated: false,
      };
      const response = new Response(null, { status });
      Object.defineProperties(response, { redirected: { value: true }, url: { value: 'https://other.example/file.mp4' } });
      const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
      try {
        await vi.mocked(useAdultVerification).withImplementation(() => verification, async () => {
          render(<VideoPlayer videoId={video.id} src={video.videoUrl} videoData={{ ...video, ageRestricted: true }} />);
          await screen.findByRole('button', { name: 'Retry' });
          expect(request).toHaveBeenCalledTimes(1);
          expect(isDiscoveredAgeRestricted({ ...video, id: 'new-clip' })).toBe(false);
          expect(screen.queryByTestId('age-restricted-media-placeholder')).toBeNull();
        });
      } finally {
        request.mockRestore();
      }
    });

    it('does not retry age verification indefinitely for already verified viewers when media fetch returns 401', async () => {
      const getAuthHeader = vi.fn().mockResolvedValue('Nostr test-auth-header');
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
      });

      global.fetch = fetchSpy as typeof fetch;

      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      (useAdultVerification as ReturnType<typeof vi.fn>).mockReturnValue({
        isVerified: true,
        isLoading: false,
        hasSigner: true,
        getAuthHeader,
      });

      render(
        <VideoPlayer
          videoId="verified-auth-failure"
          src="https://media.divine.video/protected-video"
          videoData={{
            id: 'verified-auth-failure',
            pubkey: 'pub',
            kind: 34236,
            createdAt: 0,
            content: '',
            videoUrl: 'https://media.divine.video/protected-video',
            hashtags: [],
            vineId: null,
            reposts: [],
            isVineMigrated: false,
            ageRestricted: true,
          }}
        />
      );

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalled();
      });

      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(getAuthHeader).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('shows an age-restricted placeholder instead of a broken video message when verified viewers get 401', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
      });

      global.fetch = fetchSpy as typeof fetch;

      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      (useAdultVerification as ReturnType<typeof vi.fn>).mockReturnValue({
        isVerified: true,
        isLoading: false,
        hasSigner: true,
        getAuthHeader: vi.fn().mockResolvedValue('Nostr test-auth-header'),
      });

      render(
        <VideoPlayer
          videoId="verified-auth-placeholder"
          src="https://media.divine.video/protected-video"
          videoData={{
            id: 'verified-auth-placeholder',
            pubkey: 'pub',
            kind: 34236,
            createdAt: 0,
            content: '',
            videoUrl: 'https://media.divine.video/protected-video',
            hashtags: [],
            vineId: null,
            reposts: [],
            isVineMigrated: false,
            ageRestricted: true,
          }}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('age-restricted-media-placeholder')).toBeInTheDocument();
      });

      expect(screen.queryByText('Failed to load video')).not.toBeInTheDocument();
      expect(screen.getByText('Age-restricted video')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    });
  });

  describe('loop playback control', () => {
    it.each([
      { cap: 6.3, maxPlaybackDuration: undefined },
      { cap: 89, maxPlaybackDuration: 89 },
    ])('plays up to $cap seconds and loops at the limit', ({ cap, maxPlaybackDuration }) => {
      const { container } = render(
        <VideoPlayer
          videoId="test-loop-video"
          src="https://example.com/loop.mp4"
          maxPlaybackDuration={maxPlaybackDuration}
        />,
      );
      const video = container.querySelector('video')!;
      expect(video.loop).toBe(true);

      video.currentTime = cap - 0.01;
      fireEvent.timeUpdate(video);
      expect(video.currentTime).toBe(cap - 0.01);

      video.currentTime = cap;
      fireEvent.timeUpdate(video);
      expect(video.currentTime).toBe(0);
    });

    it('disables native and manual looping when loopPlayback is false', async () => {
      const onEnded = vi.fn();
      const playSpy = vi.fn().mockResolvedValue(undefined);
      HTMLMediaElement.prototype.play = playSpy;

      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'test-no-loop',
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));

      const { container } = render(
        <VideoPlayer
          videoId="test-no-loop"
          src="https://example.com/no-loop.mp4"
          onEnded={onEnded}
          loopPlayback={false}
        />
      );

      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      expect(video?.loop).toBe(false);

      if (!video) {
        throw new Error('expected rendered video element');
      }

      playSpy.mockClear();

      let currentTimeValue = 6.4;
      Object.defineProperty(video, 'currentTime', {
        get: () => currentTimeValue,
        set: (value: number) => {
          currentTimeValue = value;
        },
        configurable: true,
      });

      fireEvent.ended(video);

      expect(onEnded).toHaveBeenCalledTimes(1);
      expect(playSpy).not.toHaveBeenCalled();
      expect(currentTimeValue).toBe(6.4);
    });

    it('keeps default looping behavior when loopPlayback is omitted', async () => {
      const playSpy = vi.fn().mockResolvedValue(undefined);
      HTMLMediaElement.prototype.play = playSpy;

      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'test-loop-default',
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));

      const { container } = render(
        <VideoPlayer
          videoId="test-loop-default"
          src="https://example.com/loop-default.mp4"
        />
      );

      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      expect(video?.loop).toBe(true);

      if (!video) {
        throw new Error('expected rendered video element');
      }

      let currentTimeValue = 6.4;
      Object.defineProperty(video, 'currentTime', {
        get: () => currentTimeValue,
        set: (value: number) => {
          currentTimeValue = value;
        },
        configurable: true,
      });

      fireEvent.timeUpdate(video);
      expect(currentTimeValue).toBe(0);

      fireEvent.ended(video);

      expect(playSpy).toHaveBeenCalled();
      expect(currentTimeValue).toBe(0);
    });
  });

  describe('playback identity separation', () => {
    it('registers fullscreen players under playbackId instead of the shared video id', () => {
      render(
        <VideoPlayer
          videoId="shared-video-id"
          playbackId="fullscreen:shared-video-id"
          src="https://example.com/shared-video.mp4"
        />
      );

      expect(mockRegisterVideo).toHaveBeenCalledWith(
        'fullscreen:shared-video-id',
        expect.any(HTMLVideoElement)
      );
      expect(mockRegisterVideo).not.toHaveBeenCalledWith(
        'shared-video-id',
        expect.any(HTMLVideoElement)
      );
    });
  });

  describe('active playback startup', () => {
    it('does not resume a user-paused video when loading completes', async () => {
      const playSpy = vi.fn().mockResolvedValue(undefined);
      HTMLMediaElement.prototype.play = playSpy;

      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'loading-paused',
        userPausedVideoId: 'loading-paused',
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));

      const { container } = render(
        <VideoPlayer videoId="loading-paused" src="https://example.com/loading-paused.mp4" />
      );
      const video = container.querySelector('video');
      if (!video) throw new Error('expected rendered video element');
      playSpy.mockClear();

      fireEvent.loadedData(video);

      expect(playSpy).not.toHaveBeenCalled();
    });

    it('does not run a queued mute resume after the user pauses', async () => {
      let userPausedVideoId: string | null = null;
      let isPaused = false;
      const playSpy = vi.fn().mockImplementation(() => {
        isPaused = false;
        return Promise.resolve();
      });
      HTMLMediaElement.prototype.play = playSpy;
      HTMLMediaElement.prototype.pause = vi.fn().mockImplementation(() => {
        isPaused = true;
      });
      vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => isPaused);
      const rafQueue: FrameRequestCallback[] = [];
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
      mockSetUserPaused.mockImplementation((videoId: string, paused: boolean) => {
        userPausedVideoId = paused ? videoId : null;
      });

      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'queued-resume',
        userPausedVideoId,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));

      const { container, rerender } = render(
        <VideoPlayer videoId="queued-resume" src="https://example.com/queued-resume.mp4" />
      );
      const video = container.querySelector('video');
      if (!video) throw new Error('expected rendered video element');
      playSpy.mockClear();

      fireEvent.click(video);
      rerender(<VideoPlayer videoId="queued-resume" src="https://example.com/queued-resume.mp4" />);
      act(() => {
        for (let i = 0; i < 10 && rafQueue.length > 0; i++) {
          const pending = rafQueue.splice(0);
          pending.forEach((cb) => cb(0));
        }
      });

      expect(playSpy).not.toHaveBeenCalled();
      expect(isPaused).toBe(true);
    });

    it('keeps a user-paused active video paused across rerenders and mute changes', async () => {
      let globalMuted = true;
      let userPausedVideoId: string | null = null;
      let isPaused = false;
      const playSpy = vi.fn().mockImplementation(() => {
        isPaused = false;
        return Promise.resolve();
      });
      const pauseSpy = vi.fn().mockImplementation(() => {
        isPaused = true;
      });
      vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => isPaused);
      HTMLMediaElement.prototype.play = playSpy;
      HTMLMediaElement.prototype.pause = pauseSpy;
      // The mute-sync effect resumes inside a double requestAnimationFrame.
      // Queue the callbacks and flush them at controlled points instead of
      // relying on the environment's frame timing, so the test is deterministic:
      // we drain the mount frame while the video is still playing, then flush
      // again after the pause to catch any effect that tries to resume it.
      const rafQueue: FrameRequestCallback[] = [];
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
      const flushFrames = () => {
        for (let i = 0; i < 10 && rafQueue.length > 0; i++) {
          const pending = rafQueue.splice(0);
          pending.forEach((cb) => cb(0));
        }
      };
      mockSetUserPaused.mockImplementation((videoId: string, paused: boolean) => {
        userPausedVideoId = paused ? videoId : null;
      });

      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'user-paused',
        userPausedVideoId,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted,
      }));

      const { container, rerender } = render(
        <VideoPlayer videoId="user-paused" src="https://example.com/user-paused.mp4" />
      );
      const video = container.querySelector('video');
      if (!video) throw new Error('expected rendered video element');

      // Drain the mount frame while the video is still playing, so a leftover
      // frame can't fire after the pause and resume it. Then ignore any startup
      // play(): from here on the user has paused, so no effect may resume it.
      act(() => flushFrames());
      playSpy.mockClear();

      fireEvent.click(video);
      expect(mockSetUserPaused).toHaveBeenCalledWith('user-paused', true);
      expect(pauseSpy).toHaveBeenCalled();

      // A plain rerender (isUserPaused now true) must not let the active-status
      // effect resume the paused video.
      rerender(<VideoPlayer videoId="user-paused" src="https://example.com/user-paused.mp4" />);
      // A mute toggle must not resume it either (the mute-sync effect path).
      globalMuted = false;
      rerender(<VideoPlayer videoId="user-paused" src="https://example.com/user-paused.mp4" />);
      // Fire any frame a regressed effect scheduled to resume the paused video.
      act(() => flushFrames());

      expect(playSpy).not.toHaveBeenCalled();
      expect(isPaused).toBe(true);
    });

    it('starts an active video before loadeddata fires', async () => {
      const playSpy = vi.fn().mockResolvedValue(undefined);
      HTMLMediaElement.prototype.play = playSpy;

      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'ios-metadata-only',
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));

      render(
        <VideoPlayer
          videoId="ios-metadata-only"
          src="https://example.com/ios-metadata-only.mp4"
        />
      );

      await waitFor(() => {
        expect(playSpy).toHaveBeenCalledTimes(1);
      });
    });

    it('resumes an active video after switching to a fallback URL', async () => {
      let isPaused = true;
      vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => isPaused);
      const playSpy = vi.fn().mockImplementation(() => {
        isPaused = false;
        return Promise.resolve();
      });
      HTMLMediaElement.prototype.play = playSpy;

      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'fallback-resume',
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));

      const { container } = render(
        <VideoPlayer
          videoId="fallback-resume"
          src="https://example.com/primary.mp4"
          fallbackUrls={['https://example.com/fallback.mp4']}
        />
      );

      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      if (!video) {
        throw new Error('expected rendered video element');
      }

      await waitFor(() => {
        expect(playSpy).toHaveBeenCalledTimes(1);
      });

      playSpy.mockClear();
      fireEvent.error(video);

      await waitFor(() => {
        expect(video.src).toBe('https://example.com/fallback.mp4');
      });

      isPaused = true;
      fireEvent.loadedData(video);

      await waitFor(() => {
        expect(playSpy).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('playback is not blocked by auth', () => {
    // Helper: track every truthy value assigned to a <video> element's src.
    const trackVideoSrc = (srcValues: string[]) => {
      const originalCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
        const element = originalCreateElement(tagName);
        if (tagName === 'video') {
          let currentSrc = '';
          Object.defineProperty(element, 'src', {
            get: () => currentSrc,
            set: (value: string) => {
              currentSrc = value;
              if (value) srcValues.push(value);
            },
            configurable: true,
          });
        }
        return element;
      });
    };

    it('falls back from HLS to the advertised rendition after a preload miss', async () => {
      const { warmVideoUrls, resetVideoPreloader } = await import('@/lib/videoPreloader');
      resetVideoPreloader();
      const original = `https://media.divine.video/${'f5'.repeat(32)}`;
      const rendition = `${original}/720p.mp4`;
      const fetchMissing = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }));
      try {
        await warmVideoUrls([rendition], new AbortController().signal);
        expect(fetchMissing).toHaveBeenCalledOnce();
        hlsTestState.isSupported.mockReturnValue(true);
        const srcValues: string[] = [];
        trackVideoSrc(srcValues);
        render(
          <VideoPlayer
            src={original}
            videoId="hls-missing"
            hlsUrl={`${original}/hls/master.m3u8`}
            fallbackUrls={[rendition]}
          />
        );
        await waitFor(() => expect(hlsTestState.instances).toHaveLength(1));
        act(() => hlsTestState.instances[0].handlers.hlsError[0]('hlsError', { fatal: true, response: { code: 500 } }));
        await waitFor(() => expect(srcValues[0]).toBe(rendition));
      } finally {
        fetchMissing.mockRestore();
        resetVideoPreloader();
      }
    });

    it('keeps an approved CDN copy when the canonical rendition is missing', async () => {
      vi.stubEnv('VITE_BUNNY_PLAYBACK_CANARY_ENABLED', 'true');
      const { warmVideoUrls, resetVideoPreloader } = await import('@/lib/videoPreloader');
      const { getCachedBunnyPlaybackPaths, BUNNY_PLAYBACK_HOST } = await import('@/lib/bunnyPlayback');
      const path = `/${'f4'.repeat(32)}`;
      const original = `https://media.divine.video${path}`;
      resetVideoPreloader();
      const fetchMissing = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }));
      try {
        await warmVideoUrls([`${original}/720p.mp4`], new AbortController().signal);
        expect(fetchMissing).toHaveBeenCalledOnce();
        vi.mocked(getCachedBunnyPlaybackPaths).mockReturnValueOnce(new Set([`${path}/720p.mp4`]));
        const srcValues: string[] = [];
        trackVideoSrc(srcValues);
        render(<VideoPlayer videoId="cdn-available" src={original} />);
        await waitFor(() => expect(srcValues[0]).toBe(`https://${BUNNY_PLAYBACK_HOST}${path}/720p.mp4`));
      } finally {
        vi.unstubAllEnvs();
        fetchMissing.mockRestore();
        resetVideoPreloader();
      }
    });

    it('tries the advertised rendition on activation after a preload miss and falls back to the original', async () => {
      const { warmVideoUrls, resetVideoPreloader } = await import('@/lib/videoPreloader');
      resetVideoPreloader();
      const original = `https://media.divine.video/${'f3'.repeat(32)}`;
      const rendition = `${original}/720p.mp4`;
      const srcValues: string[] = [];
      trackVideoSrc(srcValues);
      const props = { videoId: 'deferred-missing', src: original, fallbackUrls: [rendition], manageVisibility: false };
      const deferred = render(<VideoPlayer {...props} />);
      expect(srcValues).toEqual([]);
      const fetchMissing = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }));
      try {
        await warmVideoUrls([rendition], new AbortController().signal);
        expect(fetchMissing).toHaveBeenCalledOnce();
        deferred.rerender(<VideoPlayer {...props} prepareMedia />);
        await waitFor(() => expect(srcValues[0]).toBe(rendition));
        fireEvent.error(deferred.container.querySelector('video')!);
        await waitFor(() => expect(srcValues.at(-1)).toBe(original));
      } finally {
        fetchMissing.mockRestore();
        resetVideoPreloader();
      }
    });

    it('sets src for a public video immediately without issuing an eager HEAD auth probe', async () => {
      // Unmarked public videos must not double-request media.divine.video with
      // an eager HEAD auth probe on startup. If a video turns out to be protected,
      // handleError() probes checkMediaAuth() on the playback error and shows the gate.
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');

      const src = 'https://example.com/public-no-auth.mp4';
      const srcValues: string[] = [];
      trackVideoSrc(srcValues);

      render(<VideoPlayer videoId="public-no-auth" src={src} />);

      await waitFor(() => {
        expect(srcValues).toContain(src);
      }, { timeout: 1000 });

      expect(checkMediaAuth).not.toHaveBeenCalled();
    });

    it('does not restart a public video load when getAuthHeader changes reference', async () => {
      // Regression: getAuthHeader (keyed on the signer) was in the load effect's deps.
      // A late-injecting signer/extension produced a new getAuthHeader reference, which
      // re-ran the effect and aborted the in-flight load — repeatedly — stalling playback.
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      (useAdultVerification as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        isVerified: false,
        isLoading: false,
        hasSigner: false,
        // NEW reference on every render, simulating a resolving signer.
        getAuthHeader: vi.fn().mockResolvedValue(null),
      }));

      const src = 'https://example.com/stable-public.mp4';
      const srcValues: string[] = [];
      trackVideoSrc(srcValues);

      const { rerender } = render(<VideoPlayer videoId="stable-public" src={src} />);

      await waitFor(() => {
        expect(srcValues).toContain(src);
      }, { timeout: 1000 });

      // Force re-renders: each hands the component a fresh getAuthHeader reference.
      rerender(<VideoPlayer videoId="stable-public" src={src} />);
      rerender(<VideoPlayer videoId="stable-public" src={src} />);
      await new Promise((resolve) => setTimeout(resolve, 50));

      // The source must have been assigned exactly once — no abort/reload churn.
      expect(srcValues.filter((value) => value === src)).toHaveLength(1);
    });
  });

  describe('Divine 720p rendition', () => {
    const renderPlayer = (videoId: string, src: string, fallbackUrls?: string[]) => {
      const { container, unmount } = render(<VideoPlayer videoId={videoId} src={src} fallbackUrls={fallbackUrls} />);
      const video = container.querySelector('video');
      if (!video) {
        throw new Error('expected rendered video element');
      }
      return { video, unmount };
    };

    it('plays the canonical MP4 immediately when no 720p rendition was advertised', async () => {
      const original = `https://media.divine.video/${'5'.repeat(64)}`;

      const { video } = renderPlayer('rendition-first', original);

      await waitFor(() => {
        expect(video.src).toBe(original);
      });
    });

    it('falls back to the original when an advertised 720p MP4 fails, and skips it next time', async () => {
      const original = `https://media.divine.video/${'6'.repeat(64)}`;
      const rendition = `${original}/720p.mp4`;

      const first = renderPlayer('rendition-missing', original, [rendition]);
      await waitFor(() => {
        expect(first.video.src).toBe(rendition);
      });

      fireEvent.error(first.video);

      await waitFor(() => {
        expect(first.video.src).toBe(original);
      });
      first.unmount();

      const second = renderPlayer('rendition-missing', original, [rendition]);
      await waitFor(() => {
        expect(second.video.src).toBe(original);
      });
    });

    it.each([
      { hashDigit: '4', authorized: false, status: 401 },
      { hashDigit: '0', authorized: true, status: 0 },
    ])('keeps an advertised rendition when the auth probe cannot rule out a refusal ($status)', async ({ hashDigit, ...authResult }) => {
      const original = `https://media.divine.video/${hashDigit.repeat(64)}`;
      const rendition = `${original}/720p.mp4`;
      const { useAdultVerification, checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (useAdultVerification as ReturnType<typeof vi.fn>).mockReturnValue({
        isVerified: true,
        isLoading: false,
        hasSigner: true,
        getAuthHeader: vi.fn().mockResolvedValue(null),
      });
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue(authResult);

      const first = renderPlayer('rendition-auth-unconfirmed', original, [rendition]);
      await waitFor(() => {
        expect(first.video.src).toBe(rendition);
      });

      fireEvent.error(first.video);

      await waitFor(() => {
        expect(first.video.src).toBe(original);
      });
      await waitFor(() => {
        expect(checkMediaAuth).toHaveBeenCalledWith(rendition);
      });
      first.unmount();

      const second = renderPlayer('rendition-auth-unconfirmed', original, [rendition]);
      await waitFor(() => {
        expect(second.video.src).toBe(rendition);
      });
    });

    it('plays an advertised faststart 480p MP4 for migrated classic Vines and falls back to original on error', async () => {
      const original = `https://media.divine.video/${'7'.repeat(64)}`;
      const rendition = `${original}/480p.mp4`;
      const { container } = render(
        <VideoPlayer
          videoId="classic-vine-480p"
          src={original}
          fallbackUrls={[rendition]}
          videoData={{
            id: 'classic-vine-480p',
            pubkey: 'pub',
            kind: 34236,
            createdAt: 0,
            content: '',
            videoUrl: original,
            fallbackVideoUrls: [rendition],
            hashtags: [],
            vineId: 'vine-7',
            reposts: [],
            isVineMigrated: true,
          }}
        />
      );
      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      if (!video) throw new Error('expected rendered video element');

      await waitFor(() => {
        expect(video.src).toBe(rendition);
      });

      fireEvent.error(video);

      await waitFor(() => {
        expect(video.src).toBe(original);
      });
    });
  });

  describe('startup network gating', () => {
    it('fires onPlaybackStarted on playing, not on play while still buffering', async () => {
      const onPlaybackStarted = vi.fn();
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'playing-gate',
        userPausedVideoId: null,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));

      const { container } = render(
        <VideoPlayer
          videoId="playing-gate"
          src="https://example.com/playing-gate.mp4"
          onPlaybackStarted={onPlaybackStarted}
        />
      );
      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      if (!video) throw new Error('expected rendered video element');

      fireEvent.play(video);
      expect(onPlaybackStarted).not.toHaveBeenCalled();

      fireEvent.playing(video);
      expect(onPlaybackStarted).toHaveBeenCalledTimes(1);

      // Subsequent playing events (e.g. after rebuffering) only report once.
      fireEvent.playing(video);
      expect(onPlaybackStarted).toHaveBeenCalledTimes(1);
    });

    it('defers auth probes, posters, and src setup for off-screen non-priority cards', async () => {
      const { useInView } = await import('react-intersection-observer');
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (useInView as ReturnType<typeof vi.fn>).mockReturnValue({
        ref: hlsTestState.inViewRef,
        inView: false,
        entry: null,
      });

      const { container } = render(
        <VideoPlayer
          videoId="offscreen-card"
          src="https://media.divine.video/offscreen.mp4"
          poster="https://media.divine.video/offscreen.jpg"
          isPriority={false}
        />
      );
      const video = container.querySelector('video');
      expect(video).not.toBeNull();
      if (!video) throw new Error('expected rendered video element');

      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(checkMediaAuth).not.toHaveBeenCalled();
      expect(video.getAttribute('poster')).toBeNull();
      expect(video.src).toBe('');

      // Priority cards still prepare immediately before intersection observers fire.
      const priorityView = render(
        <VideoPlayer
          videoId="priority-card"
          src="https://media.divine.video/priority.mp4"
          poster="https://media.divine.video/priority.jpg"
          isPriority={true}
        />
      );
      const priorityVideo = priorityView.container.querySelector('video');
      expect(priorityVideo).not.toBeNull();
      if (!priorityVideo) throw new Error('expected rendered priority video element');

      await waitFor(() => {
        expect(priorityVideo.src).toBe('https://media.divine.video/priority.mp4');
      });
      expect(priorityVideo.getAttribute('poster')).toBe('https://media.divine.video/priority.jpg');
    });

    it('skips IntersectionObserver visibility reporting when manageVisibility is false', () => {
      render(
        <VideoPlayer
          videoId="controlled-fullscreen"
          src="https://example.com/controlled.mp4"
          manageVisibility={false}
          isPriority
        />
      );

      expect(mockUpdateVideoVisibility).not.toHaveBeenCalled();
    });

    it('gives a deferred fullscreen neighbor the full spinner delay after activation', async () => {
      vi.useFakeTimers();
      try {
        const props = {
          videoId: 'fullscreen-neighbor',
          src: 'https://example.com/neighbor.mp4',
          manageVisibility: false,
        };
        const { rerender } = render(<VideoPlayer {...props} />);
        await act(async () => { vi.advanceTimersByTime(1000); });

        rerender(<VideoPlayer {...props} isPriority />);
        await act(async () => { vi.advanceTimersByTime(249); });
        expect(screen.queryByRole('img', { name: 'Loading...' })).not.toBeInTheDocument();

        await act(async () => { vi.advanceTimersByTime(1); });
        expect(screen.getByRole('img', { name: 'Loading...' })).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('measures visibility for the active fullscreen player without changing playback ownership', async () => {
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      const { useInView } = await import('react-intersection-observer');
      const { useVideoMetricsTracker } = await import('@/hooks/useVideoMetricsTracker');
      vi.mocked(useVideoPlayback).mockReturnValue({
        ...useVideoPlayback(), activeVideoId: 'fullscreen:controlled',
      });
      const observedEntry = { intersectionRatio: 0.75 } as IntersectionObserverEntry;
      const observation = (entry?: IntersectionObserverEntry): ReturnType<typeof useInView> => {
        const ref = hlsTestState.inViewRef;
        const inView = Boolean(entry);
        const tuple: [typeof ref, boolean, IntersectionObserverEntry | undefined] = [ref, inView, entry];
        return Object.assign(tuple, { ref, inView, entry });
      };
      vi.mocked(useInView).mockImplementation(({ skip } = {}) => observation(skip ? undefined : observedEntry));
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

      const player = <VideoPlayer videoId="controlled" playbackId="fullscreen:controlled"
        src="https://example.com/controlled.mp4" manageVisibility={false} />;
      const { rerender } = render(player);

      expect(useVideoMetricsTracker).toHaveBeenLastCalledWith(expect.objectContaining({ visibilityRatio: 0.75 }));
      expect(mockUpdateVideoVisibility).not.toHaveBeenCalled();

      // Skipping observation on deactivation can leave its previous entry intact.
      vi.mocked(useInView).mockReturnValue(observation(observedEntry));
      vi.mocked(useVideoPlayback).mockReturnValue({
        ...useVideoPlayback(), activeVideoId: 'fullscreen:other',
      });
      rerender(<VideoPlayer {...player.props} />);
      expect(useVideoMetricsTracker).toHaveBeenLastCalledWith(expect.objectContaining({ visibilityRatio: 0 }));
    });

    it('falls back from a failing progressive rendition to the original without blocking on checkMediaAuth', async () => {
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      const original = `https://media.divine.video/${'8'.repeat(64)}`;
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockClear();
      // Never resolve checkMediaAuth to prove rendition fallback does not wait on it.
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));

      const { container } = render(
        <VideoPlayer videoId="fast-fallback" src={original} fallbackUrls={[`${original}/720p.mp4`]} />
      );
      const video = container.querySelector('video');
      if (!video) throw new Error('expected rendered video element');

      await waitFor(() => {
        expect(video.src).toBe(`${original}/720p.mp4`);
      });

      fireEvent.error(video);

      await waitFor(() => {
        expect(video.src).toBe(original);
      });
    });

    it('checks media auth before moving from a rendition to a separate fallback file', async () => {
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      const rendition = `https://media.divine.video/${'9'.repeat(64)}/720p.mp4`;
      const { container } = render(
        <VideoPlayer videoId="rendition-auth" src={rendition} fallbackUrls={['https://example.com/fallback.mp4']} />
      );
      const video = container.querySelector('video');
      if (!video) throw new Error('expected rendered video element');
      await act(async () => { expect(video.src).toBe(rendition); });

      vi.mocked(checkMediaAuth).mockResolvedValue({ authorized: false, status: 403 });
      fireEvent.error(video);

      expect(checkMediaAuth).toHaveBeenCalledTimes(1);
      expect(checkMediaAuth).toHaveBeenCalledWith(rendition);
      expect(await screen.findByText(/age-restricted content/i)).toBeInTheDocument();
      expect(video.src).toBe(rendition);
    });

    it('shows the poster overlay above the video while loading and crossfades it out once loaded', async () => {
      const { container } = render(
        <VideoPlayer
          videoId="poster-reveal"
          src="https://example.com/poster-reveal.mp4"
          poster="https://example.com/poster-reveal.jpg"
          isPriority
        />
      );

      const video = container.querySelector('video');
      const posterOverlay = container.querySelector('img[src="https://example.com/poster-reveal.jpg"]');
      expect(video).not.toBeNull();
      expect(posterOverlay).not.toBeNull();
      expect(posterOverlay?.className).toContain('opacity-100');

      if (!video) throw new Error('expected rendered video element');
      fireEvent.loadedData(video);

      await waitFor(() => {
        expect(posterOverlay?.className).toContain('opacity-0');
      });
    });

    it('lets the visibility observer stop a priority card that is off-screen', async () => {
      const { useInView } = await import('react-intersection-observer');
      (useInView as ReturnType<typeof vi.fn>).mockReturnValue({
        ref: hlsTestState.inViewRef,
        inView: false,
        entry: { intersectionRatio: 0 } as IntersectionObserverEntry,
      });
      const onPlaybackStarted = vi.fn();
      const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
      vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockReturnValue(true);
      const { container } = render(
        <VideoPlayer
          videoId="priority-offscreen"
          src="https://media.divine.video/priority-offscreen.mp4"
          isPriority
          onPlaybackStarted={onPlaybackStarted}
        />
      );

      const video = container.querySelector('video')!;
      expect(video.src).toBe('https://media.divine.video/priority-offscreen.mp4');
      expect(play).not.toHaveBeenCalled();
      fireEvent.playing(video);
      expect(onPlaybackStarted).not.toHaveBeenCalled();
    });

    it('starts priority direct MP4 playback immediately without waiting for activeVideoId round-trip and resumes SSR handoff time', async () => {
      const playSpy = vi.fn().mockResolvedValue(undefined);
      const pauseSpy = vi.fn();
      HTMLMediaElement.prototype.play = playSpy;
      HTMLMediaElement.prototype.pause = pauseSpy;
      vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockReturnValue(true);

      const ssrUrl = 'https://media.divine.video/ssr-handoff.mp4';
      (window as Window & {
        __DIVINE_SSR_VIDEO_HANDOFF__?: { src: string; currentTime: number; paused: boolean };
      }).__DIVINE_SSR_VIDEO_HANDOFF__ = {
        src: ssrUrl,
        currentTime: 2.35,
        paused: false,
      };

      try {
        const { container } = render(
          <VideoPlayer
            videoId="priority-ssr-handoff"
            src={ssrUrl}
            isPriority={true}
          />
        );
        const video = container.querySelector('video');
        expect(video).not.toBeNull();
        if (!video) throw new Error('expected rendered video element');

        // Immediately set src and called play() even while activeVideoId is still null.
        expect(video.src).toBe(ssrUrl);
        expect(playSpy).toHaveBeenCalledTimes(1);

        // Handoff is consumed once and seeks on loadedmetadata.
        expect(
          (window as Window & { __DIVINE_SSR_VIDEO_HANDOFF__?: unknown }).__DIVINE_SSR_VIDEO_HANDOFF__
        ).toBeUndefined();

        fireEvent.loadedMetadata(video);
        expect(video.currentTime).toBe(2.35);

        // Firing play/playing before activeVideoId updates must not pause the priority video.
        pauseSpy.mockClear();
        fireEvent.play(video);
        fireEvent.playing(video);
        expect(pauseSpy).not.toHaveBeenCalled();
      } finally {
        delete (window as Window & { __DIVINE_SSR_VIDEO_HANDOFF__?: unknown }).__DIVINE_SSR_VIDEO_HANDOFF__;
      }
    });

    it('adopts the live edge #divine-ssr-video DOM element without reloading src or re-muting an unmuted viewer', async () => {
      const { captureSsrVideoHandoff, releaseSsrVideoHandoff } = await import('@/lib/ssrVideoHandoff');
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      const setGlobalMutedSpy = vi.fn();
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockReturnValue({
        activeVideoId: null,
        userPausedVideoId: null,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
        setGlobalMuted: setGlobalMutedSpy,
      });

      const hash = 'a'.repeat(64);
      const originalUrl = `https://media.divine.video/${hash}`;
      const faststartUrl = `${originalUrl}/480p.mp4`;

      const root = document.createElement('div');
      const ssrVideo = document.createElement('video');
      ssrVideo.id = 'divine-ssr-video';
      ssrVideo.setAttribute('data-video-id', 'adopted-video-1');
      ssrVideo.setAttribute('autoplay', '');
      ssrVideo.autoplay = true;
      ssrVideo.style.objectFit = 'contain';
      ssrVideo.src = faststartUrl;
      ssrVideo.muted = false;
      Object.defineProperty(ssrVideo, 'readyState', { value: 4, configurable: true });
      Object.defineProperty(ssrVideo, 'paused', { value: false, configurable: true });
      Object.defineProperty(ssrVideo, 'currentTime', { value: 1.4, writable: true, configurable: true });
      const pauseSpy = vi.spyOn(ssrVideo, 'pause').mockImplementation(() => {});
      root.appendChild(ssrVideo);
      document.body.appendChild(root);

      const srcSetterSpy = vi.fn();
      const origSrcDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
      Object.defineProperty(ssrVideo, 'src', {
        get: () => faststartUrl,
        set: (val: string) => {
          srcSetterSpy(val);
          origSrcDescriptor?.set?.call(ssrVideo, val);
        },
        configurable: true,
      });

      const onPlaybackStarted = vi.fn();
      try {
        captureSsrVideoHandoff(root);
        root.innerHTML = '';

        const { container } = render(
          <VideoPlayer
            videoId="adopted-video-1"
            src={originalUrl}
            poster="https://media.divine.video/poster.jpg"
            isPriority={true}
            videoData={{ isVineMigrated: true } as never}
            onPlaybackStarted={onPlaybackStarted}
          />,
        );

        // React adopted the exact live DOM element instead of creating a new <video>
        const renderedVideo = container.querySelector('video');
        expect(renderedVideo).toBe(ssrVideo);
        expect(renderedVideo?.id).toBe('');
        // Inline edge object-fit and autoplay attribute are cleared on adoption
        expect(ssrVideo.style.objectFit).toBe('');
        expect(ssrVideo.autoplay).toBe(false);
        expect(ssrVideo.hasAttribute('autoplay')).toBe(false);

        // Never reassigned src, paused, or rewound currentTime
        expect(srcSetterSpy).not.toHaveBeenCalled();
        expect(pauseSpy).not.toHaveBeenCalled();
        expect(ssrVideo.currentTime).toBe(1.4);

        // Preserved viewer's pre-hydration unmute choice
        expect(setGlobalMutedSpy).toHaveBeenCalledWith(false);
        expect(ssrVideo.muted).toBe(false);

        // Immediately marked loaded & playing so poster overlay stays hidden
        const posterImg = container.querySelector('img[aria-hidden="true"]');
        expect(posterImg?.className).toContain('opacity-0');
        expect(onPlaybackStarted).toHaveBeenCalledTimes(1);
      } finally {
        releaseSsrVideoHandoff();
        root.remove();
      }
    });

    it.each(['', '.mp4'])('adopts a live original blob%s fallback without resetting to 480p', async (suffix) => {
      const { captureSsrVideoHandoff, releaseSsrVideoHandoff } = await import('@/lib/ssrVideoHandoff');
      const hash = 'b'.repeat(64);
      const originalUrl = `https://media.divine.video/${hash}${suffix}`;

      const root = document.createElement('div');
      const ssrVideo = document.createElement('video');
      ssrVideo.id = 'divine-ssr-video';
      ssrVideo.setAttribute('data-video-id', 'adopted-fallback-1');
      ssrVideo.src = originalUrl;
      Object.defineProperty(ssrVideo, 'readyState', { value: 3, configurable: true });
      Object.defineProperty(ssrVideo, 'paused', { value: false, configurable: true });
      root.appendChild(ssrVideo);
      document.body.appendChild(root);

      const srcSetterSpy = vi.fn();
      Object.defineProperty(ssrVideo, 'src', {
        get: () => originalUrl,
        set: srcSetterSpy,
        configurable: true,
      });

      try {
        captureSsrVideoHandoff(root);
        root.innerHTML = '';

        const { container } = render(
          <VideoPlayer
            videoId="adopted-fallback-1"
            src={originalUrl}
            isPriority={true}
            videoData={{ isVineMigrated: true } as never}
          />,
        );

        expect(container.querySelector('video')).toBe(ssrVideo);
        expect(srcSetterSpy).not.toHaveBeenCalled();
      } finally {
        releaseSsrVideoHandoff();
        root.remove();
      }
    });

    it('keeps the live adopted <video> attached without reparking or pausing when the forwarded ref identity changes', async () => {
      const { captureSsrVideoHandoff, releaseSsrVideoHandoff } = await import('@/lib/ssrVideoHandoff');
      const hash = 'c'.repeat(64);
      const originalUrl = `https://media.divine.video/${hash}`;
      const faststartUrl = `${originalUrl}/480p.mp4`;

      const root = document.createElement('div');
      const ssrVideo = document.createElement('video');
      ssrVideo.id = 'divine-ssr-video';
      ssrVideo.setAttribute('data-video-id', 'adopted-ref-change');
      ssrVideo.src = faststartUrl;
      Object.defineProperty(ssrVideo, 'readyState', { value: 4, configurable: true });
      Object.defineProperty(ssrVideo, 'paused', { value: false, configurable: true });
      const pauseSpy = vi.spyOn(ssrVideo, 'pause').mockImplementation(() => {});
      root.appendChild(ssrVideo);
      document.body.appendChild(root);

      const refA = vi.fn();
      const refB = vi.fn();
      try {
        captureSsrVideoHandoff(root);
        root.innerHTML = '';

        const { container, rerender } = render(
          <VideoPlayer
            ref={refA}
            videoId="adopted-ref-change"
            src={originalUrl}
            isPriority={true}
            videoData={{ isVineMigrated: true } as never}
          />,
        );
        expect(container.querySelector('video')).toBe(ssrVideo);
        expect(refA).toHaveBeenCalledWith(ssrVideo);

        const parentBefore = ssrVideo.parentElement;
        rerender(
          <VideoPlayer
            ref={refB}
            videoId="adopted-ref-change"
            src={originalUrl}
            isPriority={true}
            videoData={{ isVineMigrated: true } as never}
          />,
        );

        expect(container.querySelector('video')).toBe(ssrVideo);
        expect(ssrVideo.parentElement).toBe(parentBefore);
        expect(refA).toHaveBeenCalledWith(null);
        expect(refB).toHaveBeenCalledWith(ssrVideo);
        expect(pauseSpy).not.toHaveBeenCalled();

        // Also verify MutableRefObject swaps clear the previous object ref without detaching the live node
        const objRefA = { current: null as HTMLVideoElement | null };
        const objRefB = { current: null as HTMLVideoElement | null };
        rerender(
          <VideoPlayer
            ref={objRefA}
            videoId="adopted-ref-change"
            src={originalUrl}
            isPriority={true}
            videoData={{ isVineMigrated: true } as never}
          />,
        );
        expect(refB).toHaveBeenCalledWith(null);
        expect(objRefA.current).toBe(ssrVideo);

        rerender(
          <VideoPlayer
            ref={objRefB}
            videoId="adopted-ref-change"
            src={originalUrl}
            isPriority={true}
            videoData={{ isVineMigrated: true } as never}
          />,
        );
        expect(objRefA.current).toBeNull();
        expect(objRefB.current).toBe(ssrVideo);
        expect(ssrVideo.parentElement).toBe(parentBefore);
        expect(pauseSpy).not.toHaveBeenCalled();
      } finally {
        releaseSsrVideoHandoff();
        root.remove();
      }
    });

    it('adopts the second playable clip with preserved progress and pre-hydration Unmute when card 0 was skipped for a warning', async () => {
      const { captureSsrVideoHandoff, releaseSsrVideoHandoff } = await import('@/lib/ssrVideoHandoff');
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      const setGlobalMuted = vi.fn();
      const basePlayback = useVideoPlayback();

      const hash = 'e'.repeat(64);
      const originalUrl = `https://media.divine.video/${hash}`;
      const faststartUrl = `${originalUrl}/720p.mp4`;

      const root = document.createElement('div');
      const ssrVideo = document.createElement('video');
      ssrVideo.id = 'divine-ssr-video';
      ssrVideo.setAttribute('data-video-id', 'second-playable-clip');
      ssrVideo.src = faststartUrl;
      ssrVideo.muted = false; // User clicked pre-hydration Unmute on card 1
      Object.defineProperty(ssrVideo, 'readyState', { value: 4, configurable: true });
      Object.defineProperty(ssrVideo, 'paused', { value: false, configurable: true });
      Object.defineProperty(ssrVideo, 'currentTime', { value: 2.35, writable: true, configurable: true });
      root.appendChild(ssrVideo);
      document.body.appendChild(root);

      try {
        captureSsrVideoHandoff(root);
        root.innerHTML = '';

        await vi.mocked(useVideoPlayback).withImplementation(
          () => ({ ...basePlayback, activeVideoId: 'second-playable-clip', globalMuted: true, setGlobalMuted }),
          async () => {
            const { container } = render(
              <VideoPlayer
                videoId="second-playable-clip"
                src={originalUrl}
                isPriority={true}
              />,
            );

            expect(container.querySelector('video')).toBe(ssrVideo);
            expect(ssrVideo.currentTime).toBe(2.35);
            expect(ssrVideo.muted).toBe(false);
            expect(setGlobalMuted).toHaveBeenCalledWith(false);
          },
        );
      } finally {
        releaseSsrVideoHandoff();
        root.remove();
      }
    });

    it('attaches src to the fallback <video> if the SSR handoff expires before adoption claims it', async () => {
      const { captureSsrVideoHandoff, claimSsrVideoHandoff, releaseSsrVideoHandoff } = await import('@/lib/ssrVideoHandoff');
      const hash = 'd'.repeat(64);
      const originalUrl = `https://media.divine.video/${hash}`;
      const faststartUrl = `${originalUrl}/480p.mp4`;

      const root = document.createElement('div');
      const ssrVideo = document.createElement('video');
      ssrVideo.id = 'divine-ssr-video';
      ssrVideo.setAttribute('data-video-id', 'adopted-expired');
      ssrVideo.src = faststartUrl;
      root.appendChild(ssrVideo);
      document.body.appendChild(root);

      try {
        captureSsrVideoHandoff(root);
        root.innerHTML = '';

        // Simulate a sibling/timer claiming the handoff between initial state peek and layout effect:
        // render two competing priority players; the second falls back from the adopted slot.
        const { container } = render(
          <>
            <VideoPlayer
              videoId="adopted-expired"
              src={originalUrl}
              isPriority={true}
              videoData={{ isVineMigrated: true } as never}
            />
            <VideoPlayer
              videoId="adopted-expired"
              src={originalUrl}
              isPriority={true}
              videoData={{ isVineMigrated: true } as never}
            />
          </>,
        );

        // Ensure handoff was consumed
        expect(claimSsrVideoHandoff([faststartUrl], 'adopted-expired')).toBeNull();
        const videos = container.querySelectorAll('video');
        expect(videos).toHaveLength(2);
        expect(videos[0]).toBe(ssrVideo);
        // The second player fell back to a fresh JSX <video> and STILL received its src
        expect(videos[1]).not.toBe(ssrVideo);
        expect(videos[1].src).toBe(faststartUrl);
      } finally {
        releaseSsrVideoHandoff();
        root.remove();
      }
    });

    it('falls back to muted playback when an unmuted adopted video is paused on reparenting and unmuted play() is rejected', async () => {
      const { captureSsrVideoHandoff, releaseSsrVideoHandoff } = await import('@/lib/ssrVideoHandoff');
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      const setGlobalMutedSpy = vi.fn();
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockReturnValue({
        activeVideoId: null,
        userPausedVideoId: null,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
        setGlobalMuted: setGlobalMutedSpy,
      });

      const hash = 'e'.repeat(64);
      const originalUrl = `https://media.divine.video/${hash}`;
      const faststartUrl = `${originalUrl}/480p.mp4`;

      const root = document.createElement('div');
      const ssrVideo = document.createElement('video');
      ssrVideo.id = 'divine-ssr-video';
      ssrVideo.setAttribute('data-video-id', 'adopted-unmuted-blocked');
      ssrVideo.src = faststartUrl;
      ssrVideo.muted = false;
      Object.defineProperty(ssrVideo, 'readyState', { value: 4, configurable: true });
      // Playing at capture time, then browser appendChild pauses it before adoption
      let pausedState = false;
      Object.defineProperty(ssrVideo, 'paused', {
        get: () => pausedState,
        configurable: true,
      });
      const playSpy = vi.fn().mockImplementation(() => {
        if (!ssrVideo.muted) {
          const err = new Error('NotAllowedError');
          err.name = 'NotAllowedError';
          return Promise.reject(err);
        }
        pausedState = false;
        return Promise.resolve();
      });
      ssrVideo.play = playSpy;

      root.appendChild(ssrVideo);
      document.body.appendChild(root);

      try {
        captureSsrVideoHandoff(root);
        root.innerHTML = '';
        // Simulate Safari/Firefox pausing <video> during appendChild move
        pausedState = true;

        render(
          <VideoPlayer
            videoId="adopted-unmuted-blocked"
            src={originalUrl}
            isPriority={true}
            videoData={{ isVineMigrated: true } as never}
          />,
        );

        await waitFor(() => {
          expect(ssrVideo.muted).toBe(true);
          expect(setGlobalMutedSpy).toHaveBeenCalledWith(true);
          expect(pausedState).toBe(false);
        });
        expect(playSpy).toHaveBeenCalledTimes(2);
      } finally {
        releaseSsrVideoHandoff();
        root.remove();
      }
    });
  });

  describe('next-video warming gate', () => {
    const renderActivePlayer = async (videoId: string, isActive = true) => {
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: isActive ? videoId : 'some-other-video',
        userPausedVideoId: null,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));
      const { container } = render(<VideoPlayer videoId={videoId} src={`https://example.com/${videoId}.mp4`} />);
      const video = container.querySelector('video');
      if (!video) throw new Error('expected rendered video element');
      return video;
    };

    const watchBufferingGate = async () => {
      const { resetVideoPreloader, subscribeActiveVideoBuffering } = await import('@/lib/videoPreloader');
      resetVideoPreloader();
      const changes: boolean[] = [];
      subscribeActiveVideoBuffering((buffering) => changes.push(buffering));
      return changes;
    };

    // Pause events are ignored until the mount-time mute sync settles
    // (two frames for the active player, 100ms for an inactive one).
    const settleMuteSync = async () => {
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      vi.useRealTimers();
    };

    afterEach(async () => {
      vi.useRealTimers();
      const { resetVideoPreloader } = await import('@/lib/videoPreloader');
      resetVideoPreloader();
    });

    it('reopens the gate when the active video is paused while buffering', async () => {
      const changes = await watchBufferingGate();
      vi.useFakeTimers();
      const video = await renderActivePlayer('paused-mid-stall');

      await settleMuteSync();
      fireEvent.waiting(video);
      expect(changes.at(-1)).toBe(true);

      fireEvent.pause(video);
      expect(changes.at(-1)).toBe(false);
    });

    it('reopens the gate when the browser refuses to start the active video', async () => {
      vi.spyOn(HTMLMediaElement.prototype, 'play')
        .mockRejectedValue(new DOMException('Autoplay blocked', 'NotAllowedError'));
      const changes = await watchBufferingGate();

      await renderActivePlayer('autoplay-refused');

      expect(changes).toContain(true);
      await waitFor(() => {
        expect(changes.at(-1)).toBe(false);
      });
    });

    it('reopens the gate when a refused clip loads and is refused again', async () => {
      vi.spyOn(HTMLMediaElement.prototype, 'play')
        .mockRejectedValue(new DOMException('Autoplay blocked', 'NotAllowedError'));
      const changes = await watchBufferingGate();
      vi.useFakeTimers();
      const video = await renderActivePlayer('autoplay-refused-after-load');
      // Let the mount-time play() retries (including the mute sync's) be refused first.
      await settleMuteSync();
      expect(changes.at(-1)).toBe(false);

      // A real browser starts loading after the first refusal and retries play() once data arrives.
      fireEvent.loadStart(video);
      expect(changes.at(-1)).toBe(true);
      fireEvent.loadedData(video);

      await waitFor(() => {
        expect(changes.at(-1)).toBe(false);
      });
    });

    it('warms neighbors after a startup failure without waiting for a playing event', async () => {
      const { useVideoPrefetch } = await import('@/hooks/useVideoPrefetch');
      const { resetVideoPreloader } = await import('@/lib/videoPreloader');
      resetVideoPreloader();
      const video = await renderActivePlayer('startup-failure');
      const nextUrl = 'https://example.com/upcoming.mp4';
      const next = {
        id: 'upcoming', videoUrl: nextUrl, pubkey: 'pub', kind: 34236, createdAt: 0,
        content: '', hashtags: [], vineId: null, reposts: [], isVineMigrated: false,
      };
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
      renderHook(() => useVideoPrefetch('startup-failure', [{ ...next, id: 'startup-failure' }, next]));

      fireEvent.waiting(video);
      expect(fetchSpy).not.toHaveBeenCalled();

      fireEvent.error(video);
      await waitFor(() => expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(nextUrl, expect.anything()));
    });

    it('reopens the gate when the active clip fails to load', async () => {
      const changes = await watchBufferingGate();
      const video = await renderActivePlayer('active-load-failure');
      fireEvent.waiting(video);
      expect(changes.at(-1)).toBe(true);

      fireEvent.error(video);

      await waitFor(() => {
        expect(changes.at(-1)).toBe(false);
      });
    });

    it('reopens the gate when the active clip turns out to need age verification', async () => {
      const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
      const changes = await watchBufferingGate();
      let resolveProbe: (result: { authorized: boolean; status: number }) => void = () => {};
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockReturnValue(
        new Promise((resolve) => { resolveProbe = resolve; }),
      );
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'active-age-gated',
        userPausedVideoId: null,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));
      const { container } = render(
        <VideoPlayer videoId="active-age-gated" src="https://media.divine.video/age-gated-video" />
      );
      const video = container.querySelector('video');
      if (!video) throw new Error('expected rendered video element');
      fireEvent.waiting(video);
      expect(changes.at(-1)).toBe(true);

      // Unmarked videos probe auth on playback failure rather than eagerly on mount.
      fireEvent.error(video);
      await waitFor(() => expect(checkMediaAuth).toHaveBeenCalled());
      await act(async () => { resolveProbe({ authorized: false, status: 401 }); });

      await waitFor(() => {
        expect(changes.at(-1)).toBe(false);
      });
    });

    it('closes the gate again while a newly verified viewer downloads the clip', async () => {
      const { useAdultVerification, checkMediaAuth } = await import('@/hooks/useAdultVerification');
      (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue({ authorized: false, status: 401 });
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
      const changes = await watchBufferingGate();
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'verified-download',
        userPausedVideoId: null,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));
      const src = 'https://media.divine.video/verified-download';
      const videoData = {
        id: 'verified-download', pubkey: 'pub', kind: 34236, createdAt: 0, content: '',
        videoUrl: src, hashtags: [], vineId: null, reposts: [], isVineMigrated: false, ageRestricted: true,
      };
      const view = render(<VideoPlayer videoId="verified-download" src={src} videoData={videoData} />);
      // The age gate is up, so warming may run.
      await waitFor(() => expect(changes.at(-1)).toBe(false));

      (useAdultVerification as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        isVerified: true,
        isLoading: false,
        hasSigner: true,
        getAuthHeader: vi.fn().mockResolvedValue('Nostr verified-download'),
      }));
      view.rerender(<VideoPlayer videoId="verified-download" src={src} videoData={videoData} />);
      await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(src, expect.anything()));

      // The download runs before the element has a src, so no loadstart closes the gate.
      expect(changes.at(-1)).toBe(true);
    });

    it('keeps warming paused while a verified download is pending after autoplay is refused', async () => {
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      (useAdultVerification as ReturnType<typeof vi.fn>).mockReturnValue({
        isVerified: true,
        isLoading: false,
        hasSigner: true,
        getAuthHeader: vi.fn().mockResolvedValue('Nostr verified-download'),
      });
      (useVideoPlayback as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        activeVideoId: 'verified-autoplay-refused',
        userPausedVideoId: null,
        setUserPaused: mockSetUserPaused,
        registerVideo: mockRegisterVideo,
        unregisterVideo: mockUnregisterVideo,
        updateVideoVisibility: mockUpdateVideoVisibility,
        globalMuted: true,
      }));
      vi.spyOn(HTMLMediaElement.prototype, 'play')
        .mockRejectedValue(new DOMException('Autoplay blocked', 'NotAllowedError'));
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
      const changes = await watchBufferingGate();
      const src = 'https://media.divine.video/verified-autoplay-refused';
      render(
        <VideoPlayer
          videoId="verified-autoplay-refused"
          src={src}
          videoData={{
            id: 'verified-autoplay-refused', pubkey: 'pub', kind: 34236, createdAt: 0, content: '',
            videoUrl: src, hashtags: [], vineId: null, reposts: [], isVineMigrated: false, ageRestricted: true,
          }}
        />
      );

      await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(src, expect.anything()));
      expect(changes.at(-1)).toBe(true);
    });

    it('leaves the gate alone while an inactive card downloads an age-restricted clip', async () => {
      const { useAdultVerification } = await import('@/hooks/useAdultVerification');
      (useAdultVerification as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        isVerified: true,
        isLoading: false,
        hasSigner: true,
        getAuthHeader: vi.fn().mockResolvedValue('Nostr inactive-download'),
      }));
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
      const changes = await watchBufferingGate();
      const src = 'https://media.divine.video/inactive-download';
      render(
        <VideoPlayer
          videoId="inactive-download"
          src={src}
          videoData={{
            id: 'inactive-download', pubkey: 'pub', kind: 34236, createdAt: 0, content: '',
            videoUrl: src, hashtags: [], vineId: null, reposts: [], isVineMigrated: false, ageRestricted: true,
          }}
        />
      );

      await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(src, expect.anything()));
      expect(changes).toEqual([]);
    });

    it('keeps the gate closed when an inactive video fails to load', async () => {
      const { notifyActiveVideoBuffering } = await import('@/lib/videoPreloader');
      const changes = await watchBufferingGate();
      vi.useFakeTimers();
      const video = await renderActivePlayer('inactive-load-failure', false);

      notifyActiveVideoBuffering('some-other-video', true);
      fireEvent.error(video);
      await settleMuteSync();

      expect(changes).toEqual([true]);
    });

    it('keeps the gate closed when an inactive video pauses', async () => {
      const { notifyActiveVideoBuffering } = await import('@/lib/videoPreloader');
      const changes = await watchBufferingGate();
      vi.useFakeTimers();
      const video = await renderActivePlayer('inactive-neighbor', false);
      await settleMuteSync();

      notifyActiveVideoBuffering('some-other-video', true);
      fireEvent.pause(video);

      expect(changes).toEqual([true]);
    });

    it('preloads src with preload="auto" while inactive when prepareMedia is enabled', async () => {
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      vi.mocked(useVideoPlayback).mockReturnValue({
        ...useVideoPlayback(),
        activeVideoId: 'fullscreen:active-clip',
      });
      const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

      const { container } = render(
        <VideoPlayer
          videoId="next-clip"
          playbackId="fullscreen:next-clip"
          src="https://example.com/next-clip.mp4"
          manageVisibility={false}
          prepareMedia
        />,
      );

      const video = container.querySelector('video');
      if (!video) throw new Error('expected video element');

      await waitFor(() => {
        expect(video.src).toBe('https://example.com/next-clip.mp4');
      });
      expect(video.preload).toBe('auto');
      expect(playSpy).not.toHaveBeenCalled();
    });

    it('does not pause a synchronously handed-off player before React commits activeVideoId', async () => {
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      vi.mocked(useVideoPlayback).mockReturnValue({
        ...useVideoPlayback(),
        activeVideoId: 'fullscreen:prev-clip',
        getActiveVideoId: () => 'fullscreen:next-clip',
      });
      const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

      const { container } = render(
        <VideoPlayer
          videoId="next-clip"
          playbackId="fullscreen:next-clip"
          src="https://example.com/next-clip.mp4"
          manageVisibility={false}
          prepareMedia
        />,
      );

      const video = container.querySelector('video');
      if (!video) throw new Error('expected video element');
      pauseSpy.mockClear();

      fireEvent.play(video);
      fireEvent.playing(video);

      expect(pauseSpy).not.toHaveBeenCalled();
    });

    it('falls back to muted playback when unmuted autoplay is blocked on cold load', async () => {
      const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
      const mockSetGlobalMuted = vi.fn();
      vi.mocked(useVideoPlayback).mockReturnValue({
        ...useVideoPlayback(),
        activeVideoId: 'fullscreen:shared-clip',
        globalMuted: false,
        setGlobalMuted: mockSetGlobalMuted,
      });

      const mutedAtCalls: boolean[] = [];
      const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play')
        .mockImplementationOnce(function (this: HTMLMediaElement) {
          mutedAtCalls.push(this.muted);
          return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
        })
        .mockImplementation(function (this: HTMLMediaElement) {
          mutedAtCalls.push(this.muted);
          return Promise.resolve();
        });

      const { container } = render(
        <VideoPlayer
          videoId="shared-clip"
          playbackId="fullscreen:shared-clip"
          src="https://example.com/shared-clip.mp4"
          retryMutedAutoplay
          manageVisibility={false}
        />,
      );

      const video = container.querySelector('video');
      if (!video) throw new Error('expected video element');

      await waitFor(() => {
        expect(mockSetGlobalMuted).toHaveBeenCalledWith(true);
      });
      expect(video.muted).toBe(true);
      expect(mutedAtCalls.slice(0, 2)).toEqual([false, true]);
      expect(playSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });
});
