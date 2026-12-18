// ABOUTME: Pure helpers for reading and updating kind 30000 d=notify series subscriptions safely

import type { NostrEvent } from '@nostrify/nostrify';
import { compareNostrEventsByNewest } from '@/lib/nostrEvents';
import { parseSeriesCoordinate } from '@/lib/series';

export const NOTIFY_LIST_KIND = 30000;
export const NOTIFY_LIST_DTAG = 'notify';

export function selectLatestNotifyEvent(
  events: readonly NostrEvent[],
  ownerPubkey: string,
): NostrEvent | null {
  const owner = ownerPubkey.toLowerCase();
  const candidates = events.filter((event) => (
    event.kind === NOTIFY_LIST_KIND
    && event.pubkey.toLowerCase() === owner
    && event.tags.some((tag) => tag[0] === 'd' && tag[1] === NOTIFY_LIST_DTAG)
  ));
  if (candidates.length === 0) return null;
  return [...candidates].sort(compareNostrEventsByNewest)[0] ?? null;
}

export function parseNotifyListSeries(event: NostrEvent | null): Set<string> {
  const subscribed = new Set<string>();
  if (!event) return subscribed;

  for (const tag of event.tags) {
    if (tag[0] !== 'a') continue;
    const parsed = parseSeriesCoordinate(tag[1]);
    if (parsed) {
      subscribed.add(parsed.coordinate);
    }
  }

  return subscribed;
}

function normalizeNotifySeriesCoordinate(coordinate: string | undefined): string | null {
  if (!coordinate) return null;
  const firstColon = coordinate.indexOf(':');
  if (firstColon <= 0) return null;
  const secondColon = coordinate.indexOf(':', firstColon + 1);
  if (secondColon <= firstColon + 1) return null;
  const kind = coordinate.slice(0, firstColon);
  const pubkey = coordinate.slice(firstColon + 1, secondColon).toLowerCase();
  const dTag = coordinate.slice(secondColon + 1);
  return parseSeriesCoordinate(`${kind}:${pubkey}:${dTag}`)?.coordinate ?? null;
}

/**
 * Build replacement tags for kind 30000 d=notify, preserving all existing `p`,
 * other `a`, and unknown tags while adding or removing [seriesCoordinate].
 */
export function buildNotifyListTags(
  existingEvent: NostrEvent | null,
  seriesCoordinate: string,
  subscribe: boolean,
): string[][] {
  const target = normalizeNotifySeriesCoordinate(seriesCoordinate) ?? seriesCoordinate;
  const tags: string[][] = [['d', NOTIFY_LIST_DTAG]];
  if (!existingEvent) {
    tags.push(['title', 'Notify']);
  }
  let alreadyPresent = false;

  for (const tag of existingEvent?.tags ?? []) {
    if (!tag[0] || tag[0] === 'd') continue;
    const tagSeriesCoord = tag[0] === 'a' ? normalizeNotifySeriesCoordinate(tag[1]) : null;
    if (tagSeriesCoord === target) {
      if (subscribe && !alreadyPresent) {
        tags.push(['a', target]);
        alreadyPresent = true;
      }
      continue;
    }
    tags.push([...tag]);
  }

  if (subscribe && !alreadyPresent) {
    tags.push(['a', target]);
  }

  return tags;
}
