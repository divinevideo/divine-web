// ABOUTME: Tests reading the viewer's own likes and reposts from their relays
// ABOUTME: Pins that a relay failure is never reported as "not liked"

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { QueryClient } from '@tanstack/react-query';
import { matchFilter } from 'nostr-tools';

import { getRecentLikeAction, resetRecentLikeActions, setRecentLikeAction } from './recentLikeActions';
import {
  readVideoInteractions,
  videoUserInteractionsKey,
  videoUserInteractionsQuery,
  type InteractionSource,
} from './videoUserInteractions';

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
    builtInRelayUrls: [],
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

  it('counts a reaction only for the final event tag, not the thread ancestor', async () => {
    const interactions = await read(makeSource({ main: [
      event('reply-like', 7, [['e', 'v1'], ['e', 'v2'], ['p', VIEWER]]),
    ] }));

    expect(interactions.get('v1')).toEqual(NONE);
    expect(interactions.get('v2')?.likeEventId).toBe('reply-like');
  });

  it('ignores ancestor coordinates and explicit non-video targets', async () => {
    const ancestor = [['e', 'v1'], ['a', '34236:author:one']];
    const interactions = await read(makeSource({ main: [
      event('comment', 7, [...ancestor, ['e', 'reply'], ['k', '1111']]),
      event('no-kind', 7, [...ancestor, ['e', 'reply']]),
      event('comment-only', 7, [['e', 'reply'], ['a', '34236:author:one'], ['k', '1111']]),
      event('second-video', 7, [...ancestor, ['e', 'v2'], ['a', '34236:author:two']]),
    ] }));

    expect(interactions.get('v1')).toEqual(NONE);
    expect(interactions.get('v2')?.likeEventId).toBe('second-video');
  });

  it('refuses to report an empty heart when all relays are disabled', async () => {
    const source = makeSource({});
    await expect(read({ ...source, mainRelayUrl: null, otherRelayUrls: [] })).rejects.toThrow(/relay/i);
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

  it('rejects a cancelled read even if the main relay has answered', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const source = makeSource({ others: async () => [] });
    let releaseOther!: () => void;
    source.nostr.query = () => new Promise((resolve) => {
      releaseOther = () => resolve([]);
    });
    let mainAnswered!: () => void;
    const primaryRead = new Promise<void>((resolve) => { mainAnswered = resolve; });
    source.nostr.relay = () => ({
      async *req() {
        try {
          yield ['EOSE', 'sub'];
        } finally {
          mainAnswered();
        }
      },
    });

    const reading = readVideoInteractions(source, VIEWER, VIDEOS, controller.signal);
    await primaryRead;
    // Let the completed primary read return before cancelling the optional read.
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    releaseOther();
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('prefers what the viewer just did, for ten minutes', async () => {
    vi.useFakeTimers();
    setRecentLikeAction(VIEWER, '34236:author:one', { hasLiked: true, likeEventId: 'just-now' });

    expect((await read(makeSource({}))).get('v1')).toEqual({ ...NONE, hasLiked: true, likeEventId: 'just-now' });
    expect(getRecentLikeAction('someone-else', '34236:author:one')).toBeUndefined();

    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    expect((await read(makeSource({}))).get('v1')).toEqual(NONE);
  });

  it('preserves a confirmed like id from the relay while a pending like on the same video has no id yet', async () => {
    setRecentLikeAction(VIEWER, '34236:author:one', { hasLiked: true, likeEventId: null, pendingOn: 'v1' });

    const interactions = await read(makeSource({ main: [event('confirmed-like', 7, [['e', 'v1']])] }));

    expect(interactions.get('v1')).toEqual({ ...NONE, hasLiked: true, likeEventId: 'confirmed-like' });
  });

  it('gives a like by coordinate to every version of the video', async () => {
    const versions = ['before-edit', 'after-edit'].map((id) => ({ id, pubkey: 'author', vineId: 'one' }));
    const source = makeSource({ main: [event('like', 7, [['e', 'before-edit'], ['a', '34236:author:one']])] });
    const interactions = await readVideoInteractions(source, VIEWER, versions, new AbortController().signal);
    expect([...interactions.values()].map(({ likeEventId }) => likeEventId)).toEqual(['like', 'like']);
  });

  describe('when there is more than the relay sends at once', () => {
    const at = (created_at: number, found: NostrEvent) => ({ ...found, created_at });
    const dislikes = Array.from({ length: 250 }, (_, i) => at(1_000 + i, event(`dislike-${i}`, 7, [['e', 'v2']], '-')));
    const oldLike = at(1, event('old-like', 7, [['e', 'v1']]));
    /** Like a relay: the newest matches of each filter, up to its limit. */
    const answer = (events: NostrEvent[], filters: NostrFilter[]) => [...new Set(filters.flatMap((filter) =>
      events.filter((candidate) => matchFilter(filter, candidate))
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, filter.limit)))];

    function limitedSource(main: NostrEvent[], other?: NostrEvent[]): InteractionSource {
      return {
        mainRelayUrl: 'wss://main.example',
        otherRelayUrls: other ? ['wss://empty.example', 'wss://other.example'] : [],
        builtInRelayUrls: [],
        nostr: {
          query: vi.fn(async (filters, options) =>
            options?.relays?.includes('wss://other.example') ? answer(other ?? [], filters) : []),
          relay: () => ({
            async *req(filters) {
              for (const found of answer(main, filters)) yield ['EVENT', 'sub', found];
              yield ['EOSE', 'sub'];
            },
          }),
        },
      };
    }

    it('keeps reading until it reaches an older like', async () => {
      expect((await read(limitedSource([...dislikes, oldLike]))).get('v1')?.likeEventId).toBe('old-like');
    });

    it('misses none when a like can match by id, by coordinate or both', async () => {
      const videos = Array.from({ length: 160 }, (_, i) => ({ id: `video-${i}`, pubkey: 'author', vineId: `vine-${i}` }));
      const likes = videos.map(({ id, vineId }, i) => at(1_000 - i, event(`like-${i}`, 7, [
        ['e', id], ...(i % 5 === 0 ? [] : [['a', `34236:author:${vineId}`]]),
      ])));
      const interactions = await readVideoInteractions(limitedSource(likes), VIEWER, videos, new AbortController().signal);
      expect([...interactions].filter(([, { hasLiked }]) => !hasLiked)).toEqual([]);
    });

    it('does so on the other relays too', async () => {
      expect((await read(limitedSource([], [...dislikes, oldLike]))).get('v1')?.likeEventId).toBe('old-like');
    });

    it('fails instead of guessing when it cannot get past one moment', async () => {
      await expect(read(limitedSource([...dislikes.map((found) => at(5, found)), oldLike]))).rejects.toThrow();
    });
  });
});

describe('videoUserInteractionsQuery', () => {
  const KEY = videoUserInteractionsKey('v1', VIEWER);
  const newer = { hasLiked: true, likeEventId: 'elsewhere', hasReposted: true, repostEventId: 'r1' };

  /** Reads v1 while `duringRead` runs. */
  function fetchV1(queryClient: QueryClient, duringRead: () => void, main: NostrEvent[] = []) {
    const source = makeSource({ main, others: async () => { duringRead(); return []; } });
    return queryClient.fetchQuery(videoUserInteractionsQuery(source, VIDEOS[0], VIEWER));
  }

  beforeEach(resetRecentLikeActions);

  it('keeps a like and a repost that reached the record while it was reading', async () => {
    const queryClient = new QueryClient();
    await fetchV1(queryClient, () => queryClient.setQueryData(KEY, newer, { updatedAt: Date.now() + 1_000 }));
    expect(queryClient.getQueryData(KEY)).toEqual(newer);
  });

  it('adds the repost it found when only the like changed while it was reading', async () => {
    const queryClient = new QueryClient();
    const liked = { ...NONE, hasLiked: true, likeEventId: 'just-now' };
    queryClient.setQueryData(KEY, NONE, { updatedAt: Date.now() - 60_000 });
    await fetchV1(
      queryClient,
      () => queryClient.setQueryData(KEY, liked, { updatedAt: Date.now() + 1_000 }),
      [event('repost', 16, [['a', '34236:author:one']], '')],
    );
    expect(queryClient.getQueryData(KEY)).toEqual({ ...liked, hasReposted: true, repostEventId: 'repost' });
  });

  it('replaces what was there before it started', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(KEY, newer, { updatedAt: Date.now() - 60_000 });
    await fetchV1(queryClient, () => {});
    expect(queryClient.getQueryData(KEY)).toEqual(NONE);
  });
});
