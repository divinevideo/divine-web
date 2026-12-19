import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { FEED_PAGE_SIZE } from '@/config/feed';
import type { RelayCapabilities } from '@/lib/relayCapabilities';

const mockUseInfiniteVideos = vi.fn();
const mockUseInfiniteVideosFunnelcake = vi.fn();
const mockUseFeaturedTabVideos = vi.fn();
const mockUseResolvedRelayCapabilities = vi.fn();

let relayUrl = 'wss://relay.divine.video';

const queryResult = {
  data: undefined,
  fetchNextPage: vi.fn(),
  hasNextPage: false,
  isLoading: false,
  error: null,
  refetch: vi.fn(),
};

function makeCapabilities(overrides: Partial<RelayCapabilities> = {}): RelayCapabilities {
  return {
    url: relayUrl,
    supportsNIP50: true,
    supportsSearch: true,
    supportsVideoSorts: true,
    supportsCategoryFeed: false,
    supportedSortModes: ['hot', 'top', 'rising', 'controversial'],
    detectedAt: Date.now(),
    source: 'optimistic',
    ...overrides,
  };
}

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: { relayUrl },
  }),
}));

vi.mock('@/hooks/useInfiniteVideos', () => ({
  useInfiniteVideos: mockUseInfiniteVideos,
}));

vi.mock('@/hooks/useInfiniteVideosFunnelcake', () => ({
  useInfiniteVideosFunnelcake: mockUseInfiniteVideosFunnelcake,
}));

vi.mock('@/hooks/useFeaturedTabVideos', () => ({
  useFeaturedTabVideos: mockUseFeaturedTabVideos,
}));

vi.mock('@/hooks/useRelayCapabilities', () => ({
  useResolvedRelayCapabilities: mockUseResolvedRelayCapabilities,
}));

// Blocklist behavior is covered in useVideoProvider.blocklist.test.ts;
// these routing tests run with an empty blocklist.
vi.mock('@/hooks/useFeedBlocklist', () => ({
  useFeedBlocklist: () => new Set<string>(),
}));

vi.mock('@/config/relays', async () => {
  const actual = await vi.importActual<typeof import('@/config/relays')>('@/config/relays');
  return actual;
});

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
}));

let useVideoProvider: typeof import('./useVideoProvider').useVideoProvider;
let chooseVideoDataSource: typeof import('./useVideoProvider').chooseVideoDataSource;
let canServeFeedViaWebsocket: typeof import('./useVideoProvider').canServeFeedViaWebsocket;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();

  relayUrl = 'wss://relay.divine.video';

  mockUseInfiniteVideos.mockReturnValue(queryResult);
  mockUseInfiniteVideosFunnelcake.mockReturnValue(queryResult);
  mockUseFeaturedTabVideos.mockReturnValue(queryResult);
  mockUseResolvedRelayCapabilities.mockReturnValue(makeCapabilities());

  const hook = await import('./useVideoProvider');
  useVideoProvider = hook.useVideoProvider;
  chooseVideoDataSource = hook.chooseVideoDataSource;
  canServeFeedViaWebsocket = hook.canServeFeedViaWebsocket;
});

describe('chooseVideoDataSource', () => {
  it('keeps category feeds on canonical Funnelcake', () => {
    relayUrl = 'wss://relay.damus.io';

    const decision = chooseVideoDataSource({
      feedType: 'category',
      relayUrl,
      relayCapabilities: makeCapabilities({
        url: relayUrl,
        supportsNIP50: false,
        supportsSearch: false,
        supportsVideoSorts: false,
        supportedSortModes: [],
      }),
    });

    expect(decision).toEqual(expect.objectContaining({
      dataSource: 'funnelcake',
      apiUrl: 'https://api.divine.video',
      reason: 'prefer-canonical-funnelcake-rest-api',
    }));
  });

  it('prefers Funnelcake for hot feeds even when the selected relay supports video sorting', () => {
    const decision = chooseVideoDataSource({
      feedType: 'trending',
      sortMode: 'hot',
      relayUrl: 'wss://relay.divine.video',
      relayCapabilities: makeCapabilities({ supportsVideoSorts: true }),
    });

    expect(decision).toEqual(expect.objectContaining({
      dataSource: 'funnelcake',
      apiUrl: 'https://api.divine.video',
      websocketFeedType: 'trending',
      reason: 'prefer-selected-relay-funnelcake-rest-api',
    }));
  });

  it('falls back to canonical Funnelcake for hot feeds on relays without video-sort support', () => {
    relayUrl = 'wss://relay.damus.io';

    const decision = chooseVideoDataSource({
      feedType: 'trending',
      sortMode: 'hot',
      relayUrl,
      relayCapabilities: makeCapabilities({
        url: relayUrl,
        supportsVideoSorts: false,
        supportedSortModes: [],
      }),
    });

    expect(decision).toEqual(expect.objectContaining({
      dataSource: 'funnelcake',
      apiUrl: 'https://api.divine.video',
      reason: 'prefer-canonical-funnelcake-rest-api',
    }));
  });
});

describe('canServeFeedViaWebsocket', () => {
  it('rejects unsupported category feeds', () => {
    expect(canServeFeedViaWebsocket('category', 'hot', makeCapabilities())).toBe(false);
  });

  it('allows profile feeds even when relay-side video sorting is unavailable', () => {
    expect(canServeFeedViaWebsocket('profile', 'hot', makeCapabilities({
      supportsVideoSorts: false,
      supportedSortModes: [],
    }))).toBe(true);
  });
});

describe('useVideoProvider', () => {
  it('starts classics from offset 0 so CDN caching and edge hydration can be reused', () => {
    renderHook(() =>
      useVideoProvider({
        feedType: 'classics',
      })
    );

    expect(mockUseInfiniteVideosFunnelcake).toHaveBeenCalledWith(expect.objectContaining({
      feedType: 'classics',
      apiUrl: 'https://api.divine.video',
      enabled: true,
    }));
    const callArg = mockUseInfiniteVideosFunnelcake.mock.calls.at(-1)?.[0];
    expect(callArg?.randomizeWithinTop).toBeUndefined();
  });

  it('routes category feeds away from the WebSocket hook', () => {
    relayUrl = 'wss://relay.damus.io';
    mockUseResolvedRelayCapabilities.mockReturnValue(makeCapabilities({
      url: relayUrl,
      supportsNIP50: false,
      supportsSearch: false,
      supportsVideoSorts: false,
      supportedSortModes: [],
    }));

    const { result } = renderHook(() =>
      useVideoProvider({
        feedType: 'category',
        category: 'dance',
      })
    );

    expect(mockUseInfiniteVideosFunnelcake).toHaveBeenCalledWith(expect.objectContaining({
      feedType: 'category',
      apiUrl: 'https://api.divine.video',
      category: 'dance',
      // No sort chosen: the Funnelcake hook then requests Trending for categories.
      sortMode: undefined,
      enabled: true,
    }));
    expect(mockUseInfiniteVideos).toHaveBeenCalledWith(expect.objectContaining({
      enabled: false,
    }));
    expect(result.current.dataSource).toBe('funnelcake');
  });

  it('routes popular feeds to Funnelcake with popular options and no WebSocket fallback', () => {
    const { result } = renderHook(() =>
      useVideoProvider({
        feedType: 'popular',
        popularSource: 'classic',
        popularPeriod: 'week',
      })
    );

    expect(mockUseInfiniteVideosFunnelcake).toHaveBeenCalledWith(expect.objectContaining({
      feedType: 'popular',
      apiUrl: 'https://api.divine.video',
      popularSource: 'classic',
      popularPeriod: 'week',
      enabled: true,
    }));
    expect(mockUseInfiniteVideos).toHaveBeenCalledWith(expect.objectContaining({
      enabled: false,
    }));
    expect(result.current.dataSource).toBe('funnelcake');
  });

  it('routes featured feeds to the REST-only featured hook with no WebSocket fallback', () => {
    const { result } = renderHook(() =>
      useVideoProvider({
        feedType: 'featured',
        featuredTabId: 'ft_1234abcd',
      })
    );

    expect(mockUseInfiniteVideosFunnelcake).toHaveBeenCalledWith(expect.objectContaining({
      enabled: false,
    }));
    expect(mockUseFeaturedTabVideos).toHaveBeenCalledWith(expect.objectContaining({
      configId: 'ft_1234abcd',
      apiUrl: 'https://api.divine.video',
      pageSize: FEED_PAGE_SIZE,
      enabled: true,
    }));
    expect(mockUseInfiniteVideos).toHaveBeenCalledWith(expect.objectContaining({
      enabled: false,
    }));
    expect(result.current.dataSource).toBe('funnelcake');
  });

  it('does not fall back to WebSocket when a featured REST query errors', () => {
    mockUseFeaturedTabVideos.mockReturnValue({
      ...queryResult,
      error: new Error('No featured videos'),
    });

    const { result } = renderHook(() =>
      useVideoProvider({
        feedType: 'featured',
        featuredTabId: 'ft_1234abcd',
      })
    );

    expect(mockUseInfiniteVideos).toHaveBeenCalledWith(expect.objectContaining({
      enabled: false,
    }));
    expect(result.current.dataSource).toBe('funnelcake');
    expect(result.current.error?.message).toBe('No featured videos');
  });

  it('prefers Funnelcake for Divine hot feeds', () => {
    mockUseResolvedRelayCapabilities.mockReturnValue(makeCapabilities({
      supportsVideoSorts: true,
    }));

    const { result } = renderHook(() =>
      useVideoProvider({
        feedType: 'trending',
        sortMode: 'hot',
      })
    );

    expect(mockUseInfiniteVideosFunnelcake).toHaveBeenCalledWith(expect.objectContaining({
      feedType: 'trending',
      apiUrl: 'https://api.divine.video',
      sortMode: 'watching',
      enabled: true,
    }));
    expect(mockUseInfiniteVideos).toHaveBeenCalledWith(expect.objectContaining({
      feedType: 'trending',
      sortMode: 'hot',
      enabled: false,
    }));
    expect(result.current.dataSource).toBe('funnelcake');
  });

  it('uses canonical Funnelcake for profile feeds on non-Divine relays', () => {
    relayUrl = 'wss://relay.damus.io';
    mockUseResolvedRelayCapabilities.mockReturnValue(makeCapabilities({
      url: relayUrl,
      supportsNIP50: false,
      supportsSearch: false,
      supportsVideoSorts: false,
      supportedSortModes: [],
    }));

    const { result } = renderHook(() =>
      useVideoProvider({
        feedType: 'profile',
        pubkey: 'a'.repeat(64),
        sortMode: 'hot',
      })
    );

    expect(mockUseInfiniteVideosFunnelcake).toHaveBeenCalledWith(expect.objectContaining({
      feedType: 'profile',
      apiUrl: 'https://api.divine.video',
      pubkey: 'a'.repeat(64),
      enabled: true,
    }));
    expect(mockUseInfiniteVideos).toHaveBeenCalledWith(expect.objectContaining({
      feedType: 'profile',
      pubkey: 'a'.repeat(64),
      sortMode: 'hot',
      enabled: false,
    }));
    expect(result.current.dataSource).toBe('funnelcake');
  });

  it('falls back to WebSocket after a Funnelcake failure when the relay can serve the feed', () => {
    mockUseInfiniteVideosFunnelcake.mockReturnValue({
      ...queryResult,
      error: new Error('rest failed'),
    });

    const { result } = renderHook(() =>
      useVideoProvider({
        feedType: 'recent',
      })
    );

    expect(mockUseInfiniteVideosFunnelcake).toHaveBeenCalledWith(expect.objectContaining({
      feedType: 'recent',
      apiUrl: 'https://api.divine.video',
      enabled: true,
    }));
    expect(mockUseInfiniteVideos).toHaveBeenCalledWith(expect.objectContaining({
      feedType: 'recent',
      enabled: true,
    }));
    expect(result.current.dataSource).toBe('websocket');
  });

  it('reports fetched count from unfiltered active query pages', () => {
    mockUseInfiniteVideosFunnelcake.mockReturnValue({
      ...queryResult,
      data: {
        pages: [
          { videos: [{ pubkey: 'a' }, { pubkey: 'b' }], nextCursor: undefined },
          { videos: [{ pubkey: 'a' }], nextCursor: undefined },
        ],
        pageParams: [undefined, 2],
      },
    });

    const { result } = renderHook(() =>
      useVideoProvider({
        feedType: 'discovery',
      })
    );

    expect(result.current.fetchedCount).toBe(3);
  });

  it('disables the NIP-11 relay capability fetch while Funnelcake serves the feed cleanly and enables it on Funnelcake error', () => {
    renderHook(() =>
      useVideoProvider({
        feedType: 'discovery',
      })
    );

    expect(mockUseResolvedRelayCapabilities).toHaveBeenCalledWith(
      'wss://relay.divine.video',
      { enabled: false },
    );

    mockUseResolvedRelayCapabilities.mockClear();
    mockUseInfiniteVideosFunnelcake.mockReturnValue({
      ...queryResult,
      error: new Error('rest failed'),
    });

    renderHook(() =>
      useVideoProvider({
        feedType: 'discovery',
      })
    );

    expect(mockUseResolvedRelayCapabilities).toHaveBeenCalledWith(
      'wss://relay.divine.video',
      { enabled: true },
    );
  });
});
