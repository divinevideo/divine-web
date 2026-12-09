import { describe, expect, it, vi } from 'vitest';

import { loadPreburnedIconicClassics } from './iconicClassics.js';

const VIDEO_ID_1 = '11'.repeat(32);
const VIDEO_ID_2 = '22'.repeat(32);
const PUBKEY_1 = 'aa'.repeat(32);

function makeVideo(overrides = {}) {
  return {
    id: VIDEO_ID_1,
    pubkey: PUBKEY_1,
    kind: 34236,
    d_tag: 'iconic-1',
    created_at: 1371871069,
    title: 'Iconic Vine 1',
    video_url: 'https://media.divine.video/iconic-1.mp4',
    platform: 'vine',
    ...overrides,
  };
}

describe('loadPreburnedIconicClassics', () => {
  it('loads and slices valid iconic classics from /iconic-classics.json', async () => {
    const videos = [
      makeVideo({ id: VIDEO_ID_1, d_tag: 'iconic-1', title: 'First Iconic' }),
      makeVideo({ id: VIDEO_ID_2, d_tag: 'iconic-2', title: 'Second Iconic' }),
      { broken: true },
    ];
    const readStaticFile = vi.fn().mockResolvedValue({
      body: JSON.stringify(videos),
    });

    const result = await loadPreburnedIconicClassics({ readStaticFile, limit: 1 });

    expect(readStaticFile).toHaveBeenCalledWith('/iconic-classics.json');
    expect(result).toEqual([videos[0]]);
  });

  it('returns null when /iconic-classics.json is missing, empty, or malformed', async () => {
    expect(await loadPreburnedIconicClassics({
      readStaticFile: vi.fn().mockRejectedValue(new Error('not in content index')),
    })).toBeNull();

    expect(await loadPreburnedIconicClassics({
      readStaticFile: vi.fn().mockResolvedValue({ body: '[]' }),
    })).toBeNull();

    expect(await loadPreburnedIconicClassics({
      readStaticFile: vi.fn().mockResolvedValue({ body: '{invalid json' }),
    })).toBeNull();

    expect(await loadPreburnedIconicClassics({
      readStaticFile: vi.fn().mockResolvedValue({ body: JSON.stringify([{ bad: true }]) }),
    })).toBeNull();
    expect(await loadPreburnedIconicClassics({
      readStaticFile: vi.fn().mockResolvedValue({
        body: JSON.stringify([
          makeVideo({ d_tag: '', tags: [] }),
          makeVideo({ title: 123 }),
          makeVideo({ author_avatar: {} }),
          makeVideo({ video_url: 'https://?' }),
        ]),
      }),
    })).toBeNull();
  });
});
