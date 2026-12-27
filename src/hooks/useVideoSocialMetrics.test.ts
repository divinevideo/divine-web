import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockFetchVideoStats = vi.fn();
const mockCanAttemptFunnelcake = vi.fn();
const mockRelayRead = vi.fn();

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: vi.fn(),
      relay: () => ({
        async *req(filters: unknown) {
          for (const event of await mockRelayRead(filters)) yield ['EVENT', 'sub', event];
          yield ['EOSE', 'sub'];
        },
      }),
    },
  }),
}));

vi.mock('@/config/api', () => ({
  getFunnelcakeBaseUrl: () => 'https://api.divine.video',
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      relayUrl: 'wss://relay.divine.video',
    },
  }),
}));

vi.mock('@/config/relays', () => ({
  getFunnelcakeUrl: () => 'https://api.divine.video',
  hasFunnelcake: () => true,
}));

vi.mock('@/lib/funnelcakeClient', () => ({
  fetchVideoStats: mockFetchVideoStats,
}));

vi.mock('@/lib/funnelcakeHealth', () => ({
  canAttemptFunnelcake: mockCanAttemptFunnelcake,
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

describe('useVideoSocialMetrics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanAttemptFunnelcake.mockReturnValue(true);
  });

  it('skips the stats request during the video cooldown', async () => {
    mockCanAttemptFunnelcake.mockReturnValue(false);
    const { useVideoSocialMetrics } = await import('./useVideoSocialMetrics');
    const { emptySocialMetrics } = await import('@/lib/videoSocialMetrics');
    const { result } = renderHook(
      () => useVideoSocialMetrics('video-1', 'pubkey-1', 'd-tag-1'),
      { wrapper: createWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockCanAttemptFunnelcake).toHaveBeenCalledWith(expect.any(String), 'videos');
    expect(mockFetchVideoStats).not.toHaveBeenCalled();
    expect(result.current.data).toEqual(emptySocialMetrics());
  });

  it('returns loop totals separately from view starts', async () => {
    mockFetchVideoStats.mockResolvedValueOnce({
      event_id: 'video-1',
      reactions: 7,
      comments: 6,
      reposts: 2,
      views: 23,
      loops: 11,
      trending_score: 0,
      engagement_score: 25,
    });

    const { useVideoSocialMetrics } = await import('./useVideoSocialMetrics');

    const { result } = renderHook(
      () => useVideoSocialMetrics('video-1', 'pubkey-1', 'd-tag-1'),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(result.current.data?.viewCount).toBe(23);
    expect(result.current.data?.loopCount).toBe(11);
  });
});

describe('useVideoUserInteractions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reports a failed read as an error instead of hasLiked: false', async () => {
    mockRelayRead.mockRejectedValueOnce(new DOMException('The operation timed out.', 'TimeoutError'));
    const { useVideoUserInteractions } = await import('./useVideoSocialMetrics');

    const { result } = renderHook(
      () => useVideoUserInteractions('video-1', 'pubkey-1', 'd-tag-1', 'viewer-1'),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it('preserves previously loaded hasLiked: true when a refetch times out', async () => {
    mockRelayRead
      // Initial fetch: reaction found
      .mockResolvedValueOnce([
        {
          id: 'like-event-1',
          kind: 7,
          pubkey: 'viewer-1',
          content: '+',
          tags: [['e', 'video-1']],
          created_at: 1700000000,
          sig: 'sig',
        },
      ])
      // Initial fetch: no kind 5 delete events
      .mockResolvedValueOnce([])
      // Refetch times out
      .mockRejectedValueOnce(new DOMException('The operation timed out.', 'TimeoutError'));

    const { useVideoUserInteractions } = await import('./useVideoSocialMetrics');

    const { result } = renderHook(
      () => useVideoUserInteractions('video-1', 'pubkey-1', 'd-tag-1', 'viewer-1'),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(result.current.data).toEqual({
      hasLiked: true,
      hasReposted: false,
      likeEventId: 'like-event-1',
      repostEventId: null,
    });

    await result.current.refetch();

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });
    // Must keep previous liked state rather than resetting the heart to empty
    expect(result.current.data).toEqual({
      hasLiked: true,
      hasReposted: false,
      likeEventId: 'like-event-1',
      repostEventId: null,
    });
  });
});
