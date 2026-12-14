import { describe, expect, it } from 'vitest';

import { archiveMediaHash } from './archiveMedia';

describe('archiveMediaHash', () => {
  const hash = 'b'.repeat(64);
  const url = 'https://media.example/clip.mp4';
  const tagged = ['imeta', 'url https://media.example/other.webm', `x ${hash}`];

  it('does not use a different rendition’s hash for the chosen URL', () => {
    const event = { tags: [tagged, ['imeta', `url ${url}`]] };
    expect(archiveMediaHash({ event, stats: { sha256: hash } }, url)).toBeUndefined();
  });

  it('recognizes the chosen rendition’s own hash', () => {
    const event = { tags: [tagged, ['imeta', `url ${url}`, `x ${hash}`]] };
    expect(archiveMediaHash({ event }, url)).toBe(hash);
  });

  it('matches a split key/value imeta rendition', () => {
    const event = { tags: [tagged, ['imeta', 'url', url, 'x', hash]] };
    expect(archiveMediaHash({ event }, url)).toBe(hash);
  });

  it('withholds a conflicting hash for a Divine media URL', () => {
    const media = `https://media.divine.video/${'c'.repeat(64)}/720p.mp4`;
    const event = { tags: [['imeta', `url ${media}`, `x ${hash}`]] };
    expect(archiveMediaHash({ event }, media)).toBeUndefined();
  });
});
