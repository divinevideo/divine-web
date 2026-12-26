import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FullscreenFeed } from './FullscreenFeed';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';
import { initializeI18n } from '@/lib/i18n';
import type { VideoList } from '@/lib/parseVideoListFromEvent';

const mockSetGlobalMuted = vi.fn();
const mockSetVisibilitySuspended = vi.fn();
// The provider's live active playback id; a handoff moves it synchronously.
const playbackState = { activeId: null as string | null };
const mockHandOffPlayback = vi.fn((playbackId: string) => {
  playbackState.activeId = playbackId;
  return true;
});
const mockUseVideoPrefetch = vi.fn();

vi.mock('@/hooks/useVideoPlayback', () => ({
  useVideoPlayback: () => ({
    globalMuted: true,
    setGlobalMuted: mockSetGlobalMuted,
    setVisibilitySuspended: mockSetVisibilitySuspended,
    handOffPlayback: mockHandOffPlayback,
    getActiveVideoId: () => playbackState.activeId,
  }),
}));

vi.mock('@/hooks/useDeferredVideoMetrics', () => ({
  useDeferredVideoMetrics: () => ({
    socialMetrics: { data: null },
    userInteractions: { data: null },
  }),
}));

vi.mock('@/hooks/useVideoPrefetch', () => ({
  useVideoPrefetch: (...args: unknown[]) => mockUseVideoPrefetch(...args),
}));

vi.mock('@/hooks/useOptimisticLike', () => ({
  useOptimisticLike: () => ({
    toggleLike: vi.fn(),
  }),
}));

vi.mock('@/hooks/useOptimisticRepost', () => ({
  useOptimisticRepost: () => ({
    toggleRepost: vi.fn(),
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: null,
  }),
}));

vi.mock('@/contexts/LoginDialogContext', () => ({
  useLoginDialog: () => ({
    openLoginDialog: vi.fn(),
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({
    toast: vi.fn(),
  }),
}));

const mockShareDirect = vi.fn();

vi.mock('@/hooks/useShare', () => ({
  useShare: () => ({
    share: mockShareDirect,
  }),
}));

vi.mock('@/lib/shareUtils', () => ({
  getVideoShareData: vi.fn(),
}));

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
}));

vi.mock('@/components/FullscreenVideoItem', () => ({
  FullscreenVideoItem: ({
    video,
    isActive,
    prepareMedia,
    loopPlayback,
    onEnded,
    onPlaybackReady,
    activeSeriesCoordinate,
    hasSeriesStrip,
  }: {
    video: { id: string };
    isActive: boolean;
    prepareMedia?: boolean;
    loopPlayback?: boolean;
    onEnded?: () => void;
    onPlaybackReady?: () => void;
    activeSeriesCoordinate?: string;
    hasSeriesStrip?: boolean;
  }) => (
    <div
      data-testid={`fullscreen-item-${video.id}`}
      data-active={String(isActive)}
      data-prepare-media={String(Boolean(prepareMedia))}
      data-loop-playback={String(Boolean(loopPlayback))}
      data-active-series={activeSeriesCoordinate ?? ''}
      data-series-strip={String(Boolean(hasSeriesStrip))}
    >
      <textarea aria-label={`Comment on ${video.id}`} />
      <button type="button" onClick={onPlaybackReady}>
        ready-{video.id}
      </button>
      <button type="button" onClick={onEnded}>
        end-{video.id}
      </button>
    </div>
  ),
}));

vi.mock('@/components/series/SeriesEpisodeStrip', () => ({
  SeriesEpisodeStrip: ({
    seriesCoordinate,
    currentIndex,
    onSelectEpisode,
  }: {
    seriesCoordinate: string;
    currentIndex: number;
    onSelectEpisode: (index: number) => void;
  }) => (
    <div data-testid="series-strip" data-series={seriesCoordinate} data-current-index={String(currentIndex)}>
      <button type="button" onClick={() => onSelectEpisode(2)}>strip-select-2</button>
    </div>
  ),
}));

function makeVideo(id: string): ParsedVideoData {
  return {
    id,
    pubkey: id[0].repeat(64),
    kind: SHORT_VIDEO_KIND,
    createdAt: 1,
    content: '',
    videoUrl: `https://example.com/${id}.mp4`,
    title: id,
    hashtags: [],
    vineId: null,
    isVineMigrated: false,
    reposts: [],
  };
}

describe('FullscreenFeed', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    playbackState.activeId = null;
    Element.prototype.scrollIntoView = vi.fn();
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
  });

  it('shows the episode strip for a series player and jumps where the strip points', () => {
    const series = `30005:${'s'.repeat(64)}:midnight-kitchen`;
    const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
    render(
      <FullscreenFeed
        videos={videos}
        startIndex={0}
        onClose={vi.fn()}
        seriesContext={{ series: { id: 'midnight-kitchen' } as VideoList, seriesCoordinate: series }}
      />,
    );

    const strip = screen.getByTestId('series-strip');
    expect(strip).toHaveAttribute('data-series', series);
    expect(strip).toHaveAttribute('data-current-index', '0');
    expect(screen.getByTestId('fullscreen-item-video-a')).toHaveAttribute('data-active-series', series);
    expect(screen.getByTestId('fullscreen-item-video-a')).toHaveAttribute('data-series-strip', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'strip-select-2' }));
    expect(screen.getByTestId('series-strip')).toHaveAttribute('data-current-index', '2');
  });

  it('shows no episode strip outside a series player', () => {
    render(<FullscreenFeed videos={[makeVideo('video-a')]} startIndex={0} onClose={vi.fn()} />);

    expect(screen.queryByTestId('series-strip')).not.toBeInTheDocument();
    expect(screen.getByTestId('fullscreen-item-video-a')).toHaveAttribute('data-series-strip', 'false');
  });

  it('auto-advances to the next fullscreen item in compilation mode', () => {
    render(
      <FullscreenFeed
        videos={[makeVideo('video-a'), makeVideo('video-b')]}
        startIndex={0}
        onClose={vi.fn()}
        autoAdvance
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'end-video-a' }));

    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-active', 'true');
  });

  it('reports video changes only once per active video id', () => {
    const onVideoChange = vi.fn();
    const firstCallback = vi.fn(onVideoChange);
    const secondCallback = vi.fn(onVideoChange);
    const videos = [makeVideo('video-a'), makeVideo('video-b')];
    const { rerender } = render(
      <FullscreenFeed
        videos={videos}
        startIndex={0}
        onClose={vi.fn()}
        autoAdvance
        onVideoChange={firstCallback}
      />
    );

    expect(onVideoChange).toHaveBeenCalledTimes(1);
    expect(onVideoChange).toHaveBeenLastCalledWith('video-a', 0);

    rerender(
      <FullscreenFeed
        videos={videos}
        startIndex={0}
        onClose={vi.fn()}
        autoAdvance
        onVideoChange={secondCallback}
      />
    );

    expect(onVideoChange).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'end-video-a' }));

    expect(onVideoChange).toHaveBeenCalledTimes(2);
    expect(onVideoChange).toHaveBeenLastCalledWith('video-b', 1);
  });

  it('requests only one additional page while waiting at the loaded tail', () => {
    const onLoadMore = vi.fn();

    render(
      <FullscreenFeed
        videos={[makeVideo('video-a')]}
        startIndex={0}
        onClose={vi.fn()}
        autoAdvance
        onLoadMore={onLoadMore}
        hasMore
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'end-video-a' }));
    fireEvent.click(screen.getByRole('button', { name: 'end-video-a' }));

    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('loads the next page before compilation playback reaches the loaded tail', () => {
    const videos = ['video-a', 'video-b', 'video-c', 'video-d'].map(makeVideo);
    const onLoadMore = vi.fn();
    render(<FullscreenFeed videos={videos} startIndex={0} onClose={vi.fn()} autoAdvance hasMore onLoadMore={onLoadMore} />);

    fireEvent.click(screen.getByRole('button', { name: 'end-video-a' }));

    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-active', 'true');
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('virtualizes mounted video items to the active window and suspends background visibility switching', () => {
    const videos = ['video-1', 'video-2', 'video-3', 'video-4', 'video-5'].map(makeVideo);
    const { unmount } = render(
      <FullscreenFeed
        videos={videos}
        startIndex={0}
        onClose={vi.fn()}
      />
    );

    expect(mockSetVisibilitySuspended).toHaveBeenCalledWith(true);
    expect(screen.getByTestId('fullscreen-item-video-1')).toHaveAttribute('data-active', 'true');
    expect(screen.getByTestId('fullscreen-item-video-2')).toHaveAttribute('data-active', 'false');
    expect(screen.queryByTestId('fullscreen-item-video-3')).not.toBeInTheDocument();
    expect(screen.getByTestId('fullscreen-placeholder-video-3')).toBeInTheDocument();
    expect(screen.getByTestId('fullscreen-placeholder-video-5')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });

    expect(screen.getByTestId('fullscreen-item-video-3')).toHaveAttribute('data-active', 'true');
    expect(screen.getByTestId('fullscreen-item-video-2')).toBeInTheDocument();
    expect(screen.getByTestId('fullscreen-item-video-4')).toBeInTheDocument();
    expect(screen.queryByTestId('fullscreen-item-video-1')).not.toBeInTheDocument();

    unmount();
    expect(mockSetVisibilitySuspended).toHaveBeenLastCalledWith(false);
  });

  it('leaves typing and editing keys to the focused field', () => {
    render(<FullscreenFeed videos={[makeVideo('video-a'), makeVideo('video-b')]} startIndex={0} onClose={vi.fn()} />);

    const field = screen.getByRole('textbox', { name: 'Comment on video-a' });
    field.focus();
    expect(fireEvent.keyDown(field, { key: 'j' })).toBe(true);
    expect(fireEvent.keyDown(field, { key: 'ArrowDown' })).toBe(true);
    expect(screen.getByTestId('fullscreen-item-video-a')).toHaveAttribute('data-active', 'true');
  });

  it('uses the selected fullscreen playback ID to warm its neighbors', () => {
    const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
    render(<FullscreenFeed videos={videos} startIndex={0} onClose={vi.fn()} />);

    expect(mockUseVideoPrefetch).toHaveBeenLastCalledWith('video-a', videos, 'fullscreen:video-a', undefined);

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(mockUseVideoPrefetch).toHaveBeenLastCalledWith('video-b', videos, 'fullscreen:video-b', undefined);
  });

  it('pre-buffers the next fullscreen item and hands off playback synchronously on clip end', () => {
    const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
    playbackState.activeId = 'fullscreen:video-a';
    render(<FullscreenFeed videos={videos} startIndex={0} onClose={vi.fn()} autoAdvance />);

    expect(mockUseVideoPrefetch).toHaveBeenLastCalledWith(
      'video-a',
      videos,
      'fullscreen:video-a',
      { prefetchCount: 3, resolveBunny: true },
    );

    // Wait for active clip ready before pre-buffering the next item
    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-prepare-media', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'ready-video-a' }));
    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-prepare-media', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'end-video-a' }));

    expect(mockHandOffPlayback).toHaveBeenCalledWith('fullscreen:video-b');
    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-active', 'true');
    // The clip after next waits until the handed-off clip itself is ready.
    expect(screen.getByTestId('fullscreen-item-video-c')).toHaveAttribute('data-prepare-media', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'ready-video-b' }));
    expect(screen.getByTestId('fullscreen-item-video-c')).toHaveAttribute('data-prepare-media', 'true');
  });

  it('keeps the compilation HUD out of the row holding each clip\'s back, subtitles and mute buttons', () => {
    const videos = [makeVideo('video-a'), makeVideo('video-b')];
    render(<FullscreenFeed videos={videos} startIndex={0} onClose={vi.fn()} />);

    // FullscreenVideoItem places those buttons at top-safe-offset-4. Layout is
    // not measurable in jsdom; the overlap was measured in Chrome at 320-375px.
    const hud = screen.getByTestId('fullscreen-clip-counter').parentElement;
    expect(hud?.className).not.toMatch(/\btop-safe-offset-4\b/);
  });

  it('waits for the active clip to load or start, not a timer, before buffering the next one', async () => {
    const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
    playbackState.activeId = 'fullscreen:video-a';
    render(<FullscreenFeed videos={videos} startIndex={0} onClose={vi.fn()} autoAdvance />);

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });

    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-prepare-media', 'false');
  });

  it('ignores a ready report from a clip that is no longer active', () => {
    const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
    playbackState.activeId = 'fullscreen:video-b';
    render(<FullscreenFeed videos={videos} startIndex={0} onClose={vi.fn()} autoAdvance />);

    fireEvent.click(screen.getByRole('button', { name: 'ready-video-a' }));

    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-prepare-media', 'false');
  });

  it('does not buffer the next clip under Save-Data', () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    try {
      const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
      playbackState.activeId = 'fullscreen:video-a';
      render(<FullscreenFeed videos={videos} startIndex={0} onClose={vi.fn()} autoAdvance />);

      fireEvent.click(screen.getByRole('button', { name: 'ready-video-a' }));

      expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-prepare-media', 'false');
    } finally {
      delete (navigator as Navigator & { connection?: unknown }).connection;
    }
  });

  it('exposes compilation HUD controls for clip counter, skipping, and auto-play toggling', () => {
    const onAutoAdvanceChange = vi.fn();
    const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
    playbackState.activeId = 'fullscreen:video-a';
    render(
      <FullscreenFeed
        videos={videos}
        startIndex={0}
        onClose={vi.fn()}
        autoAdvance={false}
        onAutoAdvanceChange={onAutoAdvanceChange}
      />,
    );

    expect(screen.getByTestId('fullscreen-clip-counter')).toHaveTextContent('1 / 3');
    const autoPlayToggle = screen.getByRole('button', { name: 'Auto-play' });
    expect(autoPlayToggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('fullscreen-item-video-a')).toHaveAttribute('data-loop-playback', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'ready-video-a' }));
    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-prepare-media', 'false');

    fireEvent.click(autoPlayToggle);
    expect(autoPlayToggle).toHaveAttribute('aria-pressed', 'true');
    expect(onAutoAdvanceChange).toHaveBeenCalledWith(true, 0, 'video-a');
    expect(screen.getByTestId('fullscreen-item-video-a')).toHaveAttribute('data-loop-playback', 'false');
    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-prepare-media', 'true');

    window.history.pushState(null, '', '/play#1');
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(mockShareDirect).toHaveBeenCalledWith({
      url: `${window.location.origin}/play#1`,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Next video' }));
    expect(screen.getByTestId('fullscreen-clip-counter')).toHaveTextContent('2 / 3');
    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-active', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(mockShareDirect).toHaveBeenLastCalledWith({
      url: `${window.location.origin}/play#2`,
    });
    window.history.replaceState(null, '', '/discovery/classics/play?verified=1&unwatched=1#2');
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(mockShareDirect).toHaveBeenLastCalledWith({
      url: `${window.location.origin}/discovery/classics/play?verified=1#video-b`,
    });
    window.history.pushState(null, '', '/');

    fireEvent.click(screen.getByRole('button', { name: 'Previous video' }));
    expect(screen.getByTestId('fullscreen-clip-counter')).toHaveTextContent('1 / 3');
    expect(screen.getByTestId('fullscreen-item-video-a')).toHaveAttribute('data-active', 'true');
  });

  it('keeps the verified route slot for history, auto-advance and sharing', () => {
    const videos = [{ ...makeVideo('new'), compilationAnchorId: 'old' }, { ...makeVideo('next'), navigationIndex: 22 }];
    const onVideoChange = vi.fn();
    const onAutoAdvanceChange = vi.fn();
    playbackState.activeId = 'fullscreen:new';
    const path = '/video/old?source=search&play=compilation&event=old';
    window.history.replaceState(null, '', path);
    try {
      render(<FullscreenFeed videos={videos} startIndex={0} onClose={vi.fn()}
        autoAdvance onVideoChange={onVideoChange} onAutoAdvanceChange={onAutoAdvanceChange} />);
      expect(screen.getByTestId('fullscreen-item-new')).toHaveAttribute('data-active', 'true');
      expect(onVideoChange).toHaveBeenLastCalledWith('old', 0);
      fireEvent.click(screen.getByRole('button', { name: 'Share' }));
      expect(mockShareDirect).toHaveBeenLastCalledWith({ url: window.location.origin + path });
      const toggle = screen.getByRole('button', { name: /auto-play/i });
      fireEvent.click(toggle);
      fireEvent.click(toggle);
      expect(onAutoAdvanceChange).toHaveBeenLastCalledWith(true, 0, 'old');
      fireEvent.click(screen.getByRole('button', { name: 'Next video' }));
      expect(onVideoChange).toHaveBeenLastCalledWith('next', 1);
      fireEvent.click(screen.getByRole('button', { name: 'Share' }));
      const shared = new URL(mockShareDirect.mock.calls.at(-1)![0].url);
      expect(shared.searchParams.get('event')).toBe('next');
      expect(shared.searchParams.get('eventIndex')).toBe('22');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('preserves exact event= query parameter when sharing from a compilation started with event=', () => {
    const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
    playbackState.activeId = 'fullscreen:video-a';
    window.history.replaceState(null, '', '/v/legacy123?source=profile&pubkey=abc&play=compilation&event=video-a');
    try {
      render(
        <FullscreenFeed
          videos={videos}
          startIndex={0}
          onClose={vi.fn()}
          autoAdvance
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Next video' }));
      fireEvent.click(screen.getByRole('button', { name: 'Share' }));

      expect(mockShareDirect).toHaveBeenLastCalledWith({
        url: `${window.location.origin}/v/legacy123?source=profile&pubkey=abc&play=compilation&event=video-b`,
      });
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('preserves exact #event: anchor when sharing from a clean /play compilation route', () => {
    const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
    playbackState.activeId = 'fullscreen:video-a';
    window.history.replaceState(null, '', '/trending/play#event:video-a');
    try {
      render(
        <FullscreenFeed
          videos={videos}
          startIndex={0}
          onClose={vi.fn()}
          autoAdvance
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Next video' }));
      fireEvent.click(screen.getByRole('button', { name: 'Share' }));

      expect(mockShareDirect).toHaveBeenLastCalledWith({
        url: `${window.location.origin}/trending/play#event:video-b`,
      });
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('reconciles active selection when the fullscreen queue shrinks and removes the active clip', () => {
    const onClose = vi.fn();
    const videoA = makeVideo('video-a');
    const videoB = makeVideo('video-b');
    const { rerender } = render(
      <FullscreenFeed
        videos={[videoA, videoB]}
        startIndex={1}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-active', 'true');

    // Removing the active second clip activates the surviving first clip.
    rerender(
      <FullscreenFeed
        videos={[videoA]}
        startIndex={1}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId('fullscreen-item-video-a')).toHaveAttribute('data-active', 'true');
    expect(onClose).not.toHaveBeenCalled();

    // Emptying the queue closes fullscreen.
    rerender(
      <FullscreenFeed
        videos={[]}
        startIndex={1}
        onClose={onClose}
      />,
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the surviving clip active without reporting a shifted neighbor or skipping on pending advance', () => {
    const onVideoChange = vi.fn();
    const onLoadMore = vi.fn();
    const videoA = makeVideo('video-a');
    const videoB = makeVideo('video-b');
    const videoC = makeVideo('video-c');
    const videoD = makeVideo('video-d');

    // Dropping a prefix clip from [A, B, C] -> [B, C] while B is active must
    // keep B active, update its index from 1 to 0, and never report C.
    const { rerender, unmount } = render(
      <FullscreenFeed
        videos={[videoA, videoB, videoC]}
        startIndex={1}
        onClose={vi.fn()}
        onVideoChange={onVideoChange}
      />,
    );
    expect(onVideoChange).toHaveBeenCalledTimes(1);
    expect(onVideoChange).toHaveBeenLastCalledWith('video-b', 1);

    rerender(
      <FullscreenFeed
        videos={[videoB, videoC]}
        startIndex={1}
        onClose={vi.fn()}
        onVideoChange={onVideoChange}
      />,
    );
    expect(screen.getByTestId('fullscreen-item-video-b')).toHaveAttribute('data-active', 'true');
    expect(onVideoChange).toHaveBeenCalledTimes(2);
    expect(onVideoChange).toHaveBeenLastCalledWith('video-b', 0);
    unmount();

    // Waiting at the tail on B in [A, B] when the next page arrives alongside
    // removing A ([B, C, D]) must advance to C (not skip to D).
    const view2 = render(
      <FullscreenFeed
        videos={[videoA, videoB]}
        startIndex={1}
        onClose={vi.fn()}
        autoAdvance
        hasMore
        onLoadMore={onLoadMore}
      />,
    );
    fireEvent.click(view2.getByRole('button', { name: 'end-video-b' }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    view2.rerender(
      <FullscreenFeed
        videos={[videoB, videoC, videoD]}
        startIndex={1}
        onClose={vi.fn()}
        autoAdvance
        hasMore={false}
        onLoadMore={onLoadMore}
      />,
    );
    expect(view2.getByTestId('fullscreen-item-video-c')).toHaveAttribute('data-active', 'true');
    view2.unmount();

    // Waiting at the tail on B in [A, B] when B itself disappears as [A, C, D]
    // arrives must land on C once and NOT jump past C to D.
    const onLoadMore3 = vi.fn();
    const view3 = render(
      <FullscreenFeed
        videos={[videoA, videoB]}
        startIndex={1}
        onClose={vi.fn()}
        autoAdvance
        hasMore
        onLoadMore={onLoadMore3}
      />,
    );
    fireEvent.click(view3.getByRole('button', { name: 'end-video-b' }));
    expect(onLoadMore3).toHaveBeenCalledTimes(1);

    view3.rerender(
      <FullscreenFeed
        videos={[videoA, videoC, videoD]}
        startIndex={1}
        onClose={vi.fn()}
        autoAdvance
        hasMore={false}
        onLoadMore={onLoadMore3}
      />,
    );
    expect(view3.getByTestId('fullscreen-item-video-c')).toHaveAttribute('data-active', 'true');
    expect(view3.getByTestId('fullscreen-item-video-d')).toHaveAttribute('data-active', 'false');
  });

  it('passes active index and video ID when toggling auto-advance off and back on at a later clip', () => {
    const onAutoAdvanceChange = vi.fn();
    render(
      <FullscreenFeed
        videos={[makeVideo('video-a'), makeVideo('video-b')]}
        startIndex={1}
        onClose={vi.fn()}
        autoAdvance
        onAutoAdvanceChange={onAutoAdvanceChange}
      />,
    );

    const toggle = screen.getByRole('button', { name: /auto-play/i });
    fireEvent.click(toggle);
    expect(onAutoAdvanceChange).toHaveBeenLastCalledWith(false, 1, 'video-b');

    fireEvent.click(toggle);
    expect(onAutoAdvanceChange).toHaveBeenLastCalledWith(true, 1, 'video-b');
  });

  it('preserves exact-event compilation share URLs after auto-play is toggled off and back on', () => {
    window.history.replaceState(null, '', '/search/play?q=loops#event:video-a');
    render(
      <FullscreenFeed
        videos={[makeVideo('video-a'), makeVideo('video-b')]}
        startIndex={1}
        onClose={vi.fn()}
        autoAdvance
        onAutoAdvanceChange={(enabled) => {
          window.history.replaceState(
            null,
            '',
            enabled ? '/search/play?q=loops#event:video-b' : '/search?q=loops',
          );
        }}
      />,
    );

    const toggle = screen.getByRole('button', { name: /auto-play/i });
    const shareButton = screen.getByRole('button', { name: /share/i });

    fireEvent.click(toggle);
    fireEvent.click(shareButton);
    expect(mockShareDirect).toHaveBeenLastCalledWith({
      url: `${window.location.origin}/search/play?q=loops#event:video-b`,
    });

    fireEvent.click(toggle);
    fireEvent.click(shareButton);
    expect(mockShareDirect).toHaveBeenLastCalledWith({
      url: `${window.location.origin}/search/play?q=loops#event:video-b`,
    });
  });
});
