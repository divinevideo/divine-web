import { describe, expect, it, vi } from 'vitest';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

import { loadBlockedSenders } from './blockedSenders';

const ME = 'aa'.repeat(32);
const RELAY = 'wss://relay.divine.video';
// Keys with letters in them, so a comparison that forgets letter case shows up.
const A = 'a1'.repeat(32);
const B = 'b2'.repeat(32);
const C = 'c3'.repeat(32);
const D = 'd4'.repeat(32);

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

  it('adds the account\'s older block list, asked for by its tag so other lists cannot crowd it out', async () => {
    const readComplete = reading([event(30000, [['d', 'block'], ['p', A]], 100)]);
    const blocked = await loadBlockedSenders({ pubkey: ME, relayUrl: RELAY, readComplete });
    expect([...blocked]).toEqual([A]);
    expect(readComplete.mock.calls[0][0]).toEqual(expect.arrayContaining([
      expect.objectContaining({ kinds: [30000], authors: [ME], '#d': ['block'] }),
    ]));
  });

  it('throws when the relay answers the block list read with other lists, since the block list may be missing from that answer', async () => {
    const readComplete = reading([
      event(10000, [['p', A]], 100),
      event(30000, [['d', 'friends'], ['p', B]], 300),
      event(30000, [['d', 'family'], ['p', C]], 200),
    ]);
    await expect(loadBlockedSenders({ pubkey: ME, relayUrl: RELAY, readComplete })).rejects.toThrow('did not filter');
  });

  describe('with a copy of the mute list remembered by this browser', () => {
    it('uses the remembered copy when it is newer, so a block made a moment ago counts before the relay serves it', async () => {
      const blocked = await loadBlockedSenders({
        pubkey: ME,
        relayUrl: RELAY,
        readComplete: reading([event(10000, [['p', A]], 100)]),
        rememberedMuteList: () => ({ createdAt: 200, tags: [['p', A], ['p', B], ['t', 'spam']] }),
      });
      expect([...blocked].sort()).toEqual([A, B]);
    });

    it('uses the remembered copy when the relay serves no mute list at all', async () => {
      const blocked = await loadBlockedSenders({
        pubkey: ME,
        relayUrl: RELAY,
        readComplete: reading([]),
        rememberedMuteList: () => ({ createdAt: 200, tags: [['p', B]] }),
      });
      expect([...blocked]).toEqual([B]);
    });

    it('drops someone unblocked on another device: the relay\'s newer list wins outright over the older remembered one', async () => {
      const blocked = await loadBlockedSenders({
        pubkey: ME,
        relayUrl: RELAY,
        readComplete: reading([event(10000, [['p', A]], 300)]),
        rememberedMuteList: () => ({ createdAt: 200, tags: [['p', A], ['p', B]] }),
      });
      expect([...blocked]).toEqual([A]);
    });

    it('drops someone unblocked here a moment ago, while the relay still serves the older list', async () => {
      const blocked = await loadBlockedSenders({
        pubkey: ME,
        relayUrl: RELAY,
        readComplete: reading([event(10000, [['p', A], ['p', B]], 200)]),
        rememberedMuteList: () => ({ createdAt: 300, tags: [['p', A]] }),
      });
      expect([...blocked]).toEqual([A]);
    });

    it('takes the relay\'s copy when the two carry the same date', async () => {
      const blocked = await loadBlockedSenders({
        pubkey: ME,
        relayUrl: RELAY,
        readComplete: reading([event(10000, [['p', A]], 200)]),
        rememberedMuteList: () => ({ createdAt: 200, tags: [['p', B]] }),
      });
      expect([...blocked]).toEqual([A]);
    });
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
    expect(A.toUpperCase()).not.toBe(A);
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
      rememberedMuteList: () => ({ createdAt: 200, tags: [['p', A]] }),
    })).rejects.toThrow('ended the read');
  });
});
