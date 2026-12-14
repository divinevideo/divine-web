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

  it('rejects conflicting event hashes regardless of order', () => {
    const event = { tags: [['imeta', `url ${url}`], ['x', hash], ['x', 'a'.repeat(64)]] };
    expect(archiveMediaHash({ event }, url)).toBeUndefined();
  });

  it('does not borrow a sole different rendition’s event-level hash', () => {
    const event = { tags: [tagged, ['x', hash]] };
    expect(archiveMediaHash({ event, stats: { sha256: hash } }, url)).toBeUndefined();
  });

  it('reads the playback URL as a URL, including its default HTTPS port', () => {
    const media = `https://media.divine.video:443/${hash}/720p.mp4?download=1`;
    const event = { tags: [['imeta', `url ${media}`]] };
    expect(archiveMediaHash({ event }, media)).toBe(hash);
  });

  it('withholds an unrecognized Divine media path even with a summary hash', () => {
    const media = 'https://media.divine.video/unknown.mp4';
    const event = { tags: [['imeta', `url ${media}`]] };
    expect(archiveMediaHash({ event, stats: { sha256: hash } }, media)).toBeUndefined();
  });

  it.each(['', ' ', '  '])('withholds a conflicting hash for equivalent Divine URLs (%j)', (padding) => {
    const media = `https://media.divine.video/${'c'.repeat(64)}/720p.mp4`;
    const event = { tags: [['imeta', `url ${media}${padding}`, `x ${hash}`]] };
    expect(archiveMediaHash({ event }, media + padding)).toBeUndefined();
    expect(archiveMediaHash({ event }, media)).toBeUndefined();
  });
});
