// ABOUTME: Reads what the current viewer did with a video (liked, reposted) from their relays
// ABOUTME: A read fails unless the main relay answered in full, so "not liked" is never a guess

import { queryOptions } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

import { readUntilEose, type RelaySource } from '@/lib/cashu/relayRead';
import { debugLog } from '@/lib/debug';
import { withRecentLikeAction } from '@/lib/recentLikeActions';
import { SHORT_VIDEO_KIND, type UserInteractions } from '@/types/video';

const READ_TIMEOUT_MS = 5_000;
/** How long the viewer's other relays may hold up an answer the main relay has given. */
const OTHER_RELAYS_GRACE_MS = 1_000;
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

async function readOwnEvents(
  { nostr, mainRelayUrl, otherRelayUrls }: InteractionSource,
  filters: NostrFilter[],
  signal: AbortSignal,
): Promise<NostrEvent[]> {
  const others = new AbortController();
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const fromOthers = otherRelayUrls.length === 0
    ? Promise.resolve([])
    : nostr.query(filters, {
      relays: otherRelayUrls,
      signal: AbortSignal.any([signal, others.signal]),
    }).catch((): NostrEvent[] => []);

  try {
    const fromMain = await readUntilEose(nostr, mainRelayUrl, filters, signal);
    graceTimer = setTimeout(() => others.abort(), OTHER_RELAYS_GRACE_MS);
    const events = [...fromMain, ...await fromOthers];
    return [...new Map(events.map((event) => [event.id, event])).values()];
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
    limit: Math.max(20, events.length),
  }], signal);
  const deletedIds = new Set(
    deletions.flatMap((deletion) => deletion.tags.filter(([name]) => name === 'e').map(([, id]) => id)),
  );
  return events.filter((event) => !deletedIds.has(event.id));
}

function videoCoordinate(video: InteractionTarget): string {
  return `${SHORT_VIDEO_KIND}:${video.pubkey}:${video.vineId}`;
}

function findTargetId(event: NostrEvent, idsByReference: ReadonlyMap<string, string>): string | undefined {
  for (const [name, value] of event.tags) {
    const id = name === 'e' || name === 'a' ? idsByReference.get(value) : undefined;
    if (id) return id;
  }
  return undefined;
}

/** What the viewer did with each video. Rejects when that could not be established. */
export async function readVideoInteractions(
  source: InteractionSource,
  userPubkey: string,
  videos: InteractionTarget[],
  signal: AbortSignal,
): Promise<Map<string, UserInteractions>> {
  const addressable = videos.filter((video) => video.vineId);
  const limit = Math.max(10, videos.length * 2);
  const filters: NostrFilter[] = [
    { kinds: [7], authors: [userPubkey], '#e': videos.map((video) => video.id), limit },
  ];
  if (addressable.length > 0) {
    filters.push({ kinds: [16, 7], authors: [userPubkey], '#a': addressable.map(videoCoordinate), limit });
  }
  const events = await readLiveOwnEvents(source, userPubkey, filters, signal);

  const idsByReference = new Map<string, string>([
    ...addressable.map((video): [string, string] => [videoCoordinate(video), video.id]),
    ...videos.map((video): [string, string] => [video.id, video.id]),
  ]);
  const interactions = new Map(videos.map((video) => [video.id, noInteractions()]));
  for (const event of events) {
    const current = interactions.get(findTargetId(event, idsByReference) ?? '');
    if (!current) continue;
    if (event.kind === 7 && LIKE_CONTENTS.includes(event.content)) {
      current.hasLiked = true;
      current.likeEventId = event.id;
    } else if (event.kind === 16) {
      current.hasReposted = true;
      current.repostEventId = event.id;
    }
  }
  for (const [videoId, found] of interactions) {
    interactions.set(videoId, withRecentLikeAction(userPubkey, videoId, found));
  }
  return interactions;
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
