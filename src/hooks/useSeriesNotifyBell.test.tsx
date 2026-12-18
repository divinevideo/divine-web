// ABOUTME: Hook tests for safe series notify bell toggles on kind 30000 d=notify

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { useSeriesNotifyBell } from './useSeriesNotifyBell';

const mockQuery = vi.fn();
const mockPublish = vi.fn();
const mockCurrentUser = vi.fn();

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockQuery,
    },
  }),
}));

vi.mock('@/hooks/useNostrPublish', () => ({
  useNostrPublish: () => ({
    mutateAsync: mockPublish,
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => mockCurrentUser(),
}));

const OWNER = 'a'.repeat(64);
const CREATOR = 'b'.repeat(64);
const SERIES_COORD = `30005:${CREATOR}:midnight-kitchen`;

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe('useSeriesNotifyBell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCurrentUser.mockReturnValue({ user: { pubkey: OWNER } });
  });

  it('stays unavailable and refuses to publish when the baseline notify list read fails', async () => {
    mockQuery.mockRejectedValue(new Error('relay offline'));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result } = renderHook(() => useSeriesNotifyBell(SERIES_COORD), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.status).toBe('unavailable'));
    await act(async () => {
      await result.current.toggle();
    });

    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('preserves existing p tags when toggling a series subscription and reverts on publish failure', async () => {
    const existing: NostrEvent = {
      id: '1'.repeat(64),
      pubkey: OWNER,
      kind: 30000,
      created_at: 100,
      content: '',
      sig: '2'.repeat(128),
      tags: [['d', 'notify'], ['p', CREATOR]],
    };
    mockQuery.mockResolvedValue([existing]);
    mockPublish.mockResolvedValueOnce({
      ...existing,
      id: '3'.repeat(64),
      created_at: 200,
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD]],
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesNotifyBell(SERIES_COORD), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.isSubscribed).toBe(false);

    await act(async () => {
      await result.current.toggle();
    });

    expect(mockPublish).toHaveBeenCalledWith({
      kind: 30000,
      content: '',
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD]],
    });
    expect(result.current.isSubscribed).toBe(true);

    // Next toggle fails to publish: optimistic state must revert to true.
    mockQuery.mockResolvedValue([{
      ...existing,
      id: '3'.repeat(64),
      created_at: 200,
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD]],
    }]);
    mockPublish.mockRejectedValueOnce(new Error('rejected'));

    await act(async () => {
      await result.current.toggle();
    });

    expect(result.current.isSubscribed).toBe(true);
  });

  it('reports unauthenticated when no user is signed in', () => {
    mockCurrentUser.mockReturnValue({ user: null });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result } = renderHook(() => useSeriesNotifyBell(SERIES_COORD), {
      wrapper: createWrapper(queryClient),
    });

    expect(result.current.status).toBe('unauthenticated');
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
