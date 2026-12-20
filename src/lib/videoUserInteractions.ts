// ABOUTME: Reads what the current viewer did with a video (liked, reposted) from their relays
// ABOUTME: A read fails unless the main relay answered in full, so "not liked" is never a guess

import { queryOptions } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { matchFilter } from 'nostr-tools';

import { readUntilEose, type RelaySource } from '@/lib/cashu/relayRead';
import { videoReference } from '@/lib/buildVideoLikeTags';
import { debugLog } from '@/lib/debug';
import { withRecentLikeAction } from '@/lib/recentLikeActions';
import type { UserInteractions } from '@/types/video';

const READ_TIMEOUT_MS = 5_000;
/** How long the viewer's other relays may hold up an answer the main relay has given. */
const OTHER_RELAYS_GRACE_MS = 1_000;
/** A relay sends only the newest this many per filter, so a full page means there may be more. */
const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const LIKE_CONTENTS = ['+', '❤️', '👍'];

export interface InteractionSource {
  nostr: RelaySource & {
    query(filters: NostrFilter[], options?: { signal?: AbortSignal; relays?: string[] }): Promise<NostrEvent[]>;
  };
  /** The relay whose answer decides whether something is there. */
  mainRelayUrl: string;
  /** Relays that can add what the main one is missing, but are not waited for. */
  otherRelayUrls: string[];
}

export interface InteractionTarget {
  id: string;
  pubkey: string;
  vineId: string | null;
}

export function noInteractions(): UserInteractions {
  return { hasLiked: false, hasReposted: false, likeEventId: null, repostEventId: null };
}

/** Adds every match to `found`, page by page. Rejects when it could not reach the oldest. */
async function readAllPages(
  readPage: (filters: NostrFilter[]) => Promise<NostrEvent[]>,
  filters: NostrFilter[],
  found: Map<string, NostrEvent>,
  signal: AbortSignal,
): Promise<void> {
  const seen = new Set<string>();
  let remaining = filters.map((filter): NostrFilter => ({ ...filter, limit: PAGE_SIZE }));
  for (let page = 0; page < MAX_PAGES; page += 1) {
    signal.throwIfAborted();
    const events = await readPage(remaining);
    const isNew = events.some((event) => !seen.has(event.id));
    for (const event of events) {
      seen.add(event.id);
      found.set(event.id, event);
    }
    remaining = remaining.flatMap((filter) => {
      const times = events.filter((event) => matchFilter(filter, event)).map((event) => event.created_at);
      return times.length < PAGE_SIZE ? [] : [{ ...filter, until: Math.min(...times) }];
    });
    if (remaining.length === 0) return;
    if (!isNew) break;
  }
  throw new Error('Too many events to read them all');
}

async function readOwnEvents(
  { nostr, mainRelayUrl, otherRelayUrls }: InteractionSource,
  filters: NostrFilter[],
  signal: AbortSignal,
): Promise<NostrEvent[]> {
  const found = new Map<string, NostrEvent>();
  const others = new AbortController();
  const othersSignal = AbortSignal.any([signal, others.signal]);
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  // Each on its own, because a page merged from several relays can't show which of them has more.
  const fromOthers = Promise.allSettled(otherRelayUrls.map((url) => readAllPages(
    (page) => nostr.query(page, { relays: [url], signal: othersSignal }), filters, found, othersSignal,
  )));

  try {
    await readAllPages((page) => readUntilEose(nostr, mainRelayUrl, page, signal), filters, found, signal);
    graceTimer = setTimeout(() => others.abort(), OTHER_RELAYS_GRACE_MS);
    await fromOthers;
    return [...found.values()];
  } finally {
    clearTimeout(graceTimer);
    others.abort();
  }
}

/** The viewer's reactions and reposts matching the filters, without the ones they deleted. */
async function readLiveOwnEvents(
  source: InteractionSource,
  userPubkey: string,
  filters: NostrFilter[],
  signal: AbortSignal,
): Promise<NostrEvent[]> {
  const events = await readOwnEvents(source, filters, signal);
  if (events.length === 0) return [];

  const deletions = await readOwnEvents(source, [{
    kinds: [5],
    authors: [userPubkey],
    '#e': events.map((event) => event.id),
  }], signal);
  const deletedIds = new Set(
    deletions.flatMap((deletion) => deletion.tags.filter(([name]) => name === 'e').map(([, id]) => id)),
  );
  return events.filter((event) => !deletedIds.has(event.id));
}

function referenceOf({ id, pubkey, vineId }: InteractionTarget): string {
  return videoReference({ videoId: id, videoPubkey: pubkey, vineId });
}

/** What the viewer did with each video. Rejects when that could not be established. */
export async function readVideoInteractions(
  source: InteractionSource,
  userPubkey: string,
  videos: InteractionTarget[],
  signal: AbortSignal,
): Promise<Map<string, UserInteractions>> {
  const addressable = videos.filter((video) => video.vineId);
  const filters: NostrFilter[] = [
    { kinds: [7], authors: [userPubkey], '#e': videos.map((video) => video.id) },
  ];
  if (addressable.length > 0) {
    filters.push({ kinds: [16, 7], authors: [userPubkey], '#a': [...new Set(addressable.map(referenceOf))] });
  }
  const events = await readLiveOwnEvents(source, userPubkey, filters, signal);

  return new Map(videos.map((video) => {
    const reference = referenceOf(video);
    const found = noInteractions();
    for (const event of events) {
      const isAboutVideo = event.tags.some(([name, value]) =>
        (name === 'e' && value === video.id) || (name === 'a' && value === reference));
      if (!isAboutVideo) continue;
      if (event.kind === 7 && LIKE_CONTENTS.includes(event.content)) {
        found.hasLiked = true;
        found.likeEventId = event.id;
      } else if (event.kind === 16) {
        found.hasReposted = true;
        found.repostEventId = event.id;
      }
    }
    return [video.id, withRecentLikeAction(userPubkey, reference, found)];
  }));
}

export function videoUserInteractionsKey(videoId: string, userPubkey: string | undefined) {
  return ['video-user-interactions', videoId, userPubkey] as const;
}

/** What the viewer did with one video. Rejects when that could not be established within five seconds. */
export async function readOneVideoInteractions(
  source: InteractionSource,
  video: InteractionTarget,
  userPubkey: string,
  signal?: AbortSignal,
): Promise<UserInteractions> {
  const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
  const interactions = await readVideoInteractions(
    source, userPubkey, [video], signal ? AbortSignal.any([signal, timeout]) : timeout,
  );
  return interactions.get(video.id) ?? noInteractions();
}

/** One video's interactions, shared by the cards that show them and the like button that updates them. */
export function videoUserInteractionsQuery(
  source: InteractionSource,
  video: InteractionTarget,
  userPubkey: string | undefined,
) {
  return queryOptions({
    queryKey: videoUserInteractionsKey(video.id, userPubkey),
    queryFn: async (context): Promise<UserInteractions> => {
      if (!userPubkey) return noInteractions();
      try {
        return await readOneVideoInteractions(source, video, userPubkey, context.signal);
      } catch (error) {
        debugLog('[videoUserInteractions] Could not read interactions:', error);
        throw error;
      }
    },
    staleTime: 30_000,
    gcTime: 300_000,
  });
}
