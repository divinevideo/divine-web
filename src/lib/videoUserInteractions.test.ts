// ABOUTME: Tests reading the viewer's own likes and reposts from their relays
// ABOUTME: Pins that a relay failure is never reported as "not liked"

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

import { getRecentLikeAction, resetRecentLikeActions, setRecentLikeAction } from './recentLikeActions';
import { readVideoInteractions, type InteractionSource } from './videoUserInteractions';

vi.mock('@/lib/debug', () => ({ debugLog: vi.fn() }));

const VIEWER = 'viewer';
const VIDEOS = [
  { id: 'v1', pubkey: 'author', vineId: 'one' },
  { id: 'v2', pubkey: 'author', vineId: null },
];
const NONE = { hasLiked: false, hasReposted: false, likeEventId: null, repostEventId: null };

function event(id: string, kind: number, tags: string[][], content = '+'): NostrEvent {
  return { id, kind, pubkey: VIEWER, content, tags, created_at: 1, sig: 's' };
}

function matching(events: NostrEvent[], filters: NostrFilter[]): NostrEvent[] {
  return events.filter((candidate) => filters.some((filter) => filter.kinds?.includes(candidate.kind)));
}

function makeSource(options: {
  main?: NostrEvent[];
  mainEnds?: 'EOSE' | 'CLOSED';
  others?: () => Promise<NostrEvent[]>;
}): InteractionSource {
  return {
    mainRelayUrl: 'wss://main.example',
    otherRelayUrls: options.others ? ['wss://other.example'] : [],
    nostr: {
      query: vi.fn(async (filters) => matching(await options.others?.() ?? [], filters)),
      relay: () => ({
        async *req(filters) {
          for (const found of matching(options.main ?? [], filters)) yield ['EVENT', 'sub', found];
          yield options.mainEnds === 'CLOSED' ? ['CLOSED', 'sub', 'restricted'] : ['EOSE', 'sub'];
        },
      }),
    },
  };
}

function read(source: InteractionSource) {
  return readVideoInteractions(source, VIEWER, VIDEOS, new AbortController().signal);
}

describe('readVideoInteractions', () => {
  beforeEach(resetRecentLikeActions);
  afterEach(() => { vi.useRealTimers(); });

  it('matches likes and reposts to videos by event id or coordinate', async () => {
    const interactions = await read(makeSource({ main: [
      event('like-old-version', 7, [['e', 'v1-before-edit'], ['a', '34236:author:one']]),
      event('repost', 16, [['a', '34236:author:one']], ''),
      event('like-2', 7, [['e', 'v2']]),
    ] }));

    expect(interactions.get('v1')).toEqual({
      hasLiked: true, likeEventId: 'like-old-version', hasReposted: true, repostEventId: 'repost',
    });
    expect(interactions.get('v2')).toEqual({ ...NONE, hasLiked: true, likeEventId: 'like-2' });
  });

  it('ignores deleted likes and reactions that are not likes', async () => {
    const interactions = await read(makeSource({ main: [
      event('like-1', 7, [['e', 'v1']]),
      event('deletion', 5, [['e', 'like-1']], ''),
      event('dislike', 7, [['e', 'v2']], '-'),
    ] }));

    expect(interactions.get('v1')).toEqual(NONE);
    expect(interactions.get('v2')).toEqual(NONE);
  });

  it('fails when the main relay refuses the read, whatever the others say', async () => {
    await expect(read(makeSource({ mainEnds: 'CLOSED', others: async () => [] }))).rejects.toThrow();
  });

  it('adds likes only another relay has', async () => {
    const interactions = await read(makeSource({ others: async () => [event('elsewhere', 7, [['e', 'v1']])] }));
    expect(interactions.get('v1')).toMatchObject({ hasLiked: true, likeEventId: 'elsewhere' });
  });

  it('uses the main answer when another relay fails or never answers', async () => {
    const main = [event('like-1', 7, [['e', 'v1']])];
    const failing = await read(makeSource({ main, others: () => Promise.reject(new Error('down')) }));
    expect(failing.get('v1')?.hasLiked).toBe(true);

    vi.useFakeTimers();
    const source = makeSource({ main });
    source.otherRelayUrls = ['wss://dead.example'];
    // Like the pool, resolve with what arrived once the signal aborts
    source.nostr.query = (_filters, options) => new Promise((resolve) => {
      options?.signal?.addEventListener('abort', () => resolve([]));
    });
    const reading = read(source);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await reading).get('v1')?.hasLiked).toBe(true);
  });

  it('prefers what the viewer just did, for ten minutes', async () => {
    vi.useFakeTimers();
    setRecentLikeAction(VIEWER, 'v1', { hasLiked: true, likeEventId: 'just-now' });

    expect((await read(makeSource({}))).get('v1')).toEqual({ ...NONE, hasLiked: true, likeEventId: 'just-now' });
    expect(getRecentLikeAction('someone-else', 'v1')).toBeUndefined();

    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    expect((await read(makeSource({}))).get('v1')).toEqual(NONE);
  });
});
