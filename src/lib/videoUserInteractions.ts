// ABOUTME: Reads what the current viewer did with a video (liked, reposted) from their relays
// ABOUTME: A read fails unless the main relay answered in full, so "not liked" is never a guess

import { queryOptions, type QueryClient } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { matchFilter } from 'nostr-tools';

import { readUntilEose, type RelaySource } from '@/lib/cashu/relayRead';
import { videoReference } from '@/lib/buildVideoLikeTags';
import { debugLog } from '@/lib/debug';
import { getRecentLikeAction } from '@/lib/recentLikeActions';
import { SHORT_VIDEO_KIND, type UserInteractions } from '@/types/video';

const READ_TIMEOUT_MS = 5_000;
/** How long the viewer's other relays may hold up an answer the main relay has given. */
const OTHER_RELAYS_GRACE_MS = 1_000;
/** A relay sends only the newest this many per filter, so a full page means there may be more. */
const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const LIKE_CONTENTS = ['', '+', '❤️', '👍'];

export interface InteractionSource {
  nostr: RelaySource & {
    query(filters: NostrFilter[], options?: { signal?: AbortSignal; relays?: string[] }): Promise<NostrEvent[]>;
  };
  /** The relay whose answer decides whether something is there. */
  mainRelayUrl: string | null;
  /** Relays that can add what the main one is missing, but are not waited for. */
  otherRelayUrls: string[];
  /** More relays that likes are sent to. Asked only before a like goes out, not told what a feed shows. */
  builtInRelayUrls: string[];
}

/** Where to read. With a null `main`, nothing decides and every relay only adds what it has. */
interface ReadRelays {
  main: string | null;
  others: string[];
}

export interface InteractionTarget {
  id: string;
  pubkey: string;
  vineId: string | null;
}

export function noInteractions(): UserInteractions {
  return { hasLiked: false, hasReposted: false, likeEventId: null, repostEventId: null };
}

type ReadPage = (filters: NostrFilter[]) => Promise<NostrEvent[]>;

/** Reads one filter page by page. Rejects when it could not reach the oldest match. */
async function readToOldest(filter: NostrFilter, readPage: ReadPage): Promise<void> {
  const seen = new Set<string>();
  let until = filter.until;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const events = await readPage([until === undefined ? filter : { ...filter, until }]);
    if (events.length < PAGE_SIZE) return;
    if (events.every((event) => seen.has(event.id))) break;
    events.forEach((event) => seen.add(event.id));
    until = Math.min(...events.map((event) => event.created_at));
  }
  throw new Error('Too many events to read them all');
}

/** Adds every match on one relay to `found`. */
async function readAll(
  readPage: ReadPage,
  filters: NostrFilter[],
  found: Map<string, NostrEvent>,
  signal: AbortSignal,
): Promise<void> {
  const readInto: ReadPage = async (page) => {
    signal.throwIfAborted();
    const events = await readPage(page);
    events.forEach((event) => found.set(event.id, event));
    return events;
  };

  const limited = filters.map((filter): NostrFilter => ({ ...filter, limit: PAGE_SIZE }));
  const events = await readInto(limited);
  // One request is nearly always enough. Where it isn't, each filter is read on its own: in a
  // shared answer, matches of one filter hide how far the relay got with another.
  for (const filter of limited) {
    const isFull = events.filter((event) => matchFilter(filter, event)).length >= PAGE_SIZE;
    if (isFull) await readToOldest(filter, readInto);
  }
}

async function readOwnEvents(
  nostr: InteractionSource['nostr'],
  relays: ReadRelays,
  filters: NostrFilter[],
  signal: AbortSignal,
): Promise<NostrEvent[]> {
  const { main } = relays;
  const found = new Map<string, NostrEvent>();
  const others = new AbortController();
  const othersSignal = AbortSignal.any([signal, others.signal]);
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  // Each on its own, because a page merged from several relays can't show which of them has more.
  const fromOthers = Promise.allSettled(relays.others.map((url) => readAll(
    (page) => nostr.query(page, { relays: [url], signal: othersSignal }), filters, found, othersSignal,
  )));

  try {
    if (main) {
      await readAll((page) => readUntilEose(nostr, main, page, signal), filters, found, signal);
    }
    graceTimer = setTimeout(() => others.abort(), OTHER_RELAYS_GRACE_MS);
    await fromOthers;
    signal.throwIfAborted();
    return [...found.values()];
  } finally {
    clearTimeout(graceTimer);
    others.abort();
  }
}

/** The events the viewer has not deleted, as far as these relays know. */
async function withoutDeleted<T extends Pick<NostrEvent, 'id'>>(
  nostr: InteractionSource['nostr'],
  relays: ReadRelays,
  userPubkey: string,
  events: T[],
  signal: AbortSignal,
): Promise<T[]> {
  if (events.length === 0) return [];

  const deletions = await readOwnEvents(nostr, relays, [{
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

/** The viewer's reactions to and reposts of these videos. */
function interactionFilters(userPubkey: string, videos: InteractionTarget[]): NostrFilter[] {
  const filters: NostrFilter[] = [
    { kinds: [7], authors: [userPubkey], '#e': videos.map((video) => video.id) },
  ];
  const coordinates = videos.filter((video) => video.vineId).map(referenceOf);
  if (coordinates.length > 0) {
    filters.push({ kinds: [16, 7], authors: [userPubkey], '#a': [...new Set(coordinates)] });
  }
  return filters;
}

function isAbout(event: NostrEvent, video: InteractionTarget): boolean {
  const reference = referenceOf(video);
  if (event.kind === 7) {
    const targetKind = event.tags.filter(([name]) => name === 'k').pop()?.[1];
    if (targetKind && targetKind !== String(SHORT_VIDEO_KIND)) return false;

    const ids = event.tags.filter(([name]) => name === 'e');
    if (ids.at(-1)?.[1] === video.id) return true;
    // A threaded reaction can carry its ancestors' coordinates. Only use the
    // coordinate across edits when there's no competing event reference.
    if (!video.vineId || ids.length > 1) return false;
    return event.tags.filter(([name]) => name === 'a').pop()?.[1] === reference;
  }
  return event.tags.some(([name, value]) =>
    (name === 'e' && value === video.id) || (name === 'a' && value === reference));
}

function isLike(event: NostrEvent): boolean {
  return event.kind === 7 && LIKE_CONTENTS.includes(event.content);
}

/** What the events say about one video, corrected by what the viewer just did in this tab. */
function interactionsFrom(events: NostrEvent[], video: InteractionTarget, userPubkey: string): UserInteractions {
  const recent = getRecentLikeAction(userPubkey, referenceOf(video));
  const action = recent?.pendingOn && recent.pendingOn !== video.id ? undefined : recent;
  const found = noInteractions();
  for (const event of events) {
    if (!isAbout(event, video) || action?.removedLikeIds?.includes(event.id)) continue;
    if (isLike(event)) {
      found.hasLiked = true;
      found.likeEventId = event.id;
    } else if (event.kind === 16) {
      found.hasReposted = true;
      found.repostEventId = event.id;
    }
  }
  return action?.hasLiked
    ? { ...found, hasLiked: true, likeEventId: action.likeEventId ?? found.likeEventId }
    : found;
}

/** What the viewer did with each video. Rejects when that could not be established. */
export async function readVideoInteractions(
  { nostr, mainRelayUrl, otherRelayUrls }: InteractionSource,
  userPubkey: string,
  videos: InteractionTarget[],
  signal: AbortSignal,
): Promise<Map<string, UserInteractions>> {
  if (!mainRelayUrl) throw new Error('No enabled relay for video interactions');
  const relays = { main: mainRelayUrl, others: otherRelayUrls };
  const events = await withoutDeleted(
    nostr, relays, userPubkey, await readOwnEvents(nostr, relays, interactionFilters(userPubkey, videos), signal), signal,
  );
  return new Map(videos.map((video) => [video.id, interactionsFrom(events, video, userPubkey)]));
}

export async function findLikeBeforePublish(
  { nostr, mainRelayUrl, otherRelayUrls, builtInRelayUrls }: InteractionSource,
  video: InteractionTarget,
  userPubkey: string,
  checkedConfiguredRelays: boolean,
  client: QueryClient,
): Promise<string | null> {
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  const everywhere = { main: mainRelayUrl, others: [...otherRelayUrls, ...builtInRelayUrls] };
  const remaining = checkedConfiguredRelays ? { main: null, others: builtInRelayUrls } : everywhere;
  const events = remaining.main || remaining.others.length
    ? await readOwnEvents(nostr, remaining, interactionFilters(userPubkey, [video]), signal)
    : [];

  const checked = new Set<string>();
  const collectUnchecked = (initialIds: Iterable<string> = []) => {
    const removedLikeIds = new Set(getRecentLikeAction(userPubkey, referenceOf(video))?.removedLikeIds ?? []);
    const next = new Set<string>();
    const add = (id: string | null | undefined) => {
      if (id && !checked.has(id) && !removedLikeIds.has(id)) next.add(id);
    };
    for (const id of initialIds) add(id);
    const ownCached = client.getQueryData<UserInteractions>(videoUserInteractionsKey(video.id, userPubkey));
    if (ownCached?.hasLiked) add(ownCached.likeEventId);
    for (const id of likesOnOtherVersions(client, userPubkey, video)) add(id);
    return Array.from(next, id => ({ id }));
  };

  let candidates = collectUnchecked(
    events.filter(event => isLike(event) && isAbout(event, video)).map(event => event.id),
  );
  // Recheck cached IDs after each deletion lookup in case a background refresh
  // cached a live like while `withoutDeleted` was in flight.
  while (candidates.length > 0) {
    for (const { id } of candidates) checked.add(id);
    // The main relay may have a deletion even when only an older record knows the ID.
    const live = await withoutDeleted(nostr, everywhere, userPubkey, candidates, signal);
    if (live[0]?.id) return live[0].id;
    candidates = collectUnchecked();
  }
  return null;
}

/**
 * Combines what a read found with a record that changed while it was reading. A
 * like in either one is there: reads already leave out likes taken back in this
 * tab, so a "not liked" beside it is only older. Reposts have no such memory, so
 * there the record wins.
 */
export function mergeWithNewerRecord(
  found: UserInteractions,
  record: Partial<UserInteractions> | undefined,
): UserInteractions {
  const liked = [found, record].find((interactions) => interactions?.hasLiked);
  const likeEventId = (found.hasLiked ? found.likeEventId : null)
    ?? (record?.hasLiked ? record.likeEventId : null)
    ?? null;
  return { ...found, ...record, hasLiked: !!liked, likeEventId };
}

export function videoUserInteractionsKey(videoId: string, userPubkey: string | undefined) {
  return ['video-user-interactions', videoId, userPubkey] as const;
}

// ID-only reactions cannot be found by querying the coordinate after an edit.
// Tie each coordinate to the query itself so the association lives exactly
// as long as the original record, including while an observer keeps it alive.
const likedVersions = new WeakMap<object, string>();

export function rememberLikedVersion(
  client: QueryClient, userPubkey: string, video: InteractionTarget, found: UserInteractions,
): void {
  if (!video.vineId || !found.hasLiked || !found.likeEventId) return;
  const query = client.getQueryCache().find({ queryKey: videoUserInteractionsKey(video.id, userPubkey) });
  if (query) likedVersions.set(query, referenceOf(video));
}

function* likesOnOtherVersions(client: QueryClient, userPubkey: string, video: InteractionTarget) {
  if (!video.vineId) return;
  const reference = referenceOf(video);
  const queries = client.getQueryCache().findAll({ queryKey: ['video-user-interactions'] });
  for (const query of queries) {
    const [, id, viewer] = query.queryKey;
    if (viewer !== userPubkey || id === video.id || likedVersions.get(query) !== reference) continue;
    const other = query.state.data as UserInteractions | undefined;
    if (other?.hasLiked && other.likeEventId) yield other.likeEventId;
  }
}

/**
 * Writes the like in a video's record. That says nothing about the repost, so a
 * record that was due for another read still is.
 */
export function writeLike(
  queryClient: QueryClient,
  videoId: string,
  userPubkey: string,
  interactions: UserInteractions,
): void {
  const queryKey = videoUserInteractionsKey(videoId, userPubkey);
  const record = queryClient.getQueryState<UserInteractions>(queryKey);
  const { hasLiked, likeEventId } = interactions;
  queryClient.setQueryData<UserInteractions>(
    queryKey,
    { ...interactions, ...record?.data, hasLiked, likeEventId },
    { updatedAt: record?.isInvalidated ? 0 : record?.data && record.dataUpdatedAt },
  );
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
      const before = context.client.getQueryData<UserInteractions>(context.queryKey);
      try {
        const found = await readOneVideoInteractions(source, video, userPubkey, context.signal);
        const record = context.client.getQueryData<UserInteractions>(context.queryKey);
        rememberLikedVersion(context.client, userPubkey, video, found);
        if (!record || record === before) return found;
        // A tap on the heart or a page-wide read changes the record but not its repost.
        const { hasReposted, repostEventId } = before ?? noInteractions();
        const isRepostNewer = record.hasReposted !== hasReposted || record.repostEventId !== repostEventId;
        const merged = mergeWithNewerRecord(found, record);
        return isRepostNewer ? merged : { ...found, hasLiked: merged.hasLiked, likeEventId: merged.likeEventId };
      } catch (error) {
        debugLog('[videoUserInteractions] Could not read interactions:', error);
        throw error;
      }
    },
    staleTime: 30_000,
    gcTime: 300_000,
  });
}
