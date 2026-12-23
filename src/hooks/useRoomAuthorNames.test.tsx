import { type PropsWithChildren } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { describe, expect, it, vi } from 'vitest';
import { CommunityRelay } from '@/lib/chat/communityRelay';
import { messageRumor } from '@/lib/chat/protocol';
import { CACHE_TTL } from '@/lib/eventCache';
import { useBatchedAuthors } from './useBatchedAuthors';
import { useRoomAuthorNames } from './useRoomAuthorNames';

vi.mock('./useBatchedAuthors', () => ({ useBatchedAuthors: vi.fn(() => ({ data: undefined })) }));

const key = generateSecretKey();
const author = getPublicKey(key);
const coordinate = 'a'.repeat(64);
const account = 'b'.repeat(64);
const roomUrl = 'wss://room.example';
const room = 'community:room';
const signer = { signEvent: async (template: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(template, key) };
const messages = [messageRumor({ author, channelId: coordinate, epoch: 0, body: 'Hello', createdAt: 10, ms: 0 })];
const profile = finalizeEvent({ kind: 0, created_at: 10, tags: [], content: '{"name":"Room name"}' }, key);

function harness() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) =>
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return { queryClient, wrapper };
}

describe('room author names', () => {
  it('does not display an earlier account’s room profile on account switch', async () => {
    const { wrapper } = harness();
    const relay = new CommunityRelay(roomUrl, signer);
    const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([profile]).mockResolvedValueOnce([]);
    const relays = [relay];
    const { result, rerender } = renderHook(
      ({ viewer }) => useRoomAuthorNames(viewer, room, messages, relays),
      { initialProps: { viewer: account }, wrapper },
    );
    await waitFor(() => expect(result.current(author)).toBe('Room name'));

    rerender({ viewer: 'c'.repeat(64) });
    expect(result.current(author)).not.toBe('Room name');
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(result.current(author)).not.toBe('Room name');
  });

  it('tries the same author again after reconnecting from a failed lookup', async () => {
    const { queryClient, wrapper } = harness();
    const initial = new CommunityRelay(roomUrl, signer);
    vi.spyOn(initial, 'query').mockRejectedValueOnce(new Error('Relay unavailable'));
    const { result, rerender } = renderHook(
      ({ relays, generation }: { relays: CommunityRelay[] | undefined; generation: number }) =>
        useRoomAuthorNames(account, room, messages, relays, generation),
      { initialProps: { relays: [initial], generation: 1 }, wrapper },
    );
    await waitFor(() => expect(queryClient.getQueryState(['room-author-profiles', account, room, [author], 1])?.status).toBe('success'));

    rerender({ relays: undefined, generation: 1 });
    const reconnected = new CommunityRelay(roomUrl, signer);
    vi.spyOn(reconnected, 'query').mockResolvedValueOnce([profile]);
    rerender({ relays: [reconnected], generation: 2 });
    await waitFor(() => expect(result.current(author)).toBe('Room name'));
  });

  it('rechecks a confirmed miss on reconnect before allowing another app lookup', async () => {
    const { wrapper } = harness();
    const initial = new CommunityRelay(roomUrl, signer);
    vi.spyOn(initial, 'query').mockResolvedValue([]);
    const reconnected = new CommunityRelay(roomUrl, signer);
    let returnProfile!: (events: typeof profile[]) => void;
    const refreshed = vi.spyOn(reconnected, 'query').mockImplementation(
      () => new Promise(resolve => { returnProfile = resolve; }),
    );
    const { result, rerender } = renderHook(
      ({ relay, generation }) => useRoomAuthorNames(account, room, messages, [relay], generation),
      { initialProps: { relay: initial, generation: 1 }, wrapper },
    );
    await waitFor(() => expect(vi.mocked(useBatchedAuthors).mock.lastCall?.[0]).toEqual([author]));

    rerender({ relay: reconnected, generation: 2 });
    expect(vi.mocked(useBatchedAuthors).mock.lastCall?.[0]).toEqual([]);
    await waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
    await act(() => returnProfile([profile]));
    await waitFor(() => expect(result.current(author)).toBe('Room name'));
  });

  it('keeps an app profile visible while an expanded room lookup is pending', async () => {
    const { queryClient, wrapper } = harness();
    queryClient.setQueryData(['author', author], { metadata: { name: 'App name' } });
    const relay = new CommunityRelay(roomUrl, signer);
    const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([])
      .mockImplementationOnce(() => new Promise(() => {}));
    const relays = [relay];
    const { result, rerender } = renderHook(
      ({ history }) => useRoomAuthorNames(account, room, history, relays),
      { initialProps: { history: messages }, wrapper },
    );
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    expect(result.current(author)).toBe('App name');

    rerender({ history: [...messages, messageRumor({
      author: 'd'.repeat(64), channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0,
    })] });
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(result.current(author)).toBe('App name');
  });

  it('keeps a room name through a failed lookup and disconnect without sending authors to app relays', async () => {
    const { wrapper } = harness();
    vi.mocked(useBatchedAuthors).mockClear();
    const relay = new CommunityRelay(roomUrl, signer);
    const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([profile]).mockRejectedValueOnce(new Error('Unavailable'));
    const { result, rerender } = renderHook(
      ({ history, relays }: { history: typeof messages; relays: CommunityRelay[] | undefined }) =>
        useRoomAuthorNames(account, room, history, relays, 1),
      { initialProps: { history: messages, relays: [relay] }, wrapper },
    );
    await waitFor(() => expect(result.current(author)).toBe('Room name'));
    const history = [...messages, messageRumor({
      author: 'd'.repeat(64), channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0,
    })];
    rerender({ history, relays: [relay] });
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(result.current(author)).toBe('Room name');
    rerender({ history, relays: undefined });
    expect(result.current(author)).toBe('Room name');
    expect(vi.mocked(useBatchedAuthors).mock.calls.every(([authors]) => authors.length === 0)).toBe(true);
  });

  it('refreshes a name after its TTL with the same authors', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper } = harness();
      const relay = new CommunityRelay(roomUrl, signer);
      const renamed = finalizeEvent({ kind: 0, created_at: 11, tags: [], content: '{"name":"New room name"}' }, key);
      const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([profile]).mockResolvedValueOnce([renamed])
        .mockRejectedValueOnce(new Error('Unavailable'));
      const lagging = new CommunityRelay('wss://lagging.example', signer);
      vi.spyOn(lagging, 'query').mockResolvedValue([profile]);
      const relays = [relay, lagging];
      const { result, unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current(author)).toBe('Room name');
      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(query).toHaveBeenCalledTimes(2);
      expect(result.current(author)).toBe('New room name');
      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(query).toHaveBeenCalledTimes(3);
      expect(result.current(author)).toBe('New room name');
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends only fresh confirmed misses to app lookup', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper } = harness();
      const unnamed = finalizeEvent({ kind: 0, created_at: 11, tags: [], content: '{"about":"Hi"}' }, key);
      const relay = new CommunityRelay(roomUrl, signer);
      const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([unnamed]).mockRejectedValueOnce(new Error('Unavailable'));
      const relays = [relay];
      const missing = 'd'.repeat(64);
      const history = [...messages, messageRumor({
        author: missing, channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0,
      })];
      const { unmount } = renderHook(() => useRoomAuthorNames(account, room, history, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(vi.mocked(useBatchedAuthors).mock.lastCall?.[0]).toEqual([missing]);
      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(query).toHaveBeenCalledTimes(2);
      expect(vi.mocked(useBatchedAuthors).mock.lastCall?.[0]).toEqual([]);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('withdraws app lookup eligibility at expiry while room confirmation is pending', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper } = harness();
      const relay = new CommunityRelay(roomUrl, signer);
      const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([])
        .mockImplementation(() => new Promise(() => {}));
      const relays = [relay];
      const { unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(vi.mocked(useBatchedAuthors).mock.lastCall?.[0]).toEqual([author]);

      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(query).toHaveBeenCalledTimes(2);
      expect(vi.mocked(useBatchedAuthors).mock.lastCall?.[0]).toEqual([]);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes app profile lookup when the same room miss is confirmed again', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper } = harness();
      const relay = new CommunityRelay(roomUrl, signer);
      vi.spyOn(relay, 'query').mockResolvedValue([]);
      const relays = [relay];
      const { unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      const initial = vi.mocked(useBatchedAuthors).mock.lastCall;
      expect(initial?.[0]).toEqual([author]);

      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(vi.mocked(useBatchedAuthors).mock.lastCall?.[0]).toEqual([author]);
      expect(vi.mocked(useBatchedAuthors).mock.lastCall).not.toEqual(initial);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('requests the latest profile separately for each author in the batch', async () => {
    const { wrapper } = harness();
    const secondKey = generateSecretKey();
    const second = getPublicKey(secondKey);
    const older = finalizeEvent({ kind: 0, created_at: 1, tags: [], content: '{"name":"Second author"}' }, secondKey);
    const renamed = finalizeEvent({ kind: 0, created_at: 11, tags: [], content: '{"name":"New room name"}' }, key);
    const relay = new CommunityRelay(roomUrl, signer);
    vi.mocked(useBatchedAuthors).mockClear();
    vi.spyOn(relay, 'query').mockImplementation(async filters => filters.flatMap(filter =>
      [renamed, profile, older].filter(event => filter.authors?.includes(event.pubkey)).slice(0, filter.limit)));
    const history = [...messages, messageRumor({
      author: second, channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0,
    })];
    const relays = [relay];
    const { result } = renderHook(() => useRoomAuthorNames(account, room, history, relays), { wrapper });
    await waitFor(() => expect(result.current(second)).toBe('Second author'));
    expect(result.current(author)).toBe('New room name');
    expect(vi.mocked(useBatchedAuthors).mock.calls.every(([authors]) => authors.length === 0)).toBe(true);
  });

  it('shows a resolved name without waiting for every relay to answer', async () => {
    const { wrapper } = harness();
    const ready = new CommunityRelay(roomUrl, signer);
    const slow = new CommunityRelay('wss://slow.example', signer);
    const query = vi.spyOn(ready, 'query').mockImplementation(async filters =>
      filters.some(filter => filter.authors?.includes(author)) ? [profile] : []);
    vi.spyOn(slow, 'query').mockImplementationOnce(() => new Promise(() => {}));
    const history = [...messages, ...Array.from({ length: 8 }, (_, index) => messageRumor({
      author: (index + 1).toString(16).padStart(64, '0'), channelId: coordinate, epoch: 0,
      body: 'Hello', createdAt: 11, ms: index,
    }))];
    const relays = [ready, slow];
    const { result } = renderHook(() => useRoomAuthorNames(account, room, history, relays), { wrapper });
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current(author)).toBe('Room name'));
  });

  it('drops an expired room name when every relay confirms the profile is absent', async () => {
    const { wrapper } = harness();
    vi.useFakeTimers();
    try {
      const relay = new CommunityRelay(roomUrl, signer);
      vi.spyOn(relay, 'query').mockResolvedValueOnce([profile]).mockResolvedValueOnce([]);
      const relays = [relay];
      const { result, unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current(author)).toBe('Room name');
      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(result.current(author)).not.toBe('Room name');
      expect(useBatchedAuthors).toHaveBeenLastCalledWith([author], expect.objectContaining({ account, room }));
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the last app name while a previously resolved author waits for reconnect', async () => {
    const { wrapper } = harness();
    const relay = new CommunityRelay(roomUrl, signer);
    vi.spyOn(relay, 'query').mockResolvedValueOnce([]);
    const names = { [author]: { metadata: { name: 'App name' } } };
    await vi.mocked(useBatchedAuthors).withImplementation(
      authors => ({ data: authors.length ? names : undefined }) as ReturnType<typeof useBatchedAuthors>,
      async () => {
        const { result, rerender } = renderHook(
          ({ relays }: { relays: CommunityRelay[] | undefined }) => useRoomAuthorNames(account, room, messages, relays),
          { initialProps: { relays: [relay] }, wrapper },
        );
        await waitFor(() => expect(result.current(author)).toBe('App name'));
        rerender({ relays: undefined });
        expect(result.current(author)).toBe('App name');
      },
    );
  });

  it('looks up only the newly missing author as room history grows', async () => {
    const { wrapper } = harness();
    const relay = new CommunityRelay(roomUrl, signer);
    vi.spyOn(relay, 'query').mockResolvedValue([]);
    const relays = [relay];
    const second = 'd'.repeat(64);
    const history = [...messages, messageRumor({
      author: second, channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0,
    })];
    const appLookups = vi.mocked(useBatchedAuthors);
    await appLookups.withImplementation(
      authors => ({
        data: authors.length ? Object.fromEntries(
          authors.map(pubkey => [pubkey, { metadata: { name: 'App name' } }]),
        ) : undefined,
      }) as ReturnType<typeof useBatchedAuthors>,
      async () => {
        const { result, rerender } = renderHook(
          ({ history }) => useRoomAuthorNames(account, room, history, relays),
          { initialProps: { history: messages }, wrapper },
        );
        await waitFor(() => expect(result.current(author)).toBe('App name'));
        appLookups.mockClear();

        rerender({ history });
        await waitFor(() => expect(result.current(second)).toBe('App name'));
        expect(appLookups.mock.calls.flatMap(([authors]) => authors)).not.toContain(author);
        expect(result.current(author)).toBe('App name');
      },
    );
  });
});
