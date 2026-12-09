import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FullscreenFeed } from './FullscreenFeed';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';
import { initializeI18n } from '@/lib/i18n';

const mockSetGlobalMuted = vi.fn();
const mockSetVisibilitySuspended = vi.fn();
const mockUseVideoPrefetch = vi.fn();

vi.mock('@/hooks/useVideoPlayback', () => ({
  useVideoPlayback: () => ({
    globalMuted: true,
    setGlobalMuted: mockSetGlobalMuted,
    setVisibilitySuspended: mockSetVisibilitySuspended,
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

vi.mock('@/hooks/useShare', () => ({
  useShare: () => ({
    share: vi.fn(),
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
    onEnded,
    onPlaybackStarted,
  }: {
    video: { id: string };
    isActive: boolean;
    onEnded?: () => void;
    onPlaybackStarted?: () => void;
  }) => (
    <div data-testid={`fullscreen-item-${video.id}`} data-active={String(isActive)}>
      <textarea aria-label={`Comment on ${video.id}`} />
      <button type="button" onClick={onEnded}>
        end-{video.id}
      </button>
      <button type="button" onClick={onPlaybackStarted}>
        play-{video.id}
      </button>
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
    expect(onVideoChange).toHaveBeenLastCalledWith('video-a');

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
    expect(onVideoChange).toHaveBeenLastCalledWith('video-b');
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

  it('waits for each active clip to play before warming its neighbors', () => {
    const videos = [makeVideo('video-a'), makeVideo('video-b'), makeVideo('video-c')];
    render(<FullscreenFeed videos={videos} startIndex={0} onClose={vi.fn()} />);

    expect(mockUseVideoPrefetch).toHaveBeenLastCalledWith('video-a', videos, { prefetchVideos: false });
    fireEvent.click(screen.getByRole('button', { name: 'play-video-a' }));
    expect(mockUseVideoPrefetch).toHaveBeenLastCalledWith('video-a', videos, { prefetchVideos: true });

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(mockUseVideoPrefetch).toHaveBeenLastCalledWith('video-b', videos, { prefetchVideos: false });
    fireEvent.click(screen.getByRole('button', { name: 'play-video-b' }));
    expect(mockUseVideoPrefetch).toHaveBeenLastCalledWith('video-b', videos, { prefetchVideos: true });
  });
});
