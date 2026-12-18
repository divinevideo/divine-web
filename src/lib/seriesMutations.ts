// ABOUTME: Pure helpers for creating series, republishing episode video tags, and reconciling concurrent episode edits

import type { NostrEvent } from '@nostrify/nostrify';
import {
  isVideoCoordinate,
  isVideoEventId,
  videoListMemberToTag,
  type VideoList,
  type VideoListMember,
} from '@/lib/parseVideoListFromEvent';
import { getOriginalVineTimestamp } from '@/lib/videoParser';
import { SHORT_VIDEO_KIND } from '@/types/video';

export function generateSeriesId(): string {
  return `series-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function buildNewSeriesTags(params: {
  id: string;
  name: string;
  description?: string;
}): string[][] {
  const tags: string[][] = [
    ['d', params.id],
    ['title', params.name.trim()],
  ];

  const trimmedDescription = params.description?.trim();
  if (trimmedDescription) {
    tags.push(['description', trimmedDescription]);
  }

  tags.push(['playorder', 'manual']);
  tags.push(['series', 'true']);
  return tags;
}

function isParsedVideoMemberTag(tag: readonly string[]): boolean {
  if (!tag[1]) return false;
  if (tag[0] === 'e' && isVideoEventId(tag[1])) return true;
  if (tag[0] === 'a' && isVideoCoordinate(tag[1])) return true;
  return false;
}

/**
 * Rebuild a series list's tags while preserving all non-member/unknown tags
 * (including non-video `a`/`e` tags) and updating the video member entries.
 */
export function buildSeriesRevisionTags(
  latestList: VideoList,
  members: readonly VideoListMember[],
): string[][] {
  const nonMemberTags = (latestList.sourceTags ?? [])
    .filter((tag) => tag[0] && !isParsedVideoMemberTag(tag))
    .map((tag) => [...tag]);

  if (!nonMemberTags.some((tag) => tag[0] === 'd')) {
    nonMemberTags.unshift(['d', latestList.id]);
  }
  if (!nonMemberTags.some((tag) => tag[0] === 'series' && tag[1] === 'true')) {
    nonMemberTags.push(['series', 'true']);
  }

  return [...nonMemberTags, ...members.map(videoListMemberToTag)];
}

/**
 * Build replacement tags for an already-published video being added to a series:
 * preserves every existing tag including original `published_at`, backfills
 * `published_at` from the original publication time if missing, and replaces only the `series`-marked `a` tag
 * while preserving the target series coordinate's case-sensitive d-tag.
 */
export function buildRepublishedEpisodeTags(
  originalEvent: NostrEvent,
  targetSeriesCoordinate: string,
): string[][] {
  const tags: string[][] = [];
  let hasPublishedAt = false;

  for (const tag of originalEvent.tags) {
    if (!tag[0]) continue;
    if (tag[0] === 'a' && tag.length >= 4 && tag[3] === 'series') {
      continue;
    }
    if (tag[0] === 'published_at') {
      hasPublishedAt = true;
    }
    tags.push([...tag]);
  }

  if (!hasPublishedAt) {
    tags.push(['published_at', String(getOriginalVineTimestamp(originalEvent) ?? originalEvent.created_at)]);
  }

  tags.push(['a', targetSeriesCoordinate, '', 'series']);
  return tags;
}

function isOwnerEpisodeMember(member: VideoListMember, ownerPrefix: string): boolean {
  return member.type === 'a' && member.value.length > ownerPrefix.length && member.value.startsWith(ownerPrefix);
}

/**
 * Reconcile a creator's episode reorder/removal edits against the latest relay
 * revision of a series:
 * - Non-episode items (foreign videos, `e` tags) keep their slots.
 * - Surviving episodes keep their original `sourceTag` (relay hints / extra fields).
 * - Removed episodes stay out; episodes deleted remotely stay out.
 * - Unloaded episodes (present in `initialSeriesEpisodeCoordinates` but absent from
 *   `orderedEpisodeCoordinates`) remain anchored in their episode slots during reorder.
 * - Newly added remote episodes are appended at the end.
 * - When only removing (not reordering), surviving episodes keep the relay's latest order.
 */
export function reconcileSeriesEpisodeOrder(params: {
  latestMembers: readonly VideoListMember[];
  ownerPubkey: string;
  orderedEpisodeCoordinates: readonly string[];
  removedCoordinates: ReadonlySet<string>;
  reordered: boolean;
  initialSeriesEpisodeCoordinates?: readonly string[];
}): VideoListMember[] {
  const {
    latestMembers,
    ownerPubkey,
    orderedEpisodeCoordinates,
    removedCoordinates,
    reordered,
    initialSeriesEpisodeCoordinates,
  } = params;
  const ownerPrefix = `${SHORT_VIDEO_KIND}:${ownerPubkey.toLowerCase()}:`;

  const memberByCoord = new Map<string, VideoListMember>();
  const latestEpisodes: string[] = [];
  for (const member of latestMembers) {
    if (isOwnerEpisodeMember(member, ownerPrefix) && !removedCoordinates.has(member.value)) {
      if (!memberByCoord.has(member.value)) {
        memberByCoord.set(member.value, member);
        latestEpisodes.push(member.value);
      }
    }
  }

  let finalEpisodes: string[];
  if (!reordered) {
    finalEpisodes = latestEpisodes;
  } else {
    const survivingSet = new Set(latestEpisodes);
    const orderedSet = new Set(orderedEpisodeCoordinates);
    const initialSet = new Set(initialSeriesEpisodeCoordinates ?? []);

    // Unloaded episodes were in the series when the dialog opened, were not shown in
    // `orderedEpisodeCoordinates`, and were not explicitly removed: anchor them in place.
    const anchoredUnloaded = new Set(
      latestEpisodes.filter((coord) => initialSet.has(coord) && !orderedSet.has(coord)),
    );

    const orderedSurviving: string[] = [];
    const placed = new Set<string>();
    for (const coord of orderedEpisodeCoordinates) {
      if (survivingSet.has(coord) && !placed.has(coord)) {
        orderedSurviving.push(coord);
        placed.add(coord);
      }
    }

    const interleaved: string[] = [];
    let orderedCursor = 0;
    for (const coord of latestEpisodes) {
      if (anchoredUnloaded.has(coord)) {
        interleaved.push(coord);
        placed.add(coord);
      } else if (orderedCursor < orderedSurviving.length) {
        interleaved.push(orderedSurviving[orderedCursor]);
        orderedCursor += 1;
      }
    }
    while (orderedCursor < orderedSurviving.length) {
      interleaved.push(orderedSurviving[orderedCursor]);
      orderedCursor += 1;
    }

    // Append any episodes added concurrently on another device.
    for (const coord of latestEpisodes) {
      if (!placed.has(coord)) {
        interleaved.push(coord);
        placed.add(coord);
      }
    }

    finalEpisodes = interleaved;
  }

  const toMember = (coord: string): VideoListMember => (
    memberByCoord.get(coord) ?? { type: 'a', value: coord }
  );

  // Re-interleave surviving episodes into the episode slots of latestMembers so
  // non-episode items stay anchored in their positions.
  const result: VideoListMember[] = [];
  let episodeCursor = 0;

  for (const member of latestMembers) {
    if (!isOwnerEpisodeMember(member, ownerPrefix)) {
      result.push(member);
      continue;
    }
    if (episodeCursor < finalEpisodes.length) {
      result.push(toMember(finalEpisodes[episodeCursor]));
      episodeCursor += 1;
    }
  }

  while (episodeCursor < finalEpisodes.length) {
    result.push(toMember(finalEpisodes[episodeCursor]));
    episodeCursor += 1;
  }

  return result;
}
