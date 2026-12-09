import { describe, expect, it } from 'vitest';
import { getPreferredEdgeVideoUrl, isVineMigratedVideo } from './mediaUrls.js';

const HASH = 'a'.repeat(64);
const BLOB_URL = `https://media.divine.video/${HASH}`;
const BLOB_MP4_URL = `https://media.divine.video/${HASH}.mp4`;

describe('isVineMigratedVideo', () => {
  it('detects classics feed and Vine metadata markers', () => {
    expect(isVineMigratedVideo({}, 'classics')).toBe(true);
    expect(isVineMigratedVideo({ platform: 'vine' }, 'trending')).toBe(true);
    expect(isVineMigratedVideo({ classic: true }, 'trending')).toBe(true);
    expect(isVineMigratedVideo({ tags: [['platform', 'vine']] }, 'trending')).toBe(true);
    expect(isVineMigratedVideo({ tags: [['origin', 'Vine']] }, 'trending')).toBe(true);
    expect(isVineMigratedVideo({ platform: 'divine' }, 'trending')).toBe(false);
  });
});

describe('getPreferredEdgeVideoUrl', () => {
  it('picks 480p.mp4 for classics / Vine-migrated media.divine.video blobs with original fallback', () => {
    expect(getPreferredEdgeVideoUrl({ video_url: BLOB_URL, platform: 'vine' })).toEqual({
      preferredUrl: `https://media.divine.video/${HASH}/480p.mp4`,
      fallbackUrl: BLOB_URL,
    });

    expect(getPreferredEdgeVideoUrl({ video_url: BLOB_MP4_URL }, { feedType: 'classics' })).toEqual({
      preferredUrl: `https://media.divine.video/${HASH}/480p.mp4`,
      fallbackUrl: BLOB_MP4_URL,
    });
  });

  it('picks 720p.mp4 for modern media.divine.video blobs with original fallback', () => {
    expect(getPreferredEdgeVideoUrl({ video_url: BLOB_URL }, { feedType: 'trending' })).toEqual({
      preferredUrl: `https://media.divine.video/${HASH}/720p.mp4`,
      fallbackUrl: BLOB_URL,
    });
  });

  it('matches the player’s 480p rendition for an origin-tag-only Vine clip', () => {
    expect(getPreferredEdgeVideoUrl({
      video_url: BLOB_URL,
      tags: [['origin', 'vine']],
    }, { feedType: 'trending' })).toEqual({
      preferredUrl: `https://media.divine.video/${HASH}/480p.mp4`,
      fallbackUrl: BLOB_URL,
    });
  });

  it('leaves existing renditions and non-Divine URLs untouched', () => {
    const existingRendition = `https://media.divine.video/${HASH}/480p.mp4`;
    expect(getPreferredEdgeVideoUrl({ video_url: existingRendition })).toEqual({
      preferredUrl: existingRendition,
      fallbackUrl: existingRendition,
    });

    const externalUrl = 'https://cdn.example.com/clip.mp4';
    expect(getPreferredEdgeVideoUrl({ videoUrl: externalUrl })).toEqual({
      preferredUrl: externalUrl,
      fallbackUrl: externalUrl,
    });
  });

  it('returns empty strings when no video URL is present', () => {
    expect(getPreferredEdgeVideoUrl({})).toEqual({
      preferredUrl: '',
      fallbackUrl: '',
    });
  });
});
