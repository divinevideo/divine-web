import { describe, expect, it } from 'vitest';

import {
  ICONIC_CLASSICS_LIST,
  getIconicClassicsListConfig,
} from '@/config/iconicClassics';
import {
  getPreburnedIconicClassics,
  parseIconicClassicsPayload,
} from '@/data/iconicClassics';

const SYNTHETIC_PUBKEY = '11'.repeat(32);
const SYNTHETIC_VIDEO_ID = '22'.repeat(32);
const SYNTHETIC_OVERRIDE_PUBKEY = '33'.repeat(32);

describe('iconicClassics config', () => {
  it('returns the default Divine HQ curated list coordinate', () => {
    const config = getIconicClassicsListConfig({});
    expect(config).toEqual(ICONIC_CLASSICS_LIST);
    expect(config.kind).toBe(30005);
    expect(config.pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(config.dTag.length).toBeGreaterThan(0);
  });

  it('respects explicit env overrides for pubkey and d-tag', () => {
    const config = getIconicClassicsListConfig({
      VITE_ICONIC_CLASSICS_PUBKEY: SYNTHETIC_OVERRIDE_PUBKEY,
      VITE_ICONIC_CLASSICS_DTAG: 'custom-iconic-list',
    });

    expect(config).toEqual({
      pubkey: SYNTHETIC_OVERRIDE_PUBKEY,
      dTag: 'custom-iconic-list',
      kind: 30005,
    });
  });

  it('ignores blank or malformed pubkey overrides', () => {
    const config = getIconicClassicsListConfig({
      VITE_ICONIC_CLASSICS_PUBKEY: 'not-a-hex-pubkey',
      VITE_ICONIC_CLASSICS_DTAG: '   ',
    });

    expect(config).toEqual(ICONIC_CLASSICS_LIST);
  });
});

describe('parseIconicClassicsPayload', () => {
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

    const parsed = parseIconicClassicsPayload([
      validRow,
      null,
      'bad',
      { id: SYNTHETIC_VIDEO_ID, pubkey: SYNTHETIC_PUBKEY },
      { id: '', pubkey: SYNTHETIC_PUBKEY, video_url: 'https://media.divine.video/empty-id.mp4' },
    ]);

    expect(parsed).toEqual([validRow]);
  });

  it('returns an empty array for non-array inputs', () => {
    expect(parseIconicClassicsPayload(null)).toEqual([]);
    expect(parseIconicClassicsPayload(undefined)).toEqual([]);
    expect(parseIconicClassicsPayload({ videos: [] })).toEqual([]);
  });
});

describe('getPreburnedIconicClassics', () => {
  it('safely returns an array even without a generated file on disk', () => {
    expect(Array.isArray(getPreburnedIconicClassics())).toBe(true);
  });
});
