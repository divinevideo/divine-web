import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';

import { readUntilEose, type RelaySource } from './relayRead';

const RELAY = 'wss://relay.divine.video';
const FILTERS = [{ kinds: [17375], authors: ['aa'.repeat(32)] }];
const event = (id: string) => ({ id, kind: 17375, pubkey: 'aa'.repeat(32), content: '', tags: [], created_at: 1, sig: '' }) as NostrEvent;

type Message = Parameters<typeof respond>[0][number];

function respond(messages: Array<['EVENT', string, NostrEvent] | ['EOSE', string] | ['CLOSED', string, string]>, hang = false): RelaySource {
  return {
    relay: () => ({
      async *req(_filters, options) {
        for (const message of messages) yield message;
        if (hang) {
          await new Promise((_, reject) => {
            options?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          });
        }
      },
    }),
  };
}

const signal = () => AbortSignal.timeout(1000);

describe('readUntilEose', () => {
  it('returns the stored events once the relay says it has sent them all', async () => {
    const messages: Message[] = [['EVENT', 's', event('a')], ['EVENT', 's', event('b')], ['EVENT', 's', event('a')], ['EOSE', 's']];
    expect((await readUntilEose(respond(messages), RELAY, FILTERS, signal())).map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('returns an empty list only when the relay positively reports none', async () => {
    expect(await readUntilEose(respond([['EOSE', 's']]), RELAY, FILTERS, signal())).toEqual([]);
  });

  it('throws when the relay closes the subscription instead of answering', async () => {
    await expect(readUntilEose(respond([['CLOSED', 's', 'rate-limited: slow down']]), RELAY, FILTERS, signal()))
      .rejects.toThrow('before sending all stored events');
  });

  it('throws when the stream ends without an answer, even after some events', async () => {
    await expect(readUntilEose(respond([['EVENT', 's', event('a')]]), RELAY, FILTERS, signal()))
      .rejects.toThrow('before sending all stored events');
  });

  it('throws when the relay never answers before the deadline', async () => {
    await expect(readUntilEose(respond([], true), RELAY, FILTERS, AbortSignal.timeout(20))).rejects.toThrow();
  });
});
