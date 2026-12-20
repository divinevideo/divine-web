// ABOUTME: Tests for useAuthor Funnelcake fallback and abort handling (#459)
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

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
  debugError: vi.fn(),
}));

vi.mock('@/lib/eventCache', () => ({
  eventCache: {
    event: vi.fn().mockResolvedValue(undefined),
  },
  CACHE_TTL: {
    PROFILE: 60_000,
  },
}));

vi.mock('@/lib/funnelcakeFallbackReporting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/funnelcakeFallbackReporting')>()),
  reportFunnelcakeFallback: mockReportFunnelcakeFallback,
}));

vi.mock('@/lib/funnelcakeHealth', () => ({
  isFunnelcakeAvailable: mockIsFunnelcakeAvailable,
  recordFunnelcakeFailure: mockRecordFunnelcakeFailure,
  recordFunnelcakeSuccess: mockRecordFunnelcakeSuccess,
  releaseFunnelcakeProbe: vi.fn(),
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

let useAuthor: typeof import('./useAuthor').useAuthor;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  global.fetch = vi.fn();

  ({ useAuthor } = await import('./useAuthor'));

  mockIsFunnelcakeAvailable.mockReturnValue(true);
  mockNostrQuery.mockResolvedValue([]);
});

describe('useAuthor', () => {
  it('shows lookup metadata immediately while the fresh profile request is pending', () => {
    vi.mocked(global.fetch).mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(
      () => useAuthor('a'.repeat(64), { initialMetadata: { name: 'Alice', picture: 'https://example.com/avatar.jpg' } }),
      { wrapper: createWrapper() },
    );
    expect(result.current.data?.metadata?.name).toBe('Alice');
    expect(result.current.data?.metadata?.picture).toBe('https://example.com/avatar.jpg');
  });

  it('reports a fallback with the error and queries the relay when the REST call returns 500', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      text: () => Promise.resolve('Server error'),
    });

    const { result } = renderHook(
      () => useAuthor('pubkey-1'),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockReportFunnelcakeFallback).toHaveBeenCalledWith(expect.objectContaining({
      source: 'useAuthor',
      reason: 'Funnelcake API error: 500 Internal Server Error',
      error: expect.objectContaining({
        name: 'FunnelcakeApiError',
        statusCode: 500,
      }),
    }));
    expect(mockNostrQuery).toHaveBeenCalledTimes(1);
  });

  it('falls back to the relay on 404 without reporting a fallback error (#823)', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      text: () => Promise.resolve('User not found'),
    });

    const { result } = renderHook(
      () => useAuthor('pubkey-missing'),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockReportFunnelcakeFallback).not.toHaveBeenCalled();
    expect(mockRecordFunnelcakeFailure).not.toHaveBeenCalled();
    expect(mockNostrQuery).toHaveBeenCalledTimes(1);
  });

  it('passes transport errors through to fallback reporting and queries the relay (#823)', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new TypeError('Failed to fetch'),
    );

    const { result } = renderHook(
      () => useAuthor('pubkey-offline'),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockReportFunnelcakeFallback).toHaveBeenCalledWith(expect.objectContaining({
      source: 'useAuthor',
      reason: 'Failed to fetch',
      error: expect.objectContaining({
        name: 'FunnelcakeApiError',
        statusCode: null,
        message: 'Failed to fetch',
      }),
    }));
    expect(mockNostrQuery).toHaveBeenCalledTimes(1);
  });

  it('rethrows AbortError from cancelled queries without reporting or falling back', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new DOMException('signal is aborted without reason', 'AbortError'),
    );

    renderHook(
      () => useAuthor('pubkey-1'),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalled();
    });

    expect(mockReportFunnelcakeFallback).not.toHaveBeenCalled();
    expect(mockRecordFunnelcakeFailure).not.toHaveBeenCalled();
    expect(mockNostrQuery).not.toHaveBeenCalled();
  });

  it('reuses an in-flight batched author lookup instead of firing a duplicate GET', async () => {
    const { registerInFlightAuthorBatch } = await import('@/lib/batchedAuthorRegistry');
    registerInFlightAuthorBatch(
      ['pubkey-batched'],
      Promise.resolve({
        'pubkey-batched': {
          metadata: { name: 'Batched Alice', picture: 'https://example.com/a.jpg' },
        },
      }),
    );

    const { result } = renderHook(
      () => useAuthor('pubkey-batched'),
      { wrapper: createWrapper() },
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(result.current.data?.metadata?.name).toBe('Batched Alice');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockNostrQuery).not.toHaveBeenCalled();
  });

  it('coalesces child useAuthor into parent useBatchedAuthors without firing individual GETs', async () => {
    const { render, screen } = await import('@testing-library/react');
    const { useBatchedAuthors } = await import('./useBatchedAuthors');

    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url.includes('/api/users/bulk')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            users: [
              {
                pubkey: 'pubkey-parent-child',
                profile: { name: 'Coalesced Creator' },
              },
            ],
            missing: [],
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    function ChildCard() {
      const { data } = useAuthor('pubkey-parent-child');
      return React.createElement('span', null, data?.metadata?.name ?? 'loading');
    }

    function ParentFeed() {
      useBatchedAuthors(['pubkey-parent-child']);
      return React.createElement(ChildCard);
    }

    render(React.createElement(ParentFeed), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Coalesced Creator')).toBeTruthy();
    });

    const fetchUrls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map(([u]) => String(u));
    expect(fetchUrls.filter((u) => u.includes('/api/users/bulk'))).toHaveLength(1);
    expect(fetchUrls.filter((u) => u.includes('/api/users/pubkey-parent-child'))).toHaveLength(0);
  });

  it('propagates lud06 from GET /api/users/{pubkey}', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        pubkey: 'pubkey-zap',
        profile: {
          name: 'Zap Creator',
          lud06: 'lnurl1dp68gurn8ghj7',
        },
        social: { follower_count: 1, following_count: 1 },
        stats: { video_count: 1 },
        engagement: { total_reactions: 0 },
      }),
    } as Response);

    const { result } = renderHook(() => useAuthor('pubkey-zap'), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data?.metadata?.lud06).toBe('lnurl1dp68gurn8ghj7');
  });
});
