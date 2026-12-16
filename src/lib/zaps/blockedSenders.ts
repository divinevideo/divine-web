// ABOUTME: The accounts the signed-in person has blocked, for deciding whose nutzaps are not collected unasked
// ABOUTME: Throws when the relay could not be read in full: a list that failed to load is not an empty list

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

import { LEGACY_BLOCK_LIST_D_TAG, LEGACY_BLOCK_LIST_KIND, parseOwnLegacyBlockedPubkeys } from '@/lib/blocklistFilter';
import { getRememberedOwnMuteList } from '@/lib/moderationProvenance';

const MUTE_LIST_KIND = 10000;
const TIMEOUT_MS = 8000;

export interface BlockedSendersDeps {
  pubkey: string;
  /** Stored events from one relay; must throw unless that relay answered in full. */
  readComplete: (filters: NostrFilter[], relayUrl: string, signal: AbortSignal) => Promise<NostrEvent[]>;
  relayUrl: string;
  /**
   * The copy of the account's own mute list this browser last saw or wrote,
   * with its date. Left out in tests that have no storage.
   */
  rememberedMuteList?: () => { createdAt: number; tags: string[][] } | null;
}

const pTags = (tags: string[][]): string[] => tags.filter((tag) => tag[0] === 'p' && !!tag[1]).map((tag) => tag[1]);

/**
 * Every account the person has blocked, as far as this client can tell.
 *
 * On web a block is stored as an entry in the account's mute list (kind
 * 10000), and older accounts also have a kind 30000 `d=block` list. Both are
 * read from the account's relay with a read that must complete. Only people
 * this account blocked are included: someone who blocked this account is not.
 *
 * The mute list used is the newest of two copies: the one the relay serves
 * and the one this browser remembers. Whichever is newer wins outright, so a
 * block made a moment ago counts before the relay serves it, and an unblock
 * made here or on another device is not undone by an older copy. The two are
 * never joined.
 *
 * Entries encrypted in a list's content are not read. This client does not
 * write them.
 */
export async function loadBlockedSenders(deps: BlockedSendersDeps): Promise<ReadonlySet<string>> {
  const events = (await deps.readComplete(
    [
      { kinds: [MUTE_LIST_KIND], authors: [deps.pubkey], limit: 2 },
      // Asked for by its `d` tag, so that other lists of this kind cannot crowd it out of the answer.
      { kinds: [LEGACY_BLOCK_LIST_KIND], authors: [deps.pubkey], '#d': [LEGACY_BLOCK_LIST_D_TAG], limit: 2 },
    ],
    deps.relayUrl,
    AbortSignal.timeout(TIMEOUT_MS),
  )).filter((event) => event.pubkey === deps.pubkey);

  // A relay that does not filter on `d` answers with whatever lists of this kind
  // it has, up to the limit, and the block list may not be among them. That
  // answer cannot be told from "no block list", so it is not taken as one.
  const lists = events.filter((event) => event.kind === LEGACY_BLOCK_LIST_KIND);
  if (lists.some((event) => event.tags.find((tag) => tag[0] === 'd')?.[1] !== LEGACY_BLOCK_LIST_D_TAG)) {
    throw new Error('The relay did not filter the block list read, so the block list may be missing from its answer');
  }

  const served = events
    .filter((event) => event.kind === MUTE_LIST_KIND)
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
  const remembered = deps.rememberedMuteList?.() ?? null;
  const muteListTags = remembered && (!served || remembered.createdAt > served.created_at)
    ? remembered.tags
    : served?.tags ?? [];

  const blocked = new Set<string>([
    ...pTags(muteListTags),
    ...parseOwnLegacyBlockedPubkeys(events, deps.pubkey),
  ].map((pubkey) => pubkey.toLowerCase()));
  blocked.delete(deps.pubkey.toLowerCase());
  return blocked;
}

/** The copy of the account's own mute list that this browser's storage remembers. */
export function rememberedMuteListOf(pubkey: string): NonNullable<BlockedSendersDeps['rememberedMuteList']> {
  return () => getRememberedOwnMuteList(pubkey);
}
