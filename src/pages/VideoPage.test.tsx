import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import type { ContextType, HTMLAttributes, ReactNode } from 'react';
import { nip19 } from 'nostr-tools';
import VideoPage from './VideoPage';
import { VideoPlaybackContext } from '@/contexts/VideoPlaybackContext';
import { initializeI18n } from '@/lib/i18n';
import { notifyActiveVideoBuffering, resetVideoPreloader } from '@/lib/videoPreloader';

const { VIDEO_1_AUTHOR_PK, VIDEO_2_AUTHOR_PK, VIDEO_3_AUTHOR_PK, VIEWER_PK } = vi.hoisted(() => ({
  VIDEO_1_AUTHOR_PK: 'a'.repeat(64),
  VIDEO_2_AUTHOR_PK: 'b'.repeat(64),
  VIDEO_3_AUTHOR_PK: 'c'.repeat(64),
  VIEWER_PK: 'f'.repeat(64),
}));

const { mockNavigate, mockFetchNextFunnelcakePage, mockToast, mockUseVideoNavigation } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockFetchNextFunnelcakePage: vi.fn(),
  mockToast: vi.fn(),
  mockUseVideoNavigation: vi.fn(),
}));

const { openLoginDialogMock } = vi.hoisted(() => ({
  openLoginDialogMock: vi.fn(),
}));

const autoPlayPagination = vi.hoisted(() => ({ fetching: false }));

const { lastFunnelcakeOptions } = vi.hoisted(() => ({
  lastFunnelcakeOptions: {
    value: null as null | {
      videoId: string;
      isVideoVisible?: (video: { id: string; pubkey: string; vineId: string | null }) => boolean;
    },
  },
}));

// Counts VideoCard renders, to tell whether a playback change re-rendered the feed.
const { videoCardRenders } = vi.hoisted(() => ({ videoCardRenders: { count: 0 } }));

// Feed for auto-play paging tests. Like the real hook, it returns a new
// fetchNextPage function on every render.
const { autoPlayPagingFeed } = vi.hoisted(() => ({
  autoPlayPagingFeed: { count: 3 },
}));

const { publishAsyncMock, currentUser } = vi.hoisted(() => ({
  publishAsyncMock: vi.fn(),
  currentUser: { value: null as { pubkey: string } | null },
}));

vi.mock('@/hooks/useModeration', () => {
  const checkContent = () => ({ shouldFilter: false });
  return { useContentModeration: () => ({ checkContent }) };
});
vi.mock('@unhead/react', () => ({
  useSeoMeta: vi.fn(),
  useHead: vi.fn(),
}));

vi.mock('@/hooks/useSubdomainNavigate', () => ({
  useSubdomainNavigate: () => mockNavigate,
}));

vi.mock('@/hooks/useVideoByIdFunnelcake', () => ({
  useVideoByIdFunnelcake: (options: {
    videoId: string;
    pubkey?: string;
    query?: string;
    featuredTabId?: string;
    isVideoVisible?: (video: { id: string; pubkey: string; vineId: string | null }) => boolean;
  }) => {
    lastFunnelcakeOptions.value = options;
    const videos = [
      {
        id: 'video-1',
        pubkey: VIDEO_1_AUTHOR_PK,
        kind: 34236,
        createdAt: 1,
        content: 'one',
        videoUrl: 'https://example.com/1.mp4',
        vineId: null,
        hashtags: [],
        reposts: [],
      },
      {
        id: 'video-2',
        pubkey: VIDEO_2_AUTHOR_PK,
        kind: 34236,
        createdAt: 2,
        content: 'two',
        videoUrl: 'https://example.com/2.mp4',
        vineId: 'vine-two',
        hashtags: [],
        reposts: [],
      },
      {
        id: 'video-3',
        pubkey: VIDEO_3_AUTHOR_PK,
        kind: 34236,
        createdAt: 3,
        content: 'three',
        videoUrl: 'https://example.com/3.mp4',
        vineId: 'vine-three',
        hashtags: [],
        reposts: [],
      },
    ];

    const recapFixture = [
      { id: 'normal-recap', kind: 34235, hashtags: [], hasYearInReviewTag: true },
      { id: 'short-recap', kind: 34236, hashtags: [], hasYearInReviewTag: true },
      { id: 'normal-post', kind: 34235, hashtags: ['yearinreview'] },
    ].find((candidate) => candidate.id === options.videoId);
    const video = recapFixture
      ? { ...videos[0], ...recapFixture, vineId: recapFixture.id }
      : (videos.find((v) => v.id === options.videoId) ?? videos[1]);

    if (options.query === 'auto-play-error') {
      return {
        video,
        videos,
        windowOffset: 0,
        fetchedCount: videos.length,
        hasNextPage: true,
        isFetchingNextPage: autoPlayPagination.fetching,
        fetchNextPage: mockFetchNextFunnelcakePage,
        isLoading: false,
        error: null,
      };
    }

    if (options.query === 'twerking' || options.pubkey === 'e'.repeat(64)) {
      return {
        video,
        videos,
        featuredNavigationState: 'not-featured',
        featuredTab: null,
        windowOffset: 0,
        fetchedCount: videos.length,
        hasNextPage: false,
        isFetchingNextPage: false,
        fetchNextPage: vi.fn(),
        isLoading: false,
        error: null,
      };
    }

    if (options.query === 'scroll-window') {
      const scrollVideos = Array.from({ length: 12 }, (_, index) => ({
        id: `scroll-video-${index + 1}`,
        pubkey: VIDEO_2_AUTHOR_PK,
        kind: 34236,
        createdAt: index + 1,
        content: `scroll ${index + 1}`,
        videoUrl: `https://example.com/scroll-${index + 1}.mp4`,
        vineId: `scroll-vine-${index + 1}`,
        hashtags: [],
        reposts: [],
      }));

      return {
        video: scrollVideos[0],
        videos: scrollVideos,
        featuredNavigationState: 'not-featured',
        featuredTab: null,
        windowOffset: 0,
        fetchedCount: scrollVideos.length,
        hasNextPage: false,
        isFetchingNextPage: false,
        fetchNextPage: mockFetchNextFunnelcakePage,
        isLoading: false,
        error: null,
      };
    }

    if (options.query === 'autoplay-paging') {
      const pagingVideos = Array.from({ length: autoPlayPagingFeed.count }, (_, index) => ({
        id: `ap-${index + 1}`,
        pubkey: VIDEO_2_AUTHOR_PK,
        kind: 34236,
        createdAt: index + 1,
        content: `auto-play ${index + 1}`,
        videoUrl: `https://example.com/ap-${index + 1}.mp4`,
        vineId: `ap-vine-${index + 1}`,
        hashtags: [],
        reposts: [],
      }));

      return {
        video: pagingVideos[0],
        videos: pagingVideos,
        featuredNavigationState: 'not-featured',
        featuredTab: null,
        windowOffset: 0,
        fetchedCount: pagingVideos.length,
        hasNextPage: true,
        isFetchingNextPage: false,
        fetchNextPage: () => mockFetchNextFunnelcakePage(),
        isLoading: false,
        error: null,
      };
    }

    if (options.query === 'scroll-fetch') {
      const scrollVideos = Array.from({ length: 10 }, (_, index) => ({
        id: `fetch-video-${index + 1}`,
        pubkey: VIDEO_2_AUTHOR_PK,
        kind: 34236,
        createdAt: index + 1,
        content: `fetch ${index + 1}`,
        videoUrl: `https://example.com/fetch-${index + 1}.mp4`,
        vineId: `fetch-vine-${index + 1}`,
        hashtags: [],
        reposts: [],
      }));

      return {
        video: scrollVideos[0],
        videos: scrollVideos,
        featuredNavigationState: 'not-featured',
        featuredTab: null,
        windowOffset: 0,
        fetchedCount: scrollVideos.length,
        hasNextPage: true,
        isFetchingNextPage: false,
        fetchNextPage: mockFetchNextFunnelcakePage,
        isLoading: false,
        error: null,
      };
    }

    if (options.query === 'scroll-error') {
      const scrollVideos = Array.from({ length: 10 }, (_, index) => ({
        id: `error-video-${index + 1}`,
        pubkey: VIDEO_2_AUTHOR_PK,
        kind: 34236,
        createdAt: index + 1,
        content: `error ${index + 1}`,
        videoUrl: `https://example.com/error-${index + 1}.mp4`,
        vineId: `error-vine-${index + 1}`,
        hashtags: [],
        reposts: [],
      }));

      return {
        video: scrollVideos[0],
        videos: scrollVideos,
        featuredNavigationState: 'not-featured',
        featuredTab: null,
        windowOffset: 0,
        fetchedCount: scrollVideos.length,
        hasNextPage: true,
        isFetchingNextPage: false,
        fetchNextPage: mockFetchNextFunnelcakePage,
        isLoading: false,
        error: null,
      };
    }

    if (options.query === 'scroll-done') {
      const scrollVideos = Array.from({ length: 11 }, (_, index) => ({
        id: `done-video-${index + 1}`,
        pubkey: VIDEO_2_AUTHOR_PK,
        kind: 34236,
        createdAt: index + 1,
        content: `done ${index + 1}`,
        videoUrl: `https://example.com/done-${index + 1}.mp4`,
        vineId: `done-vine-${index + 1}`,
        hashtags: [],
        reposts: [],
      }));

      return {
        video: scrollVideos[0],
        videos: scrollVideos,
        featuredNavigationState: 'not-featured',
        featuredTab: null,
        windowOffset: 0,
        fetchedCount: scrollVideos.length,
        hasNextPage: false,
        isFetchingNextPage: false,
        fetchNextPage: vi.fn(),
        isLoading: false,
        error: null,
      };
    }

    if (options.query === 'filtered-index') {
      return {
        video: {
          ...videos[0],
          navigationIndex: 5,
        },
        videos: [
          {
            ...videos[0],
            navigationIndex: 5,
          },
          {
            ...videos[1],
            navigationIndex: 7,
          },
        ],
        featuredNavigationState: 'not-featured',
        featuredTab: null,
        windowOffset: 4,
        fetchedCount: 3,
        hasNextPage: false,
        isFetchingNextPage: false,
        fetchNextPage: vi.fn(),
        isLoading: false,
        error: null,
      };
    }

    if (options.featuredTabId === 'ft_1234abcd') {
      mockFetchNextFunnelcakePage.mockResolvedValueOnce([videos[1], videos[2]]);

      return {
        video: videos[1],
        videos: [videos[1]],
        featuredNavigationState: 'ok',
        featuredTab: { id: 'ft_1234abcd', slug: 'seasonal-theme', label: 'Seasonal' },
        windowOffset: 1,
        fetchedCount: 1,
        hasNextPage: true,
        isFetchingNextPage: false,
        fetchNextPage: mockFetchNextFunnelcakePage,
        isLoading: false,
        error: null,
      };
    }

    if (options.query === 'nav-during-fetch') {
      // Next video is already loaded, but a background scroll fetch is in flight.
      return {
        video: videos[0],
        videos,
        featuredNavigationState: 'not-featured',
        featuredTab: null,
        windowOffset: 0,
        fetchedCount: videos.length,
        hasNextPage: true,
        isFetchingNextPage: true,
        fetchNextPage: mockFetchNextFunnelcakePage,
        isLoading: false,
        error: null,
      };
    }

    if (options.featuredTabId === 'ft_slow' || options.featuredTabId === 'ft_empty') {
      return {
        video: videos[1],
        videos: [videos[1]],
        featuredNavigationState: 'ok',
        featuredTab: { id: options.featuredTabId, slug: 'seasonal-theme', label: 'Seasonal' },
        windowOffset: 1,
        fetchedCount: 1,
        hasNextPage: true,
        isFetchingNextPage: false,
        fetchNextPage: mockFetchNextFunnelcakePage,
        isLoading: false,
        error: null,
      };
    }

    if (options.featuredTabId === 'ft_unavailable') {
      return {
        video: videos[1],
        videos: null,
        featuredNavigationState: 'tab-unavailable',
        featuredTab: null,
        windowOffset: 0,
        fetchedCount: 0,
        hasNextPage: false,
        isFetchingNextPage: false,
        fetchNextPage: vi.fn(),
        isLoading: false,
        error: null,
      };
    }

    // The URL tab is gone, but a *different* featured tab is eligible now — the
    // shape useFeaturedTab actually returns when one editorial window closes and
    // the next opens.
    if (options.featuredTabId === 'ft_unavailable_superseded') {
      return {
        video: videos[1],
        videos: null,
        featuredNavigationState: 'tab-unavailable',
        featuredTab: { id: 'ft_successor', slug: 'successor-tab', label: 'Successor' },
        windowOffset: 0,
        fetchedCount: 0,
        hasNextPage: false,
        isFetchingNextPage: false,
        fetchNextPage: vi.fn(),
        isLoading: false,
        error: null,
      };
    }

    if (options.featuredTabId === 'ft_out_of_range') {
      return {
        video: videos[1],
        videos: null,
        featuredNavigationState: 'target-out-of-range',
        featuredTab: { id: 'ft_out_of_range', slug: 'live-tab', label: 'Live Tab' },
        windowOffset: 0,
        fetchedCount: 12,
        hasNextPage: true,
        isFetchingNextPage: false,
        fetchNextPage: vi.fn(),
        isLoading: false,
        error: null,
      };
    }

    return {
      video: options.videoId === 'relay-recap' ? null : video,
      videos: null,
      featuredNavigationState: 'not-featured',
      featuredTab: null,
      windowOffset: 0,
      fetchedCount: 0,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      isLoading: false,
      error: null,
    };
  },
}));

vi.mock('@/hooks/useVideoNavigation', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useVideoNavigation')>('@/hooks/useVideoNavigation');

  return {
    ...actual,
    useVideoNavigation: mockUseVideoNavigation,
  };
});

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({
    data: { metadata: { display_name: 'Author' } },
  }),
}));

vi.mock('@/hooks/useBatchedVideoInteractions', () => ({
  useBatchedVideoInteractions: () => ({
    interactions: likeHooks.batched,
  }),
}));

vi.mock('@/hooks/useNostrPublish', () => ({
  useNostrPublish: () => ({
    mutateAsync: publishAsyncMock,
  }),
}));

vi.mock('@/hooks/usePublishVideo', () => ({
  useRepostVideo: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: currentUser.value,
  }),
}));

const likeHooks = vi.hoisted(() => ({
  toggleLike: vi.fn(),
  batched: new Map<string, unknown>(),
  own: undefined as unknown,
  likeDelta: 0,
}));
vi.mock('@/hooks/useVideoSocialMetrics', () => ({
  useVideoSocialMetrics: () => ({
    data: { likeCount: likeHooks.likeDelta },
  }),
  useVideoUserInteractions: () => ({ data: likeHooks.own }),
}));
vi.mock('@/hooks/useOptimisticLike', () => ({
  useOptimisticLike: () => ({ toggleLike: likeHooks.toggleLike }),
}));

vi.mock('@tanstack/react-query', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  return {
    ...actual,
    useQueryClient: () => ({
      getQueryData: vi.fn(),
      setQueryData: vi.fn(),
      invalidateQueries: vi.fn(),
    }),
  };
});

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({
    toast: mockToast,
  }),
}));

vi.mock('@/contexts/LoginDialogContext', () => ({
  useLoginDialog: () => ({
    isOpen: false,
    openLoginDialog: openLoginDialogMock,
    closeLoginDialog: vi.fn(),
  }),
}));

vi.mock('@/components/VideoCard', () => ({
  VideoCard: ({
    video,
    onLike,
    onRepost,
    onPlaybackStarted,
    onEnded,
    loopPlayback,
    prepareMedia,
    maxPlaybackDuration,
    isLiked,
    likeCount,
  }: {
    video: { id: string };
    onLike?: () => void;
    onRepost?: () => void;
    onPlaybackStarted?: () => void;
    onEnded?: () => void;
    loopPlayback?: boolean;
    prepareMedia?: boolean;
    maxPlaybackDuration?: number;
    isLiked?: boolean;
    likeCount?: number;
  }) => {
    videoCardRenders.count += 1;
    return (
    <div
      data-testid="video-card"
      data-video-id={video.id}
      data-loop-playback={String(loopPlayback ?? true)}
      data-prepare-media={String(Boolean(prepareMedia))}
      data-max-playback={String(maxPlaybackDuration ?? 'default')}
      data-is-liked={String(Boolean(isLiked))}
      data-like-count={String(likeCount ?? 0)}
    >
      {video.id}
      <button aria-label="Like video" onClick={onLike} />
      <button aria-label="Repost video" onClick={onRepost} />
      <button aria-label="Start video" onClick={onPlaybackStarted} />
      <button aria-label={`End ${video.id}`} onClick={onEnded} />
    </div>
    );
  },
}));

vi.mock('@/components/MoreFromCreator', () => ({
  MoreFromCreator: ({ video }: { video: { id: string } }) => <p>More like {video.id}</p>,
}));
vi.mock('@/components/MobileAppLink', () => ({ MobileAppLink: () => <a href="/download">Get Divine</a> }));

vi.mock('@/components/ui/card', () => ({
  Card: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  CardContent: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
}));

vi.mock('@/components/ui/skeleton', () => ({
  Skeleton: (props: HTMLAttributes<HTMLDivElement>) => <div {...props} />,
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: HTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
}));

vi.mock('react-infinite-scroll-component', () => ({
  default: ({
    children,
    dataLength,
    hasMore,
    next,
    endMessage,
  }: {
    children: ReactNode;
    dataLength: number;
    hasMore: boolean;
    next: () => void | Promise<void>;
    endMessage?: ReactNode;
  }) => (
    <div data-testid="infinite-scroll" data-length={dataLength} data-has-more={String(hasMore)}>
      <button type="button" onClick={() => void next()}>
        Load more
      </button>
      {children}
      {!hasMore && endMessage}
    </div>
  ),
}));

function renderPage(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/video/:id" element={<VideoPage />} />
      </Routes>
    </MemoryRouter>
  );
}

type PlaybackContextValue = NonNullable<ContextType<typeof VideoPlaybackContext>>;

function makePlayback(overrides: Partial<PlaybackContextValue> = {}): PlaybackContextValue {
  const activeVideoId = overrides.activeVideoId ?? 'video-1';
  return {
    activeVideoId,
    userPausedVideoId: null,
    getActiveVideoId: () => activeVideoId,
    setActiveVideo: vi.fn(),
    handOffPlayback: vi.fn().mockReturnValue(true),
    setUserPaused: vi.fn(),
    registerVideo: vi.fn(),
    unregisterVideo: vi.fn(),
    updateVideoVisibility: vi.fn(),
    setVisibilitySuspended: vi.fn(),
    globalMuted: false,
    setGlobalMuted: vi.fn(),
    ...overrides,
  };
}

function pageWithPlayback(path: string, playback: PlaybackContextValue) {
  return (
    <VideoPlaybackContext.Provider value={playback}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/video/:id" element={<VideoPage />} />
        </Routes>
      </MemoryRouter>
    </VideoPlaybackContext.Provider>
  );
}

/** Lets a test publish a new playback value without re-rendering the router tree. */
function PlaybackHarness({ initial, publish, children }: {
  initial: PlaybackContextValue;
  publish: { current: (value: PlaybackContextValue) => void };
  children: ReactNode;
}) {
  const [value, setValue] = useState(initial);
  publish.current = setValue;
  return <VideoPlaybackContext.Provider value={value}>{children}</VideoPlaybackContext.Provider>;
}

describe('VideoPage', () => {
  afterEach(() => {
    resetVideoPreloader();
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    likeHooks.batched = new Map();
    likeHooks.own = undefined;
    likeHooks.likeDelta = 0;
    Element.prototype.scrollIntoView = vi.fn();
    mockFetchNextFunnelcakePage.mockReset();
    autoPlayPagination.fetching = false;
    mockToast.mockReset();
    autoPlayPagingFeed.count = 3;
    mockUseVideoNavigation.mockReturnValue({
      context: null,
      currentVideo: null,
      videos: null,
      hasNext: false,
      hasPrevious: false,
      goToNext: vi.fn(),
      goToPrevious: vi.fn(),
      isLoading: false,
    });
    currentUser.value = null;
    publishAsyncMock.mockResolvedValue({ id: 'like-event-id' });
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

  it.each([
    { kind: 34235, id: 'normal-recap', expected: '89' },
    { kind: 34236, id: 'short-recap', expected: 'default' },
    { kind: 34235, id: 'normal-post', expected: 'default' },
  ])('raises the playback limit to the recap maximum only for qualifying direct video $id', ({ kind, id, expected }) => {
    const reference = nip19.naddrEncode({ kind, identifier: id, pubkey: VIDEO_1_AUTHOR_PK });
    renderPage(`/video/${reference}`);

    expect(screen.getByTestId('video-card')).toHaveTextContent(id);
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-max-playback', expected);
  });

  it('keeps the feed limit for a recap opened from a feed', () => {
    const reference = nip19.naddrEncode({ kind: 34235, identifier: 'normal-recap', pubkey: VIDEO_1_AUTHOR_PK });
    renderPage(`/video/${reference}?source=profile&pubkey=${VIDEO_1_AUTHOR_PK}&index=0`);

    expect(screen.getByTestId('video-card')).toHaveTextContent('normal-recap');
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-max-playback', 'default');
  });

  it('keeps the feed limit for a recap opened from restorations while that feed is off', ({ onTestFinished }) => {
    onTestFinished(() => { vi.unstubAllEnvs(); });
    vi.stubEnv('VITE_POPULAR_RESTORATIONS_ENABLED', 'false');
    const reference = nip19.naddrEncode({ kind: 34235, identifier: 'normal-recap', pubkey: VIDEO_1_AUTHOR_PK });
    renderPage(`/video/${reference}?source=restorations`);

    expect(screen.getByTestId('video-card')).toHaveTextContent('normal-recap');
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-max-playback', 'default');
  });

  it('raises the playback limit for a tagged relay recap when the detail API misses', () => {
    const identifier = 'relay-recap';
    const event = {
      id: 'd'.repeat(64),
      kind: 34235,
      pubkey: VIDEO_1_AUTHOR_PK,
      content: '',
      tags: [['d', identifier], ['t', 'yearinreview']],
    };
    mockUseVideoNavigation.mockReturnValue({
      currentVideo: {
        ...event,
        vineId: identifier,
        createdAt: 1,
        videoUrl: 'https://example.com/recap.mp4',
        hashtags: [],
        reposts: [],
        originalEvent: event,
      },
      videos: null,
      isLoading: false,
    });
    const reference = nip19.naddrEncode({ kind: event.kind, identifier, pubkey: event.pubkey });
    renderPage(`/video/${reference}`);

    expect(screen.getByTestId('video-card')).toHaveTextContent(event.id);
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-max-playback', '89');
  });

  it.each(['literal%2Fid', 'folder/clip'])('looks up the exact coordinate d tag %s', (identifier) => {
    renderPage(`/video/34236:${VIDEO_2_AUTHOR_PK}:${encodeURIComponent(identifier)}`);

    expect(lastFunnelcakeOptions.value).toMatchObject({
      videoId: identifier,
      routeTarget: { address: { dTag: identifier } },
    });
  });

  it('offers the app below a direct video only after playback', () => {
    renderPage('/video/video-2');
    expect(screen.queryByRole('link', { name: 'Get Divine' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start video' }));
    expect(screen.getByRole('link', { name: 'Get Divine' })).toBeInTheDocument();
  });

  it('offers more from the creator below a video opened from a direct link', () => {
    renderPage('/video/video-2');
    expect(screen.getByText('More like video-2')).toBeInTheDocument();
  });

  it('scrolls to the chosen video each time a feed is opened from a single video', async () => {
    const feedUrl = (index: number) => `/video/scroll-video-${index}?source=search&q=scroll-window&index=${index - 1}`;
    const Controls = () => {
      const navigate = useNavigate();
      return <><Link to={feedUrl(2)}>Second</Link><Link to={feedUrl(3)}>Third</Link><button onClick={() => navigate(-1)}>Back</button></>;
    };
    render(
      <MemoryRouter initialEntries={['/video/video-2']}>
        <Controls />
        <Routes><Route path="/video/:id" element={<VideoPage />} /></Routes>
      </MemoryRouter>,
    );
    const scroll = vi.mocked(Element.prototype.scrollIntoView);

    fireEvent.click(screen.getByText('Second'));
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' }));
    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByText('More like video-2')).toBeInTheDocument();
    scroll.mockClear();

    fireEvent.click(screen.getByText('Third'));
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' }));
  });

  it('leaves the creator section out when the video is part of a feed', () => {
    renderPage('/video/scroll-video-1?source=search&q=scroll-window&index=0');
    expect(screen.queryByText(/^More like /)).not.toBeInTheDocument();
  });

  it('keeps the app link under the first played video while scrolling', async () => {
    renderPage('/video/scroll-video-1?source=search&q=scroll-window&index=0');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Start video' }).length).toBeGreaterThan(1));
    const [firstStart, secondStart] = screen.getAllByRole('button', { name: 'Start video' });

    fireEvent.click(firstStart);
    fireEvent.click(secondStart);

    const links = screen.getAllByRole('link', { name: 'Get Divine' });
    expect(links).toHaveLength(1);
    expect(within(links[0].parentElement!).getByTestId('video-card')).toHaveTextContent(/^scroll-video-1$/);
  });

  it('navigates through bounded search results while preserving search params', () => {
    renderPage('/video/video-2?source=search&q=twerking&sort=top&index=1');

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });

    expect(mockNavigate).toHaveBeenCalledTimes(1);
    const [target] = mockNavigate.mock.calls[0] ?? [];
    expect(target).toBeTypeOf('string');

    const url = new URL(String(target), 'https://divine.video');
    expect(url.pathname).toBe('/video/video-3');
    expect(url.searchParams.get('source')).toBe('search');
    expect(url.searchParams.get('q')).toBe('twerking');
    expect(url.searchParams.get('sort')).toBe('top');
    expect(url.searchParams.get('index')).toBe('2');
  });

  it('skips hidden videos during context navigation while preserving source indices', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify(['video-2']));
    renderPage('/video/video-1?source=search&q=twerking&sort=top&index=0');

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });

    expect(mockNavigate).toHaveBeenCalledWith('/video/video-3?source=search&q=twerking&sort=top&index=2');
  });

  it('navigates on from a video opened by its author-named route', () => {
    renderPage(`/video/34236:${VIDEO_2_AUTHOR_PK}:vine-two?source=search&q=twerking&sort=top&index=1`);

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });

    expect(mockNavigate).toHaveBeenCalledWith('/video/video-3?source=search&q=twerking&sort=top&index=2');
  });

  it('keeps a hidden video opened by its author-named route visible, but not a same-d-tag video by someone else', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify(['video-2', 'other-video']));
    renderPage(`/video/34236:${VIDEO_2_AUTHOR_PK}:vine-two`);

    const isVideoVisible = lastFunnelcakeOptions.value?.isVideoVisible;
    expect(lastFunnelcakeOptions.value?.videoId).toBe('vine-two');
    expect(isVideoVisible?.({ id: 'video-2', pubkey: VIDEO_2_AUTHOR_PK, vineId: 'vine-two' })).toBe(true);
    expect(isVideoVisible?.({ id: 'other-video', pubkey: VIDEO_3_AUTHOR_PK, vineId: 'vine-two' })).toBe(false);
  });

  it('retains a hidden video explicitly opened by its direct link', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify(['video-2']));
    renderPage('/video/video-2');

    expect(screen.getByTestId('video-card')).toHaveTextContent('video-2');
  });

  it('warms neighbors when the active clip can no longer play', async () => {
    const { VideoPlaybackContext } = await import('@/contexts/VideoPlaybackContext');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    notifyActiveVideoBuffering('video-1', true);
    const playback = { activeVideoId: 'video-1' } as ContextType<typeof VideoPlaybackContext>;
    render(
      <VideoPlaybackContext.Provider value={playback}>
        <MemoryRouter initialEntries={['/video/video-1?source=search&q=twerking&sort=top&index=0']}>
          <Routes>
            <Route path="/video/:id" element={<VideoPage />} />
          </Routes>
        </MemoryRouter>
      </VideoPlaybackContext.Provider>
    );
    await waitFor(() => expect(screen.getByText('video-3')).toBeInTheDocument());
    expect(fetchSpy).not.toHaveBeenCalledWith('https://example.com/2.mp4', expect.anything());

    notifyActiveVideoBuffering('video-1', false);

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith('https://example.com/2.mp4', expect.anything()));
  });

  it('omits hidden neighbors from the context scrolling feed', async () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify(['video-2']));
    renderPage('/video/video-1?source=search&q=twerking&sort=top&index=0');

    await waitFor(() => expect(screen.getByText('video-3')).toBeInTheDocument());
    expect(screen.queryByText('video-2')).not.toBeInTheDocument();
    expect(screen.getByText('video-1')).toBeInTheDocument();
  });

  it('fetches the next featured page at the boundary while preserving featured params', async () => {
    renderPage('/video/video-2?source=featured&featuredTabId=ft_1234abcd&index=1');

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledTimes(1);
    });
    expect(mockFetchNextFunnelcakePage).toHaveBeenCalledTimes(1);

    const [target] = mockNavigate.mock.calls[0] ?? [];
    const url = new URL(String(target), 'https://divine.video');
    expect(url.pathname).toBe('/video/video-3');
    expect(url.searchParams.get('source')).toBe('featured');
    expect(url.searchParams.get('featuredTabId')).toBe('ft_1234abcd');
    expect(url.searchParams.get('index')).toBe('2');
  });

  it('rewrites onward navigation to trending when a featured tab is unavailable', async () => {
    mockUseVideoNavigation.mockReturnValue({
      context: { source: 'trending' },
      currentVideo: {
        id: 'video-2',
        pubkey: VIDEO_2_AUTHOR_PK,
        kind: 34236,
        createdAt: 2,
        content: 'two',
        videoUrl: 'https://example.com/2.mp4',
        vineId: 'vine-two',
        hashtags: [],
        reposts: [],
      },
      videos: [
        {
          id: 'video-2',
          pubkey: VIDEO_2_AUTHOR_PK,
          kind: 34236,
          createdAt: 2,
          content: 'two',
          videoUrl: 'https://example.com/2.mp4',
          vineId: 'vine-two',
          hashtags: [],
          reposts: [],
        },
        {
          id: 'video-3',
          pubkey: VIDEO_3_AUTHOR_PK,
          kind: 34236,
          createdAt: 3,
          content: 'three',
          videoUrl: 'https://example.com/3.mp4',
          vineId: 'vine-three',
          hashtags: [],
          reposts: [],
        },
      ],
      hasNext: true,
      hasPrevious: false,
      goToNext: vi.fn(),
      goToPrevious: vi.fn(),
      isLoading: false,
    });

    renderPage('/video/video-2?source=featured&featuredTabId=ft_unavailable&index=1');

    expect(mockUseVideoNavigation).toHaveBeenCalledWith('video-2', {
      routeTarget: { lookupId: 'video-2', address: null },
      enabled: true,
      context: { source: 'trending' },
      address: null,
    });
    expect(screen.getByText("That featured tab wrapped. Here's trending.")).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledTimes(1);
    });

    const [target] = mockNavigate.mock.calls[0] ?? [];
    const url = new URL(String(target), 'https://divine.video');
    expect(url.pathname).toBe('/video/video-3');
    expect(url.searchParams.get('source')).toBe('trending');
    expect(url.searchParams.has('featuredTabId')).toBe(false);
  });

  it('does not send the trending fallback back to a successor featured tab', () => {
    const videoTwo = {
      id: 'video-2',
      pubkey: VIDEO_2_AUTHOR_PK,
      kind: 34236,
      createdAt: 2,
      content: 'two',
      videoUrl: 'https://example.com/2.mp4',
      vineId: 'vine-two',
      hashtags: [],
      reposts: [],
    };

    mockUseVideoNavigation.mockReturnValue({
      context: { source: 'trending' },
      currentVideo: videoTwo,
      videos: [videoTwo],
      hasNext: false,
      hasPrevious: false,
      goToNext: vi.fn(),
      goToPrevious: vi.fn(),
      isLoading: false,
    });

    renderPage('/video/video-2?source=featured&featuredTabId=ft_unavailable_superseded&index=1');

    expect(screen.getByText("That featured tab wrapped. Here's trending.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /trending/i }));

    // The link reads "Trending", so it must not land on the unrelated featured
    // tab that happens to be eligible now.
    expect(mockNavigate).not.toHaveBeenCalledWith('/discovery/successor-tab');
    expect(mockNavigate).toHaveBeenCalledWith(-1);
  });

  it('stops featured neighbor navigation when the target is outside the live tab window', () => {
    renderPage('/video/video-2?source=featured&featuredTabId=ft_out_of_range');

    expect(mockUseVideoNavigation).toHaveBeenCalledWith('video-2', {
      routeTarget: { lookupId: 'video-2', address: null },
      enabled: false,
      context: expect.objectContaining({
        source: 'featured',
        featuredTabId: 'ft_out_of_range',
      }),
      address: null,
    });
    expect(screen.getByText('This video is still here, but it is not in the loaded tab window anymore.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to Live Tab' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /next video/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Live Tab' }));

    expect(mockNavigate).toHaveBeenCalledWith('/discovery/live-tab');
  });

  it('advances infinite-scroll data length when widening the rendered window', async () => {
    renderPage('/video/scroll-video-1?source=search&q=scroll-window&index=0');

    const scroll = screen.getByTestId('infinite-scroll');
    expect(scroll).toHaveAttribute('data-length', '22');
    expect(scroll).toHaveAttribute('data-has-more', 'true');

    fireEvent.click(screen.getByRole('button', { name: /load more/i }));

    await waitFor(() => {
      expect(screen.getByTestId('infinite-scroll')).toHaveAttribute('data-length', '24');
    });
    expect(mockFetchNextFunnelcakePage).not.toHaveBeenCalled();
  });

  it('advances scroll progress even when the expanded window contains only hidden videos', async () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify(['scroll-video-11', 'scroll-video-12']));
    renderPage('/video/scroll-video-1?source=search&q=scroll-window&index=0');

    expect(screen.getByTestId('infinite-scroll')).toHaveAttribute('data-length', '22');
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));

    await waitFor(() => expect(screen.getByTestId('infinite-scroll')).toHaveAttribute('data-length', '24'));
  });

  it('has an explicit paging action when a partially hidden window is too short to scroll', async () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify(Array.from({ length: 9 }, (_, index) => `scroll-video-${index + 2}`)));
    renderPage('/video/scroll-video-1?source=search&q=scroll-window&index=0');
    fireEvent.click(screen.getByRole('button', { name: /go to next page/i }));
    await waitFor(() => expect(screen.getByTestId('infinite-scroll')).toHaveAttribute('data-length', '24'));
  });

  it('preserves the default context-feed controls when hiding removed no videos', () => {
    renderPage('/video/scroll-video-1?source=search&q=scroll-window&index=0');
    expect(screen.queryByRole('button', { name: /go to next page/i })).not.toBeInTheDocument();
  });

  it('fetches the next Funnelcake page when the rendered window is exhausted', async () => {
    mockFetchNextFunnelcakePage.mockResolvedValueOnce([]);

    renderPage('/video/fetch-video-1?source=search&q=scroll-fetch&index=0');

    const scroll = screen.getByTestId('infinite-scroll');
    expect(scroll).toHaveAttribute('data-length', '20');
    expect(scroll).toHaveAttribute('data-has-more', 'true');

    fireEvent.click(screen.getByRole('button', { name: /load more/i }));

    await waitFor(() => {
      expect(mockFetchNextFunnelcakePage).toHaveBeenCalledTimes(1);
    });
  });

  it('shows feedback when a scroll-triggered Funnelcake page fails', async () => {
    mockFetchNextFunnelcakePage.mockRejectedValueOnce(new Error('network down'));

    renderPage('/video/error-video-1?source=search&q=scroll-error&index=0');

    fireEvent.click(screen.getByRole('button', { name: /load more/i }));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
        description: "Couldn't load more videos. Try again?",
        variant: 'destructive',
      }));
    });
  });

  it('shows an end message when the loaded feed has no more rows or pages', () => {
    renderPage('/video/done-video-9?source=search&q=scroll-done&index=8');

    expect(screen.getByTestId('infinite-scroll')).toHaveAttribute('data-has-more', 'false');
    expect(screen.getByText("That's the whole haul.")).toBeInTheDocument();
  });

  it('uses the server navigation index carried by filtered Funnelcake pages', async () => {
    renderPage('/video/video-1?source=search&q=filtered-index&index=5');

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledTimes(1);
    });

    const [target] = mockNavigate.mock.calls[0] ?? [];
    const url = new URL(String(target), 'https://divine.video');
    expect(url.pathname).toBe('/video/video-2');
    expect(url.searchParams.get('index')).toBe('7');
  });

  it('navigates to an already-loaded next video while a page fetch is in flight', async () => {
    renderPage('/video/video-1?source=search&q=nav-during-fetch&index=0');

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledTimes(1);
    });
    // The next video was already loaded, so no extra page fetch is needed.
    expect(mockFetchNextFunnelcakePage).not.toHaveBeenCalled();
  });

  it('ignores repeated next navigation while a boundary fetch is in flight', async () => {
    let resolveNextPage: (videos: Array<{ id: string; pubkey: string; kind: number; createdAt: number; content: string; videoUrl: string; vineId: string | null; hashtags: string[]; reposts: unknown[] }>) => void;
    mockFetchNextFunnelcakePage.mockImplementationOnce(() => new Promise(resolve => {
      resolveNextPage = resolve;
    }));

    renderPage('/video/video-2?source=featured&featuredTabId=ft_slow&index=1');

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });

    expect(mockFetchNextFunnelcakePage).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();

    resolveNextPage!([{
      id: 'video-2',
      pubkey: VIDEO_2_AUTHOR_PK,
      kind: 34236,
      createdAt: 2,
      content: 'two',
      videoUrl: 'https://example.com/2.mp4',
      vineId: 'vine-two',
      hashtags: [],
      reposts: [],
    }, {
      id: 'video-3',
      pubkey: VIDEO_3_AUTHOR_PK,
      kind: 34236,
      createdAt: 3,
      content: 'three',
      videoUrl: 'https://example.com/3.mp4',
      vineId: 'vine-three',
      hashtags: [],
      reposts: [],
    }]);

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledTimes(1);
    });
  });

  it('shows feedback when a visible next page produces no next video', async () => {
    mockFetchNextFunnelcakePage.mockResolvedValueOnce([{
      id: 'video-2',
      pubkey: VIDEO_2_AUTHOR_PK,
      kind: 34236,
      createdAt: 2,
      content: 'two',
      videoUrl: 'https://example.com/2.mp4',
      vineId: 'vine-two',
      hashtags: [],
      reposts: [],
    }]);

    renderPage('/video/video-2?source=featured&featuredTabId=ft_empty&index=1');

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
        description: "Couldn't load the next video. Try again?",
        variant: 'destructive',
      }));
    });
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('opens the login dialog when a signed-out viewer likes or reposts', () => {
    renderPage('/video/video-2');

    fireEvent.click(screen.getByRole('button', { name: /like video/i }));
    expect(openLoginDialogMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /repost video/i }));
    expect(openLoginDialogMock).toHaveBeenCalledTimes(2);
  });

  it('hands a like to the shared like button, with what the page knows about the video', () => {
    currentUser.value = { pubkey: VIEWER_PK };
    const known = { hasLiked: true, likeEventId: 'earlier-like', hasReposted: false, repostEventId: null };
    likeHooks.batched = new Map([['video-2', known]]);

    renderPage('/video/video-2');
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-is-liked', 'true');
    fireEvent.click(screen.getByRole('button', { name: /like video/i }));

    expect(likeHooks.toggleLike).toHaveBeenCalledWith({
      videoId: 'video-2',
      videoPubkey: VIDEO_2_AUTHOR_PK,
      vineId: 'vine-two',
      userPubkey: VIEWER_PK,
      knownInteractions: known,
    });
  });

  it('passes an unread like state on as unknown, not as "not liked"', () => {
    currentUser.value = { pubkey: VIEWER_PK };

    renderPage('/video/video-1');
    fireEvent.click(screen.getByRole('button', { name: /like video/i }));

    expect(likeHooks.toggleLike).toHaveBeenCalledWith(expect.objectContaining({
      videoId: 'video-1', knownInteractions: undefined,
    }));
  });

  it('shows a like made since the page-wide read, and counts it', () => {
    currentUser.value = { pubkey: VIEWER_PK };
    likeHooks.batched = new Map([['video-2', { hasLiked: false, likeEventId: null, hasReposted: false, repostEventId: null }]]);
    likeHooks.own = { hasLiked: true, likeEventId: 'just-now', hasReposted: false, repostEventId: null };
    likeHooks.likeDelta = 1;

    renderPage('/video/video-2');

    const card = screen.getByTestId('video-card');
    expect(card).toHaveAttribute('data-is-liked', 'true');
    expect(card).toHaveAttribute('data-like-count', '1');
  });

  it('never shows a negative like total while the embedded count catches up', () => {
    currentUser.value = { pubkey: VIEWER_PK };
    likeHooks.likeDelta = -1;

    renderPage('/video/video-2');

    expect(screen.getByTestId('video-card')).toHaveAttribute('data-like-count', '0');
  });

  it('returns a video-list viewer to the exact list', () => {
    renderPage(`/video/video-2?source=video-list&pubkey=${'a'.repeat(64)}&listId=favorites&listName=Six+seconds+of+joy`);

    fireEvent.click(screen.getByRole('button', { name: 'Six seconds of joy' }));

    expect(mockNavigate).toHaveBeenCalledWith(
      `/list/${'a'.repeat(64)}/favorites`,
      { ownerPubkey: 'a'.repeat(64) },
    );
  });

  it('launches fullscreen compilation from the current clip with a clip ID on the source /play route and keeps profile subdomain ownership', () => {
    const profilePubkey = 'e'.repeat(64);
    const expectedNpub = nip19.npubEncode(profilePubkey);
    renderPage(`/video/video-1?source=profile&pubkey=${profilePubkey}&index=45`);

    fireEvent.click(screen.getByRole('button', { name: 'Play all' }));

    expect(mockNavigate).toHaveBeenCalledWith(
      `/profile/${expectedNpub}/play#video-1`,
      { ownerPubkey: profilePubkey },
    );
  });

  it('toggles inline auto-play, pre-buffers the next card, and hands off playback on clip end', async () => {
    const profilePubkey = 'e'.repeat(64);
    const handOffPlayback = vi.fn().mockReturnValue(true);
    const setVisibilitySuspended = vi.fn();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const playback = {
      userPausedVideoId: null,
      getActiveVideoId: () => 'video-1',
      setActiveVideo: vi.fn(),
      handOffPlayback,
      setUserPaused: vi.fn(),
      registerVideo: vi.fn(),
      unregisterVideo: vi.fn(),
      updateVideoVisibility: vi.fn(),
      setVisibilitySuspended,
      globalMuted: false,
      setGlobalMuted: vi.fn(),
    };
    const tree = (activeVideoId: string) => (
      <VideoPlaybackContext.Provider value={{ ...playback, activeVideoId }}>
        <MemoryRouter initialEntries={[`/video/video-1?source=profile&pubkey=${profilePubkey}`]}>
          <Routes>
            <Route path="/video/:id" element={<VideoPage />} />
          </Routes>
        </MemoryRouter>
      </VideoPlaybackContext.Provider>
    );
    const { rerender } = render(tree('video-1'));

    const autoPlayButton = screen.getByRole('button', { name: 'Auto-play' });
    expect(autoPlayButton).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(autoPlayButton);
    expect(autoPlayButton).toHaveAttribute('aria-pressed', 'true');

    // Trigger primary loaded so sibling cards render
    fireEvent.click(screen.getByRole('button', { name: 'Start video' }));

    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards.length).toBeGreaterThanOrEqual(2);
      expect(cards[0]).toHaveAttribute('data-loop-playback', 'false');
      expect(cards[1]).toHaveAttribute('data-prepare-media', 'true');
    });

    scrollIntoView.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'End video-1' }));

    expect(setVisibilitySuspended).toHaveBeenCalledWith(true, 'inline-auto-play');
    expect(handOffPlayback).toHaveBeenCalledWith('video-2');
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });

    rerender(tree('video-2'));
    expect(setVisibilitySuspended.mock.calls.some(([suspended]) => suspended === false)).toBe(false);
    fireEvent(document, new Event('scrollend'));
    expect(setVisibilitySuspended).toHaveBeenCalledWith(false, 'inline-auto-play');
  });

  it('does not repeatedly auto-fetch a failed page with no pagination progress', async () => {
    mockFetchNextFunnelcakePage.mockRejectedValue(new Error('Page unavailable'));
    const tree = () => (
      <MemoryRouter initialEntries={['/video/video-1?source=search&q=auto-play-error']}>
        <Routes>
          <Route path="/video/:id" element={<VideoPage />} />
        </Routes>
      </MemoryRouter>
    );
    const { rerender } = render(tree());
    fireEvent.click(screen.getByRole('button', { name: 'Auto-play' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));

    autoPlayPagination.fetching = true;
    rerender(tree());
    autoPlayPagination.fetching = false;
    rerender(tree());

    expect(mockFetchNextFunnelcakePage).toHaveBeenCalledTimes(1);
  });

  it('does not re-request a failed next page on every re-render while auto-play is on', async () => {
    const path = '/video/ap-1?source=search&q=autoplay-paging&index=0';
    const playback = makePlayback({ activeVideoId: 'ap-1' });
    mockFetchNextFunnelcakePage.mockRejectedValue(new Error('unavailable'));
    const { rerender } = render(pageWithPlayback(path, playback));

    // Two clips from the end of the loaded feed, so auto-play asks for the next page.
    fireEvent.click(screen.getByRole('button', { name: 'Auto-play' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));

    // The failed fetch and its toast re-render the page. A re-render that
    // changes nothing must not start another fetch.
    rerender(pageWithPlayback(path, playback));
    rerender(pageWithPlayback(path, playback));
    await act(async () => {});

    expect(mockFetchNextFunnelcakePage).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it('renders a newly loaded page past the render window while auto-play is near the end', async () => {
    autoPlayPagingFeed.count = 10;
    const path = '/video/ap-1?source=search&q=autoplay-paging&index=0';
    const playback = makePlayback({ activeVideoId: 'ap-9' });
    mockFetchNextFunnelcakePage.mockResolvedValue(null);
    const { rerender } = render(pageWithPlayback(path, playback));

    fireEvent.click(screen.getByRole('button', { name: 'Start video' }));
    fireEvent.click(screen.getByRole('button', { name: 'Auto-play' }));
    await waitFor(() => expect(mockFetchNextFunnelcakePage).toHaveBeenCalledTimes(1));

    autoPlayPagingFeed.count = 20;
    rerender(pageWithPlayback(path, playback));

    await waitFor(() => expect(document.querySelector('[data-video-id="ap-11"]')).not.toBeNull());
  });

  describe('auto-play waiting on the next page', () => {
    const path = '/video/ap-1?source=search&q=autoplay-paging&index=0';

    async function endLastClipWhilePageLoads(live: { activeId: string }) {
      const handOffPlayback = vi.fn().mockReturnValue(true);
      const playback = makePlayback({
        activeVideoId: 'ap-3',
        getActiveVideoId: () => live.activeId,
        handOffPlayback,
      });
      let resolvePage: (value: null) => void = () => {};
      mockFetchNextFunnelcakePage.mockImplementation(() => new Promise<null>((resolve) => { resolvePage = resolve; }));
      const { rerender } = render(pageWithPlayback(path, playback));

      fireEvent.click(screen.getByRole('button', { name: 'Start video' }));
      fireEvent.click(screen.getByRole('button', { name: 'Auto-play' }));
      fireEvent.click(await screen.findByRole('button', { name: 'End ap-3' }));
      vi.mocked(Element.prototype.scrollIntoView).mockClear();

      const deliverNextPage = async () => {
        autoPlayPagingFeed.count = 4;
        await act(async () => { resolvePage(null); });
        rerender(pageWithPlayback(path, playback));
        await act(async () => {});
      };
      return { handOffPlayback, deliverNextPage };
    }

    it('advances to the first new clip when the ended clip is still active', async () => {
      const live = { activeId: 'ap-3' };
      const { handOffPlayback, deliverNextPage } = await endLastClipWhilePageLoads(live);

      await deliverNextPage();

      expect(handOffPlayback).toHaveBeenCalledWith('ap-4');
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    });

    it('drops the advance when the viewer moved to another clip while the page loaded', async () => {
      const live = { activeId: 'ap-3' };
      const { handOffPlayback, deliverNextPage } = await endLastClipWhilePageLoads(live);

      live.activeId = 'ap-1';
      await deliverNextPage();

      expect(handOffPlayback).not.toHaveBeenCalled();
      expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    });
  });

  it('does not pre-buffer the next card under Save-Data', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    try {
      render(pageWithPlayback(`/video/video-1?source=profile&pubkey=${'e'.repeat(64)}`, makePlayback()));

      fireEvent.click(screen.getByRole('button', { name: 'Auto-play' }));
      fireEvent.click(screen.getByRole('button', { name: 'Start video' }));

      const nextCard = await waitFor(() => {
        const card = document.querySelector('[data-video-id="video-2"]');
        expect(card).not.toBeNull();
        return card;
      });
      expect(nextCard).toHaveAttribute('data-prepare-media', 'false');
    } finally {
      delete (navigator as Navigator & { connection?: unknown }).connection;
    }
  });

  describe('playback changes published by the provider', () => {
    const path = `/video/video-1?source=profile&pubkey=${'e'.repeat(64)}`;

    function renderWithPublisher() {
      const publish = { current: (_value: PlaybackContextValue) => {} };
      render(
        <PlaybackHarness initial={makePlayback()} publish={publish}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/video/:id" element={<VideoPage />} />
            </Routes>
          </MemoryRouter>
        </PlaybackHarness>,
      );
      return publish;
    }

    it('does not re-render the feed on an active clip, pause or mute change with Auto-play off', async () => {
      const publish = renderWithPublisher();
      fireEvent.click(screen.getByRole('button', { name: 'Start video' }));
      await waitFor(() => expect(screen.getAllByTestId('video-card').length).toBeGreaterThanOrEqual(2));

      const rendersBefore = videoCardRenders.count;
      act(() => publish.current(makePlayback({ activeVideoId: 'video-2' })));
      act(() => publish.current(makePlayback({ activeVideoId: 'video-2', userPausedVideoId: 'video-2' })));
      act(() => publish.current(makePlayback({ activeVideoId: 'video-2', globalMuted: true })));

      expect(videoCardRenders.count).toBe(rendersBefore);
    });

    it('moves the pre-buffered card along with the active clip with Auto-play on', async () => {
      const publish = renderWithPublisher();
      fireEvent.click(screen.getByRole('button', { name: 'Auto-play' }));
      fireEvent.click(screen.getByRole('button', { name: 'Start video' }));
      await waitFor(() => {
        expect(document.querySelector('[data-video-id="video-2"]')).toHaveAttribute('data-prepare-media', 'true');
      });

      act(() => publish.current(makePlayback({ activeVideoId: 'video-2' })));

      await waitFor(() => {
        expect(document.querySelector('[data-video-id="video-3"]')).toHaveAttribute('data-prepare-media', 'true');
      });
      expect(document.querySelector('[data-video-id="video-2"]')).toHaveAttribute('data-prepare-media', 'false');
    });

    it('starts Play all from the clip playing now, not the one the page opened on', () => {
      const publish = renderWithPublisher();
      const expectedNpub = nip19.npubEncode('e'.repeat(64));
      act(() => publish.current(makePlayback({ activeVideoId: 'video-2' })));

      fireEvent.click(screen.getByRole('button', { name: 'Play all' }));

      expect(mockNavigate).toHaveBeenCalledWith(
        `/profile/${expectedNpub}/play#video-2`,
        { ownerPubkey: 'e'.repeat(64) },
      );
    });
  });
});
