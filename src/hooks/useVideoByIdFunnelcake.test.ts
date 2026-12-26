import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseVideoRouteId } from '@/lib/videoRoute';
import { naddrEncode, neventEncode } from 'nostr-tools/nip19';

const mockFetchUserVideos = vi.fn();
const mockSearchVideos = vi.fn();
const mockFetchVideoById = vi.fn();
const mockFetchFeaturedTabVideos = vi.fn();
const mockBlocklist = new Set<string>();
const mockTransformToVideoPage = vi.fn((response: {
  videos: Array<{ id: string; pubkey: string; d_tag?: string }>;
  has_more?: boolean;
  next_cursor?: string;
}, _cursorType?: string, navigationOffset = 0) => ({
  videos: response.videos.map((video, index) => ({
    navigationIndex: navigationOffset + index,
    id: video.id,
    pubkey: video.pubkey,
    kind: 34236,
    createdAt: 1,
    content: '',
    videoUrl: 'https://example.com/video.mp4',
    hashtags: [],
    vineId: video.d_tag || video.id,
    reposts: [],
  })),
  nextCursor: undefined,
  offset: response.next_cursor ? parseInt(response.next_cursor, 10) : undefined,
  rawCursor: response.next_cursor,
  hasMore: Boolean(response.has_more),
}));
const mockUseFeaturedTab = vi.fn();
const mockTransformFunnelcakeVideo = vi.fn((video: { id: string; pubkey: string; d_tag?: string }) => ({
  id: video.id,
  pubkey: video.pubkey,
  kind: 34236,
  createdAt: 1,
  content: '',
  videoUrl: 'https://example.com/video.mp4',
  hashtags: [],
  vineId: video.d_tag || video.id,
  reposts: [],
}));

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: { req: vi.fn() } }) }));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: { relayUrl: 'wss://relay.divine.video' },
  }),
}));

vi.mock('@/config/relays', () => ({
  DEFAULT_FUNNELCAKE_URL: 'https://api.divine.video',
  getFunnelcakeUrl: () => 'https://api.divine.video',
}));

vi.mock('@/lib/funnelcakeClient', () => ({
  fetchUserVideos: mockFetchUserVideos,
  searchVideos: mockSearchVideos,
  fetchVideoById: mockFetchVideoById,
}));

vi.mock('@/lib/featuredTabsClient', () => ({
  fetchFeaturedTabVideos: mockFetchFeaturedTabVideos,
}));

vi.mock('@/lib/funnelcakeTransform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/funnelcakeTransform')>();
  return {
    ...actual,
    transformFunnelcakeVideo: mockTransformFunnelcakeVideo,
    transformToVideoPage: mockTransformToVideoPage,
  };
});

vi.mock('@/hooks/useFeaturedTab', () => ({
  useFeaturedTab: mockUseFeaturedTab,
}));

vi.mock('@/hooks/useFeedBlocklist', () => ({
  useFeedBlocklist: () => mockBlocklist,
}));

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

describe('useVideoByIdFunnelcake', () => {
  let useVideoByIdFunnelcake: typeof import('./useVideoByIdFunnelcake').useVideoByIdFunnelcake;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mockBlocklist.clear();
    mockUseFeaturedTab.mockReturnValue({
      tab: null,
      isResolved: true,
    });

    ({ useVideoByIdFunnelcake } = await import('./useVideoByIdFunnelcake'));
  });

  it('falls back to a direct lookup when the narrowed context window misses the target video', async () => {
    mockFetchUserVideos.mockResolvedValueOnce({
      videos: [
        { id: 'neighbor-1', pubkey: 'p'.repeat(64), d_tag: 'neighbor-1' },
      ],
      has_more: true,
    });
    mockFetchVideoById.mockResolvedValueOnce({
      id: 'target-video',
      pubkey: 'p'.repeat(64),
      d_tag: 'target-video',
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        pubkey: 'p'.repeat(64),
        currentIndex: 42,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.video?.id).toBe('target-video');
    });

    expect(mockFetchUserVideos).toHaveBeenCalledWith(
      'https://api.divine.video',
      'p'.repeat(64),
      expect.objectContaining({
        limit: 16,
        offset: 34,
        sort: 'recent',
        signal: expect.any(AbortSignal),
      })
    );
    expect(mockFetchVideoById).toHaveBeenCalledWith(
      'https://api.divine.video',
      'target-video',
      'p'.repeat(64),
      expect.any(AbortSignal)
    );
    expect(result.current.videos).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('starts the direct lookup immediately while profile context is still loading', async () => {
    let resolveUserVideos: (response: { videos: Array<{ id: string; pubkey: string; d_tag?: string }> }) => void;
    mockFetchUserVideos.mockImplementationOnce(() => new Promise(resolve => {
      resolveUserVideos = resolve;
    }));
    mockFetchVideoById.mockResolvedValueOnce({
      id: 'target-video',
      pubkey: 'p'.repeat(64),
      d_tag: 'target-video',
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        pubkey: 'p'.repeat(64),
        currentIndex: 0,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(mockFetchVideoById).toHaveBeenCalledWith(
        'https://api.divine.video',
        'target-video',
        'p'.repeat(64),
        expect.any(AbortSignal)
      );
    });

    await waitFor(() => {
      expect(result.current.video?.id).toBe('target-video');
    });

    resolveUserVideos!({ videos: [] });
  });

  it('uses context video for navigation when the context window already contains the target video', async () => {
    mockFetchUserVideos.mockResolvedValueOnce({
      videos: [
        { id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' },
      ],
      has_more: true,
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        pubkey: 'p'.repeat(64),
        currentIndex: 3,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.video?.id).toBe('target-video');
    });

    expect(mockFetchUserVideos).toHaveBeenCalledTimes(1);
    expect(result.current.videos?.map(video => video.id)).toEqual(['target-video']);
    expect(result.current.windowOffset).toBe(0);
  });

  it('uses search results for navigation when search context is provided', async () => {
    mockSearchVideos.mockResolvedValueOnce({
      videos: [
        { id: 'neighbor-1', pubkey: 'p'.repeat(64), d_tag: 'neighbor-1' },
        { id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' },
      ],
      has_more: true,
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        query: 'twerking',
        sortMode: 'top',
        currentIndex: 9,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.video?.id).toBe('target-video');
    });

    expect(mockSearchVideos).toHaveBeenCalledWith(
      'https://api.divine.video',
      expect.objectContaining({
        query: 'twerking',
        sort: 'loops',
        limit: 16,
        offset: 1,
        signal: expect.any(AbortSignal),
      })
    );
    expect(mockFetchVideoById).toHaveBeenCalledWith(
      'https://api.divine.video',
      'target-video',
      undefined,
      expect.any(AbortSignal)
    );
    expect(result.current.videos?.map(video => video.id)).toEqual(['neighbor-1', 'target-video']);
  });

  it('fetches additional profile pages from the initial window offset', async () => {
    mockFetchUserVideos
      .mockResolvedValueOnce({
        videos: [
          { id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' },
          { id: 'neighbor-1', pubkey: 'p'.repeat(64), d_tag: 'neighbor-1' },
        ],
        has_more: true,
        next_cursor: '52',
      })
      .mockResolvedValueOnce({
        videos: [
          { id: 'neighbor-2', pubkey: 'p'.repeat(64), d_tag: 'neighbor-2' },
        ],
        has_more: false,
      });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        pubkey: 'p'.repeat(64),
        currentIndex: 44,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.hasNextPage).toBe(true);
    });

    await result.current.fetchNextPage();

    await waitFor(() => {
      expect(result.current.videos?.map(video => video.id)).toEqual([
        'target-video',
        'neighbor-1',
        'neighbor-2',
      ]);
    });

    expect(mockFetchUserVideos).toHaveBeenNthCalledWith(
      1,
      'https://api.divine.video',
      'p'.repeat(64),
      expect.objectContaining({
        offset: 36,
      })
    );
    expect(mockFetchUserVideos).toHaveBeenNthCalledWith(
      2,
      'https://api.divine.video',
      'p'.repeat(64),
      expect.objectContaining({
        offset: 52,
      })
    );
    expect(result.current.fetchedCount).toBe(3);
  });

  it('deduplicates videos that repeat across paginated pages', async () => {
    // A publish/delete between page fetches can shift a row across the offset
    // boundary, so the same addressable video can appear on two pages.
    mockFetchUserVideos
      .mockResolvedValueOnce({
        videos: [
          { id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' },
          { id: 'neighbor-1', pubkey: 'p'.repeat(64), d_tag: 'neighbor-1' },
        ],
        has_more: true,
        next_cursor: '52',
      })
      .mockResolvedValueOnce({
        videos: [
          { id: 'neighbor-1', pubkey: 'p'.repeat(64), d_tag: 'neighbor-1' },
          { id: 'neighbor-2', pubkey: 'p'.repeat(64), d_tag: 'neighbor-2' },
        ],
        has_more: false,
      });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        pubkey: 'p'.repeat(64),
        currentIndex: 44,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.hasNextPage).toBe(true);
    });

    await result.current.fetchNextPage();

    await waitFor(() => {
      expect(result.current.videos?.map(video => video.id)).toEqual([
        'target-video',
        'neighbor-1',
        'neighbor-2',
      ]);
    });
  });

  it('exposes pagination for hashtag and search navigation contexts', async () => {
    mockSearchVideos
      .mockResolvedValueOnce({
        videos: [
          { id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' },
        ],
        has_more: true,
        next_cursor: '16',
      })
      .mockResolvedValueOnce({
        videos: [
          { id: 'search-next', pubkey: 'p'.repeat(64), d_tag: 'search-next' },
        ],
        has_more: false,
      });

    const searchResult = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        query: 'twerking',
        currentIndex: 8,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(searchResult.result.current.hasNextPage).toBe(true);
    });

    await searchResult.result.current.fetchNextPage();

    await waitFor(() => {
      expect(searchResult.result.current.videos?.map(video => video.id)).toEqual([
        'target-video',
        'search-next',
      ]);
    });

    expect(mockSearchVideos).toHaveBeenNthCalledWith(
      2,
      'https://api.divine.video',
      expect.objectContaining({
        query: 'twerking',
        offset: 16,
      })
    );

    mockSearchVideos.mockReset();
    mockFetchVideoById.mockReset();
    mockSearchVideos.mockResolvedValueOnce({
      videos: [
        { id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' },
      ],
      has_more: true,
      next_cursor: '24',
    });

    const hashtagResult = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        hashtag: 'cats',
        currentIndex: 12,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(hashtagResult.result.current.hasNextPage).toBe(true);
    });

    expect(mockSearchVideos).toHaveBeenCalledWith(
      'https://api.divine.video',
      expect.objectContaining({
        tag: 'cats',
        offset: 4,
      })
    );
  });

  it('uses eligible featured tab videos for navigation in server order', async () => {
    mockUseFeaturedTab.mockReturnValue({
      tab: { id: 'ft_1234abcd' },
      isResolved: true,
    });
    mockFetchFeaturedTabVideos.mockResolvedValueOnce({
      videos: [
        { id: 'featured-1', pubkey: 'p'.repeat(64), d_tag: 'featured-1' },
        { id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' },
        { id: 'featured-3', pubkey: 'p'.repeat(64), d_tag: 'featured-3' },
      ],
      has_more: true,
      next_cursor: 'cursor-2',
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        featuredTabId: 'ft_1234abcd',
        currentIndex: 1,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.video?.id).toBe('target-video');
    });

    expect(result.current.featuredNavigationState).toBe('ok');
    expect(result.current.featuredTab?.id).toBe('ft_1234abcd');
    expect(mockFetchFeaturedTabVideos).toHaveBeenCalledWith(
      'https://api.divine.video',
      'ft_1234abcd',
      undefined,
      12,
      expect.any(AbortSignal)
    );
    expect(result.current.videos?.map(video => video.id)).toEqual([
      'featured-1',
      'target-video',
      'featured-3',
    ]);
    expect(result.current.windowOffset).toBe(0);
  });

  it('marks featured navigation unresolved while the tab configuration is unknown', async () => {
    mockUseFeaturedTab.mockReturnValue({
      tab: null,
      isResolved: false,
    });
    mockFetchVideoById.mockResolvedValueOnce({
      id: 'target-video',
      pubkey: 'p'.repeat(64),
      d_tag: 'target-video',
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        featuredTabId: 'ft_1234abcd',
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.video?.id).toBe('target-video');
    });

    expect(result.current.featuredNavigationState).toBe('unresolved');
    expect(mockFetchFeaturedTabVideos).not.toHaveBeenCalled();
  });

  it('filters blocked authors out of featured navigation candidates', async () => {
    const blockedPubkey = 'b'.repeat(64);
    mockBlocklist.add(blockedPubkey);
    mockUseFeaturedTab.mockReturnValue({
      tab: { id: 'ft_1234abcd' },
      isResolved: true,
    });
    mockFetchFeaturedTabVideos.mockResolvedValueOnce({
      videos: [
        { id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' },
        { id: 'blocked-video', pubkey: blockedPubkey, d_tag: 'blocked-video' },
        { id: 'visible-video', pubkey: 'v'.repeat(64), d_tag: 'visible-video' },
      ],
      has_more: false,
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        featuredTabId: 'ft_1234abcd',
        currentIndex: 0,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.videos?.map(video => video.id)).toEqual(['target-video', 'visible-video']);
    });
  });

  it('filters blocked authors out of profile navigation candidates', async () => {
    const blockedPubkey = 'b'.repeat(64);
    mockBlocklist.add(blockedPubkey);
    mockFetchUserVideos.mockResolvedValueOnce({
      videos: [
        { id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' },
        { id: 'blocked-video', pubkey: blockedPubkey, d_tag: 'blocked-video' },
        { id: 'visible-video', pubkey: 'v'.repeat(64), d_tag: 'visible-video' },
      ],
      has_more: false,
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        pubkey: 'p'.repeat(64),
        currentIndex: 0,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.videos?.map(video => video.id)).toEqual(['target-video', 'visible-video']);
    });
  });

  it('reopens a shared clip from the third featured page with its neighbours', async () => {
    mockUseFeaturedTab.mockReturnValue({ tab: { id: 'ft_1234abcd' }, isResolved: true });
    mockFetchFeaturedTabVideos.mockImplementation(async (_url, _tab, cursor) => {
      const page = Number(cursor ?? 0);
      return {
        videos: Array.from({ length: 12 }, (_, i) => ({
          id: 'clip-' + (page * 12 + i), pubkey: 'a'.repeat(64), d_tag: 'tag-' + (page * 12 + i),
        })),
        has_more: page < 2,
        next_cursor: page < 2 ? String(page + 1) : undefined,
      };
    });
    const open = (videoId: string, currentIndex: number) => renderHook(
      () => useVideoByIdFunnelcake({ videoId, currentIndex, featuredTabId: 'ft_1234abcd' }),
      { wrapper: createWrapper() },
    );
    const first = open('clip-0', 0);
    await waitFor(() => expect(first.result.current.videos).toHaveLength(12));
    for (const length of [24, 36]) {
      await act(async () => { await first.result.current.fetchNextPage(); });
      await waitFor(() => expect(first.result.current.videos).toHaveLength(length));
    }
    const index = first.result.current.videos?.[27].navigationIndex;
    first.unmount();
    expect(index).toBe(27);
    const fresh = open('clip-27', index ?? 0);
    await waitFor(() => expect(fresh.result.current.videos?.slice(26, 29).map(row => row.id))
      .toEqual(['clip-26', 'clip-27', 'clip-28']));
  });

  it('walks featured cursor pages up to the index-derived budget for cold links', async () => {
    mockUseFeaturedTab.mockReturnValue({
      tab: { id: 'ft_1234abcd' },
      isResolved: true,
    });
    mockFetchFeaturedTabVideos
      .mockResolvedValueOnce({
        videos: [{ id: 'featured-1', pubkey: 'p'.repeat(64), d_tag: 'featured-1' }],
        has_more: true,
        next_cursor: 'cursor-2',
      })
      .mockResolvedValueOnce({
        videos: [{ id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' }],
        has_more: false,
        next_cursor: undefined,
      });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        featuredTabId: 'ft_1234abcd',
        currentIndex: 12,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.videos?.map(video => video.id)).toEqual(['featured-1', 'target-video']);
    });

    expect(mockFetchFeaturedTabVideos).toHaveBeenNthCalledWith(
      2,
      'https://api.divine.video',
      'ft_1234abcd',
      'cursor-2',
      12,
      expect.any(AbortSignal)
    );
  });

  it('does not fetch featured neighbors when the URL tab is not currently eligible', async () => {
    mockUseFeaturedTab.mockReturnValue({
      tab: { id: 'ft_other' },
      isResolved: true,
    });
    mockFetchVideoById.mockResolvedValueOnce({
      id: 'target-video',
      pubkey: 'p'.repeat(64),
      d_tag: 'target-video',
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        featuredTabId: 'ft_1234abcd',
        currentIndex: 1,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.video?.id).toBe('target-video');
    });

    expect(mockFetchFeaturedTabVideos).not.toHaveBeenCalled();
    expect(mockSearchVideos).not.toHaveBeenCalled();
    expect(mockFetchUserVideos).not.toHaveBeenCalled();
    expect(result.current.videos).toBeNull();
    expect(result.current.featuredNavigationState).toBe('tab-unavailable');
  });

  it('marks featured navigation out of range when an index-free link misses the first page budget', async () => {
    mockUseFeaturedTab.mockReturnValue({
      tab: { id: 'ft_1234abcd', slug: 'seasonal-theme', label: 'Seasonal' },
      isResolved: true,
    });
    mockFetchFeaturedTabVideos.mockResolvedValueOnce({
      videos: [{ id: 'featured-1', pubkey: 'p'.repeat(64), d_tag: 'featured-1' }],
      has_more: true,
      next_cursor: 'cursor-2',
    });
    mockFetchVideoById.mockResolvedValueOnce({
      id: 'target-video',
      pubkey: 'p'.repeat(64),
      d_tag: 'target-video',
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        featuredTabId: 'ft_1234abcd',
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.video?.id).toBe('target-video');
      expect(result.current.featuredNavigationState).toBe('target-out-of-range');
    });

    expect(mockFetchFeaturedTabVideos).toHaveBeenCalledTimes(1);
    expect(mockFetchFeaturedTabVideos).toHaveBeenCalledWith(
      'https://api.divine.video',
      'ft_1234abcd',
      undefined,
      12,
      expect.any(AbortSignal)
    );
    expect(result.current.videos).toBeNull();
  });

  it('skips a fully-blocked featured page when paging for the next neighbor', async () => {
    const blockedPubkey = 'b'.repeat(64);
    mockBlocklist.add(blockedPubkey);
    mockUseFeaturedTab.mockReturnValue({
      tab: { id: 'ft_1234abcd' },
      isResolved: true,
    });
    // Page 2 is entirely blocked authors; the visible neighbor is on page 3.
    // A single-page fetch would filter to nothing and dead-end the boundary.
    mockFetchFeaturedTabVideos.mockImplementation((_apiUrl, _configId, cursor) => {
      if (!cursor) {
        return Promise.resolve({
          videos: [{ id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' }],
          has_more: true,
          next_cursor: 'cursor-2',
        });
      }
      if (cursor === 'cursor-2') {
        return Promise.resolve({
          videos: [
            { id: 'blocked-a', pubkey: blockedPubkey, d_tag: 'blocked-a' },
            { id: 'blocked-b', pubkey: blockedPubkey, d_tag: 'blocked-b' },
          ],
          has_more: true,
          next_cursor: 'cursor-3',
        });
      }
      if (cursor === 'cursor-3') {
        return Promise.resolve({
          videos: [{ id: 'visible-next', pubkey: 'v'.repeat(64), d_tag: 'visible-next' }],
          has_more: false,
        });
      }
      return Promise.resolve({ videos: [], has_more: false });
    });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        featuredTabId: 'ft_1234abcd',
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.videos?.map(video => video.id)).toEqual(['target-video']);
    });

    let pagedIds: string[] | undefined;
    await act(async () => {
      const paged = await result.current.fetchNextPage();
      pagedIds = paged?.map(video => video.id);
    });

    // The all-blocked page is walked past, not surfaced as a dead-end.
    expect(pagedIds).toEqual(['target-video', 'visible-next']);
    expect(mockFetchFeaturedTabVideos).toHaveBeenCalledWith(
      'https://api.divine.video',
      'ft_1234abcd',
      'cursor-2',
      12,
      expect.any(AbortSignal)
    );
    expect(mockFetchFeaturedTabVideos).toHaveBeenCalledWith(
      'https://api.divine.video',
      'ft_1234abcd',
      'cursor-3',
      12,
      expect.any(AbortSignal)
    );
  });

  it('skips a fully-blocked search page when paging for the next neighbor', async () => {
    const blockedPubkey = 'b'.repeat(64);
    mockBlocklist.add(blockedPubkey);
    mockSearchVideos
      .mockResolvedValueOnce({
        videos: [{ id: 'target-video', pubkey: 'p'.repeat(64), d_tag: 'target-video' }],
        has_more: true,
        next_cursor: '16',
      })
      .mockResolvedValueOnce({
        videos: [
          { id: 'blocked-a', pubkey: blockedPubkey, d_tag: 'blocked-a' },
          { id: 'blocked-b', pubkey: blockedPubkey, d_tag: 'blocked-b' },
        ],
        has_more: true,
        next_cursor: '32',
      })
      .mockResolvedValueOnce({
        videos: [{ id: 'visible-next', pubkey: 'v'.repeat(64), d_tag: 'visible-next' }],
        has_more: false,
      });

    const { result } = renderHook(
      () => useVideoByIdFunnelcake({
        videoId: 'target-video',
        query: 'cats',
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.videos?.map(video => video.id)).toEqual(['target-video']);
    });

    let pagedIds: string[] | undefined;
    await act(async () => {
      const paged = await result.current.fetchNextPage();
      pagedIds = paged?.map(video => video.id);
    });

    expect(pagedIds).toEqual(['target-video', 'visible-next']);
    expect(mockSearchVideos).toHaveBeenNthCalledWith(
      2,
      'https://api.divine.video',
      expect.objectContaining({ offset: 16 })
    );
    expect(mockSearchVideos).toHaveBeenNthCalledWith(
      3,
      'https://api.divine.video',
      expect.objectContaining({ offset: 32 })
    );
  });

  it('walks past a hidden-only page within the existing bounded paging budget', async () => {
    mockSearchVideos.mockResolvedValueOnce({
      videos: [{ id: 'target-video', pubkey: 'p'.repeat(64) }], has_more: true, next_cursor: '16',
    }).mockResolvedValueOnce({
      videos: [{ id: 'hidden-video', pubkey: 'h'.repeat(64) }], has_more: true, next_cursor: '32',
    }).mockResolvedValueOnce({ videos: [{ id: 'visible-next', pubkey: 'v'.repeat(64) }], has_more: false });
    const { result } = renderHook(() => useVideoByIdFunnelcake({
      videoId: 'target-video', query: 'cats', isVideoVisible: video => video.id !== 'hidden-video',
    }), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.videos?.[0]?.id).toBe('target-video'));
    let pagedIds: string[] | undefined;
    await act(async () => { pagedIds = (await result.current.fetchNextPage())?.map(video => video.id); });
    expect(pagedIds).toContain('visible-next');
    expect(mockSearchVideos).toHaveBeenCalledTimes(3);
  });

  it('does not accept a REST d-tag alias for an exact nevent', async () => {
    const id = 'a'.repeat(64);
    mockFetchVideoById.mockResolvedValueOnce({ id: 'different-event', pubkey: 'b'.repeat(64), d_tag: id });
    const routeTarget = parseVideoRouteId(neventEncode({ id }));
    const { result } = renderHook(() => useVideoByIdFunnelcake({ videoId: id, routeTarget }), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.video).toBeNull();
  });

  it('does not accept the wrong kind from REST or the author scan for an naddr', async () => {
    const author = 'a'.repeat(64);
    const dTag = 'same-clip';
    mockFetchVideoById.mockResolvedValueOnce({ id: 'wrong-kind', pubkey: author, d_tag: dTag });
    mockFetchUserVideos.mockResolvedValueOnce({ videos: [{ id: 'also-wrong', pubkey: author, d_tag: dTag }] });
    const routeTarget = parseVideoRouteId(naddrEncode({ kind: 34235, pubkey: author, identifier: dTag }));
    const { result } = renderHook(() => useVideoByIdFunnelcake({ videoId: dTag, author, routeTarget }), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.video).toBeNull();
  });

  describe('with an author named by the link', () => {
    const author = 'a'.repeat(64);
    const otherAuthor = 'b'.repeat(64);
    // Divine's d tag is the file's sha256, so identical uploads share it.
    const sharedDTag = 'c'.repeat(64);

    it("rejects another author's video that the d-tag lookup answers with", async () => {
      mockFetchVideoById.mockResolvedValueOnce({ id: 'other-event', pubkey: otherAuthor, d_tag: sharedDTag });
      mockFetchUserVideos.mockResolvedValueOnce({ videos: [{ id: 'unrelated', pubkey: author, d_tag: 'unrelated' }] });

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.video).toBeNull();
      expect(result.current.error).toBeNull();
    });

    it("leaves the author's list to the one scan that holds the author, not fetchVideoById's", async () => {
      mockFetchVideoById.mockResolvedValueOnce({ id: 'other-event', pubkey: otherAuthor, d_tag: sharedDTag });
      mockFetchUserVideos.mockResolvedValueOnce({ videos: [] });

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      // Given a pubkey, fetchVideoById scans that account's list for a d tag
      // from any account, and the scan below would fetch the same list again.
      expect(mockFetchVideoById).toHaveBeenCalledWith('https://api.divine.video', sharedDTag, undefined, expect.any(AbortSignal));
    });

    it("finds the author's video in their list when the d-tag lookup finds nothing", async () => {
      mockFetchVideoById.mockResolvedValueOnce(null);
      mockFetchUserVideos.mockResolvedValueOnce({
        videos: [
          { id: 'reposted', pubkey: otherAuthor, d_tag: sharedDTag },
          { id: 'author-event', pubkey: author, d_tag: sharedDTag },
        ],
      });

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(result.current.video?.id).toBe('author-event'));
      expect(mockFetchUserVideos).toHaveBeenCalledTimes(1);
    });

    it("finds the author's own video in their list when the d-tag lookup answers with another account's", async () => {
      mockFetchVideoById.mockResolvedValueOnce({ id: 'other-event', pubkey: otherAuthor, d_tag: sharedDTag });
      mockFetchUserVideos.mockResolvedValueOnce({
        videos: [
          { id: 'newer', pubkey: author, d_tag: 'newer' },
          { id: 'author-event', pubkey: author, d_tag: sharedDTag },
        ],
      });

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(result.current.video?.id).toBe('author-event'));
      expect(mockFetchUserVideos).toHaveBeenCalledWith(
        'https://api.divine.video',
        author,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    it("does not take another account's video from the author's list", async () => {
      mockFetchVideoById.mockResolvedValueOnce({ id: 'other-event', pubkey: otherAuthor, d_tag: sharedDTag });
      // e.g. a repost of someone else's video in the author's feed
      mockFetchUserVideos.mockResolvedValueOnce({ videos: [{ id: 'reposted', pubkey: otherAuthor, d_tag: sharedDTag }] });

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(mockFetchUserVideos).toHaveBeenCalled());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.video).toBeNull();
    });

    it("finds the author's video in their list even after another account's entry with the same d tag", async () => {
      mockFetchVideoById.mockResolvedValueOnce({ id: 'other-event', pubkey: otherAuthor, d_tag: sharedDTag });
      mockFetchUserVideos.mockResolvedValueOnce({
        videos: [
          { id: 'reposted', pubkey: otherAuthor, d_tag: sharedDTag },
          { id: 'author-event', pubkey: author, d_tag: sharedDTag },
        ],
      });

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(result.current.video?.id).toBe('author-event'));
    });

    it("leaves the author's video to the relay when their list cannot be read", async () => {
      mockFetchVideoById.mockResolvedValueOnce({ id: 'other-event', pubkey: otherAuthor, d_tag: sharedDTag });
      mockFetchUserVideos.mockRejectedValueOnce(new Error('Funnelcake 503'));

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.video).toBeNull();
      expect(result.current.error).toBeNull();
    });

    it("accepts the named author's video", async () => {
      mockFetchVideoById.mockResolvedValueOnce({ id: 'author-event', pubkey: author, d_tag: sharedDTag });

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(result.current.video?.id).toBe('author-event'));
      expect(result.current.video?.pubkey).toBe(author);
    });

    it("does not reuse a cached bare lookup that found another author's video", async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: React.ReactNode }) =>
        React.createElement(QueryClientProvider, { client: queryClient }, children);
      mockFetchVideoById
        .mockResolvedValueOnce({ id: 'other-event', pubkey: otherAuthor, d_tag: sharedDTag })
        .mockResolvedValueOnce({ id: 'author-event', pubkey: author, d_tag: sharedDTag });

      const bare = renderHook(() => useVideoByIdFunnelcake({ videoId: sharedDTag }), { wrapper });
      await waitFor(() => expect(bare.result.current.video?.id).toBe('other-event'));

      const scoped = renderHook(() => useVideoByIdFunnelcake({ videoId: sharedDTag, author }), { wrapper });
      await waitFor(() => expect(scoped.result.current.video?.id).toBe('author-event'));
      expect(mockFetchVideoById).toHaveBeenCalledTimes(2);
    });

    it("does not take another author's video with the same d tag from a context feed", async () => {
      mockSearchVideos.mockResolvedValueOnce({
        videos: [{ id: 'other-event', pubkey: otherAuthor, d_tag: sharedDTag }],
        has_more: false,
      });
      mockFetchVideoById.mockResolvedValueOnce(null);

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author, query: 'cats' }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(mockFetchVideoById).toHaveBeenCalled());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.video).toBeNull();
      expect(result.current.videos).toBeNull();
    });

    it("keeps paging a featured feed past another author's video with the same d tag", async () => {
      mockUseFeaturedTab.mockReturnValue({ tab: { id: 'ft_1234abcd' }, isResolved: true });
      mockFetchFeaturedTabVideos
        .mockResolvedValueOnce({
          videos: [
            { id: 'other-event', pubkey: otherAuthor, d_tag: sharedDTag },
            { id: 'neighbor-1', pubkey: otherAuthor, d_tag: 'neighbor-1' },
          ],
          has_more: true,
          next_cursor: 'cursor-2',
        })
        .mockResolvedValueOnce({
          videos: [{ id: 'author-event', pubkey: author, d_tag: sharedDTag }],
          has_more: false,
        });
      mockFetchVideoById.mockResolvedValueOnce(null);

      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId: sharedDTag, author, featuredTabId: 'ft_1234abcd', currentIndex: 0 }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(result.current.video?.id).toBe('author-event'));
      expect(mockFetchFeaturedTabVideos).toHaveBeenCalledTimes(2);
      expect(result.current.featuredNavigationState).toBe('ok');
    });
  });

  it('keeps the anchored window offset stable when stepping forward past index 8', async () => {
    const videos = Array.from({ length: 16 }, (_, idx) => ({
      id: `video-${idx + 1}`,
      pubkey: 'p'.repeat(64),
      d_tag: `video-${idx + 1}`,
    }));
    mockFetchUserVideos.mockResolvedValue({
      videos,
      has_more: true,
      next_cursor: '17',
    });

    const { result, rerender } = renderHook(
      ({ videoId, currentIndex }) =>
        useVideoByIdFunnelcake({
          videoId,
          pubkey: 'p'.repeat(64),
          currentIndex,
        }),
      {
        initialProps: { videoId: 'video-9', currentIndex: 9 },
        wrapper: createWrapper(),
      }
    );

    await waitFor(() => {
      expect(result.current.video?.id).toBe('video-9');
    });
    expect(mockFetchUserVideos).toHaveBeenCalledTimes(1);
    expect(result.current.windowOffset).toBe(1);

    rerender({ videoId: 'video-10', currentIndex: 10 });
    rerender({ videoId: 'video-11', currentIndex: 11 });

    await waitFor(() => {
      expect(result.current.video?.id).toBe('video-11');
    });
    expect(mockFetchUserVideos).toHaveBeenCalledTimes(1);
    expect(result.current.windowOffset).toBe(1);
  });

  it.each([true, false])('recenters outside the loaded window and near its start (hidden leading clip: %s)', async (hideLeadingClip) => {
    const pubkey = 'p'.repeat(64);
    mockFetchUserVideos.mockImplementation(async (_apiUrl, _pubkey, { offset }) => ({
      videos: Array.from({ length: 16 }, (_, index) => ({
        id: `video-${offset + index}`, d_tag: `video-${offset + index}`, pubkey,
      })),
      has_more: true,
      next_cursor: String(offset + 16),
    }));

    const { result, rerender } = renderHook(
      ({ currentIndex }) => useVideoByIdFunnelcake({
        videoId: `video-${currentIndex}`, pubkey, currentIndex,
        isVideoVisible: (video) => !hideLeadingClip || video.id !== 'video-8',
      }),
      { initialProps: { currentIndex: 0 }, wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.video?.id).toBe('video-0'));
    rerender({ currentIndex: 16 });
    await waitFor(() => expect(result.current.video?.id).toBe('video-16'));
    expect(result.current.windowOffset).toBe(8);
    expect(result.current.videos?.map((video) => video.id)).toContain('video-17');

    rerender({ currentIndex: 10 });
    await waitFor(() => expect(result.current.video?.id).toBe('video-10'));
    expect(result.current.windowOffset).toBe(8);
    const firstVisible = hideLeadingClip ? 9 : 8;
    rerender({ currentIndex: firstVisible });
    await waitFor(() => expect(result.current.video?.id).toBe(`video-${firstVisible}`));
    expect(result.current.windowOffset).toBe(firstVisible - 8);
    expect(result.current.videos?.map((video) => video.id)).toContain('video-7');
  });

  it('recenters when a different uploader has a video with the same d tag', async () => {
    const firstAuthor = 'a'.repeat(64);
    const secondAuthor = 'b'.repeat(64);
    mockSearchVideos.mockImplementation(async (_url, { offset }) => ({
      videos: offset === 0
        ? [{ id: 'video-a', d_tag: 'shared', pubkey: firstAuthor }]
        : [{ id: 'video-b', d_tag: 'shared', pubkey: secondAuthor }],
      has_more: false,
    }));

    const { result, rerender } = renderHook(
      ({ author, currentIndex }) => useVideoByIdFunnelcake({ videoId: 'shared', author, query: 'clips', currentIndex }),
      { initialProps: { author: firstAuthor, currentIndex: 0 }, wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.video?.id).toBe('video-a'));
    rerender({ author: secondAuthor, currentIndex: 24 });
    await waitFor(() => expect(result.current.video?.id).toBe('video-b'));
    expect(result.current.windowOffset).toBe(16);
  });

  it('uses the default window for a new contextual link without an index when its video is not cached', async () => {
    const pubkey = 'a'.repeat(64);
    mockFetchUserVideos.mockImplementation(async (_url, _pubkey, { offset }) => ({
      videos: offset === 0
        ? [{ id: 'earlier-video', pubkey }]
        : [{ id: 'later-video', pubkey }],
      has_more: false,
    }));

    const { result, rerender } = renderHook(
      ({ videoId, currentIndex }: { videoId: string; currentIndex?: number }) =>
        useVideoByIdFunnelcake({ videoId, pubkey, currentIndex }),
      { initialProps: { videoId: 'later-video', currentIndex: 24 }, wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.video?.id).toBe('later-video'));
    rerender({ videoId: 'earlier-video' });
    await waitFor(() => expect(result.current.video?.id).toBe('earlier-video'));
    expect(result.current.windowOffset).toBe(0);
  });

  it('finds earlier neighbors for an index-free link at the start of a cached window', async () => {
    const pubkey = 'a'.repeat(64);
    mockFetchUserVideos.mockImplementation(async (_url, _pubkey, { offset }) => ({
      videos: Array.from({ length: 16 }, (_, index) => ({ id: `video-${offset + index}`, pubkey })),
      has_more: false,
    }));

    const { result, rerender } = renderHook(
      ({ videoId, currentIndex }: { videoId: string; currentIndex?: number }) =>
        useVideoByIdFunnelcake({ videoId, pubkey, currentIndex }),
      { initialProps: { videoId: 'video-32', currentIndex: 32 }, wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.video?.id).toBe('video-32'));
    rerender({ videoId: 'video-24' });
    await waitFor(() => expect(result.current.video?.id).toBe('video-24'));
    expect(result.current.videos?.map((video) => video.id)).toContain('video-23');
  });

  it('recenters after advancing two pages beyond the anchor', async () => {
    const pubkey = 'a'.repeat(64);
    mockFetchUserVideos.mockImplementation(async (_url, _pubkey, { offset }) => ({
      videos: Array.from({ length: 16 }, (_, index) => ({ id: `video-${offset + index}`, pubkey })),
      has_more: true,
      next_cursor: String(offset + 16),
    }));

    const { result, rerender } = renderHook(
      ({ currentIndex }) => useVideoByIdFunnelcake({ videoId: `video-${currentIndex}`, pubkey, currentIndex }),
      { initialProps: { currentIndex: 0 }, wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.video?.id).toBe('video-0'));
    await act(async () => { await result.current.fetchNextPage(); });
    await act(async () => { await result.current.fetchNextPage(); });
    rerender({ currentIndex: 31 });
    expect(result.current.video?.id).toBe('video-31');
    expect(result.current.windowOffset).toBe(0);

    rerender({ currentIndex: 32 });
    await waitFor(() => expect(result.current.video?.id).toBe('video-32'));
    expect(result.current.windowOffset).toBe(24);
    expect(result.current.videos?.map((video) => video.id)).not.toContain('video-0');
  });

  it('hydrates immediately from edge window.__DIVINE_FEED__ on single-video pages and consumes it once', async () => {
    const pubkey = 'b'.repeat(64);
    const videoId = 'c'.repeat(64);
    mockFetchVideoById.mockResolvedValueOnce({
      id: videoId,
      pubkey,
      d_tag: 'edge-clip',
    });

    window.__DIVINE_FEED__ = {
      videos: [{
        id: videoId,
        pubkey,
        d_tag: 'edge-clip',
        video_url: 'https://example.com/video.mp4',
        created_at: 1700000000,
      }],
    } as never;
    window.__DIVINE_FEED_TYPE__ = 'single';

    try {
      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId }),
        { wrapper: createWrapper() },
      );

      // Available synchronously on tick 1 with no loading skeleton
      expect(result.current.video?.id).toBe(videoId);
      expect(result.current.isLoading).toBe(false);
      expect(window.__DIVINE_FEED__).toBeUndefined();
      expect(window.__DIVINE_FEED_TYPE__).toBeUndefined();
    } finally {
      delete window.__DIVINE_FEED__;
      delete window.__DIVINE_FEED_TYPE__;
    }
  });

  it('skips edge hydration for age-restricted or media-stripped single-video payloads', () => {
    const pubkey = 'b'.repeat(64);
    const videoId = 'e'.repeat(64);
    mockFetchVideoById.mockReturnValue(new Promise(() => {}));

    window.__DIVINE_FEED__ = {
      videos: [{ id: videoId, pubkey, d_tag: 'gated-clip', age_restricted: true }],
    } as never;
    window.__DIVINE_FEED_TYPE__ = 'single';

    try {
      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId }),
        { wrapper: createWrapper() },
      );

      expect(result.current.video).toBeNull();
      expect(result.current.isLoading).toBe(true);
    } finally {
      delete window.__DIVINE_FEED__;
      delete window.__DIVINE_FEED_TYPE__;
    }
  });

  it('skips edge hydration when has_content_warning is true even if warning tags were not merged', () => {
    const pubkey = 'b'.repeat(64);
    const videoId = 'f'.repeat(64);
    mockFetchVideoById.mockReturnValue(new Promise(() => {}));

    window.__DIVINE_FEED__ = {
      videos: [{
        id: videoId,
        pubkey,
        d_tag: 'warned-alias',
        video_url: 'https://example.com/video.mp4',
        created_at: 1700000000,
        has_content_warning: true,
        tags: [],
      }],
    } as never;
    window.__DIVINE_FEED_TYPE__ = 'single';

    try {
      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId }),
        { wrapper: createWrapper() },
      );

      expect(result.current.video).toBeNull();
      expect(result.current.isLoading).toBe(true);
      expect(window.__DIVINE_FEED__).toBeUndefined();
      expect(window.__DIVINE_FEED_TYPE__).toBeUndefined();
    } finally {
      delete window.__DIVINE_FEED__;
      delete window.__DIVINE_FEED_TYPE__;
    }
  });

  it('skips edge hydration when distinguishNotFound is set for strict archive verification', () => {
    const pubkey = 'b'.repeat(64);
    const videoId = 'legacy-vine-id';
    mockFetchVideoById.mockReturnValue(new Promise(() => {}));

    window.__DIVINE_FEED__ = {
      videos: [{ id: 'd'.repeat(64), pubkey, d_tag: videoId }],
    } as never;
    window.__DIVINE_FEED_TYPE__ = 'single';

    try {
      const { result } = renderHook(
        () => useVideoByIdFunnelcake({ videoId, distinguishNotFound: true }),
        { wrapper: createWrapper() },
      );

      expect(result.current.video).toBeNull();
      expect(result.current.isInitialLookupPending).toBe(true);
      expect(window.__DIVINE_FEED__).toBeUndefined();
      expect(window.__DIVINE_FEED_TYPE__).toBeUndefined();
    } finally {
      delete window.__DIVINE_FEED__;
      delete window.__DIVINE_FEED_TYPE__;
    }
  });
});
