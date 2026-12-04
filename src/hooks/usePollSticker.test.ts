// ABOUTME: Tests reading the poll behind a video sticker: only the author's poll asking what the
// ABOUTME: sticker shows, Funnelcake's count with the viewer's own vote, and the relays' count without it

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

const fetchPollResults = vi.fn();
const isFunnelcakeAvailable = vi.fn();

vi.mock('@/lib/funnelcakeClient', () => ({
  fetchPollResults: (...args: unknown[]) => fetchPollResults(...args),
}));
vi.mock('@/lib/funnelcakeHealth', () => ({
  isFunnelcakeAvailable: (...args: unknown[]) => isFunnelcakeAvailable(...args),
}));

const { clearCastPollVotes, fetchPollSticker } = await import('./usePollSticker');

const AUTHOR = 'a'.repeat(64);
const VIEWER = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const POLL_ID = 'd'.repeat(64);
const CONTENT = { kind: 'poll' as const, question: 'Pick one', answers: ['Cats', 'Dogs'] };

const pollEvent: NostrEvent = {
  id: POLL_ID,
  pubkey: AUTHOR,
  kind: 1068,
  created_at: 100,
  content: 'Pick one',
  tags: [['option', '0', 'Cats'], ['option', '1', 'Dogs'], ['polltype', 'singlechoice']],
  sig: 'f'.repeat(128),
};

function vote(pubkey: string, response: string, createdAt: number, id: string): NostrEvent {
  return {
    id: id.repeat(64),
    pubkey,
    kind: 1018,
    created_at: createdAt,
    content: '',
    tags: [['e', POLL_ID], ['response', response]],
    sig: 'f'.repeat(128),
  };
}

/** A relay holding `events`, answering each filter the way a relay would. */
function fakeNostr(events: NostrEvent[]) {
  const matches = (filter: NostrFilter, event: NostrEvent) =>
    (!filter.ids || filter.ids.includes(event.id)) &&
    (!filter.kinds || filter.kinds.includes(event.kind)) &&
    (!filter.authors || filter.authors.includes(event.pubkey)) &&
    (!filter['#e'] || event.tags.some(([name, value]) => name === 'e' && filter['#e']!.includes(value)));
  return {
    query: vi.fn(async (filters: NostrFilter[]) =>
      events.filter((event) => filters.some((filter) => matches(filter, event)))),
  };
}

function read(nostr: ReturnType<typeof fakeNostr>, viewerPubkey?: string) {
  return fetchPollSticker({
    nostr,
    pollId: POLL_ID,
    authorPubkey: AUTHOR,
    content: CONTENT,
    viewerPubkey,
    apiUrl: 'https://api.example',
    signal: new AbortController().signal,
  });
}

describe('fetchPollSticker', () => {
  beforeEach(() => {
    clearCastPollVotes();
    fetchPollResults.mockReset();
    isFunnelcakeAvailable.mockReset().mockReturnValue(true);
  });

  it('finds no poll published by someone other than the video\'s author', async () => {
    fetchPollResults.mockResolvedValue({ 0: 1 });

    expect(await read(fakeNostr([{ ...pollEvent, pubkey: OTHER }]))).toBeNull();
  });

  it('finds no poll asking something else than the sticker shows', async () => {
    fetchPollResults.mockResolvedValue({});

    expect(await read(fakeNostr([{ ...pollEvent, content: 'Something else' }]))).toBeNull();
  });

  it('takes Funnelcake\'s count and the viewer\'s own vote from the relays', async () => {
    fetchPollResults.mockResolvedValue({ 0: 3, 1: 1 });
    const nostr = fakeNostr([pollEvent, vote(VIEWER, '1', 200, '1'), vote(OTHER, '0', 150, '2')]);

    const snapshot = await read(nostr, VIEWER);

    expect(snapshot?.poll.question).toBe('Pick one');
    expect(snapshot?.results).toEqual({ counts: { 0: 3, 1: 1 }, ownVoteId: '1' });
    expect(snapshot?.ownVoteCreatedAt).toBe(200);
    // Only the poll and the viewer's own votes were read; Funnelcake counted the rest.
    expect(nostr.query).toHaveBeenCalledTimes(1);
  });

  it('counts the votes from the relays when Funnelcake does not answer', async () => {
    fetchPollResults.mockRejectedValue(new Error('down'));
    const nostr = fakeNostr([
      pollEvent,
      vote(VIEWER, '0', 200, '1'),
      vote(OTHER, '1', 150, '2'),
      vote(OTHER, '0', 160, '3'),
    ]);

    const snapshot = await read(nostr, VIEWER);

    expect(snapshot?.results).toEqual({ counts: { 0: 2 }, ownVoteId: '0' });
  });

  it('counts on the relays without asking Funnelcake while it is marked down', async () => {
    isFunnelcakeAvailable.mockReturnValue(false);

    const snapshot = await read(fakeNostr([pollEvent, vote(OTHER, '1', 150, '2')]));

    expect(fetchPollResults).not.toHaveBeenCalled();
    expect(snapshot?.results).toEqual({ counts: { 1: 1 } });
  });
});
