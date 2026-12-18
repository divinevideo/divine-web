import { videoAddress } from '@/lib/videoAddress';
import type { ParsedVideoData } from '@/types/video';

const MAX_WATCHED_VIDEOS = 10_000;

type WatchedVideo = Pick<ParsedVideoData, 'id' | 'pubkey' | 'kind' | 'vineId'>;

function storageKey(viewerPubkey?: string): string {
  return `divine-watched-videos:${viewerPubkey || 'anonymous'}`;
}

function timestampStorageKey(viewerPubkey?: string): string {
  return `divine-watched-timestamps:${viewerPubkey || 'anonymous'}`;
}

export function readWatchedVideos(viewerPubkey?: string): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey(viewerPubkey)) ?? '[]');
    return new Set(Array.isArray(stored)
      ? stored.filter((key): key is string => typeof key === 'string').slice(-MAX_WATCHED_VIDEOS)
      : []);
  } catch {
    return new Set();
  }
}

export function readWatchedTimestamps(viewerPubkey?: string): Map<string, number> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(timestampStorageKey(viewerPubkey)) ?? '[]');
    if (!Array.isArray(stored)) return new Map();

    const result = new Map<string, number>();
    for (const entry of stored.slice(-MAX_WATCHED_VIDEOS)) {
      if (
        Array.isArray(entry)
        && entry.length === 2
        && typeof entry[0] === 'string'
        && typeof entry[1] === 'number'
        && Number.isFinite(entry[1])
      ) {
        result.set(entry[0], entry[1]);
      }
    }
    return result;
  } catch {
    return new Map();
  }
}

export function readWatchedTimestamp(video: WatchedVideo, viewerPubkey?: string): number | null {
  return readWatchedTimestamps(viewerPubkey).get(videoAddress(video)) ?? null;
}

export function markVideoWatched(
  video: WatchedVideo,
  viewerPubkey?: string,
  watchedAtMs: number = Date.now(),
): void {
  const history = readWatchedVideos(viewerPubkey);
  const address = videoAddress(video);
  history.delete(address);
  history.add(address);

  const timestamps = readWatchedTimestamps(viewerPubkey);
  timestamps.delete(address);
  timestamps.set(address, watchedAtMs);

  try {
    localStorage.setItem(storageKey(viewerPubkey), JSON.stringify([...history].slice(-MAX_WATCHED_VIDEOS)));
    localStorage.setItem(
      timestampStorageKey(viewerPubkey),
      JSON.stringify([...timestamps.entries()].slice(-MAX_WATCHED_VIDEOS)),
    );
  } catch {
    return;
  }
}
