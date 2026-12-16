import { describe, expect, it, vi } from 'vitest';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

import { loadBlockedSenders } from './blockedSenders';

const ME = 'aa'.repeat(32);
const RELAY = 'wss://relay.divine.video';
const A = '11'.repeat(32);
const B = '22'.repeat(32);
const C = '33'.repeat(32);
const D = '44'.repeat(32);

let nextId = 0;
const event = (kind: number, tags: string[][], created_at: number, pubkey = ME): NostrEvent => ({
  id: String(++nextId).padStart(64, '0'), pubkey, kind, tags, created_at, content: '', sig: '',
});

const reading = (events: NostrEvent[]) => vi.fn(async (_filters: NostrFilter[], _relay: string, _signal: AbortSignal) => events);

describe('loadBlockedSenders', () => {
  it('takes the people on the account\'s newest mute list', async () => {
    const readComplete = reading([
      event(10000, [['p', A], ['p', B], ['t', 'spam'], ['word', 'x']], 200),
      event(10000, [['p', C]], 100), // an older copy: C was unblocked since
    ]);
    const blocked = await loadBlockedSenders({ pubkey: ME, readComplete, relayUrl: RELAY });
    expect([...blocked].sort()).toEqual([A, B]);

    const [filters, relay] = readComplete.mock.calls[0];
    expect(relay).toBe(RELAY);
    expect(filters).toEqual(expect.arrayContaining([expect.objectContaining({ kinds: [10000], authors: [ME] })]));
  });

  it('adds the account\'s older block list, and only the list tagged as blocks', async () => {
    const blocked = await loadBlockedSenders({
      pubkey: ME,
      relayUrl: RELAY,
      readComplete: reading([
        event(30000, [['d', 'block'], ['p', A]], 100),
        event(30000, [['d', 'friends'], ['p', B]], 100),
      ]),
    });
    expect([...blocked]).toEqual([A]);
  });

  it('adds what this browser remembers, so a block made a moment ago counts before the relay serves it', async () => {
    const blocked = await loadBlockedSenders({
      pubkey: ME,
      relayUrl: RELAY,
      readComplete: reading([event(10000, [['p', A]], 100)]),
      local: { rememberedMuteList: () => ({ tags: [['p', B], ['t', 'spam']] }), webMuted: () => [C] },
    });
    expect([...blocked].sort()).toEqual([A, B, C]);
  });

  it('does not include people who blocked this account, or lists written by someone else', async () => {
    const blocked = await loadBlockedSenders({
      pubkey: ME,
      relayUrl: RELAY,
      readComplete: reading([
        event(10000, [['p', ME]], 100, D), // D muted me
        event(30000, [['d', 'block'], ['p', ME], ['p', A]], 100, D),
      ]),
    });
    expect(blocked.size).toBe(0);
  });

  it('never counts the account itself, and compares keys without regard to letter case', async () => {
    const blocked = await loadBlockedSenders({
      pubkey: ME,
      relayUrl: RELAY,
      readComplete: reading([event(10000, [['p', ME], ['p', A.toUpperCase()]], 100)]),
    });
    expect([...blocked]).toEqual([A]);
  });

  it('answers with an empty set when the relay confirms there are no lists', async () => {
    expect((await loadBlockedSenders({ pubkey: ME, relayUrl: RELAY, readComplete: reading([]) })).size).toBe(0);
  });

  it('throws when the relay could not be read, even if this browser remembers some blocks', async () => {
    const failing = vi.fn(async () => { throw new Error('Relay ended the read before sending all stored events'); });
    await expect(loadBlockedSenders({
      pubkey: ME,
      relayUrl: RELAY,
      readComplete: failing,
      local: { rememberedMuteList: () => ({ tags: [['p', A]] }), webMuted: () => [] },
    })).rejects.toThrow('ended the read');
  });
});
