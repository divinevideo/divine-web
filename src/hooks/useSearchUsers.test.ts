import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { SYNTHETIC_NSEC } from '@/test/secretKeyFixture';

const mockSearchProfiles = vi.fn();
const mockNostrQuery = vi.fn();
const mockReportFunnelcakeFallback = vi.fn();
const mockIsFunnelcakeAvailable = vi.fn();

vi.mock('@/lib/funnelcakeClient', () => ({
  searchProfiles: mockSearchProfiles,
}));

vi.mock('@/config/api', () => ({
  API_CONFIG: {
    funnelcake: {
      baseUrl: 'https://funnelcake.example',
    },
  },
}));

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
}));

vi.mock('@/lib/funnelcakeFallbackReporting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/funnelcakeFallbackReporting')>()),
  reportFunnelcakeFallback: mockReportFunnelcakeFallback,
}));

vi.mock('@/lib/funnelcakeHealth', () => ({
  isFunnelcakeAvailable: mockIsFunnelcakeAvailable,
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockNostrQuery,
    },
  }),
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



let useSearchUsers: typeof import('./useSearchUsers').useSearchUsers;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();

  const hook = await import('./useSearchUsers');
  useSearchUsers = hook.useSearchUsers;

  mockIsFunnelcakeAvailable.mockReturnValue(true);
  mockNostrQuery.mockResolvedValue([]);
});

describe('useSearchUsers', () => {
  it('uses the configured Funnelcake API URL and falls back on timeout', async () => {
    mockSearchProfiles.mockRejectedValue(new DOMException('signal timed out', 'TimeoutError'));
    mockNostrQuery.mockResolvedValue([
      {
        pubkey: 'relay-user',
        content: JSON.stringify({
          name: 'jack',
          display_name: 'Jack Relay',
        }),
      },
    ]);

    const { result } = renderHook(
      () => useSearchUsers({ query: 'jack', limit: 20 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    }, { timeout: 3000 });
    expect(mockSearchProfiles).toHaveBeenCalledWith(
      'https://funnelcake.example',
      expect.objectContaining({
        query: 'jack',
        limit: 20,
        sortBy: 'relevance',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(mockNostrQuery).toHaveBeenCalledTimes(1);
    expect(mockReportFunnelcakeFallback).toHaveBeenCalledWith(expect.objectContaining({
      apiUrl: 'https://funnelcake.example',
      reason: expect.stringMatching(/aborted|timeout/i),
    }));
    expect(result.current.data).toEqual([
      {
        pubkey: 'relay-user',
        metadata: {
          name: 'jack',
          display_name: 'Jack Relay',
        },
      },
    ]);
  });

  it('falls back to relay search on Safari timeout errors ("Fetch is aborted" with isTimeout: true)', async () => {
    const safariTimeout = Object.assign(new Error('Fetch is aborted'), {
      name: 'FunnelcakeApiError',
      isTimeout: true,
    });
    mockSearchProfiles.mockRejectedValue(safariTimeout);
    mockNostrQuery.mockResolvedValue([
      {
        pubkey: 'relay-user',
        content: JSON.stringify({
          name: 'jack',
          display_name: 'Jack Relay',
        }),
      },
    ]);

    const { result } = renderHook(
      () => useSearchUsers({ query: 'jack', limit: 20 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    }, { timeout: 3000 });
    expect(mockNostrQuery).toHaveBeenCalledTimes(1);
    expect(mockReportFunnelcakeFallback).toHaveBeenCalledWith(expect.objectContaining({
      apiUrl: 'https://funnelcake.example',
      error: safariTimeout,
    }));
  });

  it('returns empty results for URL-like queries without calling the API', async () => {
    const { result } = renderHook(
      () => useSearchUsers({ query: 'https://vine.co/v/hAgW0mP5zKL//', limit: 20 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockSearchProfiles).not.toHaveBeenCalled();
    expect(mockNostrQuery).not.toHaveBeenCalled();
    expect(result.current.data).toEqual([]);
  });

  it('returns empty results for scheme-less Vine URLs without calling the API', async () => {
    const { result } = renderHook(
      () => useSearchUsers({ query: 'vine.co/v/hAgW0mP5zKL', limit: 20 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockSearchProfiles).not.toHaveBeenCalled();
    expect(mockNostrQuery).not.toHaveBeenCalled();
    expect(result.current.data).toEqual([]);
  });

  it('rethrows AbortError from cancelled queries without reporting or falling back', async () => {
    mockSearchProfiles.mockRejectedValue(
      new DOMException('signal is aborted without reason', 'AbortError'),
    );

    const { result } = renderHook(
      () => useSearchUsers({ query: 'jack', limit: 20 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    }, { timeout: 3000 });

    expect(mockReportFunnelcakeFallback).not.toHaveBeenCalled();
    expect(mockNostrQuery).not.toHaveBeenCalled();
    expect(result.current.error?.name).toBe('AbortError');
  });

  it('skips Funnelcake entirely when the circuit breaker marks it unavailable', async () => {
    mockIsFunnelcakeAvailable.mockReturnValue(false);
    mockNostrQuery.mockResolvedValue([
      {
        pubkey: 'relay-user',
        content: JSON.stringify({
          name: 'jack',
        }),
      },
    ]);

    const { result } = renderHook(
      () => useSearchUsers({ query: 'jack', limit: 20 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockSearchProfiles).not.toHaveBeenCalled();
    expect(mockReportFunnelcakeFallback).toHaveBeenCalledWith(expect.objectContaining({
      apiUrl: 'https://funnelcake.example',
      reason: 'Funnelcake unavailable or circuit breaker open',
    }));
    expect(result.current.data).toEqual([
      {
        pubkey: 'relay-user',
        metadata: {
          name: 'jack',
        },
      },
    ]);
  });

  it('filters suspicious results and prefers profiles with real signal', async () => {
    mockSearchProfiles.mockResolvedValue([
      {
        pubkey: 'high-signal',
        name: 'jack',
        display_name: 'Jack',
        nip05: '_@jack.divine.video',
        about: '',
        picture: 'https://media.divine.video/avatar.png',
        banner: '',
        follower_count: 0,
        video_count: 21,
      },
      {
        pubkey: 'suspicious',
        name: 'Jack',
        display_name: '',
        nip05: '',
        about: '<script>alert("jack")</script>',
        picture: 'https://iplogger.com/tracker.jpg',
        banner: '',
        follower_count: 0,
        video_count: 0,
      },
      {
        pubkey: 'low-signal',
        name: 'jackspam',
        display_name: '',
        nip05: '',
        about: '',
        picture: '',
        banner: '',
        follower_count: 0,
        video_count: 0,
      },
      {
        pubkey: 'real-user',
        name: 'jack',
        display_name: 'jack',
        nip05: 'j4ck.xyz',
        about: 'a quick bio because why not eh?',
        picture: 'https://m.primal.net/NJpr.jpg',
        banner: '',
        follower_count: 17,
        video_count: 0,
      },
    ]);

    const { result } = renderHook(
      () => useSearchUsers({ query: 'jack', limit: 20 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    const pubkeys = result.current.data?.map(user => user.pubkey) ?? [];

    expect(pubkeys).toEqual(['high-signal', 'real-user']);
    expect(pubkeys).not.toContain('suspicious');
    expect(pubkeys).not.toContain('low-signal');
    expect(mockNostrQuery).not.toHaveBeenCalled();
  });

  it('keeps exact sparse profile matches when stronger similar profiles exist', async () => {
    mockSearchProfiles.mockResolvedValue([
      {
        pubkey: 'similar-one',
        name: 'jackson',
        display_name: 'Jackson',
        nip05: 'jackson.example',
        about: 'making loops',
        picture: 'https://media.divine.video/jackson.png',
        banner: '',
        follower_count: 250,
        video_count: 4,
      },
      {
        pubkey: 'similar-two',
        name: 'jackie',
        display_name: 'Jackie',
        nip05: 'jackie.example',
        about: 'classic clips',
        picture: 'https://media.divine.video/jackie.png',
        banner: '',
        follower_count: 120,
        video_count: 8,
      },
      {
        pubkey: 'exact-sparse',
        name: 'jack',
        display_name: '',
        nip05: '',
        about: '',
        picture: '',
        banner: '',
        follower_count: 0,
        video_count: 0,
      },
    ]);

    const { result } = renderHook(
      () => useSearchUsers({ query: 'jack', limit: 20 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    const pubkeys = result.current.data?.map(user => user.pubkey) ?? [];

    expect(pubkeys).toContain('exact-sparse');
    expect(pubkeys.indexOf('exact-sparse')).toBeLessThan(pubkeys.indexOf('similar-one'));
    expect(pubkeys.indexOf('exact-sparse')).toBeLessThan(pubkeys.indexOf('similar-two'));
    expect(mockNostrQuery).not.toHaveBeenCalled();
  });

  it('falls back to relay search when profile search fails', async () => {
    mockSearchProfiles.mockRejectedValue(new Error('profile search failed'));
    mockNostrQuery.mockResolvedValue([
      {
        pubkey: 'relay-user',
        content: JSON.stringify({
          name: 'jack',
          display_name: 'Jack Relay',
        }),
      },
    ]);

    const { result } = renderHook(
      () => useSearchUsers({ query: 'jack', limit: 20 }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(mockNostrQuery).toHaveBeenCalledTimes(1);
    }, { timeout: 5000 });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
      expect(result.current.data).toEqual([
        {
          pubkey: 'relay-user',
          metadata: {
            name: 'jack',
            display_name: 'Jack Relay',
          },
        },
      ]);
    }, { timeout: 5000 });

    expect(mockReportFunnelcakeFallback).toHaveBeenCalledWith(expect.objectContaining({
      apiUrl: 'https://funnelcake.example',
      reason: 'profile search failed',
    }));
  }, 10000);

  it.each([
    ['bare #', '#'],
    ['# with trailing spaces', '#   '],
    ['repeated ###', '###'],
    ['punctuation-only input', '...'],
  ])('skips Funnelcake and relay requests for %s (#824)', async (_label, query) => {
    const { result } = renderHook(
      () => useSearchUsers({ query, limit: 20 }),
      { wrapper: createWrapper() }
    );

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    expect(mockSearchProfiles).not.toHaveBeenCalled();
    expect(mockNostrQuery).not.toHaveBeenCalled();
    expect(mockReportFunnelcakeFallback).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe('idle');
    expect(result.current.data).toBeUndefined();
  });

  it.each(['🔥', '❤️', '🇳🇿', '©', '12:30'])(
    'searches the relay directly for "%s", which Funnelcake rejects with HTTP 400 (#824)',
    async (query) => {
      mockNostrQuery.mockResolvedValue([
        { pubkey: 'relay-user', content: JSON.stringify({ name: 'relay user' }) },
      ]);

      const { result } = renderHook(
        () => useSearchUsers({ query, limit: 20 }),
        { wrapper: createWrapper() }
      );

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockSearchProfiles).not.toHaveBeenCalled();
      // No REST request follows, so the breaker's recovery probe must not be claimed
      expect(mockIsFunnelcakeAvailable).not.toHaveBeenCalled();
      expect(mockReportFunnelcakeFallback).not.toHaveBeenCalled();
      expect(mockNostrQuery).toHaveBeenCalledWith(
        [expect.objectContaining({ kinds: [0], search: query })],
        expect.anything(),
      );
      expect(result.current.data).toEqual([
        { pubkey: 'relay-user', metadata: { name: 'relay user' } },
      ]);
    },
  );
});

describe('useSearchUsers with input that looks like a secret key', () => {
  it.each([
    ['a whole key', SYNTHETIC_NSEC],
    ['a key among other words', `who owns ${SYNTHETIC_NSEC.toUpperCase()} please`],
  ])('skips the search for %s', async (_label, query) => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    try {
      const { result } = renderHook(
        () => useSearchUsers({ query, limit: 20 }),
        { wrapper: createWrapper() }
      );

      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
      });

      expect(mockSearchProfiles).not.toHaveBeenCalled();
      expect(mockNostrQuery).not.toHaveBeenCalled();
      expect(mockReportFunnelcakeFallback).not.toHaveBeenCalled();
      expect(JSON.stringify(infoSpy.mock.calls).toLowerCase()).not.toContain('nsec1');
      expect(result.current.fetchStatus).toBe('idle');
      expect(result.current.data).toBeUndefined();

      // A direct refetch skips the input as well
      await act(async () => {
        await result.current.refetch();
      });
      expect(mockSearchProfiles).not.toHaveBeenCalled();
      expect(mockNostrQuery).not.toHaveBeenCalled();
      expect(JSON.stringify(infoSpy.mock.calls).toLowerCase()).not.toContain('nsec1');
    } finally {
      infoSpy.mockRestore();
    }
  });
});
