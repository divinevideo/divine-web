import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  enrichIconicClassicsAvatars,
  fetchIconicClassicsFromApi,
  getArchivedLoopCount,
  preburnIconicClassics,
  sortIconicClassicsByLoops,
} from './preburn-iconic-classics.mjs';

const LIST_PUBKEY = 'a1'.repeat(32);
const AUTHOR_A = 'b1'.repeat(32);
const AUTHOR_B = 'b2'.repeat(32);
const VIDEO_ID_1 = 'c1'.repeat(32);
const VIDEO_ID_2 = 'c2'.repeat(32);

function makeItem(overrides = {}) {
  return {
    id: VIDEO_ID_1,
    pubkey: AUTHOR_A,
    created_at: 1371871069,
    kind: 34236,
    d_tag: 'vine-classic-1',
    title: 'Iconic Vine 1',
    content: 'Iconic Vine 1',
    thumbnail: 'https://media.divine.video/thumb-1.jpg',
    video_url: 'https://media.divine.video/video-1.mp4',
    sha256: 'd1'.repeat(32),
    dimensions: '480x480',
    platform: 'vine',
    author_name: 'Creator A',
    loops: 42000000,
    tags: [
      ['d', 'vine-classic-1'],
      ['loops', '42000000'],
      ['platform', 'vine'],
      ['proofmode', '{"huge":"blob"}'],
      ['device_attestation', 'attestation-blob'],
    ],
    ...overrides,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const tempDirs = [];

function createTempProject() {
  const dir = mkdtempSync(join(tmpdir(), 'preburn-classics-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'src/data'), { recursive: true });
  mkdirSync(join(dir, 'public'), { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('fetchIconicClassicsFromApi', () => {
  it('paginates across multiple cursor pages and deduplicates repeated items', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: [makeItem({ id: VIDEO_ID_1, d_tag: 'v1' }), makeItem({ video_url: '', d_tag: 'broken' })],
        pagination: { next_cursor: 'o:1', has_more: true },
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: [
          makeItem({ id: VIDEO_ID_1, d_tag: 'v1' }),
          makeItem({ id: VIDEO_ID_2, pubkey: AUTHOR_B, d_tag: 'v2', title: 'Iconic Vine 2' }),
        ],
        pagination: { next_cursor: null, has_more: false },
      }));

    const videos = await fetchIconicClassicsFromApi({
      apiBaseUrl: 'https://api.divine.video',
      pubkey: LIST_PUBKEY,
      dTag: 'list_test',
      kind: 30005,
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0][0]).toContain(`/api/v2/lists/${LIST_PUBKEY}/list_test/items`);
    expect(fetchImpl.mock.calls[0][0]).toContain('include=details');
    expect(fetchImpl.mock.calls[0][0]).toContain('kind=30005');
    expect(fetchImpl.mock.calls[1][0]).toContain('cursor=o%3A1');
    expect(videos.map((v) => v.d_tag)).toEqual(['v1', 'v2']);
  });

  it('stops if the server repeats the same cursor instead of looping forever', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => jsonResponse({
      data: [makeItem()],
      pagination: { next_cursor: 'stuck', has_more: true },
    }));

    const videos = await fetchIconicClassicsFromApi({
      apiBaseUrl: 'https://api.divine.video',
      pubkey: LIST_PUBKEY,
      dTag: 'list_test',
      kind: 30005,
      fetchImpl,
      maxPages: 10,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(videos).toHaveLength(1);
  });
});

describe('enrichIconicClassicsAvatars', () => {
  it('fills missing author_avatar via /api/users/bulk and tolerates bulk errors', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse({
      users: [
        { pubkey: AUTHOR_A, profile: { picture: 'https://media.divine.video/avatar-a.jpg' } },
      ],
      missing: [AUTHOR_B],
    }));

    const enriched = await enrichIconicClassicsAvatars({
      apiBaseUrl: 'https://api.divine.video',
      videos: [
        makeItem({ pubkey: AUTHOR_A }),
        makeItem({ id: VIDEO_ID_2, pubkey: AUTHOR_B, d_tag: 'v2' }),
      ],
      fetchImpl,
    });

    expect(enriched[0].author_avatar).toBe('https://media.divine.video/avatar-a.jpg');
    expect(enriched[1].author_avatar).toBeUndefined();

    const failingFetch = vi.fn().mockRejectedValueOnce(new Error('network down'));
    const fallback = await enrichIconicClassicsAvatars({
      apiBaseUrl: 'https://api.divine.video',
      videos: [makeItem({ pubkey: AUTHOR_A })],
      fetchImpl: failingFetch,
    });
    expect(fallback).toHaveLength(1);
  });
});

describe('sortIconicClassicsByLoops', () => {
  it('orders videos by archived loop count descending and preserves list order on ties', () => {
    const low = makeItem({ id: VIDEO_ID_1, d_tag: 'low', loops: 30_000_000, tags: [['d', 'low'], ['loops', '30000000']] });
    const tiedFirst = makeItem({ id: VIDEO_ID_2, d_tag: 'tied-1', loops: 80_000_000, tags: [['d', 'tied-1'], ['loops', '80000000']] });
    const highest = makeItem({ id: 'c3'.repeat(32), d_tag: 'highest', loops: 123_000_000, tags: [['d', 'highest'], ['loops', '123,000,000']] });
    const tiedSecond = makeItem({ id: 'c4'.repeat(32), d_tag: 'tied-2', loops: 80_000_000, tags: [['d', 'tied-2'], ['loops', '80000000']] });
    const missing = makeItem({ id: 'c5'.repeat(32), d_tag: 'missing', loops: undefined, tags: [['d', 'missing']] });

    const sorted = sortIconicClassicsByLoops([low, tiedFirst, highest, tiedSecond, missing]);
    expect(sorted.map((video) => video.d_tag)).toEqual(['highest', 'tied-1', 'tied-2', 'low', 'missing']);
  });

  it('prefers embedded_loops, original_loops, loops tag, and content/title counts over top-level loops and ignores malformed values', () => {
    expect(getArchivedLoopCount({ embedded_loops: 500, original_loops: 400, loops: 100, tags: [['loops', '300']] })).toBe(500);
    expect(getArchivedLoopCount({ embedded_loops: 0, original_loops: 0, loops: 100, tags: [['loops', '300']] })).toBe(300);
    expect(getArchivedLoopCount({ original_loops: 400, loops: 100, tags: [['loops', '300']] })).toBe(400);
    expect(getArchivedLoopCount({ loops: 100, tags: [['loops', '300']] })).toBe(300);
    expect(getArchivedLoopCount({ content: 'Original stats: 9,000 loops', tags: [] })).toBe(9000);
    expect(getArchivedLoopCount({ title: 'Classic clip - 4,500 loops', tags: [] })).toBe(4500);
    expect(getArchivedLoopCount({ loops: 100, tags: [['loops', 'not-a-number']] })).toBe(100);
    expect(getArchivedLoopCount({ loops: 5000, tags: [['loops', '1,,0,000']] })).toBe(5000);
    expect(getArchivedLoopCount({ loops: 5000, tags: [['loops', '1,00']] })).toBe(5000);
    expect(getArchivedLoopCount({ content: 'Original stats: -9,000 loops', loops: 100 })).toBe(100);
    expect(getArchivedLoopCount({ content: 'Original stats: 1.5 loops', loops: 100 })).toBe(100);
    expect(getArchivedLoopCount({ loops: -5, tags: [['loops', '-10']] })).toBe(0);
    expect(getArchivedLoopCount({ loops: Number.NaN, tags: [] })).toBe(0);
  });
});

describe('preburnIconicClassics', () => {
  it('writes compacted snapshots to both SPA and public paths', async () => {
    const rootDir = createTempProject();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: [makeItem()],
        pagination: { next_cursor: null, has_more: false },
      }))
      .mockResolvedValueOnce(jsonResponse({
        users: [{ pubkey: AUTHOR_A, profile: { picture: 'https://media.divine.video/avatar-a.jpg' } }],
        missing: [],
      }));

    const result = await preburnIconicClassics({
      rootDir,
      env: {
        VITE_ICONIC_CLASSICS_PUBKEY: LIST_PUBKEY.toUpperCase(),
        VITE_ICONIC_CLASSICS_DTAG: ' list_test ',
      },
      fetchImpl,
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    expect(result).toEqual({ count: 1, skipped: false });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(`/api/v2/lists/${LIST_PUBKEY}/list_test/items`),
      expect.anything(),
    );

    const spaJson = JSON.parse(readFileSync(join(rootDir, 'src/data/iconicClassics.generated.json'), 'utf8'));
    const publicJson = JSON.parse(readFileSync(join(rootDir, 'public/iconic-classics.json'), 'utf8'));

    expect(spaJson).toEqual(publicJson);
    expect(spaJson.apiBaseUrl).toBe('https://api.divine.video');
    expect(spaJson.videos).toHaveLength(1);
    expect(spaJson.videos[0].author_avatar).toBe('https://media.divine.video/avatar-a.jpg');
    expect(spaJson.videos[0].tags.some((t) => t[0] === 'proofmode' || t[0] === 'device_attestation')).toBe(false);
    expect(spaJson.videos[0].tags.some((t) => t[0] === 'loops')).toBe(true);
  });

  it('writes snapshots sorted by archived loop count descending and keeps ranking and display counts aligned', async () => {
    const rootDir = createTempProject();
    const video3 = 'c3'.repeat(32);
    const video4 = 'c4'.repeat(32);
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse({
      data: [
        makeItem({
          id: VIDEO_ID_1,
          d_tag: 'first-in-list-lower-loops',
          author_avatar: 'https://media.divine.video/avatar-a.jpg',
          loops: 5_000,
          tags: [['d', 'first-in-list-lower-loops'], ['loops', '1,,0,000']],
        }),
        makeItem({
          id: VIDEO_ID_2,
          d_tag: 'embedded-override',
          author_avatar: 'https://media.divine.video/avatar-a.jpg',
          embedded_loops: 10_000,
          loops: 3,
          tags: [['d', 'embedded-override'], ['loops', '10']],
        }),
        makeItem({
          id: video3,
          d_tag: 'content-only-loops',
          author_avatar: 'https://media.divine.video/avatar-a.jpg',
          content: 'Original stats: 9,000 loops',
          loops: undefined,
          tags: [['d', 'content-only-loops']],
        }),
        makeItem({
          id: video4,
          d_tag: 'highest-loops',
          author_avatar: 'https://media.divine.video/avatar-a.jpg',
          loops: 123_000_000,
          tags: [['d', 'highest-loops'], ['loops', '123000000']],
        }),
      ],
      pagination: { next_cursor: null, has_more: false },
    }));

    const result = await preburnIconicClassics({
      rootDir,
      env: {},
      fetchImpl,
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    expect(result).toEqual({ count: 4, skipped: false });
    const spaJson = JSON.parse(readFileSync(join(rootDir, 'src/data/iconicClassics.generated.json'), 'utf8'));
    const publicJson = JSON.parse(readFileSync(join(rootDir, 'public/iconic-classics.json'), 'utf8'));
    expect(spaJson.videos.map((video) => video.d_tag)).toEqual([
      'highest-loops',
      'embedded-override',
      'content-only-loops',
      'first-in-list-lower-loops',
    ]);
    expect(spaJson.videos.map((video) => video.loops)).toEqual([123_000_000, 10_000, 9_000, 5_000]);
    expect(spaJson.videos.map((video) => video.tags.find((t) => t[0] === 'loops')?.[1])).toEqual([
      '123000000',
      '10000',
      '9000',
      '5000',
    ]);
    expect(publicJson).toEqual(spaJson);
  });

  it('carries archived Vine like, comment and repost counts from tags into embedded_* fields', async () => {
    // List rows carry archive engagement only as tags. The SPA transform reads
    // embedded_*, and feed cards skip the stats fetch, so a snapshot without
    // these fields renders every iconic Vine with no counts.
    const rootDir = createTempProject();
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse({
      data: [
        makeItem({
          author_avatar: 'https://media.divine.video/avatar-a.jpg',
          tags: [
            ['d', 'vine-classic-1'],
            ['loops', '42000000'],
            ['likes', '696130'],
            ['comments', '43639'],
            ['reposts', '345501'],
          ],
        }),
        makeItem({
          id: VIDEO_ID_2,
          d_tag: 'v2',
          author_avatar: 'https://media.divine.video/avatar-a.jpg',
          embedded_likes: 7,
          tags: [['d', 'v2'], ['likes', '999'], ['comments', 'not-a-number']],
        }),
      ],
      pagination: { next_cursor: null, has_more: false },
    }));

    await preburnIconicClassics({
      rootDir,
      env: {},
      fetchImpl,
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    const { videos: [first, second] } = JSON.parse(readFileSync(join(rootDir, 'src/data/iconicClassics.generated.json'), 'utf8'));
    expect(first).toMatchObject({
      embedded_likes: 696130,
      embedded_comments: 43639,
      embedded_reposts: 345501,
    });
    expect(second.embedded_likes).toBe(7);
    expect(second).not.toHaveProperty('embedded_comments');
    expect(second).not.toHaveProperty('embedded_reposts');
  });

  it('adds current Divine engagement from /api/videos/stats/bulk on top of the archived counts', async () => {
    // Archive cards show embedded_* plus reactions/comments/reposts; list rows
    // carry neither the current counts nor views, and cards skip the stats fetch.
    const rootDir = createTempProject();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: [
          makeItem({ author_avatar: 'https://media.divine.video/avatar-a.jpg' }),
          makeItem({ id: VIDEO_ID_2, d_tag: 'v2', author_avatar: 'https://media.divine.video/avatar-a.jpg', reactions: 3 }),
        ],
        pagination: { next_cursor: null, has_more: false },
      }))
      .mockResolvedValueOnce(jsonResponse({
        stats: {
          [VIDEO_ID_1]: { reactions: 14, comments: 2, reposts: 4, views: 223, loops: 236.29 },
          [VIDEO_ID_2]: { reactions: 99, comments: null, reposts: -1, views: 'many' },
        },
        missing: [],
      }));

    await preburnIconicClassics({ rootDir, env: {}, fetchImpl, logger: { log: vi.fn(), warn: vi.fn() } });

    expect(fetchImpl.mock.calls[1][0]).toBe('https://api.divine.video/api/videos/stats/bulk');
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ event_ids: [VIDEO_ID_1, VIDEO_ID_2] });
    const { videos: [first, second] } = JSON.parse(readFileSync(join(rootDir, 'src/data/iconicClassics.generated.json'), 'utf8'));
    expect(first).toMatchObject({ reactions: 14, comments: 2, reposts: 4, views: 223, loops: 42000000 });
    expect(second.reactions).toBe(3);
    expect(second).not.toHaveProperty('comments');
    expect(second).not.toHaveProperty('reposts');
    expect(second).not.toHaveProperty('views');
  });

  it('still writes the snapshot when the stats request fails', async () => {
    const rootDir = createTempProject();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: [makeItem({ author_avatar: 'https://media.divine.video/avatar-a.jpg' })],
        pagination: { next_cursor: null, has_more: false },
      }))
      .mockRejectedValueOnce(new Error('stats down'));

    const result = await preburnIconicClassics({ rootDir, env: {}, fetchImpl, logger: { log: vi.fn(), warn: vi.fn() } });

    expect(result).toEqual({ count: 1, skipped: false });
    const { videos: [row] } = JSON.parse(readFileSync(join(rootDir, 'src/data/iconicClassics.generated.json'), 'utf8'));
    expect(row).not.toHaveProperty('reactions');
  });

  it('removes stale generated files when SKIP_ICONIC_CLASSICS_PREBURN=1', async () => {
    const rootDir = createTempProject();
    const spaPath = join(rootDir, 'src/data/iconicClassics.generated.json');
    const publicPath = join(rootDir, 'public/iconic-classics.json');
    writeFileSync(spaPath, '[{"stale":true}]');
    writeFileSync(publicPath, '[{"stale":true}]');

    const fetchImpl = vi.fn();
    const result = await preburnIconicClassics({
      rootDir,
      env: { SKIP_ICONIC_CLASSICS_PREBURN: '1' },
      fetchImpl,
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    expect(result).toEqual({ count: 0, skipped: true });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(existsSync(spaPath)).toBe(false);
    expect(existsSync(publicPath)).toBe(false);
  });

  it('warns and clears stale files when API fetch fails without REQUIRE flag', async () => {
    const rootDir = createTempProject();
    const spaPath = join(rootDir, 'src/data/iconicClassics.generated.json');
    writeFileSync(spaPath, '[{"stale":true}]');
    const warn = vi.fn();

    const result = await preburnIconicClassics({
      rootDir,
      env: {},
      fetchImpl: vi.fn().mockRejectedValue(new Error('offline')),
      logger: { log: vi.fn(), warn },
    });

    expect(result).toEqual({ count: 0, skipped: false, failed: true });
    expect(warn).toHaveBeenCalled();
    expect(existsSync(spaPath)).toBe(false);
  });

  it('annotates the GitHub Actions run when a CI build falls back to the archive feed', async () => {
    const annotations = (log) => log.mock.calls.map(([line]) => line).filter((line) => line.startsWith('::warning'));

    const ciLog = vi.fn();
    await preburnIconicClassics({
      rootDir: createTempProject(),
      env: { GITHUB_ACTIONS: 'true' },
      fetchImpl: vi.fn().mockRejectedValue(new Error('HTTP 503\nupstream')),
      logger: { log: ciLog, warn: vi.fn() },
    });
    expect(annotations(ciLog)).toEqual([
      expect.stringMatching(/^::warning title=Iconic classics not pre-burned::HTTP 503%0Aupstream/),
    ]);

    const emptyListLog = vi.fn();
    await preburnIconicClassics({
      rootDir: createTempProject(),
      env: { GITHUB_ACTIONS: 'true' },
      fetchImpl: vi.fn().mockResolvedValueOnce(jsonResponse({ data: [], pagination: { has_more: false } })),
      logger: { log: emptyListLog, warn: vi.fn() },
    });
    expect(annotations(emptyListLog)).toHaveLength(1);

    const localLog = vi.fn();
    await preburnIconicClassics({
      rootDir: createTempProject(),
      env: {},
      fetchImpl: vi.fn().mockRejectedValue(new Error('offline')),
      logger: { log: localLog, warn: vi.fn() },
    });
    expect(annotations(localLog)).toEqual([]);
  });
});
