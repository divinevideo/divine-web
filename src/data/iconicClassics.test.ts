import { describe, expect, it } from 'vitest';

import { getPreburnedIconicClassics } from '@/data/iconicClassics';
import { parseIconicClassicsSnapshot } from '../../compute-js/src/iconicClassics.js';

const SYNTHETIC_PUBKEY = '11'.repeat(32);
const SYNTHETIC_VIDEO_ID = '22'.repeat(32);
const apiBaseUrl = 'https://api.divine.video';

function snapshotJson(videos: unknown[]) {
  return JSON.stringify({ apiBaseUrl, videos });
}

describe('parseIconicClassicsSnapshot', () => {
  it('keeps valid video entries and filters out malformed rows', () => {
    const validRow = {
      id: SYNTHETIC_VIDEO_ID,
      pubkey: SYNTHETIC_PUBKEY,
      created_at: 1371871069,
      kind: 34236,
      d_tag: 'synthetic-vine-1',
      title: 'Classic Loop',
      video_url: 'https://media.divine.video/example.mp4',
      platform: 'vine',
    };

    const parsed = parseIconicClassicsSnapshot(snapshotJson([
      validRow,
      null,
      'bad',
      { id: SYNTHETIC_VIDEO_ID, pubkey: SYNTHETIC_PUBKEY },
      { id: '', pubkey: SYNTHETIC_PUBKEY, video_url: 'https://media.divine.video/empty-id.mp4' },
      { ...validRow, tags: {} },
      { ...validRow, d_tag: '' },
    ]));

    expect(parsed).toEqual({ apiBaseUrl, videos: [validRow] });
  });

  it('returns null for inputs without a valid snapshot envelope', () => {
    expect(parseIconicClassicsSnapshot(null)).toBeNull();
    expect(parseIconicClassicsSnapshot(undefined)).toBeNull();
    expect(parseIconicClassicsSnapshot('{"videos":[]}')).toBeNull();
  });

  it('returns null for malformed JSON and accepts a d coordinate from tags', () => {
    expect(parseIconicClassicsSnapshot('[{invalid json}]')).toBeNull();
    const validRow = {
      id: SYNTHETIC_VIDEO_ID,
      pubkey: SYNTHETIC_PUBKEY,
      created_at: 1371871069,
      kind: 34236,
      tags: [['d', 'synthetic-vine-1']],
      video_url: 'https://media.divine.video/example.mp4',
    };
    expect(parseIconicClassicsSnapshot(snapshotJson([validRow]))).toEqual({ apiBaseUrl, videos: [validRow] });
  });
});

describe('getPreburnedIconicClassics', () => {
  it('safely returns an array even without a generated file on disk', () => {
    expect(Array.isArray(getPreburnedIconicClassics(apiBaseUrl))).toBe(true);
    expect(getPreburnedIconicClassics('https://other-api.example')).toEqual([]);
  });
});
