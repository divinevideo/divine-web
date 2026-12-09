import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

import type { FunnelcakeVideoRaw } from '@/types/funnelcake';

const mockFetchVideos = vi.fn();
const mockFetchVideosV2 = vi.fn();
const mockSearchVideos = vi.fn();
const mockFetchRecommendations = vi.fn();
const mockTransformToVideoPage = vi.fn();

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: { pubkey: 'a'.repeat(64) },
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
  vi.clearAllMocks();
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
      'cursor'
    );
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
      'timestamp'
    );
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
});
