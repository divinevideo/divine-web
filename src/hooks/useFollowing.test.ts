// ABOUTME: Tests for the following-list hook
// ABOUTME: Covers response-shape handling and pagination past the server page cap

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
  debugError: vi.fn(),
}));

import { getAllFollowingPubkeys, useFollowing } from './useFollowing';
import { API_CONFIG } from '@/config/api';
import { debugLog } from '@/lib/debug';
import { canAttemptFunnelcake, getFunnelcakeStatus, recordFunnelcakeFailure, resetAllFunnelcakeCircuits } from '@/lib/funnelcakeHealth';
import { SYNTHETIC_NSEC } from '@/test/secretKeyFixture';

const PUBKEY = 'a'.repeat(64);

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

function pubkeyAt(index: number): string {
  return index.toString(16).padStart(64, '0');
}

/** Mirrors the server: `limit` is clamped to its cap and `offset` slices the list. */
function mockPagedFollowing(total: number, serverCap = 100) {
  const all = Array.from({ length: total }, (_, index) => pubkeyAt(index));

  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 50), serverCap);

    return {
      ok: true,
      json: async () => ({
        following: all.slice(offset, offset + limit),
        limit,
        offset,
        total,
      }),
    };
  }) as unknown as typeof fetch;

  return all;
}

describe('useFollowing', () => {
  beforeEach(() => {
    resetAllFunnelcakeCircuits();
    vi.clearAllMocks();
  });

  it('returns the whole list when it fits in one page', async () => {
    const all = mockPagedFollowing(61);

    const { result } = renderHook(() => useFollowing(PUBKEY), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getAllFollowingPubkeys(result.current.data)).toEqual(all);
    expect(result.current.data?.pages[0].total).toBe(61);
  });

  it('pages past the server cap instead of silently truncating', async () => {
    // The endpoint clamps `limit` to 100 and reports the real size in `total`.
    // Reading one page leaves the caller with 100 of 250 and no signal that
    // anything is missing, so the follow-list dialog just loses people.
    const all = mockPagedFollowing(250);

    const { result } = renderHook(() => useFollowing(PUBKEY), { wrapper });

    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await result.current.fetchNextPage();
    await result.current.fetchNextPage();
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(getAllFollowingPubkeys(result.current.data)).toEqual(all);
  });

  it('uses the effective server limit when deciding whether a page is short', async () => {
    const all = mockPagedFollowing(90, 40);

    const { result } = renderHook(() => useFollowing(PUBKEY), { wrapper });

    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await result.current.fetchNextPage();
    await result.current.fetchNextPage();
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(getAllFollowingPubkeys(result.current.data)).toEqual(all);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('stops when a page comes back short even if total disagrees', async () => {
    // A total that overstates the list must not spin forever.
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        following: [pubkeyAt(0)],
        limit: 100,
        offset: 0,
        total: 9999,
      }),
    })) as unknown as typeof fetch;

    const { result } = renderHook(() => useFollowing(PUBKEY), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getAllFollowingPubkeys(result.current.data)).toHaveLength(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('searches on the server and accepts only an echoed query', async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      return {
        ok: true,
        json: async () => ({
          following: [pubkeyAt(1)],
          total: 1,
          limit: 100,
          query: url.searchParams.get('q'),
        }),
      };
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useFollowing(PUBKEY, 'alice'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(String((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][0]))
      .toContain('q=alice');
    expect(getAllFollowingPubkeys(result.current.data)).toEqual([pubkeyAt(1)]);
  });

  it('rejects an unfiltered response to a search request', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ following: [pubkeyAt(1)], total: 1, limit: 100 }),
    })) as unknown as typeof fetch;

    const { result } = renderHook(() => useFollowing(PUBKEY, 'alice'), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toEqual(new Error('Follow-list search unavailable'));
  });

  it('waits 15 seconds for a page rather than the shared 5-second timeout', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    try {
      global.fetch = vi.fn(async () => Response.json({ following: ['b'.repeat(64)], total: 1 })) as unknown as typeof fetch;
      const { result } = renderHook(() => useFollowing(PUBKEY), { wrapper });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(timeoutSpy.mock.calls).toEqual([[15_000]]);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('closes the circuit when its request is the recovery probe', async () => {
    const apiUrl = API_CONFIG.funnelcake.baseUrl;
    const outageStart = Date.now() - 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(outageStart);
    try {
      for (let i = 0; i < 3; i += 1) recordFunnelcakeFailure(apiUrl, 'HTTP 503');
      expect(canAttemptFunnelcake(apiUrl)).toBe(false);
    } finally {
      clock.mockRestore();
    }

    global.fetch = vi.fn(async () => Response.json({ following: ['b'.repeat(64)], total: 1 })) as unknown as typeof fetch;
    const { result } = renderHook(() => useFollowing(PUBKEY), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(getFunnelcakeStatus(apiUrl)).toMatchObject({ available: true, errorCount: 0 });
  });
});

describe('useFollowing with a search that looks like a secret key', () => {
  beforeEach(() => {
    resetAllFunnelcakeCircuits();
    vi.clearAllMocks();
  });

  it('skips the search', async () => {
    global.fetch = vi.fn() as unknown as typeof fetch;

    const { result } = renderHook(() => useFollowing(PUBKEY, `bob ${SYNTHETIC_NSEC}`), { wrapper });

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    expect(global.fetch).not.toHaveBeenCalled();
    expect(debugLog).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe('idle');
    expect(result.current.data).toBeUndefined();

    // A direct refetch skips the input as well
    await act(async () => {
      await result.current.refetch();
    });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(debugLog).not.toHaveBeenCalled();
  });
});
