import { videoAddress } from '@/lib/videoAddress';
import type { ParsedVideoData } from '@/types/video';

const MAX_WATCHED_VIDEOS = 10_000;

type WatchedVideo = Pick<ParsedVideoData, 'id' | 'pubkey' | 'kind' | 'vineId'>;

function storageKey(viewerPubkey?: string): string {
  return `divine-watched-videos:${viewerPubkey || 'anonymous'}`;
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

export function markVideoWatched(video: WatchedVideo, viewerPubkey?: string): void {
  const history = readWatchedVideos(viewerPubkey);
  const address = videoAddress(video);
  history.delete(address);
  history.add(address);
  try {
    localStorage.setItem(storageKey(viewerPubkey), JSON.stringify([...history].slice(-MAX_WATCHED_VIDEOS)));
  } catch {
    return;
  }
}
