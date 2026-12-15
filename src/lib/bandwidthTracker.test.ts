import { expect, it } from 'vitest';

import { getOptimalVideoUrl } from './bandwidthTracker';

const hash = 'b'.repeat(64);

it('keeps external media on its original host when selecting a fallback', () => {
  const url = `https://media.example/clip.mp4?source=https://media.divine.video/${hash}`;
  expect(getOptimalVideoUrl(url, 'adaptive')).toBe(url);
});

it('uses the normalized Divine playback URL for adaptive fallback', () => {
  expect(getOptimalVideoUrl(`https://media.divine.video:443/${hash}.mp4`, 'adaptive'))
    .toBe(`https://media.divine.video/${hash}/hls/master.m3u8`);
});
