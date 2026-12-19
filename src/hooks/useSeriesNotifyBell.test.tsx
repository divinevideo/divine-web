// ABOUTME: Hook tests for safe series notify bell toggles on kind 30000 d=notify

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { PRIMARY_RELAY } from '@/config/relays';
import { notifyListQueryKey, resetNotifyBellCacheForTests, useSeriesNotifyBell } from './useSeriesNotifyBell';

type RelayMessage = ['EVENT', string, NostrEvent] | ['EOSE', string] | ['CLOSED', string, string?];

const mockReq = vi.fn();
const mockPublish = vi.fn();
const mockCurrentUser = vi.fn();
const mockDisabledPresetUrls = vi.fn<() => string[]>();

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      disabledPresetUrls: mockDisabledPresetUrls(),
    },
  }),
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      relay: () => ({
        req: mockReq,
      }),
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
const CREATOR_2 = 'c'.repeat(64);
const SERIES_COORD = `30005:${CREATOR}:midnight-kitchen`;
const SERIES_COORD_2 = `30005:${CREATOR_2}:late-night-loops`;

async function* streamMessages(messages: RelayMessage[]): AsyncIterable<RelayMessage> {
  for (const message of messages) {
    yield message;
  }
}

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe('useSeriesNotifyBell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetNotifyBellCacheForTests();
    mockCurrentUser.mockReturnValue({ user: { pubkey: OWNER } });
    mockDisabledPresetUrls.mockReturnValue([]);
  });

  it('stays unavailable and refuses to publish when the relay closes without EOSE', async () => {
    mockReq.mockImplementation(() => streamMessages([['CLOSED', 'sub-1', 'error: unavailable']]));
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

  it('refuses to publish when the pre-write EOSE read drops without sending EOSE', async () => {
    const existing: NostrEvent = {
      id: '1'.repeat(64),
      pubkey: OWNER,
      kind: 30000,
      created_at: 100,
      content: '',
      sig: '2'.repeat(128),
      tags: [['d', 'notify'], ['p', CREATOR]],
    };
    mockReq
      .mockImplementationOnce(() => streamMessages([['EVENT', 's1', existing], ['EOSE', 's1']]))
      .mockImplementationOnce(() => streamMessages([]));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesNotifyBell(SERIES_COORD), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.status).toBe('ready'));
    let ok = true;
    await act(async () => {
      ok = await result.current.toggle();
    });

    expect(ok).toBe(false);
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
    const updated: NostrEvent = {
      ...existing,
      id: '3'.repeat(64),
      created_at: 200,
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD]],
    };
    mockReq.mockImplementation(() => streamMessages([['EVENT', 's1', existing], ['EOSE', 's1']]));
    mockPublish.mockResolvedValueOnce(updated);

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
      expectedPubkey: OWNER,
      content: '',
      created_at: expect.any(Number),
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD]],
    });
    expect(result.current.isSubscribed).toBe(true);

    // Next toggle fails to publish: optimistic state must revert to true.
    mockPublish.mockRejectedValueOnce(new Error('rejected'));

    await act(async () => {
      await result.current.toggle();
    });

    expect(result.current.isSubscribed).toBe(true);
  });

  it('preserves a recent local publish when the relay serves a stale revision on a follow-up toggle', async () => {
    const initial: NostrEvent = {
      id: '1'.repeat(64),
      pubkey: OWNER,
      kind: 30000,
      created_at: 100,
      content: '',
      sig: '2'.repeat(128),
      tags: [['d', 'notify'], ['p', CREATOR]],
    };
    const afterFirst: NostrEvent = {
      ...initial,
      id: '3'.repeat(64),
      created_at: 200,
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD]],
    };
    const afterSecond: NostrEvent = {
      ...initial,
      id: '4'.repeat(64),
      created_at: 201,
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD], ['a', SERIES_COORD_2]],
    };

    // Relay lags behind and keeps returning `initial` even after `afterFirst` was accepted.
    mockReq.mockImplementation(() => streamMessages([['EVENT', 's1', initial], ['EOSE', 's1']]));
    mockPublish.mockResolvedValueOnce(afterFirst).mockResolvedValueOnce(afterSecond);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = createWrapper(queryClient);

    const first = renderHook(() => useSeriesNotifyBell(SERIES_COORD), { wrapper });
    await waitFor(() => expect(first.result.current.status).toBe('ready'));
    await act(async () => {
      await first.result.current.toggle();
    });

    const second = renderHook(() => useSeriesNotifyBell(SERIES_COORD_2), { wrapper });
    await waitFor(() => expect(second.result.current.status).toBe('ready'));
    await act(async () => {
      await second.result.current.toggle();
    });

    expect(mockPublish).toHaveBeenNthCalledWith(2, {
      kind: 30000,
      expectedPubkey: OWNER,
      content: '',
      created_at: expect.any(Number),
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD], ['a', SERIES_COORD_2]],
    });
  });

  it('keeps the subscriptions it already read when the pre-write read comes back without the list', async () => {
    const existing: NostrEvent = {
      id: '7'.repeat(64),
      pubkey: OWNER,
      kind: 30000,
      created_at: 100,
      content: '',
      sig: '8'.repeat(128),
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD_2]],
    };
    mockReq
      .mockImplementationOnce(() => streamMessages([['EVENT', 'sub-1', existing], ['EOSE', 'sub-1']]))
      // The relay answers the read-before-write with EOSE but without the list it just served.
      .mockImplementationOnce(() => streamMessages([['EOSE', 'sub-2']]));
    mockPublish.mockImplementationOnce(async (template: { tags: string[][] }) => ({
      ...existing,
      id: '9'.repeat(64),
      created_at: 200,
      tags: template.tags,
    }));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesNotifyBell(SERIES_COORD), {
      wrapper: createWrapper(queryClient),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.toggle();
    });

    expect(mockPublish).toHaveBeenCalledWith({
      kind: 30000,
      expectedPubkey: OWNER,
      content: '',
      created_at: expect.any(Number),
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD_2], ['a', SERIES_COORD]],
    });
  });

  it('dates each notify revision after the one it replaces, even within the same second', async () => {
    // Replaceable events that share a created_at resolve by lowest id, so a quick
    // on-then-off could leave relays (and our own merge) holding the older one.
    const now = 1_800_000_000;
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(now * 1000);
    try {
      mockReq.mockImplementation(() => streamMessages([['EOSE', 'sub']]));
      mockPublish.mockImplementation(async (template: { tags: string[][]; created_at?: number }) => ({
        id: String(mockPublish.mock.calls.length).repeat(64),
        pubkey: OWNER,
        kind: 30000,
        created_at: template.created_at ?? now,
        content: '',
        sig: 'e'.repeat(128),
        tags: template.tags,
      }));

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result } = renderHook(() => useSeriesNotifyBell(SERIES_COORD), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.status).toBe('ready'));

      await act(async () => {
        await result.current.toggle();
      });
      await act(async () => {
        await result.current.toggle();
      });

      const [first, second] = mockPublish.mock.calls.map(([template]) => template as { created_at?: number });
      expect(first.created_at).toBe(now);
      expect(second.created_at).toBe(now + 1);
    } finally {
      dateNow.mockRestore();
    }
  });

  it('preserves a known baseline across an empty background refresh and an empty pre-write read', async () => {
    const existing: NostrEvent = {
      id: '6'.repeat(64),
      pubkey: OWNER,
      kind: 30000,
      created_at: 100,
      content: 'keep-me',
      sig: '8'.repeat(128),
      tags: [['d', 'notify'], ['p', CREATOR]],
    };
    mockReq
      .mockImplementationOnce(() => streamMessages([['EVENT', 'sub-1', existing], ['EOSE', 'sub-1']]))
      // Background refresh returns an empty EOSE.
      .mockImplementationOnce(() => streamMessages([['EOSE', 'sub-2']]))
      // Pre-write read also returns an empty EOSE.
      .mockImplementationOnce(() => streamMessages([['EOSE', 'sub-3']]));
    mockPublish.mockImplementationOnce(async (template: { tags: string[][]; content: string; created_at: number }) => ({
      ...existing,
      id: '9'.repeat(64),
      created_at: template.created_at,
      content: template.content,
      tags: template.tags,
    }));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesNotifyBell(SERIES_COORD), {
      wrapper: createWrapper(queryClient),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await queryClient.refetchQueries({ queryKey: notifyListQueryKey(OWNER) });
    });

    await act(async () => {
      await result.current.toggle();
    });

    expect(mockReq).toHaveBeenCalledTimes(3);
    expect(mockPublish).toHaveBeenCalledWith({
      kind: 30000,
      expectedPubkey: OWNER,
      content: 'keep-me',
      created_at: expect.any(Number),
      tags: [['d', 'notify'], ['p', CREATOR], ['a', SERIES_COORD]],
    });
  });

  it('stays unavailable and performs zero relay reads or publishes when the primary relay is disabled', async () => {
    mockDisabledPresetUrls.mockReturnValue([PRIMARY_RELAY.url]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result } = renderHook(() => useSeriesNotifyBell(SERIES_COORD), {
      wrapper: createWrapper(queryClient),
    });

    expect(result.current.status).toBe('unavailable');
    expect(mockReq).not.toHaveBeenCalled();

    let ok = true;
    await act(async () => {
      ok = await result.current.toggle();
    });

    expect(ok).toBe(false);
    expect(mockReq).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('reports unauthenticated when no user is signed in', () => {
    mockCurrentUser.mockReturnValue({ user: null });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result } = renderHook(() => useSeriesNotifyBell(SERIES_COORD), {
      wrapper: createWrapper(queryClient),
    });

    expect(result.current.status).toBe('unauthenticated');
    expect(mockReq).not.toHaveBeenCalled();
  });
});
