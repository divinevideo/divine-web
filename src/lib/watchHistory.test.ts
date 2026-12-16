import { beforeEach, describe, expect, it, vi } from 'vitest';

import { markVideoWatched, readWatchedVideos } from '@/lib/watchHistory';

const video = { id: 'original', pubkey: 'a'.repeat(64), kind: 34236, vineId: 'classic' };

describe('browser watch history', () => {
  beforeEach(() => { localStorage.clear(); });

  it('remembers the address across republished event IDs', () => {
    markVideoWatched(video, 'viewer');
    expect(readWatchedVideos('viewer').has(`${video.pubkey}:34236:classic`)).toBe(true);
    markVideoWatched({ ...video, id: 'replacement' }, 'viewer');
    expect(readWatchedVideos('viewer').size).toBe(1);
  });

  it('keeps accounts and signed-out viewing separate', () => {
    markVideoWatched(video, 'viewer');
    expect(readWatchedVideos('other').size).toBe(0);
    expect(readWatchedVideos().size).toBe(0);
    markVideoWatched({ ...video, vineId: null });
    expect(readWatchedVideos().has('original')).toBe(true);
  });

  it('handles corrupt and blocked storage without interrupting playback', () => {
    localStorage.setItem('divine-watched-videos:viewer', '{');
    expect(readWatchedVideos('viewer').size).toBe(0);
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(() => markVideoWatched(video, 'viewer')).not.toThrow();
    spy.mockRestore();
  });

  it('retains the 10,000 most recently watched identities', () => {
    localStorage.setItem('divine-watched-videos:viewer', JSON.stringify(Array.from({ length: 10000 }, (_, index) => `video-${index}`)));
    markVideoWatched({ ...video, kind: 1, id: 'video-0' }, 'viewer');
    markVideoWatched({ ...video, kind: 1, id: 'new' }, 'viewer');
    const history = readWatchedVideos('viewer');
    expect(history.size).toBe(10000);
    expect(history.has('video-0')).toBe(true);
    expect(history.has('video-1')).toBe(false);
  });
});
