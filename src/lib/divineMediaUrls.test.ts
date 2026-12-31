// ABOUTME: Tests for picking the playback URL of Divine-hosted videos
// ABOUTME: Covers advertised-only renditions and HLS, their fallback order and the unavailable-rendition memory

import { afterEach, describe, expect, it, vi } from 'vitest';
import { bandwidthTracker } from './bandwidthTracker';
import {
  buildPlaybackUrls,
  getInitialHlsUrl,
  getProgressive480pUrl,
  getProgressive720pUrl,
  isHlsUnavailable,
  markHlsUnavailable,
  markProgressiveUnavailable,
} from './divineMediaUrls';
import type { ParsedVideoData } from '@/types/video';

const hashOf = (char: string) => char.repeat(64);

describe('getInitialHlsUrl', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts a long video on its advertised HLS playlist unchanged, even on a slow connection', () => {
    vi.spyOn(bandwidthTracker, 'getTier').mockReturnValue('low');
    const original = `https://media.divine.video/${hashOf('9')}`;
    const video = {
      videoUrl: original,
      hlsUrl: `${original}/hls/master.m3u8`,
      duration: 90,
      isVineMigrated: false,
    } as ParsedVideoData;

    expect(getInitialHlsUrl(video)).toBe(`${original}/hls/master.m3u8`);
  });

  it('plays a long video without an advertised HLS playlist as MP4', () => {
    const video = {
      videoUrl: `https://media.divine.video/${hashOf('9')}`,
      duration: 90,
      isVineMigrated: false,
    } as ParsedVideoData;

    expect(getInitialHlsUrl(video)).toBeUndefined();
  });
});

describe('getProgressive720pUrl', () => {
  it('returns the 720p MP4 for an original Divine blob URL', () => {
    expect(getProgressive720pUrl(`https://media.divine.video/${hashOf('a')}`))
      .toBe(`https://media.divine.video/${hashOf('a')}/720p.mp4`);
  });

  it('ignores the file extension of the original blob', () => {
    expect(getProgressive720pUrl(`https://media.divine.video/${hashOf('b')}.mp4`))
      .toBe(`https://media.divine.video/${hashOf('b')}/720p.mp4`);
  });

  it('normalizes an upper-case hash', () => {
    expect(getProgressive720pUrl(`https://media.divine.video/${hashOf('C')}`))
      .toBe(`https://media.divine.video/${hashOf('c')}/720p.mp4`);
  });

  it.each([
    ['another host', `https://cdn.example.com/${hashOf('d')}`],
    ['a path that is not a blob hash', 'https://media.divine.video/test-video.mp4'],
    ['a rendition URL', `https://media.divine.video/${hashOf('d')}/480p.mp4`],
    ['an HLS URL', `https://media.divine.video/${hashOf('d')}/hls/master.m3u8`],
    ['an invalid URL', 'not a url'],
  ])('returns undefined for %s', (_, url) => {
    expect(getProgressive720pUrl(url)).toBeUndefined();
  });
});

describe('buildPlaybackUrls', () => {
  it('plays the canonical MP4 immediately without speculatively prepending 720p when unadvertised', () => {
    const original = `https://media.divine.video/${hashOf('e')}`;

    expect(buildPlaybackUrls(original, ['https://mirror.example.com/e.mp4'])).toEqual([
      original,
      'https://mirror.example.com/e.mp4',
    ]);
  });

  it('plays the 720p MP4 first when explicitly confirmed by server paths or advertised in fallbacks', () => {
    const original = `https://media.divine.video/${hashOf('e')}`;

    expect(buildPlaybackUrls(original, ['https://mirror.example.com/e.mp4'], {
      confirmedPaths: new Set([`/${hashOf('e')}/720p.mp4`]),
    })).toEqual([
      `${original}/720p.mp4`,
      original,
      'https://mirror.example.com/e.mp4',
    ]);

    expect(buildPlaybackUrls(original, [`${original}/720p.mp4`, 'https://mirror.example.com/e.mp4'])).toEqual([
      `${original}/720p.mp4`,
      original,
      'https://mirror.example.com/e.mp4',
    ]);
  });

  it('keeps non-Divine sources unchanged', () => {
    expect(buildPlaybackUrls('https://cdn.example.com/video.mp4', ['https://cdn.example.com/fallback.mp4']))
      .toEqual(['https://cdn.example.com/video.mp4', 'https://cdn.example.com/fallback.mp4']);
  });

  it('plays the canonical MP4 for migrated Vine archive clips when 480p is not advertised, and prefers 480p when confirmed', () => {
    const original = `https://media.divine.video/${hashOf('7')}`;

    expect(getProgressive480pUrl(original)).toBe(`${original}/480p.mp4`);
    expect(buildPlaybackUrls(original, ['https://mirror.example.com/v.mp4'], { isVineMigrated: true }))
      .toEqual([original, 'https://mirror.example.com/v.mp4']);
    expect(buildPlaybackUrls(original, ['https://mirror.example.com/v.mp4'], {
      isVineMigrated: true,
      confirmedPaths: new Set([`/${hashOf('7')}/480p.mp4`]),
    })).toEqual([`${original}/480p.mp4`, original, 'https://mirror.example.com/v.mp4']);
  });

  it('skips a confirmed 480p MP4 for a migrated archive clip after it failed, until the failure expires', () => {
    const original = `https://media.divine.video/${hashOf('8')}`;
    const confirmed = new Set([`/${hashOf('8')}/480p.mp4`]);
    const failedAt = 2_000_000;

    markProgressiveUnavailable(`${original}/480p.mp4`, failedAt);

    expect(buildPlaybackUrls(original, [], { isVineMigrated: true, confirmedPaths: confirmed, now: failedAt + 60_000 }))
      .toEqual([original]);
    expect(buildPlaybackUrls(original, [], { isVineMigrated: true, confirmedPaths: confirmed, now: failedAt + 11 * 60_000 }))
      .toEqual([`${original}/480p.mp4`, original]);
  });

  it('drops duplicate URLs', () => {
    const original = `https://media.divine.video/${hashOf('f')}`;

    expect(buildPlaybackUrls(original, [original])).toEqual([original]);
  });

  it('returns only the fallbacks when there is no source', () => {
    expect(buildPlaybackUrls(undefined, ['https://cdn.example.com/fallback.mp4']))
      .toEqual(['https://cdn.example.com/fallback.mp4']);
  });

  it('skips an advertised fallback rendition after it failed, until the failure expires', () => {
    const original = `https://media.divine.video/${hashOf('5')}`;
    const rendition = `${original}/480p.mp4`;
    const failedAt = 3_000_000;

    markProgressiveUnavailable(rendition, failedAt);

    expect(buildPlaybackUrls(original, [rendition], { now: failedAt + 60_000 })).toEqual([original]);
    expect(buildPlaybackUrls(original, [rendition], { now: failedAt + 11 * 60_000 }))
      .toEqual([original, rendition]);
  });

  it('skips a confirmed 720p MP4 after it failed, until the failure expires', () => {
    const original = `https://media.divine.video/${hashOf('1')}`;
    const confirmed = new Set([`/${hashOf('1')}/720p.mp4`]);
    const failedAt = 1_000_000;

    markProgressiveUnavailable(`${original}/720p.mp4`, failedAt);

    expect(buildPlaybackUrls(original, [], { confirmedPaths: confirmed, now: failedAt + 60_000 })).toEqual([original]);
    expect(buildPlaybackUrls(original, [], { confirmedPaths: confirmed, now: failedAt + 11 * 60_000 }))
      .toEqual([`${original}/720p.mp4`, original]);
  });

  it('only skips the 720p MP4 of the video whose rendition failed', () => {
    const failed = `https://media.divine.video/${hashOf('2')}`;
    const other = `https://media.divine.video/${hashOf('3')}`;

    markProgressiveUnavailable(`${failed}/720p.mp4`);

    expect(buildPlaybackUrls(other, [], { confirmedPaths: new Set([`/${hashOf('3')}/720p.mp4`]) }))
      .toEqual([`${other}/720p.mp4`, other]);
  });

  it('ignores failures reported for URLs that are not 720p renditions', () => {
    const original = `https://media.divine.video/${hashOf('4')}`;

    markProgressiveUnavailable(original);

    expect(buildPlaybackUrls(original, [], { confirmedPaths: new Set([`/${hashOf('4')}/720p.mp4`]) }))
      .toEqual([`${original}/720p.mp4`, original]);
  });
});

describe('unavailable HLS playlists', () => {
  const playlist = (char: string, name = 'master') => `https://media.divine.video/${hashOf(char)}/hls/${name}.m3u8`;

  it('remembers a playlist for ten minutes', () => {
    markHlsUnavailable(playlist('1'), 0);

    expect(isHlsUnavailable(playlist('1'), 10 * 60 * 1000 - 1)).toBe(true);
    expect(isHlsUnavailable(playlist('1'), 10 * 60 * 1000)).toBe(false);
  });

  it('ignores the query string', () => {
    markHlsUnavailable(`${playlist('2')}?a=1`, 0);

    expect(isHlsUnavailable(playlist('2'), 0)).toBe(true);
  });

  // The server can refuse master.m3u8 and still serve stream_480p.m3u8.
  it('does not carry over to another playlist of the same video', () => {
    markHlsUnavailable(playlist('3'), 0);

    expect(isHlsUnavailable(playlist('3', 'stream_480p'), 0)).toBe(false);
  });

  it.each([
    ['another host', `https://media-bunny.divine.video/${hashOf('4')}/hls/master.m3u8`],
    ['an MP4', `https://media.divine.video/${hashOf('4')}/480p.mp4`],
    ['an invalid URL', 'not a url'],
    ['no URL', undefined],
  ])('ignores %s', (_, url) => {
    if (url) markHlsUnavailable(url, 0);

    expect(isHlsUnavailable(url, 0)).toBe(false);
  });
});

it('unifies only exact public MP4 originals for preload and playback', () => {
  const base = `https://media.divine.video/${hashOf('a')}`;
  const alias = base + '.mp4';
  const distinct = [alias + '?token=fixture', alias + '#t=5', base + '/480p.mp4',
    alias.replace('media.divine.video', 'example.org')];
  expect(buildPlaybackUrls(alias, [base, ...distinct], { canonicalizeOriginal: true }))
    .toEqual([base, ...distinct]);
  expect(buildPlaybackUrls(alias)).toEqual([alias]);
});
