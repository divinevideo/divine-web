// ABOUTME: Recognizes NIP-51 video lists marked as a series and picks a creator's public series
// ABOUTME: Mirrors the mobile app: a series is tagged ["series","true"] and holds the creator's own videos

import { nip19 } from 'nostr-tools';
import { buildListPath } from '@/lib/eventRouting';
import { isHex64 } from '@/lib/nostrCoordinates';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';

export const SERIES_LIST_KIND = 30005;

const LOWERCASE_HEX_64 = /^[0-9a-f]{64}$/;

export interface ParsedSeriesCoordinate {
  pubkey: string;
  dTag: string;
  coordinate: string;
}

export interface SeriesEpisodePosition {
  episodeNumber: number;
  totalEpisodes: number;
  listIndex: number;
}

export interface ResolvedSeriesEpisode<T> {
  video: T;
  episodeNumber: number;
  listIndex: number;
  coordinate: string;
}

/** The creator's hex pubkey from a hex, npub or nprofile path segment, or null. */
export function decodeCreatorPubkey(identifier: string | undefined): string | null {
  if (!identifier) return null;
  if (isHex64(identifier)) return identifier.toLowerCase();

  try {
    const decoded = nip19.decode(identifier);
    const candidate = decoded.type === 'npub'
      ? decoded.data
      : decoded.type === 'nprofile'
        ? decoded.data.pubkey
        : null;
    return candidate && isHex64(candidate) ? candidate.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function buildSeriesCoordinate(pubkey: string, listId: string): string {
  return `${SERIES_LIST_KIND}:${pubkey.toLowerCase()}:${listId}`;
}

/**
 * Parse a kind-30005 series coordinate (`30005:<lowercase-hex-pubkey>:<d-tag>`).
 * Optionally verifies that the coordinate's owner matches [expectedAuthorPubkey].
 */
export function parseSeriesCoordinate(
  coordinate: string | undefined | null,
  expectedAuthorPubkey?: string,
): ParsedSeriesCoordinate | null {
  if (!coordinate) return null;
  const firstColon = coordinate.indexOf(':');
  if (firstColon <= 0) return null;
  const secondColon = coordinate.indexOf(':', firstColon + 1);
  if (secondColon <= firstColon + 1) return null;

  const kind = coordinate.slice(0, firstColon);
  const pubkey = coordinate.slice(firstColon + 1, secondColon);
  const dTag = coordinate.slice(secondColon + 1);

  if (kind !== String(SERIES_LIST_KIND) || !LOWERCASE_HEX_64.test(pubkey) || dTag.length === 0) {
    return null;
  }
  if (expectedAuthorPubkey && pubkey !== expectedAuthorPubkey.toLowerCase()) {
    return null;
  }

  return { pubkey, dTag, coordinate };
}

/**
 * Extract the marked `["a", "30005:<author>:<d>", ..., "series"]` reference
 * from a video event's tags. Foreign-author or unmarked references are ignored.
 */
export function extractSeriesCoordinateFromTags(
  tags: string[][] | undefined,
  videoAuthorPubkey: string,
): string | undefined {
  if (!tags || tags.length === 0) return undefined;
  for (const tag of tags) {
    if (tag[0] !== 'a' || tag.length < 4 || tag[3] !== 'series') continue;
    const parsed = parseSeriesCoordinate(tag[1], videoAuthorPubkey);
    if (parsed) return parsed.coordinate;
  }
  return undefined;
}

/** Whether the list carries the `["series", "true"]` marker. */
export function isSeriesList(list: VideoList): boolean {
  return list.sourceTags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
}

/**
 * The episodes of a series in its creator's order: the list's kind 34236
 * addresses by the list's own author. Another creator's video, or a video
 * referenced by event id, is not an episode. As in the app, the address must
 * name the author in lowercase hex, the way Nostr writes pubkeys.
 */
export function getSeriesEpisodeCoordinates(list: VideoList): string[] {
  const prefix = `${SHORT_VIDEO_KIND}:${list.pubkey.toLowerCase()}:`;
  return list.videoCoordinates.filter(
    (coordinate) => coordinate.length > prefix.length && coordinate.startsWith(prefix),
  );
}

/**
 * The episode a series' cover is drawn from, as its address, or null.
 *
 * As in the app, that is the episode the creator chose, or else the first
 * episode. The app stores the choice in the list's `thumbnail` tag as the
 * episode's address (the older `thumbnail-event` name is read the same way)
 * and publishes no `image` for it, so the cover is drawn from the episode and
 * carries that episode's content warnings. Only one of the series' own
 * episodes can be chosen: a chosen episode that left the series, an event id,
 * or another creator's video is no choice at all.
 *
 * A chosen cover replaces the list's `image`. Without a choice the series
 * still has a cover episode, the first, even when it has an `image`: as in the
 * app, that image is held back until the episode is available and not covered,
 * since a creator's image may show it (see `getSeriesCoverListImage`). A list
 * that is not a series has no episode cover.
 */
export function getSeriesCoverCoordinate(list: VideoList): string | null {
  if (!isSeriesList(list)) return null;
  return getSeriesChosenCoverCoordinate(list) ?? getSeriesEpisodeCoordinates(list)[0] ?? null;
}

/**
 * The list's own `image` as a series cover draws it: drawn in place of the
 * cover episode's thumbnail once that episode clears, and dropped when an
 * episode was chosen, which replaces it.
 */
export function getSeriesCoverListImage(list: VideoList): string | undefined {
  return getSeriesChosenCoverCoordinate(list) ? undefined : list.image;
}

/**
 * The episode the creator chose as the series' cover, or null when they chose
 * none. Unlike `getSeriesCoverCoordinate` it never falls back to the first
 * episode, so it tells a deliberate choice from a stand-in: a series with a
 * stand-in can still be given an `image`.
 */
export function getSeriesChosenCoverCoordinate(list: VideoList): string | null {
  if (!isSeriesList(list)) return null;
  const chosen = list.thumbnailEventId;
  return chosen && getSeriesEpisodeCoordinates(list).includes(chosen) ? chosen : null;
}

/**
 * Locate a video's 1-based episode number, total episode count, and 0-based
 * index in `list.members`. Returns null if the list is not a series or does
 * not contain the video as a same-author episode.
 */
export function getSeriesEpisodeNumber(
  list: VideoList,
  video: Pick<ParsedVideoData, 'pubkey' | 'vineId'> & Partial<Pick<ParsedVideoData, 'kind'>>,
): SeriesEpisodePosition | null {
  if (!isSeriesList(list) || !video.vineId) return null;
  if (video.kind !== undefined && video.kind !== SHORT_VIDEO_KIND) return null;
  const author = list.pubkey.toLowerCase();
  if (video.pubkey.toLowerCase() !== author) return null;

  const targetCoordinate = `${SHORT_VIDEO_KIND}:${author}:${video.vineId}`;
  const episodes = getSeriesEpisodeCoordinates(list);
  const episodeIndex = episodes.indexOf(targetCoordinate);
  if (episodeIndex < 0) return null;

  const listIndex = list.members.findIndex(
    (member) => member.type === 'a' && member.value === targetCoordinate,
  );
  if (listIndex < 0) return null;

  return {
    episodeNumber: episodeIndex + 1,
    totalEpisodes: episodes.length,
    listIndex,
  };
}

/**
 * Project loaded videos onto a series' authoritative episode order, omitting
 * non-episode items and preserving 1-based episode numbers across gaps. A
 * repeated episode is listed once, where it first appears; as in the app, the
 * repeat still takes its place in the numbering.
 */
export function filterSeriesEpisodes<
  T extends Pick<ParsedVideoData, 'id' | 'pubkey' | 'vineId'> & Partial<Pick<ParsedVideoData, 'kind' | 'createdAt'>>,
>(
  list: VideoList,
  videos: readonly T[],
): ResolvedSeriesEpisode<T>[] {
  const author = list.pubkey.toLowerCase();
  const byCoordinate = new Map<string, T>();
  for (const video of videos) {
    if (!video.vineId || video.pubkey.toLowerCase() !== author) continue;
    if (video.kind !== undefined && video.kind !== SHORT_VIDEO_KIND) continue;
    const coordinate = `${SHORT_VIDEO_KIND}:${author}:${video.vineId}`;
    const existing = byCoordinate.get(coordinate);
    if (!existing) {
      byCoordinate.set(coordinate, video);
      continue;
    }
    const candidateCreatedAt = video.createdAt;
    const existingCreatedAt = existing.createdAt;
    if (candidateCreatedAt !== undefined && existingCreatedAt !== undefined) {
      if (
        candidateCreatedAt > existingCreatedAt ||
        (candidateCreatedAt === existingCreatedAt && video.id < existing.id)
      ) {
        byCoordinate.set(coordinate, video);
      }
    } else if (candidateCreatedAt !== undefined && existingCreatedAt === undefined) {
      byCoordinate.set(coordinate, video);
    }
  }

  const prefix = `${SHORT_VIDEO_KIND}:${author}:`;
  const resolved: ResolvedSeriesEpisode<T>[] = [];
  const listed = new Set<string>();
  let episodeNumber = 0;

  for (let listIndex = 0; listIndex < list.members.length; listIndex++) {
    const member = list.members[listIndex];
    if (member.type !== 'a') continue;
    const coordinate = member.value;
    if (coordinate.length <= prefix.length || !coordinate.startsWith(prefix)) continue;

    episodeNumber += 1;
    const video = byCoordinate.get(coordinate);
    if (!video || listed.has(coordinate)) continue;
    listed.add(coordinate);

    resolved.push({
      video,
      episodeNumber,
      listIndex,
      coordinate,
    });
  }

  return resolved;
}

/** Build the playback URL for a series, optionally targeting a 0-based member index. */
export function buildSeriesPlayUrl(
  pubkey: string,
  listId: string,
  options: { listIndex?: number } = {},
): string {
  const basePath = buildListPath(pubkey, listId);
  if (options.listIndex !== undefined && Number.isInteger(options.listIndex) && options.listIndex >= 0) {
    return `${basePath}?play=${options.listIndex}`;
  }
  return `${basePath}/play`;
}

/** The public series [creatorPubkey] made that have episodes, newest first. */
export function selectCreatorSeries(lists: VideoList[], creatorPubkey: string): VideoList[] {
  const creator = creatorPubkey.toLowerCase();
  return lists
    .filter((list) => (
      list.pubkey.toLowerCase() === creator
      && isSeriesList(list)
      && getSeriesEpisodeCoordinates(list).length > 0
    ))
    .sort((a, b) => b.createdAt - a.createdAt);
}
