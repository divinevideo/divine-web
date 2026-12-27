import { expect, it } from 'vitest';

import { getOptimalVideoUrl } from './bandwidthTracker';

const hash = 'b'.repeat(64);

it('keeps external media on its original host when selecting a fallback', () => {
  const url = `https://media.example/clip.mp4?source=https://media.divine.video/${hash}`;
  expect(getOptimalVideoUrl(url, 'adaptive')).toBe(url);
});

it('does not speculatively fabricate HLS URLs from canonical MP4 blob URLs', () => {
  const url = `https://media.divine.video:443/${hash}.mp4`;
  expect(getOptimalVideoUrl(url, 'adaptive')).toBe(url);
  expect(getOptimalVideoUrl(`https://media.divine.video/${hash}`)).toBe(`https://media.divine.video/${hash}`);
});

it('selects quality variants when given an already-advertised Divine HLS manifest URL', () => {
  expect(getOptimalVideoUrl(`https://media.divine.video/${hash}/hls/master.m3u8`, '480p'))
    .toBe(`https://media.divine.video/${hash}/hls/stream_480p.m3u8`);
  expect(getOptimalVideoUrl(`https://media.divine.video/${hash}/hls/stream_480p.m3u8`, 'adaptive'))
    .toBe(`https://media.divine.video/${hash}/hls/master.m3u8`);
});
