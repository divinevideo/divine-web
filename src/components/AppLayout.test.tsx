import { useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { FullscreenFeedProvider, useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import { useCompilationFullscreen } from '@/hooks/useCompilationFullscreen';
import { AppLayout } from './AppLayout';
import type { ParsedVideoData } from '@/types/video';
import type { VideoList } from '@/lib/parseVideoListFromEvent';

const mockExitFullscreen = vi.fn();
const mockOnLoadMore = vi.fn();

const mockVideos = [
  { id: 'video-1' },
  { id: 'video-2' },
] as ParsedVideoData[];

vi.mock('@/components/AppHeader', () => ({
  AppHeader: () => <header aria-label="header">header</header>,
}));

vi.mock('@/components/BottomNav', () => ({
  BottomNav: () => <nav aria-label="bottom nav">bottom nav</nav>,
}));

vi.mock('@/components/AppSidebar', () => ({
  AppSidebar: () => <aside aria-label="sidebar">sidebar</aside>,
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({ isRecording: false }),
}));

// AppLayout no longer reads auth state. This mock stays so that a regression
// re-coupling the layout to the user fails on the navigation assertion instead
// of crashing every test in this file with a missing NostrProvider.
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: null }),
}));

vi.mock('@/contexts/FullscreenFeedContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/contexts/FullscreenFeedContext')>(),
  useFullscreenFeed: vi.fn(),
}));

const fullscreenChunk = vi.hoisted(() => ({
  fails: false,
  // While set, rendering the feed suspends the way React.lazy does before its chunk arrives.
  pending: null as Promise<void> | null,
  reloadAfterModuleLoadFailure: vi.fn(),
  prefetchWhenIdle: vi.fn(),
}));

vi.mock('@/lib/prefetchWhenIdle', () => ({
  prefetchWhenIdle: fullscreenChunk.prefetchWhenIdle,
}));

vi.mock('@/lib/moduleLoadRecovery', () => ({
  reloadAfterModuleLoadFailure: fullscreenChunk.reloadAfterModuleLoadFailure,
}));

interface MockFullscreenFeedProps {
  videos: ParsedVideoData[];
  onClose: () => void;
  onVideoChange?: (videoId: string, index: number) => void;
  onAutoAdvanceChange?: (enabled: boolean, index: number, videoId?: string) => void;
  seriesContext?: { seriesCoordinate: string };
}

vi.mock('@/components/FullscreenFeed', () => ({
  FullscreenFeed: (props: MockFullscreenFeedProps) => {
    if (fullscreenChunk.pending) {
      throw fullscreenChunk.pending;
    }
    if (fullscreenChunk.fails) {
      // What React.lazy throws when a deploy has replaced the chunk's hashed file.
      throw new TypeError('Failed to fetch dynamically imported module: https://divine.video/assets/FullscreenFeed-abc123.js');
    }
    return <MockFullscreenFeed {...props} />;
  },
}));

function MockFullscreenFeed({ videos, onClose, onVideoChange, onAutoAdvanceChange, seriesContext }: MockFullscreenFeedProps) {
  const lastReportedVideoIdRef = useRef<string>();

  useEffect(() => {
    const activeVideoId = videos[0]?.id;
    if (!activeVideoId || lastReportedVideoIdRef.current === activeVideoId) {
      return;
    }

    lastReportedVideoIdRef.current = activeVideoId;
    onVideoChange?.(activeVideoId, 0);
  }, [onVideoChange, videos]);

  return (
    <div data-testid="mock-fullscreen-feed" data-series={seriesContext?.seriesCoordinate ?? ''}>
      <button type="button" onClick={() => onAutoAdvanceChange?.(false, 0, 'video-1')}>
        disable autoplay
      </button>
      <button type="button" onClick={() => onAutoAdvanceChange?.(true, 1, 'video-2')}>
        enable autoplay on video 2
      </button>
      <button type="button" onClick={onClose}>
        close fullscreen
      </button>
      <button type="button" onClick={() => onVideoChange?.('video-1', 0)}>
        report video 1
      </button>
      <button type="button" onClick={() => onVideoChange?.('video-2', 1)}>
        report video 2
      </button>
    </div>
  );
}

/**
 * Navigate from a link on the page under a pending fullscreen request. The loading
 * modal makes that page inert to the viewer, so this stands in for the navigations
 * that still happen: the browser's Back button, or the page changing its own URL.
 */
function navigateUnderneath(name: string) {
  fireEvent.click(screen.getByRole('link', { name, hidden: true }));
}

function renderLayout(path: string) {
  window.history.pushState(null, '', path);

  return render(
    <BrowserRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="*" element={<main>page content <Link to="/elsewhere">go elsewhere</Link> <Link to="/search?q=other">search other</Link> <Link to="/search?q=first&filter=videos&play=compilation" replace>normalize search url</Link> <Link to="/elsewhere" replace>replace elsewhere</Link></main>} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

describe('AppLayout', () => {
  const originalReplaceState = window.history.replaceState;

  beforeEach(() => {
    vi.clearAllMocks();
    fullscreenChunk.fails = false;
    fullscreenChunk.pending = null;
    vi.mocked(useFullscreenFeed).mockReturnValue({
      state: { isOpen: true, requestId: 1, videos: mockVideos, startIndex: 0 },
      enterFullscreen: vi.fn(),
      exitFullscreen: mockExitFullscreen,
      requestFullscreen: vi.fn(),
      setVideosForFullscreen: vi.fn(),
      updateVideos: vi.fn(),
      onLoadMore: mockOnLoadMore,
      hasMore: false,
    });
  });

  it('asks for the fullscreen feed chunk to be fetched once the page is idle', async () => {
    renderLayout('/');

    expect(fullscreenChunk.prefetchWhenIdle).toHaveBeenCalledTimes(1);
    const [loaders] = fullscreenChunk.prefetchWhenIdle.mock.calls[0] as [Array<() => Promise<object>>];
    const exported = (await Promise.all(loaders.map((load) => load()))).flatMap((mod) => Object.keys(mod));
    expect(exported).toContain('FullscreenFeed');
  });

  it('keeps the page up when the fullscreen feed chunk fails to load, and still tries the reload recovery', async () => {
    fullscreenChunk.fails = true;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderLayout('/');

      await waitFor(() => expect(fullscreenChunk.reloadAfterModuleLoadFailure).toHaveBeenCalledTimes(1));
      expect(screen.getByText('page content')).toBeInTheDocument();
      expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('closes the fullscreen request when its chunk fails, so it can be opened again', async () => {
    fullscreenChunk.fails = true;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderLayout('/');

      await waitFor(() => expect(mockExitFullscreen).toHaveBeenCalledTimes(1));
    } finally {
      consoleError.mockRestore();
    }
  });

  it('covers the page with a closable fullscreen placeholder while the chunk loads', async () => {
    const user = userEvent.setup();
    fullscreenChunk.pending = new Promise<void>(() => {});

    renderLayout('/');

    // The page underneath can't be used to navigate away while fullscreen is opening.
    const placeholder = screen.getByTestId('fullscreen-feed-loading');
    expect(placeholder).toHaveClass('fixed', 'inset-0');

    await user.click(screen.getByTestId('fullscreen-feed-loading-close'));
    expect(mockExitFullscreen).toHaveBeenCalledTimes(1);
  });

  it('makes the page inert while the fullscreen chunk loads', () => {
    fullscreenChunk.pending = new Promise<void>(() => {});

    renderLayout('/');

    // Hidden from assistive tech and out of reach for the keyboard, so the viewer can't
    // change the page (say, a Search filter) out from under the pending request.
    expect(screen.queryByRole('link', { name: 'go elsewhere' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes the fullscreen placeholder on Escape', async () => {
    const user = userEvent.setup();
    fullscreenChunk.pending = new Promise<void>(() => {});

    renderLayout('/');
    await user.keyboard('{Escape}');

    expect(mockExitFullscreen).toHaveBeenCalledTimes(1);
  });

  it('moves focus into the fullscreen placeholder while the chunk loads', () => {
    fullscreenChunk.pending = new Promise<void>(() => {});

    renderLayout('/');

    expect(screen.getByTestId('fullscreen-feed-loading-close')).toHaveFocus();
  });

  it('cancels a pending fullscreen request when the route changes before the chunk arrives', async () => {
    fullscreenChunk.pending = new Promise<void>(() => {});

    renderLayout('/');
    expect(mockExitFullscreen).not.toHaveBeenCalled();

    // Keyboard users and the browser's Back button can still leave the page underneath.
    navigateUnderneath('go elsewhere');

    await waitFor(() => expect(mockExitFullscreen).toHaveBeenCalledTimes(1));
  });

  it('cancels a pending fullscreen request on a navigation that only changes the query', async () => {
    fullscreenChunk.pending = new Promise<void>(() => {});

    renderLayout('/search?q=first&play=compilation');
    navigateUnderneath('search other');

    await waitFor(() => expect(mockExitFullscreen).toHaveBeenCalledTimes(1));
  });

  it('keeps a pending fullscreen request when the page rewrites its own url in place', async () => {
    // Search normalizes its query string with a replace navigation shortly after it loads.
    fullscreenChunk.pending = new Promise<void>(() => {});

    renderLayout('/search?play=compilation&q=first&filter=videos');
    navigateUnderneath('normalize search url');

    expect(screen.getByTestId('fullscreen-feed-loading')).toBeInTheDocument();
    expect(mockExitFullscreen).not.toHaveBeenCalled();
  });

  it('cancels a pending fullscreen request when a replace navigation moves to another page', async () => {
    fullscreenChunk.pending = new Promise<void>(() => {});

    renderLayout('/search?q=first&play=compilation');
    navigateUnderneath('replace elsewhere');

    await waitFor(() => expect(mockExitFullscreen).toHaveBeenCalledTimes(1));
  });

  it('never shows an abandoned fullscreen feed when its chunk arrives after the viewer left', async () => {
    let resolveChunk!: () => void;
    fullscreenChunk.pending = new Promise<void>((resolve) => { resolveChunk = resolve; });

    renderLayout('/');
    navigateUnderneath('go elsewhere');

    // The mocked context keeps the request open, so only the layout's own check can
    // keep the feed hidden once its chunk arrives.
    await act(async () => {
      fullscreenChunk.pending = null;
      resolveChunk();
    });

    expect(screen.queryByRole('button', { name: 'close fullscreen' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('fullscreen-feed-loading')).not.toBeInTheDocument();
  });

  it('keeps the new compilation request when it replaces a pending fullscreen request', async () => {
    const firstVideos = [mockVideos[0]];
    const destinationVideos = [mockVideos[1]];
    let resolveChunk!: () => void;
    fullscreenChunk.pending = new Promise<void>((resolve) => { resolveChunk = resolve; });
    const actual = await vi.importActual<typeof import('@/contexts/FullscreenFeedContext')>('@/contexts/FullscreenFeedContext');
    vi.mocked(useFullscreenFeed).mockImplementation(actual.useFullscreenFeed);

    function Compilation({ videos }: { videos: ParsedVideoData[] }) {
      useCompilationFullscreen({ videos });
      return <Link to="/destination?play=compilation">Open destination compilation</Link>;
    }

    window.history.pushState(null, '', '/first?play=compilation');
    render(
      <BrowserRouter>
        <FullscreenFeedProvider>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="/first" element={<Compilation key="first" videos={firstVideos} />} />
              <Route path="/destination" element={<Compilation key="destination" videos={destinationVideos} />} />
            </Route>
          </Routes>
        </FullscreenFeedProvider>
      </BrowserRouter>,
    );

    await screen.findByTestId('fullscreen-feed-loading');
    navigateUnderneath('Open destination compilation');
    await act(async () => {
      fullscreenChunk.pending = null;
      resolveChunk();
    });

    expect(await screen.findByRole('button', { name: 'close fullscreen' })).toBeVisible();
    expect(window.location.search).toBe('?play=compilation&video=video-2');
  });

  it('keeps a shown fullscreen feed open when it rewrites the url itself', async () => {
    const user = userEvent.setup();

    renderLayout('/search?q=x&play=compilation&video=video-1');
    await user.click(await screen.findByRole('button', { name: 'report video 2' }));

    expect(screen.getByRole('button', { name: 'close fullscreen' })).toBeInTheDocument();
    expect(mockExitFullscreen).not.toHaveBeenCalled();
  });

  it('cancels a pending fullscreen request when the layout itself unmounts', () => {
    fullscreenChunk.pending = new Promise<void>(() => {});

    const { unmount } = renderLayout('/');
    unmount();

    expect(mockExitFullscreen).toHaveBeenCalledTimes(1);
  });

  it('leaves a shown fullscreen request alone when the layout unmounts', async () => {
    const { unmount } = renderLayout('/');
    await screen.findByRole('button', { name: 'close fullscreen' });
    unmount();

    expect(mockExitFullscreen).not.toHaveBeenCalled();
  });

  afterEach(() => {
    window.history.replaceState = originalReplaceState;
    window.history.pushState(null, '', '/');
  });

  it.each(['/', '/discovery'])('shows app navigation at %s', (path) => {
    renderLayout(path);

    expect(screen.getByRole('banner', { name: 'header' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'sidebar' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'bottom nav' })).toBeInTheDocument();
  });

  it('does not rewrite the url when the compilation active video is already current', async () => {
    const user = userEvent.setup();
    const replaceStateSpy = vi.fn(originalReplaceState.bind(window.history));
    window.history.replaceState = replaceStateSpy;

    renderLayout('/search?q=x&play=compilation&video=video-1');
    const reportVideo1Button = await screen.findByRole('button', { name: 'report video 1' });
    replaceStateSpy.mockClear();

    // Re-report the already-current video: the handler must no-op rather than
    // rewrite the identical URL (the replaceState loop this fix prevents).
    await user.click(reportVideo1Button);

    expect(replaceStateSpy).not.toHaveBeenCalled();
  });

  it('rewrites the compilation video param once when the active video changes', async () => {
    const user = userEvent.setup();
    const replaceStateSpy = vi.fn(originalReplaceState.bind(window.history));
    window.history.replaceState = replaceStateSpy;

    renderLayout('/search?q=x&play=compilation&video=video-1');
    const reportVideo2Button = await screen.findByRole('button', { name: 'report video 2' });
    replaceStateSpy.mockClear();

    await user.click(reportVideo2Button);

    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?q=x&play=compilation&video=video-2');
  });

  it('moves the detail search window with the fullscreen event', async () => {
    const user = userEvent.setup();
    const feed = vi.mocked(useFullscreenFeed)();
    vi.mocked(useFullscreenFeed).mockReturnValue({
      ...feed,
      state: { ...feed.state, videos: [mockVideos[0], { ...mockVideos[1], navigationIndex: 22 }] },
    });
    renderLayout('/video/first?source=search&q=classic&index=0&play=compilation&event=video-1');
    await user.click(await screen.findByRole('button', { name: 'report video 2' }));
    expect(new URLSearchParams(window.location.search).get('eventIndex')).toBe('22');
    await user.click(screen.getByRole('button', { name: 'disable autoplay' }));
    await user.click(screen.getByRole('button', { name: 'enable autoplay on video 2' }));
    expect(new URLSearchParams(window.location.search).get('eventIndex')).toBe('22');
    await user.click(screen.getByRole('button', { name: 'close fullscreen' }));
    expect(new URLSearchParams(window.location.search).get('eventIndex')).toBeNull();
    expect(new URLSearchParams(window.location.search).get('index')).toBe('0');
  });

  it('updates the exact-event param as compilation advances so reopening resumes on the current clip', async () => {
    const user = userEvent.setup();
    const replaceStateSpy = vi.fn(originalReplaceState.bind(window.history));
    window.history.replaceState = replaceStateSpy;

    renderLayout('/v/legacy123?source=search&q=classic&play=compilation&event=video-1');
    const reportVideo2Button = await screen.findByRole('button', { name: 'report video 2' });
    replaceStateSpy.mockClear();

    await user.click(reportVideo2Button);

    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?source=search&q=classic&play=compilation&event=video-2');
  });

  it('clears compilation playback params when fullscreen closes', async () => {
    const user = userEvent.setup();
    const replaceStateSpy = vi.fn(originalReplaceState.bind(window.history));
    window.history.replaceState = replaceStateSpy;

    renderLayout('/search?q=x&play=compilation&video=video-1');
    const closeButton = await screen.findByRole('button', { name: 'close fullscreen' });
    replaceStateSpy.mockClear();

    await user.click(closeButton);

    expect(mockExitFullscreen).toHaveBeenCalledTimes(1);
    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?q=x');
  });

  it('updates the #anchor on /play routes as clips advance and strips /play on close', async () => {
    const user = userEvent.setup();
    const replaceStateSpy = vi.fn(originalReplaceState.bind(window.history));
    window.history.replaceState = replaceStateSpy;

    renderLayout('/u/alice/play#1');
    const reportVideo1Button = await screen.findByRole('button', { name: 'report video 1' });
    const reportVideo2Button = screen.getByRole('button', { name: 'report video 2' });
    const closeButton = screen.getByRole('button', { name: 'close fullscreen' });
    replaceStateSpy.mockClear();

    await user.click(reportVideo1Button);
    expect(replaceStateSpy).not.toHaveBeenCalled();

    await user.click(reportVideo2Button);
    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/u/alice/play');
    expect(window.location.hash).toBe('#2');

    await user.click(closeButton);
    expect(mockExitFullscreen).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/u/alice');
    expect(window.location.hash).toBe('');
  });
  it('hands the open series to the fullscreen feed so it can show the episode strip', async () => {
    const seriesCoordinate = `30005:${'a'.repeat(64)}:midnight-kitchen`;
    vi.mocked(useFullscreenFeed).mockReturnValue({
      ...vi.mocked(useFullscreenFeed)(),
      state: {
        isOpen: true,
        requestId: 1,
        videos: mockVideos,
        startIndex: 0,
        seriesContext: { series: { id: 'midnight-kitchen' } as VideoList, seriesCoordinate },
      },
    });
    renderLayout(`/list/${'a'.repeat(64)}/midnight-kitchen?play=2`);

    expect(await screen.findByTestId('mock-fullscreen-feed')).toHaveAttribute('data-series', seriesCoordinate);
  });

  it('drops a series episode deep link from the url when the viewer closes the player', async () => {
    // `?play=<listIndex>` is the mobile series link. Left in place, Back to this
    // history entry would reopen the player the viewer already closed.
    const user = userEvent.setup();
    renderLayout(`/list/${'a'.repeat(64)}/midnight-kitchen?play=2`);

    await user.click(await screen.findByRole('button', { name: 'close fullscreen' }));

    expect(mockExitFullscreen).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe(`/list/${'a'.repeat(64)}/midnight-kitchen`);
    expect(window.location.search).toBe('');
  });

  it('dismisses a shown detail compilation when Back returns to the inline entry', async () => {
    const path = '/video/first?source=search&q=clip';
    window.history.pushState({ key: 'inline' }, '', path);
    renderLayout(path + '&play=compilation&event=video-1');
    await screen.findByRole('button', { name: 'close fullscreen' });
    await act(async () => {
      const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
      window.history.back();
      await popped;
    });
    expect(window.location.search).toBe('?source=search&q=clip');
    expect(mockExitFullscreen).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('button', { name: 'close fullscreen' })).not.toBeInTheDocument();
  });

  it('dismisses a shown numeric list playback after leaving its history entry', async () => {
    const user = userEvent.setup();
    renderLayout(`/list/${'a'.repeat(64)}/midnight-kitchen?play=2`);
    await screen.findByRole('button', { name: 'close fullscreen' });

    await user.click(screen.getByRole('link', { name: 'go elsewhere' }));

    expect(mockExitFullscreen).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('button', { name: 'close fullscreen' })).not.toBeInTheDocument();
  });

  it('dismisses a shown compilation after leaving its play route', async () => {
    const user = userEvent.setup();
    renderLayout('/u/alice/play#1');
    await screen.findByRole('button', { name: 'close fullscreen' });

    await user.click(screen.getByRole('link', { name: 'go elsewhere' }));

    expect(mockExitFullscreen).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('button', { name: 'close fullscreen' })).not.toBeInTheDocument();
  });

  it('removes compilation from the live URL when autoplay is turned off', async () => {
    const user = userEvent.setup();
    renderLayout('/search/play?q=loops#1');

    await user.click(await screen.findByRole('button', { name: 'disable autoplay' }));
    await user.click(screen.getByRole('button', { name: 'report video 2' }));

    expect(window.location.pathname).toBe('/search');
    expect(window.location.search).toBe('?q=loops');
    expect(window.location.hash).toBe('');
  });

  it('restores play=compilation and exact event on /v/ when autoplay is toggled off and back on at a later clip', async () => {
    const user = userEvent.setup();
    renderLayout('/v/legacy12345?source=search&q=loops&play=compilation&event=video-2');

    await user.click(await screen.findByRole('button', { name: 'disable autoplay' }));
    expect(window.location.pathname).toBe('/v/legacy12345');
    expect(window.location.search).toBe('?source=search&q=loops');

    await user.click(screen.getByRole('button', { name: 'enable autoplay on video 2' }));
    expect(window.location.pathname).toBe('/v/legacy12345');
    expect(window.location.search).toBe('?source=search&q=loops&play=compilation&event=video-2');
  });

  it('preserves the #event: exact-event anchor on /play routes when autoplay is toggled off and back on', async () => {
    const user = userEvent.setup();
    renderLayout('/search/play?q=loops#event:video-1');

    await user.click(await screen.findByRole('button', { name: 'disable autoplay' }));
    expect(window.location.pathname).toBe('/search');
    expect(window.location.search).toBe('?q=loops');
    expect(window.location.hash).toBe('');

    await user.click(screen.getByRole('button', { name: 'enable autoplay on video 2' }));
    expect(window.location.pathname).toBe('/search/play');
    expect(window.location.search).toBe('?q=loops');
    expect(window.location.hash).toBe('#event:video-2');
  });

  it('preserves the exact-event query param on /video/ routes when autoplay is toggled off and back on', async () => {
    const user = userEvent.setup();
    renderLayout('/video/abc123?source=search&q=loops&play=compilation&event=video-1');

    await user.click(await screen.findByRole('button', { name: 'disable autoplay' }));
    expect(window.location.pathname).toBe('/video/abc123');
    expect(window.location.search).toBe('?source=search&q=loops');

    await user.click(screen.getByRole('button', { name: 'enable autoplay on video 2' }));
    expect(window.location.pathname).toBe('/video/abc123');
    expect(window.location.search).toBe('?source=search&q=loops&play=compilation&event=video-2');
  });

});
