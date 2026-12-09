import { useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppLayout } from './AppLayout';
import type { ParsedVideoData } from '@/types/video';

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

vi.mock('@/contexts/FullscreenFeedContext', () => ({
  useFullscreenFeed: () => ({
    state: {
      isOpen: true,
      videos: mockVideos,
      startIndex: 0,
    },
    exitFullscreen: mockExitFullscreen,
    onLoadMore: mockOnLoadMore,
    hasMore: false,
  }),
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
  onVideoChange?: (videoId: string) => void;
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

function MockFullscreenFeed({ videos, onClose, onVideoChange }: MockFullscreenFeedProps) {
  const lastReportedVideoIdRef = useRef<string>();

  useEffect(() => {
    const activeVideoId = videos[0]?.id;
    if (!activeVideoId || lastReportedVideoIdRef.current === activeVideoId) {
      return;
    }

    lastReportedVideoIdRef.current = activeVideoId;
    onVideoChange?.(activeVideoId);
  }, [onVideoChange, videos]);

  return (
    <div>
      <button type="button" onClick={onClose}>
        close fullscreen
      </button>
      <button type="button" onClick={() => onVideoChange?.('video-1')}>
        report video 1
      </button>
      <button type="button" onClick={() => onVideoChange?.('video-2')}>
        report video 2
      </button>
    </div>
  );
}

function renderLayout(path: string) {
  window.history.pushState(null, '', path);

  return render(
    <BrowserRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="*" element={<main>page content</main>} />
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
});
