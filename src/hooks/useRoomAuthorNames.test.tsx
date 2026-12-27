import { type PropsWithChildren, useLayoutEffect } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { describe, expect, it, vi } from 'vitest';
import { CommunityRelay } from '@/lib/chat/communityRelay';
import { messageRumor } from '@/lib/chat/protocol';
import { CACHE_TTL, eventCache } from '@/lib/eventCache';
import { genUserName } from '@/lib/genUserName';
import { useRoomAuthorNames } from './useRoomAuthorNames';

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
  it.each(['viewer', 'room'] as const)('does not reuse room profiles when %s changes', async scope => {
    const { wrapper } = harness();
    const relay = new CommunityRelay(roomUrl, signer);
    const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([profile]).mockResolvedValueOnce([]);
    const relays = [relay];
    const { result, rerender } = renderHook(
      ({ viewer, room }) => useRoomAuthorNames(viewer, room, messages, relays),
      { initialProps: { viewer: account, room }, wrapper },
    );
    await waitFor(() => expect(result.current(author)).toBe('Room name'));

    rerender({ viewer: account, room, [scope]: 'c'.repeat(64) });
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
    await waitFor(() => expect(queryClient.getQueryState(['room-author-profiles', account, room, 1, roomUrl, roomUrl])?.status).toBe('success'));

    rerender({ relays: undefined, generation: 1 });
    const reconnected = new CommunityRelay(roomUrl, signer);
    vi.spyOn(reconnected, 'query').mockResolvedValueOnce([profile]);
    rerender({ relays: [reconnected], generation: 2 });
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

  it('updates a room label when an already cached app profile changes', async () => {
    const { queryClient, wrapper } = harness();
    const relay = new CommunityRelay(roomUrl, signer);
    const query = vi.spyOn(relay, 'query').mockResolvedValue([]);
    const relays = [relay];
    const { result } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    act(() => queryClient.setQueryData(['author', author], { metadata: { name: 'Cached name' } }));
    await waitFor(() => expect(result.current(author)).toBe('Cached name'));
    act(() => queryClient.setQueryData(['author', author], { metadata: { name: 'Renamed' } }));
    await waitFor(() => expect(result.current(author)).toBe('Renamed'));
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('uses the newest locally saved name with a picture-only cached profile: %s', async pictureOnly => {
    const { queryClient, wrapper } = harness();
    const saved = finalizeEvent({ kind: 0, created_at: 9, tags: [], content: '{"display_name":"Saved name"}' }, key);
    const older = finalizeEvent({ kind: 0, created_at: 8, tags: [], content: '{"display_name":"Old saved name"}' }, key);
    const localRead = vi.spyOn(eventCache, 'query').mockResolvedValueOnce([older, saved]);
    try {
      if (pictureOnly) queryClient.setQueryData(['author', author], { metadata: { picture: 'https://example.com/avatar.png' } });
      const relay = new CommunityRelay(roomUrl, signer);
      vi.spyOn(relay, 'query').mockResolvedValue([]);
      const relays = [relay];
      const { result } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await waitFor(() => expect(result.current(author)).toBe('Saved name'));
      expect(localRead).toHaveBeenCalledWith([{ kinds: [0], authors: [author] }]);
    } finally {
      localRead.mockRestore();
    }
  });

  it.each([
    ['app', 9, '{"name":"","display_name":""}', 'generated'],
    ['saved', 9, '{"picture":"https://example.com/avatar.png"}', 'generated'],
    ['app', 9, '{"name":"\\u3164"}', 'generated'],
    ['app', 30, '{"name":""}', 'cached'],
    ['saved', 30, '{"name":""}', 'cached'],
    ['app', undefined, '{"name":""}', 'cached'],
    ['app', 9, 'not a profile', 'cached'],
  ] as const)('with an %s name from second %s, room profile %s from second 20 shows the %s name', async (source, cachedAt, content, expected) => {
    const { queryClient, wrapper } = harness();
    const event = finalizeEvent({ kind: 0, created_at: cachedAt ?? 0, tags: [], content: '{"name":"Cached name"}' }, key);
    const localRead = vi.spyOn(eventCache, 'query').mockResolvedValue(source === 'saved' ? [event] : []);
    try {
      // Profiles the app loads over REST reach its cache without an event, so without a date.
      if (source === 'app') queryClient.setQueryData(['author', author], { ...(cachedAt && { event }), metadata: { name: 'Cached name' } });
      let answer!: (events: typeof event[]) => void;
      const relay = new CommunityRelay(roomUrl, signer);
      vi.spyOn(relay, 'query').mockImplementation(() => new Promise(resolve => { answer = resolve; }));
      const relays = [relay];
      const { result } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await waitFor(() => expect(result.current(author)).toBe('Cached name'));

      await act(async () => answer([finalizeEvent({ kind: 0, created_at: 20, tags: [], content }, key)]));
      await waitFor(() => expect(queryClient.isFetching({ queryKey: ['room-author-profiles'] })).toBe(0));
      expect(result.current(author)).toBe(expected === 'cached' ? 'Cached name' : genUserName(author));
    } finally {
      localRead.mockRestore();
    }
  });

  it.each([
    { appAt: 9, appName: 'Old app name', roomAt: 20, savedAt: 30, expected: 'Saved name' },
    { appAt: 30, appName: '', roomAt: undefined, savedAt: 9, expected: genUserName(author) },
    { appAt: 9, appName: 'Old app name', roomAt: undefined, savedAt: 30, expected: 'Saved name' },
    // The app keeps a profile it cannot read as an event without metadata.
    { appAt: 30, appName: undefined, roomAt: undefined, savedAt: 9, expected: 'Saved name' },
  ])('chooses $expected across dated room and local profiles', async ({ appAt, appName, roomAt, savedAt, expected }) => {
    const { queryClient, wrapper } = harness();
    const signedProfile = (created_at: number, name?: string) => finalizeEvent({
      kind: 0, created_at, tags: [], content: name === undefined ? 'not a profile' : JSON.stringify({ name }),
    }, key);
    queryClient.setQueryData(['author', author], {
      event: signedProfile(appAt, appName), ...(appName !== undefined && { metadata: { name: appName } }),
    });
    const localRead = vi.spyOn(eventCache, 'query').mockResolvedValue([signedProfile(savedAt, 'Saved name')]);
    try {
      const relay = new CommunityRelay(roomUrl, signer);
      const relays = [relay];
      vi.spyOn(relay, 'query').mockResolvedValue(roomAt ? [signedProfile(roomAt, '')] : []);
      const { result } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });

      await waitFor(() => expect(queryClient.getQueryState(['saved-room-author-profile', author])?.status).toBe('success'));
      await waitFor(() => expect(queryClient.isFetching({ queryKey: ['room-author-profiles'] })).toBe(0));
      expect(result.current(author)).toBe(expected);
    } finally {
      localRead.mockRestore();
    }
  });

  it.each(['author', 'saved-room-author-profile'])('shows a name cached under %s from the first frame when a new author speaks', async cacheKey => {
    const { queryClient, wrapper } = harness();
    const newcomerKey = generateSecretKey();
    const newcomer = getPublicKey(newcomerKey);
    const event = finalizeEvent({ kind: 0, created_at: 9, tags: [], content: '{"name":"Cached name"}' }, newcomerKey);
    queryClient.setQueryData([cacheKey, newcomer], { event, metadata: { name: 'Cached name' } });
    const relay = new CommunityRelay(roomUrl, signer);
    vi.spyOn(relay, 'query').mockResolvedValue([]);
    const relays = [relay];
    const withNewcomer = [...messages, messageRumor({ author: newcomer, channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0 })];
    const shown: string[] = [];
    const { rerender } = renderHook(({ history }) => {
      const nameFor = useRoomAuthorNames(account, room, history, relays);
      useLayoutEffect(() => { if (history === withNewcomer) shown.push(nameFor(newcomer)); });
    }, { initialProps: { history: messages }, wrapper });

    rerender({ history: withNewcomer });
    await waitFor(() => expect(shown.length).toBeGreaterThan(1));
    expect(new Set(shown)).toEqual(new Set(['Cached name']));
  });

  it('drops the room lookup from the cache once the reader leaves', async () => {
    const { queryClient, wrapper } = harness();
    const relay = new CommunityRelay(roomUrl, signer);
    vi.spyOn(relay, 'query').mockResolvedValue([profile]);
    const relays = [relay];
    const { result, unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
    await waitFor(() => expect(result.current(author)).toBe('Room name'));

    // A cached lookup would keep the room's messages, relay clients and signer in memory.
    unmount();
    await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: ['room-author-profiles'] })).toEqual([]));
  });

  it('keeps a room name through a failed lookup and disconnect', async () => {
    const { wrapper } = harness();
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

  it('refreshes an overdue name as soon as the room tab becomes visible again', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper } = harness();
      const relay = new CommunityRelay(roomUrl, signer);
      const renamed = finalizeEvent({ kind: 0, created_at: 11, tags: [], content: '{"name":"Current name"}' }, key);
      const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([profile]).mockResolvedValueOnce([renamed]);
      const relays = [relay];
      const { result, unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current(author)).toBe('Room name');

      focusManager.setFocused(false);
      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(query).toHaveBeenCalledTimes(1);
      act(() => focusManager.setFocused(true));
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current(author)).toBe('Current name');
      unmount();
    } finally {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  it.each([
    ['{"name":"Room name"}', 'Room name'],
    ['{"name":""}', genUserName(author)],
  ])('keeps what profile %s showed when the next refresh is unreadable', async (content, expected) => {
    vi.useFakeTimers();
    try {
      const { queryClient, wrapper } = harness();
      const version = (created_at: number, content: string) => finalizeEvent({ kind: 0, created_at, tags: [], content }, key);
      queryClient.setQueryData(['author', author], { event: version(9, '{"name":"App name"}'), metadata: { name: 'App name' } });
      const relay = new CommunityRelay(roomUrl, signer);
      const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([version(20, content)])
        .mockResolvedValue([version(30, 'not a profile')]);
      const relays = [relay];
      const { result, unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current(author)).toBe(expected);
      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(query).toHaveBeenCalledTimes(2);
      expect(result.current(author)).toBe(expected);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not spin a timer while an overdue name waits in a hidden tab', async () => {
    vi.useFakeTimers();
    const timers = vi.spyOn(globalThis, 'setInterval');
    try {
      const { wrapper } = harness();
      const relay = new CommunityRelay(roomUrl, signer);
      const query = vi.spyOn(relay, 'query').mockResolvedValue([profile]);
      const relays = [relay];
      const { rerender, unmount } = renderHook(
        ({ history }) => useRoomAuthorNames(account, room, history, relays),
        { initialProps: { history: messages }, wrapper },
      );
      await act(() => vi.advanceTimersByTimeAsync(1));
      focusManager.setFocused(false);
      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      timers.mockClear();

      rerender({ history: [...messages] });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(timers).toHaveBeenCalled();
      expect(Math.min(...timers.mock.calls.map(([, delay]) => delay ?? 0))).toBeGreaterThanOrEqual(1_000);
      expect(query).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      timers.mockRestore();
      focusManager.setFocused(undefined);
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
    vi.spyOn(relay, 'query').mockImplementation(async filters => filters.flatMap(filter =>
      [renamed, profile, older].filter(event => filter.authors?.includes(event.pubkey)).slice(0, filter.limit)));
    const history = [...messages, messageRumor({
      author: second, channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0,
    })];
    const relays = [relay];
    const { result } = renderHook(() => useRoomAuthorNames(account, room, history, relays), { wrapper });
    await waitFor(() => expect(result.current(second)).toBe('Second author'));
    expect(result.current(author)).toBe('New room name');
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
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the surviving profile when a completed refresh no longer returns the latest version', async () => {
    const { wrapper } = harness();
    vi.useFakeTimers();
    try {
      const older = finalizeEvent({ kind: 0, created_at: 1, tags: [], content: '{"name":"Remaining name"}' }, key);
      const relay = new CommunityRelay(roomUrl, signer);
      vi.spyOn(relay, 'query').mockResolvedValueOnce([profile]).mockResolvedValueOnce([older]);
      const relays = [relay];
      const { result, unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current(author)).toBe('Room name');
      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(result.current(author)).toBe('Remaining name');
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([roomUrl, 'wss://replacement.example'])('rechecks a known miss after reconnecting to %s', async url => {
    const { queryClient, wrapper } = harness();
    const first = new CommunityRelay(roomUrl, signer);
    const second = new CommunityRelay(url, signer);
    vi.spyOn(first, 'query').mockResolvedValueOnce([]);
    vi.spyOn(second, 'query').mockResolvedValueOnce([profile]);
    const { result, rerender } = renderHook(
      ({ relay, generation }) => useRoomAuthorNames(account, room, messages, [relay], generation),
      { initialProps: { relay: first, generation: 1 }, wrapper },
    );
    await waitFor(() => expect(queryClient.getQueryState(['room-author-profiles', account, room, 1, roomUrl, roomUrl])?.status).toBe('success'));
    rerender({ relay: second, generation: 2 });
    await waitFor(() => expect(result.current(author)).toBe('Room name'));
  });

  it('asks once about an author who has no profile', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper } = harness();
      const relay = new CommunityRelay(roomUrl, signer);
      const query = vi.spyOn(relay, 'query').mockResolvedValue([]);
      const relays = [relay];
      const { unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays, 1), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(query).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps known names while a reconnected relay is asked about the rest', async () => {
    const { queryClient, wrapper } = harness();
    const history = [...messages, messageRumor({
      author: 'd'.repeat(64), channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0,
    })];
    const first = new CommunityRelay(roomUrl, signer);
    const second = new CommunityRelay(roomUrl, signer);
    vi.spyOn(first, 'query').mockResolvedValueOnce([profile]);
    const asking = vi.spyOn(second, 'query').mockImplementation(() => new Promise(() => {}));
    const { result, rerender } = renderHook(
      ({ relay, generation }) => useRoomAuthorNames(account, room, history, [relay], generation),
      { initialProps: { relay: first, generation: 1 }, wrapper },
    );
    await waitFor(() => expect(queryClient.getQueryState(['room-author-profiles', account, room, 1, roomUrl, roomUrl])?.status).toBe('success'));

    rerender({ relay: second, generation: 2 });
    await waitFor(() => expect(asking).toHaveBeenCalled());
    expect(result.current(author)).toBe('Room name');
  });

  it('loads newly seen names from the fast relay while the slow relay is still reading', async () => {
    const { wrapper } = harness();
    const ready = new CommunityRelay(roomUrl, signer);
    const slow = new CommunityRelay('wss://slow.example', signer);
    const renamed = finalizeEvent({ kind: 0, created_at: 11, tags: [], content: '{"name":"New room name"}' }, key);
    const second = finalizeEvent({ kind: 0, created_at: 11, tags: [], content: '{"name":"Second author"}' }, generateSecretKey());
    vi.spyOn(ready, 'query').mockImplementation(async filters =>
      [profile, second].filter(event => filters.some(filter => filter.authors?.includes(event.pubkey))));
    let finish!: (events: (typeof profile)[]) => void;
    const query = vi.spyOn(slow, 'query').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce([]);
    const relays = [ready, slow];
    const { result, rerender } = renderHook(
      ({ history }) => useRoomAuthorNames(account, room, history, relays),
      { initialProps: { history: messages }, wrapper },
    );
    await waitFor(() => expect(result.current(author)).toBe('Room name'));
    rerender({ history: [...messages, messageRumor({
      author: second.pubkey, channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0,
    })] });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]?.aborted).toBe(false);
    await waitFor(() => expect(result.current(second.pubkey)).toBe('Second author'));
    finish([renamed]);
    await waitFor(() => expect(result.current(author)).toBe('New room name'));
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
  });

  it('finishes reading one newcomer when another speaks', async () => {
    const { wrapper } = harness();
    const [first, second] = ['First newcomer', 'Second newcomer'].map(name =>
      finalizeEvent({ kind: 0, created_at: 11, tags: [], content: JSON.stringify({ name }) }, generateSecretKey()));
    const relay = new CommunityRelay(roomUrl, signer);
    let finish!: (events: (typeof profile)[]) => void;
    const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([profile])
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce([second]);
    const relays = [relay];
    const { result, rerender } = renderHook(
      ({ history }) => useRoomAuthorNames(account, room, history, relays),
      { initialProps: { history: messages }, wrapper },
    );
    await waitFor(() => expect(result.current(author)).toBe('Room name'));
    const [withFirst, withBoth] = [[first], [first, second]].map(newcomers => [...messages, ...newcomers.map(newcomer =>
      messageRumor({ author: newcomer.pubkey, channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0 }))]);
    rerender({ history: withFirst });
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));

    rerender({ history: withBoth });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][1]?.aborted).toBe(false);
    await act(async () => finish([first]));
    await waitFor(() => expect(result.current(second.pubkey)).toBe('Second newcomer'));
    expect(result.current(first.pubkey)).toBe('First newcomer');
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('asks only about the new room after switching rooms', async () => {
    const { wrapper } = harness();
    const neighbour = getPublicKey(generateSecretKey());
    const nextRoom = [messageRumor({ author: neighbour, channelId: 'd'.repeat(64), epoch: 0, body: 'Hi', createdAt: 11, ms: 0 })];
    const relay = new CommunityRelay(roomUrl, signer);
    const query = vi.spyOn(relay, 'query').mockResolvedValue([]);
    const relays = [relay];
    const { rerender } = renderHook(
      ({ id, history }) => useRoomAuthorNames(account, id, history, relays),
      { initialProps: { id: room, history: messages }, wrapper },
    );
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    query.mockClear();

    rerender({ id: 'community:next', history: nextRoom });
    await waitFor(() => expect(query).toHaveBeenCalled());
    expect(query.mock.calls.flatMap(([filters]) => filters.flatMap(filter => filter.authors ?? []))).toEqual([neighbour]);
  });

  it('retries a failed lookup after 30 seconds', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper } = harness();
      const relay = new CommunityRelay(roomUrl, signer);
      vi.spyOn(relay, 'query').mockRejectedValueOnce(new Error('Relay unavailable')).mockResolvedValueOnce([profile]);
      const relays = [relay];
      const { result, unmount } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current(author)).not.toBe('Room name');
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(result.current(author)).toBe('Room name');
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a name as soon as it arrives, before the relay finishes', async () => {
    const { queryClient, wrapper } = harness();
    const relay = new CommunityRelay(roomUrl, signer);
    let deliver: Parameters<CommunityRelay['query']>[2];
    vi.spyOn(relay, 'query').mockImplementation((_filters, _signal, onEvent) => {
      deliver = onEvent;
      return new Promise(() => {});
    });
    const relays = [relay];
    // Resolve the name while rendering, so a profile that never triggers a render fails here.
    const { result } = renderHook(() => useRoomAuthorNames(account, room, messages, relays)(author), { wrapper });
    await waitFor(() => expect(queryClient.getQueryState(['saved-room-author-profile', author])?.status).toBe('success'));
    await act(async () => deliver?.(profile));
    await waitFor(() => expect(result.current).toBe('Room name'));
  });

  it('forgets names from a relay the room dropped, even while disconnected', async () => {
    const { wrapper } = harness();
    const dropped = new CommunityRelay('wss://dropped.example', signer);
    vi.spyOn(dropped, 'query').mockResolvedValue([profile]);
    const kept = new CommunityRelay(roomUrl, signer);
    vi.spyOn(kept, 'query').mockResolvedValue([]);
    const before = [dropped, kept];
    const after = [kept];
    const { result, rerender } = renderHook(
      ({ relays }: { relays: CommunityRelay[] | undefined }) => useRoomAuthorNames(account, room, messages, relays),
      { initialProps: { relays: before as CommunityRelay[] | undefined }, wrapper },
    );
    await waitFor(() => expect(result.current(author)).toBe('Room name'));

    rerender({ relays: after });
    expect(result.current(author)).not.toBe('Room name');
    rerender({ relays: undefined });
    expect(result.current(author)).not.toBe('Room name');
  });

  it('asks every relay again when the room gains one', async () => {
    const { wrapper } = harness();
    const renamed = finalizeEvent({ kind: 0, created_at: 11, tags: [], content: '{"name":"Current name"}' }, key);
    const first = new CommunityRelay(roomUrl, signer);
    vi.spyOn(first, 'query').mockResolvedValueOnce([profile]).mockResolvedValueOnce([renamed]);
    const added = new CommunityRelay('wss://added.example', signer);
    vi.spyOn(added, 'query').mockResolvedValue([]);
    const before = [first];
    const after = [first, added];
    const { result, rerender } = renderHook(
      ({ relays }) => useRoomAuthorNames(account, room, messages, relays),
      { initialProps: { relays: before }, wrapper },
    );
    await waitFor(() => expect(result.current(author)).toBe('Room name'));

    rerender({ relays: after });
    await waitFor(() => expect(result.current(author)).toBe('Current name'));
  });

  it('rechecks authors whose lookup was cut off as their messages return after a reconnect', async () => {
    const { queryClient, wrapper } = harness();
    const secondKey = generateSecretKey();
    const second = getPublicKey(secondKey);
    const named = (secret: Uint8Array, name: string, created_at: number) =>
      finalizeEvent({ kind: 0, created_at, tags: [], content: JSON.stringify({ name }) }, secret);
    const both = [...messages, messageRumor({ author: second, channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0 })];
    const interrupted = new CommunityRelay(roomUrl, signer);
    vi.spyOn(interrupted, 'query').mockImplementation(async (_filters, _signal, onEvent) => {
      onEvent?.(named(key, 'Old first', 10));
      onEvent?.(named(secondKey, 'Old second', 10));
      throw new Error('Relay disconnected');
    });
    const reconnected = new CommunityRelay(roomUrl, signer);
    vi.spyOn(reconnected, 'query').mockImplementation(async filters =>
      [named(key, 'New first', 12), named(secondKey, 'New second', 12)]
        .filter(event => filters.some(filter => filter.authors?.includes(event.pubkey))));
    const initial = [interrupted];
    const restored = [reconnected];
    const { result, rerender } = renderHook(
      ({ history, relays, generation }: { history: typeof both; relays: CommunityRelay[] | undefined; generation: number }) =>
        useRoomAuthorNames(account, room, history, relays, generation),
      { initialProps: { history: both, relays: initial, generation: 1 }, wrapper },
    );
    await waitFor(() => expect(queryClient.getQueryState(['room-author-profiles', account, room, 1, roomUrl, roomUrl])?.status).toBe('success'));
    expect([result.current(author), result.current(second)]).toEqual(['Old first', 'Old second']);

    rerender({ history: [], relays: undefined, generation: 1 });
    rerender({ history: messages, relays: restored, generation: 2 });
    await waitFor(() => expect(result.current(author)).toBe('New first'));
    rerender({ history: both, relays: restored, generation: 2 });
    await waitFor(() => expect(result.current(second)).toBe('New second'));
  });

  it('drops a removed name once its batch is confirmed, without waiting for later batches', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper } = harness();
      const secrets = Array.from({ length: 9 }, () => generateSecretKey());
      const profiles = new Map(secrets.map(secret => [getPublicKey(secret),
        finalizeEvent({ kind: 0, created_at: 10, tags: [], content: '{"name":"Member"}' }, secret)]));
      const members = [...profiles.keys()].sort();
      const history = members.map(member => messageRumor({ author: member, channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 10, ms: 0 }));
      let removed = false;
      const relay = new CommunityRelay(roomUrl, signer);
      vi.spyOn(relay, 'query').mockImplementation(async filters => {
        const asked = filters.flatMap(filter => filter.authors ?? []);
        if (!removed) return asked.map(member => profiles.get(member)!);
        return asked.includes(members[0]) ? [] : new Promise(() => {});
      });
      const relays = [relay];
      const { result, unmount } = renderHook(() => useRoomAuthorNames(account, room, history, relays), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(members.map(result.current)).toEqual(members.map(() => 'Member'));

      removed = true;
      await act(() => vi.advanceTimersByTimeAsync(CACHE_TTL.PROFILE + 1));
      expect(result.current(members[0])).not.toBe('Member');
      expect(result.current(members[8])).toBe('Member');
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  // The browser drops a saved copy after 30 minutes, so the second read can find nothing.
  it.each([0, 120].flatMap(minutes => [
    [minutes, 'Saved name', undefined, 'Saved name'],
    [minutes, undefined, 'New name', 'New name'],
    [minutes, 'Saved name', 'New name', 'New name'],
    [minutes, 'Saved name', 'Older name', 'Saved name'],
    [minutes, 'Saved name', 'unreadable', 'Saved name'],
    [minutes, 'Saved name', 'nameless', genUserName(author)],
  ] as const))('after %s minutes away, a saved %s followed by %s shows %s', async (minutes, before, after, expected) => {
    vi.useFakeTimers();
    const { queryClient, wrapper } = harness();
    queryClient.setDefaultOptions({ queries: { staleTime: 60_000 } }); // the app's default
    const savedAt = { 'Older name': 7, 'Saved name': 8, 'New name': 9, unreadable: 9, nameless: 9 };
    const copies = (name?: keyof typeof savedAt) => name ? [finalizeEvent({
      kind: 0, created_at: savedAt[name], tags: [], content: name === 'unreadable' ? '{' : JSON.stringify({ name: name === 'nameless' ? '' : name }),
    }, key)] : [];
    const localRead = vi.spyOn(eventCache, 'query').mockResolvedValueOnce(copies(before)).mockResolvedValue(copies(after));
    try {
      const { result, rerender, unmount } = renderHook(
        ({ history }) => useRoomAuthorNames(account, room, history, undefined),
        { initialProps: { history: messages }, wrapper },
      );
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current(author)).toBe(before ?? genUserName(author));

      rerender({ history: [] });
      await act(() => vi.advanceTimersByTimeAsync(minutes * 60_000 + 1));
      rerender({ history: messages });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current(author)).toBe(expected);
      unmount();
    } finally {
      localRead.mockRestore();
      vi.useRealTimers();
    }
  });

  it('shows the name the app loads instead of the saved one', async () => {
    const { queryClient, wrapper } = harness();
    const saved = finalizeEvent({ kind: 0, created_at: 9, tags: [], content: '{"name":"Saved name"}' }, key);
    const localRead = vi.spyOn(eventCache, 'query').mockResolvedValue([saved]);
    try {
      const { result } = renderHook(() => useRoomAuthorNames(account, room, messages, undefined), { wrapper });
      await waitFor(() => expect(result.current(author)).toBe('Saved name'));
      act(() => { queryClient.setQueryData(['author', author], { metadata: { name: 'App name' } }); });
      await waitFor(() => expect(result.current(author)).toBe('App name'));
    } finally {
      localRead.mockRestore();
    }
  });

  it('ignores a saved profile whose signature does not match', async () => {
    const { queryClient, wrapper } = harness();
    // Round-trip through JSON like storage does, which drops the library's "already verified" mark.
    const forged = { ...JSON.parse(JSON.stringify(profile)), content: '{"name":"Forged name"}' };
    const localRead = vi.spyOn(eventCache, 'query').mockResolvedValue([forged]);
    try {
      const { result } = renderHook(() => useRoomAuthorNames(account, room, messages, undefined), { wrapper });
      await waitFor(() => expect(queryClient.getQueryState(['saved-room-author-profile', author])?.status).toBe('success'));
      expect(result.current(author)).toBe(genUserName(author));
    } finally {
      localRead.mockRestore();
    }
  });

  it.each([
    ['{"name":"Room name"}', 'Room name'],
    ['{"name":""}', genUserName(author)],
  ])('ignores an unreadable profile on one relay when another has %s', async (content, expected) => {
    const { queryClient, wrapper } = harness();
    const version = (created_at: number, content: string) => finalizeEvent({ kind: 0, created_at, tags: [], content }, key);
    queryClient.setQueryData(['author', author], { event: version(9, '{"name":"App name"}'), metadata: { name: 'App name' } });
    const relays = [version(30, 'not a profile'), version(20, content)].map((event, index) => {
      const relay = new CommunityRelay(`wss://relay-${index}.example`, signer);
      vi.spyOn(relay, 'query').mockResolvedValue([event]);
      return relay;
    });
    const { result } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ['room-author-profiles'] })).toBe(0));
    expect(result.current(author)).toBe(expected);
  });

  it.each([[0, 1], [1, 0]])('shows the lower event ID for versions from the same second (relay order %i, %i)', async (...order) => {
    const { queryClient, wrapper } = harness();
    const versions = ['First', 'Second'].map(name => finalizeEvent({ kind: 0, created_at: 10, tags: [], content: JSON.stringify({ name }) }, key));
    const [winner] = [...versions].sort((a, b) => a.id < b.id ? -1 : 1);
    const relays = order.map(index => {
      const relay = new CommunityRelay(`wss://relay-${index}.example`, signer);
      vi.spyOn(relay, 'query').mockResolvedValue([versions[index]]);
      return relay;
    });
    const { result } = renderHook(() => useRoomAuthorNames(account, room, messages, relays), { wrapper });
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ['room-author-profiles'] })).toBe(0));
    expect(result.current(author)).toBe(JSON.parse(winner.content).name);
  });
});
