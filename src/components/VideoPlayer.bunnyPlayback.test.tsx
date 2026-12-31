// ABOUTME: Integration tests for VideoPlayer + media-bunny.divine.video playback selection
// ABOUTME: Verifies Bunny URL rewrite, automatic canonical fallback, HLS fallback, and age-restricted isolation

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { VideoPlayer } from './VideoPlayer';
import { resetBunnyPlaybackSelectionCache, selectBunnyPlaybackPaths } from '@/lib/bunnyPlayback';
import { useVideoPrefetch } from '@/hooks/useVideoPrefetch';
import { buildPlaybackUrls, markHlsUnavailable } from '@/lib/divineMediaUrls';
import { notifyActiveVideoBuffering, resetVideoPreloader } from '@/lib/videoPreloader';
import type { ParsedVideoData } from '@/types/video';

const hlsMockState = vi.hoisted(() => ({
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

vi.mock('react-intersection-observer', () => ({
  useInView: () => ({ ref: vi.fn(), inView: true, entry: undefined }),
}));

vi.mock('@/hooks/useVideoPlayback', () => ({
  useVideoPlayback: vi.fn(() => ({
    activeVideoId: null,
    userPausedVideoId: null,
    setUserPaused: vi.fn(),
    registerVideo: vi.fn(),
    unregisterVideo: vi.fn(),
    updateVideoVisibility: vi.fn(),
    globalMuted: true,
  })),
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}));

vi.mock('@/hooks/useAdultVerification', () => ({
  useAdultVerification: vi.fn(() => ({
    isVerified: false,
    isLoading: false,
    hasSigner: false,
    getAuthHeader: vi.fn().mockResolvedValue(null),
  })),
  checkMediaAuth: vi.fn().mockResolvedValue({ authorized: true, status: 200 }),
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

vi.mock('hls.js', () => {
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
    hlsMockState.instances.push(this);
  });

  Object.assign(HlsMock, {
    isSupported: hlsMockState.isSupported,
    Events: {
      MANIFEST_PARSED: 'hlsManifestParsed',
      ERROR: 'hlsError',
    },
  });

  return { default: HlsMock };
});

function selectionResponse(paths: string[], status = 200): Response {
  return new Response(
    JSON.stringify({
      version: 1,
      host: 'media-bunny.divine.video',
      paths,
    }),
    {
      status,
      headers: { 'content-type': 'application/json' },
    },
  );
}

describe('VideoPlayer Bunny playback integration', () => {
  beforeEach(async () => {
    vi.stubEnv('VITE_BUNNY_PLAYBACK_CANARY_ENABLED', 'true');
    resetBunnyPlaybackSelectionCache();
    resetVideoPreloader();
    hlsMockState.instances.length = 0;
    hlsMockState.isSupported.mockReturnValue(false);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
    vi.mocked(checkMediaAuth).mockReset().mockResolvedValue({ authorized: true, status: 200 });
  });

  afterEach(() => {
    resetBunnyPlaybackSelectionCache();
    resetVideoPreloader();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('plays canonical media.divine.video directly without calling /api/bunny-playback when canary is off', async () => {
    vi.unstubAllEnvs();
    const hash = '0'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const fetchMock = vi.fn().mockResolvedValue(selectionResponse([`/${hash}/720p.mp4`]));
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <VideoPlayer videoId="bunny-disabled" src={canonicalOriginal} isPriority />,
    );
    const video = container.querySelector('video');
    if (!video) throw new Error('expected video element');

    await waitFor(() => {
      expect(video.src).toBe(canonicalOriginal);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('plays approved 720p Bunny URL and falls back to canonical 720p on error without poisoning canonical', async () => {
    const hash = '1'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const canonical720p = `${canonicalOriginal}/720p.mp4`;
    const bunny720p = `https://media-bunny.divine.video/${hash}/720p.mp4`;
    const fetchMock = vi.fn().mockResolvedValue(selectionResponse([`/${hash}/720p.mp4`]));
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <VideoPlayer videoId="bunny-mp4" src={canonicalOriginal} isPriority />,
    );
    const video = container.querySelector('video');
    if (!video) throw new Error('expected video element');

    await waitFor(() => {
      expect(video.src).toBe(bunny720p);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `https://media.divine.video/api/bunny-playback/${hash}`,
      expect.objectContaining({ credentials: 'omit', redirect: 'error' }),
    );

    const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
    fireEvent.error(video);

    await waitFor(() => {
      expect(video.src).toBe(canonical720p);
    });
    expect(checkMediaAuth).not.toHaveBeenCalled();
  });

  it('uses approved Bunny HLS master URL and falls back to canonical HLS on fatal error', async () => {
    const hash = '2'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const canonicalHls = `${canonicalOriginal}/hls/master.m3u8`;
    const bunnyHls = `https://media-bunny.divine.video/${hash}/hls/master.m3u8`;
    hlsMockState.isSupported.mockReturnValue(true);

    const fetchMock = vi.fn().mockResolvedValue(selectionResponse([`/${hash}/hls/master.m3u8`]));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <VideoPlayer
        videoId="bunny-hls"
        src={canonicalOriginal}
        hlsUrl={canonicalHls}
        isPriority
      />,
    );

    await waitFor(() => {
      expect(hlsMockState.instances).toHaveLength(1);
      expect(hlsMockState.instances[0].loadSource).toHaveBeenCalledWith(bunnyHls);
    });

    // Simulate fatal Bunny HLS error — should fall back to canonical HLS, not skip straight to MP4.
    const errorHandlers = hlsMockState.instances[0].handlers.hlsError ?? [];
    errorHandlers.forEach((handler) => handler('hlsError', { fatal: true }));

    await waitFor(() => {
      expect(hlsMockState.instances).toHaveLength(2);
      expect(hlsMockState.instances[1].loadSource).toHaveBeenCalledWith(canonicalHls);
    });
  });

  it('tries approved Bunny HLS while a canonical playlist refusal is cached', async () => {
    const hash = '2f'.repeat(32);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const canonicalHls = `${canonicalOriginal}/hls/master.m3u8`;
    const bunnyHls = `https://media-bunny.divine.video/${hash}/hls/master.m3u8`;
    markHlsUnavailable(canonicalHls);
    hlsMockState.isSupported.mockReturnValue(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(selectionResponse([`/${hash}/hls/master.m3u8`])));

    const { container } = render(<VideoPlayer videoId="bunny-refused-canonical" src={canonicalOriginal} hlsUrl={canonicalHls} isPriority />);
    await waitFor(() => {
      expect(hlsMockState.instances).toHaveLength(1);
      expect(hlsMockState.instances[0].loadSource).toHaveBeenCalledWith(bunnyHls);
    });

    act(() => hlsMockState.instances[0].handlers.hlsError.forEach((handler) => handler('hlsError', { fatal: true })));
    await waitFor(() => expect(container.querySelector('video')?.src).toBe(canonicalOriginal));
    expect(hlsMockState.instances).toHaveLength(1);
  });

  it('never calls Bunny selection for known age-restricted videos', async () => {
    const hash = '3'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const fetchMock = vi.fn().mockResolvedValue(selectionResponse([`/${hash}/720p.mp4`]));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <VideoPlayer
        videoId="age-gated-no-bunny"
        src={canonicalOriginal}
        isPriority
        videoData={{
          id: 'age-gated-no-bunny',
          pubkey: 'pub',
          kind: 34236,
          createdAt: 0,
          content: '',
          videoUrl: canonicalOriginal,
          hashtags: [],
          vineId: null,
          reposts: [],
          isVineMigrated: false,
          ageRestricted: true,
        }}
      />,
    );

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to canonical when Bunny selection returns non-200', async () => {
    const hash = '4'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <VideoPlayer videoId="bunny-503" src={canonicalOriginal} isPriority />,
    );
    const video = container.querySelector('video');
    if (!video) throw new Error('expected video element');

    await waitFor(() => {
      expect(video.src).toBe(canonicalOriginal);
    });
  });

  it('warms the cached Bunny URL in useVideoPrefetch when selection is warm', async () => {
    const hash = '5'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const bunny720p = `https://media-bunny.divine.video/${hash}/720p.mp4`;

    await selectBunnyPlaybackPaths(hash, {
      fetchFn: vi.fn().mockResolvedValue(selectionResponse([`/${hash}/720p.mp4`])),
    });

    const warmFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'video/mp4' },
      body: {
        getReader: () => {
          let readOnce = false;
          return {
            read: vi.fn(async () => {
              if (readOnce) return { done: true, value: undefined };
              readOnce = true;
              return { done: false, value: new Uint8Array(32) };
            }),
            cancel: vi.fn(async () => undefined),
          };
        },
      },
    });
    vi.stubGlobal('fetch', warmFetch);
    notifyActiveVideoBuffering('video-1', false);

    const makeVideo = (overrides: Partial<ParsedVideoData>): ParsedVideoData => ({
      id: 'video-1',
      pubkey: 'f'.repeat(64),
      kind: 34236,
      createdAt: 1700000000,
      content: '',
      videoUrl: 'https://media.divine.video/video-1',
      hashtags: [],
      vineId: null,
      reposts: [],
      isVineMigrated: false,
      ...overrides,
    });

    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'video-2', videoUrl: canonicalOriginal }),
      ]),
    );

    await waitFor(() => {
      expect(warmFetch).toHaveBeenCalledWith(bunny720p, expect.anything());
    });
  });

  it('defers play() while active Bunny selection is pending and starts once video.src is attached', async () => {
    const hash = '6'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const bunny720p = `https://media-bunny.divine.video/${hash}/720p.mp4`;

    const { useVideoPlayback } = await import('@/hooks/useVideoPlayback');
    vi.mocked(useVideoPlayback).mockReturnValue({
      activeVideoId: 'active-bunny',
      userPausedVideoId: null,
      setActiveVideo: vi.fn(),
      setUserPaused: vi.fn(),
      setVisibilitySuspended: vi.fn(),
      registerVideo: vi.fn(),
      unregisterVideo: vi.fn(),
      updateVideoVisibility: vi.fn(),
      globalMuted: true,
      setGlobalMuted: vi.fn(),
    });

    let resolveSelection!: (resp: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
      resolveSelection = resolve;
    }));
    vi.stubGlobal('fetch', fetchMock);

    // Make a play() that reaches the element before its src fail loudly. (Chrome itself
    // leaves such a play() pending until a source is attached, then settles it.)
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      if (!this.getAttribute('src')) {
        return Promise.reject(new DOMException('No supported source', 'NotSupportedError'));
      }
      return Promise.resolve();
    });

    const { container } = render(
      <VideoPlayer videoId="active-bunny" src={canonicalOriginal} />,
    );
    const video = container.querySelector('video');
    if (!video) throw new Error('expected video element');

    // While Bunny selection is pending, play() must NOT be called on the sourceless element.
    expect(video.getAttribute('src')).toBeNull();
    expect(playSpy).not.toHaveBeenCalled();

    resolveSelection(selectionResponse([`/${hash}/720p.mp4`]));

    await waitFor(() => {
      expect(video.src).toBe(bunny720p);
      expect(playSpy).toHaveBeenCalledTimes(1);
    });

    // Restore default mock for subsequent tests.
    vi.mocked(useVideoPlayback).mockReturnValue({
      activeVideoId: null,
      userPausedVideoId: null,
      setActiveVideo: vi.fn(),
      setUserPaused: vi.fn(),
      setVisibilitySuspended: vi.fn(),
      registerVideo: vi.fn(),
      unregisterVideo: vi.fn(),
      updateVideoVisibility: vi.fn(),
      globalMuted: true,
      setGlobalMuted: vi.fn(),
    });
  });

  it('keeps latched SSR handoff without aborting seek or querying Bunny on re-render', async () => {
    const hash = '7'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const canonical720p = `${canonicalOriginal}/720p.mp4`;
    const fetchMock = vi.fn().mockResolvedValue(selectionResponse([`/${hash}/720p.mp4`]));
    vi.stubGlobal('fetch', fetchMock);

    const ssrWindow = window as Window & {
      __DIVINE_SSR_VIDEO_HANDOFF__?: { src: string; currentTime: number; paused: boolean };
    };
    ssrWindow.__DIVINE_SSR_VIDEO_HANDOFF__ = {
      src: canonical720p,
      currentTime: 2.5,
      paused: false,
    };

    const { container, rerender } = render(
      <VideoPlayer videoId="ssr-bunny" src={canonicalOriginal} isPriority />,
    );
    const video = container.querySelector('video');
    if (!video) throw new Error('expected video element');

    await waitFor(() => {
      expect(video.src).toBe(canonical720p);
    });
    expect(ssrWindow.__DIVINE_SSR_VIDEO_HANDOFF__).toBeUndefined();

    // Trigger a second render before loadedmetadata fires; SSR handoff seek must stay attached.
    rerender(
      <VideoPlayer videoId="ssr-bunny" src={canonicalOriginal} isPriority className="rerendered" />,
    );
    fireEvent.loadedMetadata(video);

    expect(video.currentTime).toBe(2.5);
    expect(video.src).toBe(canonical720p);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not restart playback when the 30s Bunny cache expires mid-playback', async () => {
    const hash = '8'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const bunny720p = `https://media-bunny.divine.video/${hash}/720p.mp4`;

    await selectBunnyPlaybackPaths(hash, {
      fetchFn: vi.fn().mockResolvedValue(selectionResponse([`/${hash}/720p.mp4`])),
    });

    const { container } = render(
      <VideoPlayer videoId="bunny-ttl" src={canonicalOriginal} isPriority />,
    );
    const video = container.querySelector('video');
    if (!video) throw new Error('expected video element');

    await waitFor(() => {
      expect(video.src).toBe(bunny720p);
    });

    // Expire/clear the global cache and trigger a render via timeupdate.
    resetBunnyPlaybackSelectionCache();
    Object.defineProperty(video, 'currentTime', { value: 3, configurable: true, writable: true });
    fireEvent.timeUpdate(video);

    expect(video.src).toBe(bunny720p);
  });

  it('preserves non-blocking original fallback when Bunny selects only the original blob', async () => {
    const hash = '9'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const bunnyOriginal = `https://media-bunny.divine.video/${hash}`;

    const fetchMock = vi.fn().mockResolvedValue(selectionResponse([`/${hash}`]));
    vi.stubGlobal('fetch', fetchMock);

    const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
    let resolveProbe!: (value: { authorized: boolean; status: number }) => void;
    vi.mocked(checkMediaAuth).mockImplementation(
      () => new Promise((resolve) => { resolveProbe = resolve; }),
    );

    const { container } = render(
      <VideoPlayer videoId="bunny-orig-fallback" src={canonicalOriginal} fallbackUrls={[`${canonicalOriginal}/720p.mp4`]} isPriority />,
    );
    const video = container.querySelector('video');
    if (!video) throw new Error('expected video element');

    await waitFor(() => {
      expect(video.src).toBe(`${canonicalOriginal}/720p.mp4`);
    });

    // Failing canonical 720p must move straight to bunnyOriginal without blocking on checkMediaAuth.
    fireEvent.error(video);
    await waitFor(() => {
      expect(video.src).toBe(bunnyOriginal);
    });

    resolveProbe({ authorized: true, status: 200 });
  });

  it('falls back from Bunny native Safari HLS to canonical HLS on error', async () => {
    const hash = 'a'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const canonicalHls = `${canonicalOriginal}/hls/master.m3u8`;
    const bunnyHls = `https://media-bunny.divine.video/${hash}/hls/master.m3u8`;

    const fetchMock = vi.fn().mockResolvedValue(selectionResponse([`/${hash}/hls/master.m3u8`]));
    vi.stubGlobal('fetch', fetchMock);
    const canPlaySpy = vi
      .spyOn(HTMLMediaElement.prototype, 'canPlayType')
      .mockImplementation((type) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''));

    try {
      const { container } = render(
        <VideoPlayer videoId="bunny-native-hls" src={canonicalOriginal} hlsUrl={canonicalHls} isPriority />,
      );
      const video = container.querySelector('video');
      if (!video) throw new Error('expected video element');

      await waitFor(() => {
        expect(video.getAttribute('src')).toBe(bunnyHls);
      });

      fireEvent.error(video);

      await waitFor(() => {
        expect(video.getAttribute('src')).toBe(canonicalHls);
      });
    } finally {
      canPlaySpy.mockRestore();
    }
  });

  it('starts canonical playback immediately without calling fetch while the Bunny circuit breaker is open', async () => {
    const failingFetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    for (const ch of ['b', 'c', 'd']) {
      await selectBunnyPlaybackPaths(ch.repeat(64), { fetchFn: failingFetch });
    }

    const hash = 'e'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const fetchMock = vi.fn().mockResolvedValue(selectionResponse([`/${hash}/720p.mp4`]));
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <VideoPlayer videoId="bunny-circuit-open" src={canonicalOriginal} isPriority />,
    );
    const video = container.querySelector('video');
    if (!video) throw new Error('expected video element');

    await waitFor(() => {
      expect(video.src).toBe(canonicalOriginal);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resolves warm Bunny selection in useVideoPrefetch when selection lands while active video is buffering', async () => {
    const hash = 'f'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const bunny720p = `https://media-bunny.divine.video/${hash}/720p.mp4`;

    const warmFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'video/mp4' },
      body: {
        getReader: () => {
          let readOnce = false;
          return {
            read: vi.fn(async () => {
              if (readOnce) return { done: true, value: undefined };
              readOnce = true;
              return { done: false, value: new Uint8Array(32) };
            }),
            cancel: vi.fn(async () => undefined),
          };
        },
      },
    });
    vi.stubGlobal('fetch', warmFetch);

    const makeVideo = (overrides: Partial<ParsedVideoData>): ParsedVideoData => ({
      id: 'video-1',
      pubkey: '1'.repeat(64),
      kind: 34236,
      createdAt: 1700000000,
      content: '',
      videoUrl: 'https://media.divine.video/video-1',
      hashtags: [],
      vineId: null,
      reposts: [],
      isVineMigrated: false,
      ...overrides,
    });

    // Active video is still buffering when useVideoPrefetch mounts and Bunny cache is cold.
    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'video-2', videoUrl: canonicalOriginal }),
      ]),
    );
    expect(warmFetch).not.toHaveBeenCalled();

    // Bunny selection settles while active video is buffering.
    await selectBunnyPlaybackPaths(hash, {
      fetchFn: vi.fn().mockResolvedValue(selectionResponse([`/${hash}/720p.mp4`])),
    });

    // Active video finishes buffering and warming starts — should warm Bunny, not canonical.
    notifyActiveVideoBuffering('video-1', false);

    await waitFor(() => {
      expect(warmFetch).toHaveBeenCalledWith(bunny720p, expect.anything());
    });
  });

  it('keeps canonical 720p available when a tap during the pending lookup fails on the Bunny source', async () => {
    const hash = 'b'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    const canonical720p = `${canonicalOriginal}/720p.mp4`;
    const bunny720p = `https://media-bunny.divine.video/${hash}/720p.mp4`;

    let resolveSelection!: (resp: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => {
      resolveSelection = resolve;
    })));

    // Chrome leaves play() on a <video> with no src pending. It settles once the
    // load effect attaches a source, rejecting with NotSupportedError if that fails.
    let rejectPendingPlay: ((error: DOMException) => void) | undefined;
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      if (this.getAttribute('src')) return Promise.resolve();
      return new Promise<void>((_resolve, reject) => {
        rejectPendingPlay = reject;
      });
    });

    const { container } = render(
      <VideoPlayer videoId="bunny-tap-while-pending" src={canonicalOriginal} />,
    );
    const video = container.querySelector('video');
    if (!video) throw new Error('expected video element');
    expect(video.getAttribute('src')).toBeNull();

    fireEvent.click(video);
    expect(rejectPendingPlay).toBeDefined();

    resolveSelection(selectionResponse([`/${hash}/720p.mp4`]));
    await waitFor(() => {
      expect(video.src).toBe(bunny720p);
    });

    // The Bunny source fails: the element reports the error and the tapped play() rejects.
    rejectPendingPlay?.(new DOMException('Failed to load because no supported source was found.', 'NotSupportedError'));
    fireEvent.error(video);

    await waitFor(() => {
      expect(video.src).toBe(canonical720p);
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
    expect(checkMediaAuth).not.toHaveBeenCalled();
    expect(buildPlaybackUrls(canonicalOriginal, [], { confirmedPaths: new Set([`/${hash}/720p.mp4`]) })[0])
      .toBe(canonical720p);
  });

  it('starts an HLS stream Bunny cannot rewrite without waiting for the lookup', async () => {
    const hash = 'c'.repeat(64);
    const canonicalOriginal = `https://media.divine.video/${hash}`;
    // The low-bandwidth tier picks a variant playlist; only the master playlist has a Bunny copy.
    const variantHls = `${canonicalOriginal}/hls/stream_480p.m3u8`;
    hlsMockState.isSupported.mockReturnValue(true);

    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <VideoPlayer
        videoId="bunny-variant-hls"
        src={canonicalOriginal}
        hlsUrl={variantHls}
        isPriority
      />,
    );

    await waitFor(() => {
      expect(hlsMockState.instances).toHaveLength(1);
      expect(hlsMockState.instances[0].loadSource).toHaveBeenCalledWith(variantHls);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
