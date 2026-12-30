import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useVideoEvents } from '@/hooks/useVideoEvents';

const query = vi.fn();
let user: { pubkey: string } | null;
let follows: string[] | undefined;
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: { query } }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user }) }));
vi.mock('@/hooks/useFollowList', () => ({ useFollowList: () => ({ data: follows }) }));

const clip = {
  id: 'b'.repeat(64), pubkey: 'a'.repeat(64), kind: 34236, created_at: 1, content: '', sig: 'c'.repeat(128),
  tags: [['d', 'clip'], ['imeta', 'url https://example.com/clip.mp4', 'm video/mp4']],
};
const recent = 30_000;
const home = 600_000;
let client: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function mount(initialProps: Parameters<typeof useVideoEvents>[0]) {
  return renderHook(options => useVideoEvents({ limit: 1, ...options }), { initialProps, wrapper });
}

async function tick(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

async function resume() {
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await tick();
}

beforeEach(() => {
  vi.useFakeTimers();
  focusManager.setFocused(true);
  client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } } });
  user = { pubkey: 'd'.repeat(64) };
  follows = [clip.pubkey];
  query.mockReset().mockResolvedValue([clip]);
});

afterEach(() => {
  cleanup();
  client.clear();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

describe('relay feed polling', () => {
  it.each([['recent', recent], ['home', home]] as const)('keeps the active %s cadence until unmount', async (feedType, interval) => {
    const { unmount } = mount({ feedType });
    await tick(1);
    await tick(interval - 2);
    await resume();
    expect(query).toHaveBeenCalledTimes(1);
    await tick(2);
    expect(query).toHaveBeenCalledTimes(2);
    await tick(interval);
    expect(query).toHaveBeenCalledTimes(3);
    unmount();
    await tick(interval * 2);
    await resume();
    expect(query).toHaveBeenCalledTimes(3);
  });

  it.each([['recent', recent], ['home', home]] as const)('refreshes overdue %s once on return and shows fresh data', async (feedType, interval) => {
    const { result } = mount({ feedType });
    await tick(1);
    focusManager.setFocused(false);
    await tick(3 * interval - 2);
    expect(query).toHaveBeenCalledTimes(1);
    const updated = { ...clip, id: 'e'.repeat(64) };
    query.mockResolvedValue([updated]);
    await resume();
    await tick(1);
    expect(result.current.data?.[0].id).toBe(updated.id);
    await resume();
    await tick(interval - 2);
    expect(query).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it.each(['home', 'recent'] as const)('keeps cached %s rows without polling a disabled navigation fallback', async feedType => {
    const { rerender, result } = mount({ feedType });
    await tick(1);
    rerender({ feedType, enabled: false });
    expect(result.current.data?.[0].id).toBe(clip.id);
    await tick(2 * home);
    await resume();
    expect(query).toHaveBeenCalledTimes(1);
    rerender({ feedType, enabled: true });
    await tick(1);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('never polls a cached signed-out home key, even after sign-out', async () => {
    user = null;
    follows = undefined;
    const { rerender } = mount({ feedType: 'home' });
    act(() => client.setQueriesData({ queryKey: ['video-events', 'home'] }, () => []));
    await tick(1);
    user = { pubkey: 'd'.repeat(64) };
    follows = [clip.pubkey];
    rerender({ feedType: 'home' });
    await tick(1);
    user = null;
    follows = undefined;
    rerender({ feedType: 'home' });
    await tick(home * 2);
    await resume();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0][0].authors).toEqual([clip.pubkey]);
  });

  it('moves the timer to the current feed and only uses follows for home', async () => {
    const { rerender } = mount({ feedType: 'recent' });
    await tick(1);
    follows = [];
    rerender({ feedType: 'recent' });
    await tick(1);
    rerender({ feedType: 'home' });
    await tick(home);
    await resume();
    expect(query).toHaveBeenCalledTimes(1);
    follows = [clip.pubkey];
    rerender({ feedType: 'home' });
    await tick(1);
    follows = ['f'.repeat(64)];
    rerender({ feedType: 'home' });
    await tick(home);
    expect(query.mock.calls.map(([filters]) => filters[0].authors)).toEqual([
      undefined, [clip.pubkey], follows, follows,
    ]);
    rerender({ feedType: 'profile' });
    await tick(home);
    await resume();
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('coalesces focus changes and timer ticks across observers during a slow refresh', async () => {
    mount({ feedType: 'recent' });
    mount({ feedType: 'recent' });
    await tick(1);
    let finish!: () => void;
    query.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([clip]); }));
    await tick(recent);
    await resume();
    expect(query.mock.calls[1][1].signal.aborted).toBe(false);
    await tick(2 * recent);
    expect(query).toHaveBeenCalledTimes(2);
    finish();
    await tick(1);
    await resume();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('keeps the cadence after a failed refresh even if focus flaps', async () => {
    mount({ feedType: 'recent' });
    await tick(1);
    query.mockRejectedValueOnce(new Error('relay unavailable'));
    await tick(recent);
    await resume();
    await resume();
    expect(query).toHaveBeenCalledTimes(2);
    await tick(recent);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('keeps polling an empty result but leaves discovery alone', async () => {
    query.mockResolvedValueOnce([]);
    const { rerender } = mount({ feedType: 'home' });
    await tick(home);
    expect(query).toHaveBeenCalledTimes(2);
    rerender({ feedType: 'discovery' });
    await tick(2 * home);
    await resume();
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('does not refresh if focus is already lost again when the event is handled', async () => {
    mount({ feedType: 'recent' });
    await tick(1);
    focusManager.setFocused(false);
    await tick(recent);
    focusManager.setFocused(true);
    focusManager.setFocused(false);
    await tick();
    expect(query).toHaveBeenCalledTimes(1);
  });
});
