// ABOUTME: Recognizes NIP-51 video lists marked as a series and picks a creator's public series
// ABOUTME: Mirrors the mobile app: a series is tagged ["series","true"] and holds the creator's own videos

import { nip19 } from 'nostr-tools';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { SHORT_VIDEO_KIND } from '@/types/video';

const HEX_PUBKEY_PATTERN = /^[0-9a-f]{64}$/i;

/** The creator's hex pubkey from a hex, npub or nprofile path segment, or null. */
export function decodeCreatorPubkey(identifier: string | undefined): string | null {
  if (!identifier) return null;
  if (HEX_PUBKEY_PATTERN.test(identifier)) return identifier.toLowerCase();

  try {
    const decoded = nip19.decode(identifier);
    const candidate = decoded.type === 'npub'
      ? decoded.data
      : decoded.type === 'nprofile'
        ? decoded.data.pubkey
        : null;
    return candidate && HEX_PUBKEY_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
  } catch {
    return null;
  }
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
export function seriesEpisodeCoordinates(list: VideoList): string[] {
  const prefix = `${SHORT_VIDEO_KIND}:${list.pubkey.toLowerCase()}:`;
  return list.videoCoordinates.filter(
    (coordinate) => coordinate.length > prefix.length && coordinate.startsWith(prefix),
  );
}

/** The public series [creatorPubkey] made that have episodes, newest first. */
export function selectCreatorSeries(lists: VideoList[], creatorPubkey: string): VideoList[] {
  const creator = creatorPubkey.toLowerCase();
  return lists
    .filter((list) => (
      list.pubkey.toLowerCase() === creator
      && isSeriesList(list)
      && seriesEpisodeCoordinates(list).length > 0
    ))
    .sort((a, b) => b.createdAt - a.createdAt);
}
