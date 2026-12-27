import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

import { clearFunnelcakeApiModeOverride, setFunnelcakeApiModeOverride } from '@/config/api';
import type { FunnelcakeVideoRaw } from '@/types/funnelcake';

const mockFetchVideos = vi.fn();
const mockFetchVideosV2 = vi.fn();
const mockSearchVideos = vi.fn();
const mockFetchRecommendations = vi.fn();
const mockTransformToVideoPage = vi.fn();
const mockGetPreburnedIconicClassics = vi.fn<(apiBaseUrl: string) => FunnelcakeVideoRaw[]>(() => []);

let activeViewer = 'a'.repeat(64);
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: { pubkey: activeViewer },
  }),
}));

const mockNormalizeVideoArrayResponse = vi.fn(
  (videos: unknown[], { limit = 20 }: { limit?: number } = {}) => ({
    videos,
    has_more: videos.length >= limit,
    next_cursor: videos.length >= limit ? '1234567' : undefined,
  })
);

vi.mock('@/lib/funnelcakeClient', () => ({
  fetchVideos: mockFetchVideos,
  fetchVideosV2: mockFetchVideosV2,
  searchVideos: mockSearchVideos,
  fetchUserVideos: vi.fn(),
  fetchUserFeed: vi.fn(),
  fetchRecommendations: mockFetchRecommendations,
  normalizeVideoArrayResponse: mockNormalizeVideoArrayResponse,
}));

vi.mock('@/lib/funnelcakeTransform', () => ({
  transformToVideoPage: mockTransformToVideoPage,
}));

vi.mock('@/data/iconicClassics', () => ({
  getPreburnedIconicClassics: (apiBaseUrl: string) => mockGetPreburnedIconicClassics(apiBaseUrl),
}));

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
}));

vi.mock('@/lib/performanceMonitoring', () => ({
  performanceMonitor: {
    recordQuery: vi.fn(),
    recordFeedLoad: vi.fn(),
  },
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        retryDelay: 0,
      },
    },
  });

  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

let useInfiniteVideosFunnelcake: typeof import('./useInfiniteVideosFunnelcake').useInfiniteVideosFunnelcake;

function makeRawVideo(overrides: Partial<FunnelcakeVideoRaw> = {}): FunnelcakeVideoRaw {
  return {
    id: 'video-1',
    pubkey: 'pubkey-1',
    created_at: 1700000000,
    kind: 34236,
    d_tag: 'vine-id',
    title: 'Test title',
    content: 'Test content',
    video_url: 'https://media.divine.video/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.mp4',
    ...overrides,
  };
}

beforeEach(async () => {
  activeViewer = 'a'.repeat(64);
  vi.clearAllMocks();
  // clearAllMocks keeps implementations; the iconic tests install the real transform.
  mockTransformToVideoPage.mockReset();
  mockGetPreburnedIconicClassics.mockReturnValue([]);
  ({ useInfiniteVideosFunnelcake } = await import('./useInfiniteVideosFunnelcake'));
});

describe('edge-injected feed handling', () => {
  afterEach(() => {
    delete window.__DIVINE_FEED__;
    delete window.__DIVINE_FEED_TYPE__;
  });

  it('hydrates synchronously on the very first render without a loading state or network fetch', async () => {
    const { transformToVideoPage } = await vi.importActual<typeof import('@/lib/funnelcakeTransform')>(
      '@/lib/funnelcakeTransform'
    );
    mockTransformToVideoPage.mockImplementationOnce(transformToVideoPage);

    window.__DIVINE_FEED__ = {
      videos: [makeRawVideo({ id: 'ssr-video-1', d_tag: 'ssr-vine-1' })],
      has_more: true,
      next_cursor: 'o:10',
    } as never;
    window.__DIVINE_FEED_TYPE__ = 'trending';

    let firstRenderState: { isLoading: boolean; videoIds: string[] } | null = null;
    const { result } = renderHook(
      () => {
        const query = useInfiniteVideosFunnelcake({ feedType: 'trending', pageSize: 10 });
        if (firstRenderState === null) {
          firstRenderState = {
            isLoading: query.isLoading,
            videoIds: query.data?.pages[0]?.videos.map((v) => v.id) ?? [],
          };
        }
        return query;
      },
      { wrapper: createWrapper() }
    );

    // Very first synchronous render must already be hydrated (no skeleton flash)
    expect(firstRenderState).toEqual({
      isLoading: false,
      videoIds: ['ssr-video-1'],
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data?.pages[0].videos).toHaveLength(1);
    expect(result.current.hasNextPage).toBe(true);
    expect(mockFetchVideosV2).not.toHaveBeenCalled();
    expect(window.__DIVINE_FEED__).toBeUndefined();

    // Pagination continues from the hydrated page's v2 cursor
    mockFetchVideosV2.mockResolvedValueOnce({
      videos: [makeRawVideo({ id: 'page2-video', d_tag: 'vine-2' })],
      has_more: false,
      next_cursor: undefined,
    });
    mockTransformToVideoPage.mockImplementationOnce(transformToVideoPage);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => {
      expect(result.current.data?.pages).toHaveLength(2);
    });

    expect(mockFetchVideosV2).toHaveBeenCalledWith(
      'https://api.divine.video',
      expect.objectContaining({ before: 'o:10' })
    );
    expect(result.current.data?.pages[1].videos[0].id).toBe('page2-video');
  });

  it('does not leak initial edge data when switching feedType on the same hook instance', async () => {
    const { transformToVideoPage } = await vi.importActual<typeof import('@/lib/funnelcakeTransform')>(
      '@/lib/funnelcakeTransform'
    );
    mockTransformToVideoPage.mockImplementationOnce(transformToVideoPage);

    window.__DIVINE_FEED__ = {
      videos: [makeRawVideo({ id: 'trending-edge-1', d_tag: 'vine-1' })],
      has_more: false,
    } as never;
    window.__DIVINE_FEED_TYPE__ = 'trending';

    const { result, rerender } = renderHook(
      ({ feedType }: { feedType: 'trending' | 'recent' }) =>
        useInfiniteVideosFunnelcake({ feedType, pageSize: 10 }),
      {
        initialProps: { feedType: 'trending' as const },
        wrapper: createWrapper(),
      }
    );

    expect(result.current.data?.pages[0].videos[0].id).toBe('trending-edge-1');

    mockFetchVideos.mockResolvedValueOnce({
      videos: [makeRawVideo({ id: 'recent-net-1', d_tag: 'vine-recent-1' })],
      has_more: false,
    });
    mockTransformToVideoPage.mockImplementationOnce(transformToVideoPage);

    rerender({ feedType: 'recent' });

    await waitFor(() => {
      expect(result.current.data?.pages[0].videos[0].id).toBe('recent-net-1');
    });
    expect(mockFetchVideos).toHaveBeenCalledTimes(1);
  });

  it('uses an injected envelope with videos and skips the network fetch', async () => {
    const { transformToVideoPage } = await vi.importActual<typeof import('@/lib/funnelcakeTransform')>(
      '@/lib/funnelcakeTransform'
    );
    mockTransformToVideoPage.mockImplementationOnce(transformToVideoPage);

    window.__DIVINE_FEED__ = {
      videos: [makeRawVideo()],
      has_more: true,
      next_cursor: 'o:10',
    } as never;
    window.__DIVINE_FEED_TYPE__ = 'trending';

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'trending', pageSize: 10 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    // Opaque-cursor feed: injected envelope passed straight through with 'cursor' type
    expect(mockTransformToVideoPage).toHaveBeenCalledWith(
      expect.objectContaining({ next_cursor: 'o:10' }),
      'cursor', 0,
    );
    expect(result.current.data?.pages[0].videos[0].navigationIndex).toBe(0);
    expect(mockFetchVideosV2).not.toHaveBeenCalled();
    expect(result.current.data?.pages[0].videos).toHaveLength(1);
    expect(result.current.hasNextPage).toBe(true);
    expect(window.__DIVINE_FEED__).toBeUndefined();
  });

  it('falls back to the network fetch when the injected payload parses empty', async () => {
    window.__DIVINE_FEED__ = [] as never;
    window.__DIVINE_FEED_TYPE__ = 'trending';
    mockTransformToVideoPage
      .mockReturnValueOnce({ videos: [], nextCursor: undefined, hasMore: false })
      .mockReturnValueOnce({
        videos: [{ id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' }],
        nextCursor: undefined,
        hasMore: false,
      });
    mockFetchVideosV2.mockResolvedValueOnce({ videos: [{}], has_more: false, next_cursor: undefined });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'trending', pageSize: 10 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockFetchVideosV2).toHaveBeenCalled();
    expect(result.current.data?.pages[0].videos).toHaveLength(1);
  });

  it('wraps injected bare arrays for v1-paginated feeds so scrolling can continue', async () => {
    const rawVideos = Array.from({ length: 10 }, (_, i) => ({ id: `raw-${i}`, created_at: 1000 - i }));
    window.__DIVINE_FEED__ = rawVideos as never;
    window.__DIVINE_FEED_TYPE__ = 'recent';
    mockTransformToVideoPage.mockReturnValueOnce({
      videos: [{ id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' }],
      nextCursor: 1234567,
      hasMore: true,
    });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recent', pageSize: 10 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockNormalizeVideoArrayResponse).toHaveBeenCalledWith(rawVideos, {
      sort: 'recent',
      limit: 10,
    });
    expect(mockTransformToVideoPage).toHaveBeenCalledWith(
      expect.objectContaining({ videos: rawVideos, has_more: true }),
      'timestamp', 0,
    );
    expect(result.current.data?.pages[0].videos[0].navigationIndex).toBe(0);
    expect(mockFetchVideos).not.toHaveBeenCalled();
  });

  it('hydrates classics from an edge-injected bare array and paginates from its length', async () => {
    const rawVideos = Array.from({ length: 12 }, (_, i) => makeRawVideo({ id: `classic-${i}`, d_tag: `vine-${i}` }));
    window.__DIVINE_FEED__ = rawVideos as never;
    window.__DIVINE_FEED_TYPE__ = 'classics';
    const { transformToVideoPage } = await vi.importActual<typeof import('@/lib/funnelcakeTransform')>(
      '@/lib/funnelcakeTransform'
    );
    mockTransformToVideoPage.mockImplementationOnce(transformToVideoPage);

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'classics', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockFetchVideos).not.toHaveBeenCalled();
    expect(result.current.data?.pages[0].videos).toHaveLength(12);
    expect(result.current.hasNextPage).toBe(true);
    expect(window.__DIVINE_FEED__).toBeUndefined();
  });
});

describe('useInfiniteVideosFunnelcake', () => {
  it('falls back to loop-count sorting when watching has no hashtag videos', async () => {
    mockSearchVideos
      .mockResolvedValueOnce({
        videos: [],
        has_more: false,
        next_cursor: undefined,
      })
      .mockResolvedValueOnce({
        videos: [{}],
        has_more: false,
        next_cursor: undefined,
      });
    mockTransformToVideoPage.mockReturnValueOnce({
      videos: [{ id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' }],
      nextCursor: undefined,
      hasMore: false,
    });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({
        feedType: 'hashtag',
        hashtag: 'twerkvine',
        sortMode: 'watching',
        pageSize: 12,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockSearchVideos).toHaveBeenNthCalledWith(
      1,
      'https://api.divine.video',
      expect.objectContaining({
        tag: 'twerkvine',
        sort: 'watching',
        limit: 12,
        signal: expect.any(AbortSignal),
      })
    );
    expect(mockSearchVideos).toHaveBeenNthCalledWith(
      2,
      'https://api.divine.video',
      expect.objectContaining({
        tag: 'twerkvine',
        sort: 'loops',
        limit: 12,
        signal: expect.any(AbortSignal),
      })
    );
  });

  it('requests native popular videos with period and excludes classic Vines', async () => {
    mockFetchVideosV2.mockResolvedValueOnce({
      videos: [{}],
      has_more: true,
      next_cursor: 'o:12',
    });
    mockTransformToVideoPage.mockReturnValueOnce({
      videos: [{ id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' }],
      nextCursor: undefined,
      rawCursor: 'o:12',
      hasMore: true,
    });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({
        feedType: 'popular',
        popularSource: 'new',
        popularPeriod: 'now',
        pageSize: 12,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockFetchVideosV2).toHaveBeenCalledWith(
      'https://api.divine.video',
      expect.objectContaining({
        sort: 'popular',
        period: 'now',
        exclude_platform: 'vine',
        limit: 12,
        signal: expect.any(AbortSignal),
      })
    );
    expect(result.current.hasNextPage).toBe(true);
  });

  it('requests Trending for a category feed with no sort chosen', async () => {
    mockFetchVideos.mockResolvedValueOnce({
      videos: [{}],
      has_more: false,
      next_cursor: undefined,
    });
    mockTransformToVideoPage.mockReturnValueOnce({
      videos: [{ id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' }],
      nextCursor: undefined,
      hasMore: false,
    });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({
        feedType: 'category',
        category: 'comedy',
        pageSize: 12,
      }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockFetchVideos).toHaveBeenCalledTimes(1);
    expect(mockFetchVideos).toHaveBeenCalledWith(
      'https://api.divine.video',
      expect.objectContaining({
        category: 'comedy',
        sort: 'trending',
        limit: 12,
      })
    );
    expect(mockFetchVideos.mock.calls[0][1]).not.toHaveProperty('classic');
    expect(mockFetchVideos.mock.calls[0][1]).not.toHaveProperty('platform');
  });

  it('stops v2 cursor pagination when a cursor page transforms to zero videos', async () => {
    mockFetchVideosV2.mockResolvedValueOnce({
      videos: [{}],
      has_more: true,
      next_cursor: 'o:12',
    });
    mockTransformToVideoPage.mockReturnValueOnce({
      videos: [],
      nextCursor: undefined,
      rawCursor: 'o:12',
      hasMore: true,
    });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'trending', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(result.current.data?.pages[0].videos).toEqual([]);
    expect(result.current.hasNextPage).toBe(false);
  });

  it('loads a separate recommendations queue when the viewer changes', async () => {
    mockFetchRecommendations.mockImplementation(async (_url, { pubkey }) => ({
      videos: [makeRawVideo({ id: pubkey })], has_more: false,
    }));
    mockTransformToVideoPage.mockImplementation(
      (await vi.importActual<typeof import('@/lib/funnelcakeTransform')>('@/lib/funnelcakeTransform')).transformToVideoPage,
    );
    const { result, rerender } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recommendations' }),
      { wrapper: createWrapper() },
    );
    await waitFor(() => expect(result.current.data?.pages[0].videos[0].id).toBe(activeViewer));
    activeViewer = 'b'.repeat(64);
    rerender();
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data?.pages[0].videos[0].id).toBe(activeViewer));
  });

  it('uses cursor-based pagination for recommendations', async () => {
    // Page 1: server returns cursor for next page
    mockFetchRecommendations
      .mockResolvedValueOnce({ videos: [{}], has_more: true, next_cursor: 'cursor-page2' });

    mockTransformToVideoPage
      .mockReturnValueOnce({
        videos: [
          { id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' },
          { id: 'video-2', pubkey: 'p2', kind: 34236, createdAt: 100, vineId: 'd-2' },
        ],
        nextCursor: undefined,
        rawCursor: 'cursor-page2',
        hasMore: true,
      });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recommendations', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    // First page loaded — check the page data
    const page1 = result.current.data?.pages[0];
    expect(page1?.videos).toHaveLength(2);
    expect(page1?.recommendationsCursor).toBe('cursor-page2');
    expect(result.current.hasNextPage).toBe(true);
  });

  it('falls back to popular pagination when recommendations return no cursor', async () => {
    mockFetchRecommendations
      .mockResolvedValueOnce({ videos: [{}], has_more: false, next_cursor: null });

    mockFetchVideos
      .mockResolvedValueOnce({ videos: [{}], has_more: false, next_cursor: undefined });

    mockTransformToVideoPage
      .mockReturnValueOnce({
        videos: [
          { id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' },
        ],
        nextCursor: undefined,
        hasMore: false,
      })
      .mockReturnValueOnce({
        videos: [
          { id: 'video-2', pubkey: 'p2', kind: 34236, createdAt: 100, vineId: 'd-2' },
        ],
        nextCursor: undefined,
        offset: undefined,
        hasMore: false,
      });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recommendations', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    // Page should have no recCursor
    const page = result.current.data?.pages[0];
    expect(page?.recommendationsCursor).toBeUndefined();
    // Recommendations stop, but the feed should continue via popular fallback
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => {
      expect(result.current.data?.pages).toHaveLength(2);
    });

    expect(mockTransformToVideoPage).toHaveBeenLastCalledWith(expect.anything(), 'offset', 12);
    expect(mockFetchVideos).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        sort: 'popular',
        limit: 12,
        offset: 1,
        signal: expect.any(AbortSignal),
      })
    );
  });

  it('falls back to popular pagination when recommendations return duplicate pages', async () => {
    // Server returns the same videos for both pages (offset/cursor ignored)
    const sameVideos = [
      { id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' },
      { id: 'video-2', pubkey: 'p2', kind: 34236, createdAt: 100, vineId: 'd-2' },
    ];
    const popularVideos = [
      { id: 'video-3', pubkey: 'p3', kind: 34236, createdAt: 99, vineId: 'd-3' },
      { id: 'video-4', pubkey: 'p4', kind: 34236, createdAt: 98, vineId: 'd-4' },
    ];

    mockFetchRecommendations
      .mockResolvedValueOnce({ videos: [{}], has_more: true, next_cursor: '12' })
      .mockResolvedValueOnce({ videos: [{}], has_more: true, next_cursor: '24' });

    mockFetchVideos
      .mockResolvedValueOnce({ videos: [{}], has_more: false, next_cursor: undefined });

    mockTransformToVideoPage
      .mockReturnValueOnce({ videos: sameVideos, nextCursor: undefined, rawCursor: '12', hasMore: true })
      .mockReturnValueOnce({ videos: sameVideos, nextCursor: undefined, rawCursor: '24', hasMore: true })
      .mockReturnValueOnce({ videos: popularVideos, nextCursor: undefined, offset: undefined, hasMore: false });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recommendations', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => {
      expect(mockFetchRecommendations).toHaveBeenCalledTimes(2);
    });

    expect(mockFetchRecommendations).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      expect.objectContaining({
        cursor: '12',
        offset: 12,
        limit: 12,
      })
    );

    await waitFor(() => {
      expect(result.current.data?.pages).toHaveLength(2);
    });

    expect(mockFetchVideos).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        sort: 'popular',
        limit: 12,
        offset: 2,
        signal: expect.any(AbortSignal),
      })
    );

    expect(result.current.data?.pages[1]?.videos).toEqual(popularVideos);
  });

  it.each([
    { name: 'times out', error: Object.assign(new Error('Timeout'), { isTimeout: true }) },
    { name: 'fails', error: Object.assign(new Error('Service Unavailable'), { statusCode: 503 }) },
  ])('loads and paginates popular videos when the initial recommendations request $name', async ({ error }) => {
    const popularVideos = [
      { id: 'video-pop-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' },
    ];
    mockFetchRecommendations.mockRejectedValueOnce(error);
    mockFetchVideos
      .mockResolvedValueOnce({ videos: [{}], has_more: true, next_cursor: '12' })
      .mockResolvedValueOnce({ videos: [{}], has_more: false });
    mockTransformToVideoPage
      .mockReturnValueOnce({ videos: popularVideos, fetchedRows: 1, offset: 12, hasMore: true })
      .mockReturnValueOnce({ videos: [], fetchedRows: 1, hasMore: false });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recommendations', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockFetchRecommendations).toHaveBeenCalledTimes(1);
    expect(mockFetchVideos).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        sort: 'popular',
        limit: 12,
        offset: 0,
        signal: expect.any(AbortSignal),
      })
    );
    expect(result.current.data?.pages[0]?.videos).toEqual(popularVideos);
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    expect(mockFetchRecommendations).toHaveBeenCalledTimes(1);
    expect(mockFetchVideos).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({
      sort: 'popular',
      offset: 12,
    }));
    await waitFor(() => {
      expect(result.current.hasNextPage).toBe(false);
    });
  });

  it('continues popular after the videos already shown when a later recommendations page fails', async () => {
    const recommendedVideos = [
      { id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' },
      { id: 'video-2', pubkey: 'p2', kind: 34236, createdAt: 100, vineId: 'd-2' },
    ];
    const popularVideos = [
      { id: 'video-pop-1', pubkey: 'p3', kind: 34236, createdAt: 99, vineId: 'd-3' },
    ];
    mockFetchRecommendations
      .mockResolvedValueOnce({ videos: [{}], has_more: true, next_cursor: '12' })
      .mockRejectedValueOnce(Object.assign(new Error('Service Unavailable'), { statusCode: 503 }));
    mockFetchVideos.mockResolvedValueOnce({ videos: [{}], has_more: false });
    mockTransformToVideoPage
      .mockReturnValueOnce({ videos: recommendedVideos, fetchedRows: 2, rawCursor: '12', hasMore: true })
      .mockReturnValueOnce({ videos: popularVideos, fetchedRows: 1, hasMore: false });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recommendations', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(result.current.data?.pages[0]?.videos).toEqual(recommendedVideos);
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => {
      expect(result.current.data?.pages[1]?.videos).toEqual(popularVideos);
    });
    expect(mockFetchRecommendations).toHaveBeenCalledTimes(2);
    expect(mockFetchVideos).toHaveBeenCalledTimes(1);
    expect(mockFetchVideos).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        sort: 'popular',
        limit: 12,
        offset: 2,
        signal: expect.any(AbortSignal),
      })
    );
  });

  it.each([
    { name: 'times out', error: Object.assign(new Error('Timeout'), { isTimeout: true }) },
    { name: 'returns a 4xx', error: Object.assign(new Error('Bad Request'), { statusCode: 400 }) },
  ])('does not retry recommendations that $name when the popular fallback also fails', async ({ error }) => {
    mockFetchRecommendations.mockRejectedValueOnce(error);
    mockFetchVideos.mockRejectedValueOnce(Object.assign(new Error('Service Unavailable'), { statusCode: 503 }));

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recommendations', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    expect(mockFetchRecommendations).toHaveBeenCalledTimes(1);
    expect(mockFetchVideos).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe(error);
  });

  it('recovers when retrying after recommendations and the popular fallback both return a 503', async () => {
    const serverError = Object.assign(new Error('Service Unavailable'), { statusCode: 503 });
    const recommendedVideos = [
      { id: 'video-1', pubkey: 'p1', kind: 34236, createdAt: 101, vineId: 'd-1' },
    ];
    mockFetchRecommendations
      .mockRejectedValueOnce(serverError)
      .mockResolvedValueOnce({ videos: [{}], has_more: true, next_cursor: '12' });
    mockFetchVideos.mockRejectedValueOnce(serverError);
    mockTransformToVideoPage.mockReturnValueOnce({
      videos: recommendedVideos,
      fetchedRows: 1,
      rawCursor: '12',
      hasMore: true,
    });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recommendations', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.data?.pages[0]?.videos).toEqual(recommendedVideos);
    });
    expect(mockFetchRecommendations).toHaveBeenCalledTimes(2);
    expect(mockFetchVideos).toHaveBeenCalledTimes(1);
  });

  it('makes one recommendations request and skips popular fallback after an AbortError', async () => {
    const abortError = new DOMException('Aborted', 'AbortError');
    mockFetchRecommendations.mockRejectedValueOnce(abortError);

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'recommendations', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    expect(mockFetchRecommendations).toHaveBeenCalledTimes(1);
    expect(mockFetchVideos).not.toHaveBeenCalled();
  });

  it('does not retry timed-out or 4xx Funnelcake fetches', async () => {
    const { shouldRetryFunnelcakeFetch } = await import('./useInfiniteVideosFunnelcake');

    const timeoutError = Object.assign(new Error('Timeout'), { isTimeout: true, statusCode: null });
    const domTimeoutError = new DOMException('Timed out', 'TimeoutError');
    const badRequestError = Object.assign(new Error('Bad Request'), { statusCode: 400, isTimeout: false });
    const serverError = Object.assign(new Error('Service Unavailable'), { statusCode: 503, isTimeout: false });

    expect(shouldRetryFunnelcakeFetch('recommendations', 0, timeoutError)).toBe(false);
    expect(shouldRetryFunnelcakeFetch('recommendations', 0, domTimeoutError)).toBe(false);
    expect(shouldRetryFunnelcakeFetch('trending', 0, timeoutError)).toBe(false);
    expect(shouldRetryFunnelcakeFetch('trending', 0, badRequestError)).toBe(false);
    expect(shouldRetryFunnelcakeFetch('recommendations', 0, serverError)).toBe(true);
    expect(shouldRetryFunnelcakeFetch('recommendations', 1, serverError)).toBe(false);
    expect(shouldRetryFunnelcakeFetch('trending', 0, serverError)).toBe(true);
    expect(shouldRetryFunnelcakeFetch('trending', 1, serverError)).toBe(true);
    expect(shouldRetryFunnelcakeFetch('trending', 2, serverError)).toBe(false);
  });
});

describe('pre-burned iconic classics feed', () => {
  afterEach(() => {
    delete window.__DIVINE_FEED__;
    delete window.__DIVINE_FEED_TYPE__;
    delete window.__DIVINE_FEED_API__;
    clearFunnelcakeApiModeOverride();
  });

  it('fetches staging Classics when both opening feeds came from production', async () => {
    const productionApi = 'https://api.divine.video';
    const stagingApi = 'https://api.staging.divine.video';
    const productionVideo = makeRawVideo({ d_tag: 'production-video' });
    mockGetPreburnedIconicClassics.mockImplementation(
      (apiBaseUrl) => apiBaseUrl === productionApi ? [productionVideo] : [],
    );
    window.__DIVINE_FEED__ = [productionVideo];
    window.__DIVINE_FEED_TYPE__ = 'classics';
    window.__DIVINE_FEED_API__ = productionApi;
    setFunnelcakeApiModeOverride('staging');

    const { transformToVideoPage } = await vi.importActual<typeof import('@/lib/funnelcakeTransform')>(
      '@/lib/funnelcakeTransform'
    );
    mockTransformToVideoPage.mockImplementation(transformToVideoPage);
    mockFetchVideos.mockResolvedValueOnce({ videos: [makeRawVideo({ d_tag: 'staging-video' })] });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'classics' }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockGetPreburnedIconicClassics).toHaveBeenCalledWith(stagingApi);
    expect(mockFetchVideos).toHaveBeenCalledWith(stagingApi, expect.anything());
    expect(result.current.data?.pages[0].videos.map((video) => video.vineId)).toEqual(['staging-video']);
  });

  it('serves pre-burned iconic classics across pages in curated order without calling fetchVideos and clears edge globals', async () => {
    const iconicRaw = [
      makeRawVideo({ id: 'a1'.repeat(32), pubkey: 'b1'.repeat(32), d_tag: 'iconic-1', title: 'First Iconic' }),
      makeRawVideo({ id: 'a2'.repeat(32), pubkey: 'b2'.repeat(32), d_tag: 'iconic-2', title: 'Second Iconic' }),
      makeRawVideo({ id: 'a3'.repeat(32), pubkey: 'b3'.repeat(32), d_tag: 'iconic-3', title: 'Third Iconic' }),
    ];
    mockGetPreburnedIconicClassics.mockReturnValue(iconicRaw);

    window.__DIVINE_FEED__ = [iconicRaw[0]] as never;
    window.__DIVINE_FEED_TYPE__ = 'classics';

    const { transformToVideoPage } = await vi.importActual<typeof import('@/lib/funnelcakeTransform')>(
      '@/lib/funnelcakeTransform'
    );
    mockTransformToVideoPage.mockImplementation(transformToVideoPage);

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'classics', pageSize: 2 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockFetchVideos).not.toHaveBeenCalled();
    expect(window.__DIVINE_FEED__).toBeUndefined();
    expect(window.__DIVINE_FEED_TYPE__).toBeUndefined();
    expect(result.current.data?.pages[0].videos.map((v) => v.vineId)).toEqual(['iconic-1', 'iconic-2']);
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => {
      expect(result.current.data?.pages).toHaveLength(2);
    });

    expect(mockFetchVideos).not.toHaveBeenCalled();
    expect(result.current.data?.pages[1].videos.map((v) => v.vineId)).toEqual(['iconic-3']);
    expect(result.current.hasNextPage).toBe(true);
  });

  it('rolls into the archive classics feed after pre-burned items and deduplicates repeats', async () => {
    const iconicRaw = [
      makeRawVideo({ id: 'a1'.repeat(32), pubkey: 'b1'.repeat(32), d_tag: 'iconic-1', title: 'Iconic 1' }),
      makeRawVideo({ id: 'a2'.repeat(32), pubkey: 'b2'.repeat(32), d_tag: 'iconic-2', title: 'Iconic 2' }),
    ];
    const archiveRaw = [
      makeRawVideo({ id: 'a2'.repeat(32), pubkey: 'b2'.repeat(32), d_tag: 'iconic-2', title: 'Iconic 2' }),
      makeRawVideo({ id: 'a4'.repeat(32), pubkey: 'b4'.repeat(32), d_tag: 'archive-1', title: 'Archive 1' }),
    ];
    mockGetPreburnedIconicClassics.mockReturnValue(iconicRaw);

    const { transformToVideoPage } = await vi.importActual<typeof import('@/lib/funnelcakeTransform')>(
      '@/lib/funnelcakeTransform'
    );
    mockTransformToVideoPage.mockImplementation(transformToVideoPage);
    mockFetchVideos.mockResolvedValueOnce({
      videos: archiveRaw,
      has_more: true,
      next_cursor: '2',
    });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'classics', pageSize: 2 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(result.current.data?.pages[0].videos.map((v) => v.vineId)).toEqual(['iconic-1', 'iconic-2']);
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => {
      expect(result.current.data?.pages).toHaveLength(2);
    });

    expect(mockFetchVideos).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        classic: true,
        platform: 'vine',
        sort: 'loops',
        limit: 2,
        offset: 0,
        signal: expect.any(AbortSignal),
      })
    );
    expect(result.current.data?.pages[1].videos.map((v) => v.vineId)).toEqual(['archive-1']);
    expect(result.current.data?.pages[1].fetchedRows).toBe(2);
    expect(result.current.hasNextPage).toBe(true);
  });

  it('skips an archive page of repeats in one load while counting all fetched rows', async () => {
    const iconicRaw = [
      makeRawVideo({ id: 'a1'.repeat(32), pubkey: 'b1'.repeat(32), d_tag: 'iconic-1' }),
      makeRawVideo({ id: 'a2'.repeat(32), pubkey: 'b2'.repeat(32), d_tag: 'iconic-2' }),
    ];
    const nextArchiveRaw = [
      makeRawVideo({ id: 'a5'.repeat(32), pubkey: 'b5'.repeat(32), d_tag: 'archive-2' }),
    ];
    mockGetPreburnedIconicClassics.mockReturnValue(iconicRaw);

    const { transformToVideoPage } = await vi.importActual<typeof import('@/lib/funnelcakeTransform')>(
      '@/lib/funnelcakeTransform'
    );
    mockTransformToVideoPage.mockImplementation(transformToVideoPage);
    mockFetchVideos
      .mockResolvedValueOnce({
        videos: iconicRaw,
        has_more: true,
        next_cursor: '2',
      })
      .mockResolvedValueOnce({
        videos: nextArchiveRaw,
        has_more: false,
        next_cursor: undefined,
      });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'classics', pageSize: 2 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.pages).toHaveLength(1);

    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));

    expect(mockFetchVideos).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      expect.objectContaining({ offset: 2 })
    );
    expect(result.current.data?.pages[1].videos.map((v) => v.vineId)).toEqual(['archive-2']);
    expect(result.current.data?.pages[1].fetchedRows).toBe(3);
    expect(result.current.hasNextPage).toBe(false);
  });

  it('falls back to fetchVideos when pre-burned snapshot parses to zero valid videos', async () => {
    mockGetPreburnedIconicClassics.mockReturnValue([
      makeRawVideo({ id: 'a1'.repeat(32), pubkey: 'b1'.repeat(32), d_tag: 'bad-1' }),
    ]);
    mockTransformToVideoPage
      .mockReturnValueOnce({ videos: [], fetchedRows: 1, nextCursor: undefined, hasMore: false })
      .mockReturnValueOnce({
        videos: [{ id: 'a9'.repeat(32), pubkey: 'b9'.repeat(32), kind: 34236, createdAt: 101, vineId: 'archive-fallback' }],
        fetchedRows: 1,
        nextCursor: undefined,
        hasMore: false,
      });
    mockFetchVideos.mockResolvedValueOnce({ videos: [{}], has_more: false, next_cursor: undefined });

    const { result } = renderHook(
      () => useInfiniteVideosFunnelcake({ feedType: 'classics', pageSize: 12 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(mockFetchVideos).toHaveBeenCalledTimes(1);
    expect(result.current.data?.pages[0].videos[0].vineId).toBe('archive-fallback');
  });
});
