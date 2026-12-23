// ABOUTME: Tests for useBatchedAuthors Funnelcake fallback and abort handling (#459)
// ABOUTME: Cancelled queries must not be reported as fallbacks; genuine failures must be

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

const mockNostrQuery = vi.fn();
const mockReportFunnelcakeFallback = vi.fn();
const mockIsFunnelcakeAvailable = vi.fn();
const mockRecordFunnelcakeFailure = vi.fn();
const mockRecordFunnelcakeSuccess = vi.fn();
const mockReleaseFunnelcakeProbe = vi.fn();

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
  debugError: vi.fn(),
}));

vi.mock('@/lib/funnelcakeFallbackReporting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/funnelcakeFallbackReporting')>()),
  reportFunnelcakeFallback: mockReportFunnelcakeFallback,
}));

vi.mock('@/lib/funnelcakeHealth', () => ({
  isFunnelcakeAvailable: mockIsFunnelcakeAvailable,
  recordFunnelcakeFailure: mockRecordFunnelcakeFailure,
  recordFunnelcakeSuccess: mockRecordFunnelcakeSuccess,
  releaseFunnelcakeProbe: mockReleaseFunnelcakeProbe,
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

let useBatchedAuthors: typeof import('./useBatchedAuthors').useBatchedAuthors;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  global.fetch = vi.fn();

  ({ useBatchedAuthors } = await import('./useBatchedAuthors'));

  mockIsFunnelcakeAvailable.mockReturnValue(true);
  mockNostrQuery.mockResolvedValue([]);
});

describe('useBatchedAuthors', () => {
  it('reports a fallback and queries the relay when the REST call fails', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      text: () => Promise.resolve('Server error'),
    });

    const { result } = renderHook(
      () => useBatchedAuthors(['pubkey-1']),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockReportFunnelcakeFallback).toHaveBeenCalledWith(expect.objectContaining({
      source: 'useBatchedAuthors',
      reason: 'Funnelcake bulk users error: 500 Internal Server Error',
    }));
    expect(mockNostrQuery).toHaveBeenCalledTimes(1);
  });

  it('rethrows AbortError from cancelled queries without reporting or falling back', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new DOMException('signal is aborted without reason', 'AbortError'),
    );

    const { result } = renderHook(
      () => useBatchedAuthors(['pubkey-1']),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    }, { timeout: 3000 });

    expect(mockReportFunnelcakeFallback).not.toHaveBeenCalled();
    expect(mockRecordFunnelcakeFailure).not.toHaveBeenCalled();
    expect(mockReleaseFunnelcakeProbe).toHaveBeenCalled();
    expect(mockNostrQuery).not.toHaveBeenCalled();
  });

  it('asks the relay when the REST call times out, even if the engine calls it an abort', async () => {
    const timedOut = AbortSignal.abort(new DOMException('Timed out', 'TimeoutError'));
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timedOut);
    vi.mocked(global.fetch).mockRejectedValueOnce(new DOMException('Fetch is aborted', 'AbortError'));

    try {
      const { result } = renderHook(() => useBatchedAuthors(['pubkey-1']), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockNostrQuery).toHaveBeenCalledTimes(1);
      expect(mockReportFunnelcakeFallback).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({ isTimeout: true }),
      }));
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('propagates lud06 from POST /api/users/bulk', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        users: [
          {
            pubkey: 'pubkey-1',
            profile: { name: 'Creator 1', lud06: 'lnurl1example' },
          },
          {
            pubkey: 'pubkey-2',
            profile: { name: 'Creator 2', lud06: '' },
          },
        ],
        missing: [],
      }),
    } as Response);

    const { result } = renderHook(
      () => useBatchedAuthors(['pubkey-1', 'pubkey-2']),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data?.['pubkey-1']?.metadata?.lud06).toBe('lnurl1example');
    expect(result.current.data?.['pubkey-2']?.metadata?.lud06).toBeUndefined();
  });

  it('only sends the batch after a room miss is confirmed and refreshes on renewal', async () => {
    vi.mocked(global.fetch).mockImplementation(async () => ({
      ok: true,
      json: async () => ({ users: [], missing: ['pubkey-1'] }),
    } as Response));
    const room = { account: 'viewer', room: 'public room' };
    const { result, rerender } = renderHook(
      ({ expiresAt }) => useBatchedAuthors(['pubkey-1'], { ...room, expiresAt }),
      { initialProps: { expiresAt: Date.now() - 1 }, wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockNostrQuery).not.toHaveBeenCalled();

    const expiresAt = Date.now() + 300_000;
    rerender({ expiresAt });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(global.fetch).toHaveBeenCalledTimes(1);

    rerender({ expiresAt: expiresAt + 300_000 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
