// ABOUTME: Tests for paginated follower-list fetching
// ABOUTME: Covers authoritative server search and query-echo validation

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
  debugError: vi.fn(),
}));

import { getAllFollowerPubkeys, useFollowers } from './useFollowers';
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

describe('useFollowers', () => {
  beforeEach(() => {
    resetAllFunnelcakeCircuits();
    vi.clearAllMocks();
  });

  it('paginates the complete server-filtered result set', async () => {
    const matches = ['b'.repeat(64), 'c'.repeat(64)];
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return {
        ok: true,
        json: async () => ({
          followers: matches.slice(offset, offset + 1),
          total: matches.length,
          limit: 1,
          query: url.searchParams.get('q'),
        }),
      };
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useFollowers(PUBKEY, 'alice'), { wrapper });
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await result.current.fetchNextPage();
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));

    expect(getAllFollowerPubkeys(result.current.data)).toEqual(matches);
    expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls.every(([input]) =>
      String(input).includes('q=alice'))).toBe(true);
  });

  it('rejects an unfiltered response to a search request', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ followers: ['b'.repeat(64)], total: 1 }),
    })) as unknown as typeof fetch;

    const { result } = renderHook(() => useFollowers(PUBKEY, 'alice'), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(result.current.error).toEqual(new Error('Follow-list search unavailable'));
  });

  it('waits 15 seconds for a page rather than the shared 5-second timeout', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    try {
      global.fetch = vi.fn(async () => Response.json({ followers: ['b'.repeat(64)], total: 1 })) as unknown as typeof fetch;
      const { result } = renderHook(() => useFollowers(PUBKEY), { wrapper });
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

    global.fetch = vi.fn(async () => Response.json({ followers: ['b'.repeat(64)], total: 1 })) as unknown as typeof fetch;
    const { result } = renderHook(() => useFollowers(PUBKEY), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(getFunnelcakeStatus(apiUrl)).toMatchObject({ available: true, errorCount: 0 });
  });
});

describe('useFollowers with a search that looks like a secret key', () => {
  beforeEach(() => {
    resetAllFunnelcakeCircuits();
    vi.clearAllMocks();
  });

  it('skips the search', async () => {
    global.fetch = vi.fn() as unknown as typeof fetch;

    const { result } = renderHook(() => useFollowers(PUBKEY, `bob ${SYNTHETIC_NSEC}`), { wrapper });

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
