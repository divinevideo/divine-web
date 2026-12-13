// ABOUTME: A relay read that only succeeds when the relay itself says it has sent everything
// ABOUTME: Wallet creation depends on telling "no wallet" apart from "could not find out"

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

type RelayMessage = ['EVENT', string, NostrEvent] | ['EOSE', string] | ['CLOSED', string, string?];

export interface RelaySource {
  relay(url: string): {
    req(filters: NostrFilter[], options?: { signal?: AbortSignal }): AsyncIterable<RelayMessage>;
  };
}

/**
 * Read stored events from one relay, resolving only after its EOSE.
 *
 * The pooled `query` returns whatever it has when a relay closes the
 * subscription, errors, or the deadline passes, so an empty result there can
 * mean "none" or "failed". Here a closed subscription, a dropped stream and an
 * aborted signal all throw.
 */
export async function readUntilEose(
  source: RelaySource,
  relayUrl: string,
  filters: NostrFilter[],
  signal: AbortSignal,
): Promise<NostrEvent[]> {
  const events = new Map<string, NostrEvent>();
  let complete = false;

  for await (const message of source.relay(relayUrl).req(filters, { signal })) {
    if (message[0] === 'EVENT') {
      events.set(message[2].id, message[2]);
    } else if (message[0] === 'EOSE') {
      complete = true;
      break;
    } else if (message[0] === 'CLOSED') {
      break;
    }
  }

  signal.throwIfAborted();
  if (!complete) {
    throw new Error('Relay ended the read before sending all stored events');
  }
  return [...events.values()];
}
