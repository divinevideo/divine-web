import { nip19 } from 'nostr-tools';
import { admitRemoteSuppliedRelays, REMOTE_RELAY_HINT_CAP } from '@/lib/relayUrlPolicy';
import type { NostrEvent } from '@nostrify/nostrify';
import { VIDEO_KINDS } from '@/types/video';
import { isReservedListDTag, PEOPLE_LIST_KIND } from '@/lib/parsePeopleListFromEvent';
import { buildProfileLinkPath } from '@/lib/profileLinks';

const LIST_EVENT_KINDS = new Set([
  3,
  10000,
  10001,
  10002,
  10003,
  30000,
  30001,
  30003,
  30004,
  30005,
]);

const NOTE_EVENT_KINDS = new Set([1, 1111]);

export const VIDEO_LIST_EVENT_KIND = 30005;

export function buildVideoPath(identifier: string): string {
  return `/video/${encodeURIComponent(identifier)}`;
}

/**
 * Path for a video named by its author and `d` tag, as an `naddr1` or a
 * `kind:pubkey:d` coordinate names it. Divine's `d` tag is the sha256 of the
 * uploaded file, so it is not unique across accounts; the route keeps the
 * author, and the video page resolves only that author's video
 * (see `parseVideoRouteId`). The mobile app accepts the same route id.
 */
export function buildAddressableVideoPath(kind: number, pubkey: string, identifier: string): string {
  return `/video/${kind}:${pubkey.toLowerCase()}:${encodeURIComponent(identifier)}`;
}

export function buildProfilePath(identifier: string): string {
  return buildProfileLinkPath({
    pubkey: identifier,
    fallbackRoute: 'profile',
  });
}

export function buildListPath(pubkey: string, listId: string): string {
  return `/list/${pubkey}/${encodeURIComponent(listId)}`;
}

export function buildPeopleListPath(pubkey: string, listId: string): string {
  return `/people-lists/${pubkey}/${encodeURIComponent(listId)}`;
}

export function buildEventPath(eventId: string): string {
  return `/event/${encodeURIComponent(eventId)}`;
}

export function buildAddressableEventPath(kind: number, pubkey: string, identifier: string): string {
  return `/event/a/${kind}/${pubkey}/${encodeURIComponent(identifier)}`;
}

export function isListEventKind(kind: number): boolean {
  return LIST_EVENT_KINDS.has(kind);
}

export function isNoteEventKind(kind: number): boolean {
  return NOTE_EVENT_KINDS.has(kind);
}

export function getEventDTag(event: Pick<NostrEvent, 'tags'>): string | null {
  return event.tags.find(tag => tag[0] === 'd')?.[1] || null;
}

export function buildAddressableRoute(kind: number, pubkey: string, identifier: string): string {
  if (VIDEO_KINDS.includes(kind as typeof VIDEO_KINDS[number])) {
    return buildAddressableVideoPath(kind, pubkey, identifier);
  }

  if (kind === VIDEO_LIST_EVENT_KIND) {
    return buildListPath(pubkey, identifier);
  }

  if (kind === PEOPLE_LIST_KIND && !isReservedListDTag(identifier)) {
    return buildPeopleListPath(pubkey, identifier);
  }

  return buildAddressableEventPath(kind, pubkey, identifier);
}

export function buildExactVideoPath(id: string, relayHints: string[] = []): string {
  // Each NIP-19 relay hint has a one-byte length field.
  const relays = admitRemoteSuppliedRelays(relayHints, { cap: REMOTE_RELAY_HINT_CAP });
  if (relays.some(url => new TextEncoder().encode(url).length > 255)) {
    const params = new URLSearchParams();
    for (const relay of relays) params.append('relays', relay);
    return `${buildVideoPath(nip19.noteEncode(id))}?${params}`;
  }
  return buildVideoPath(relays.length
    ? nip19.neventEncode({ id, relays })
    : nip19.noteEncode(id));
}

export function buildResolvedEventRoute(event: Pick<NostrEvent, 'id' | 'kind' | 'pubkey' | 'tags'>, options?: { exactVideo?: boolean; relayHints?: string[] }): string {
  if (VIDEO_KINDS.includes(event.kind as typeof VIDEO_KINDS[number])) {
    if (!options?.exactVideo) return buildVideoPath(event.id);
    return buildExactVideoPath(event.id, options.relayHints);
  }

  const dTag = getEventDTag(event);
  if (dTag && event.kind === VIDEO_LIST_EVENT_KIND) {
    return buildListPath(event.pubkey, dTag);
  }

  if (dTag && event.kind === PEOPLE_LIST_KIND && !isReservedListDTag(dTag)) {
    return buildPeopleListPath(event.pubkey, dTag);
  }

  return buildEventPath(event.id);
}
