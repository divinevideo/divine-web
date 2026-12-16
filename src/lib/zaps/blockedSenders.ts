// ABOUTME: The accounts the signed-in person has blocked, for deciding whose nutzaps are not collected unasked
// ABOUTME: Throws when the relay could not be read in full: a list that failed to load is not an empty list

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

import { LEGACY_BLOCK_LIST_KIND, parseOwnLegacyBlockedPubkeys } from '@/lib/blocklistFilter';
import { getRememberedOwnMuteList, getWebMutedPubkeys } from '@/lib/moderationProvenance';

const MUTE_LIST_KIND = 10000;
const TIMEOUT_MS = 8000;

export interface BlockedSendersDeps {
  pubkey: string;
  /** Stored events from one relay; must throw unless that relay answered in full. */
  readComplete: (filters: NostrFilter[], relayUrl: string, signal: AbortSignal) => Promise<NostrEvent[]>;
  relayUrl: string;
  /** What this browser remembers of the account's own lists. Left out in tests that have no storage. */
  local?: {
    rememberedMuteList: () => { tags: string[][] } | null;
    webMuted: () => Iterable<string>;
  };
}

const pTags = (tags: string[][]): string[] => tags.filter((tag) => tag[0] === 'p' && !!tag[1]).map((tag) => tag[1]);

/**
 * Every account the person has blocked, as far as this client can tell.
 *
 * On web a block is stored as an entry in the account's mute list (kind
 * 10000), and older accounts also have a kind 30000 `d=block` list. Both are
 * read from the account's relay with a read that must complete, and joined
 * with what this browser remembers of its own lists, so a block made a moment
 * ago counts before the relay serves it. Only people this account blocked are
 * included: someone who blocked this account is not.
 *
 * Entries encrypted in a list's content are not read. This client does not
 * write them.
 */
export async function loadBlockedSenders(deps: BlockedSendersDeps): Promise<ReadonlySet<string>> {
  const events = (await deps.readComplete(
    [
      { kinds: [MUTE_LIST_KIND], authors: [deps.pubkey], limit: 2 },
      // Filtered by `d` here, since not every relay filters on it.
      { kinds: [LEGACY_BLOCK_LIST_KIND], authors: [deps.pubkey], limit: 200 },
    ],
    deps.relayUrl,
    AbortSignal.timeout(TIMEOUT_MS),
  )).filter((event) => event.pubkey === deps.pubkey);

  const newestMuteList = events
    .filter((event) => event.kind === MUTE_LIST_KIND)
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];

  const blocked = new Set<string>([
    ...pTags(newestMuteList?.tags ?? []),
    ...parseOwnLegacyBlockedPubkeys(events, deps.pubkey),
    ...pTags(deps.local?.rememberedMuteList()?.tags ?? []),
    ...(deps.local?.webMuted() ?? []),
  ].map((pubkey) => pubkey.toLowerCase()));
  blocked.delete(deps.pubkey.toLowerCase());
  return blocked;
}

/** What this browser's storage remembers of the account's own lists. */
export function localBlockLists(pubkey: string): NonNullable<BlockedSendersDeps['local']> {
  return {
    rememberedMuteList: () => getRememberedOwnMuteList(pubkey),
    webMuted: () => getWebMutedPubkeys(pubkey),
  };
}
