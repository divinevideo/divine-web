import { describe, expect, it } from 'vitest';
import { renderEmbedPage } from './embedPage.js';
import { transformVideoApiResponse } from './videoMetadata.js';

describe('renderEmbedPage', () => {
  it('renders a <video> with autoplay loop muted playsinline', () => {
    const html = renderEmbedPage({
      videoUrl: 'https://media.divine.video/x.mp4',
      mime: 'video/mp4',
      poster: 'https://media.divine.video/x.jpg',
      title: 'My Video',
    });
    expect(html).toContain('<video');
    expect(html).toContain('autoplay');
    expect(html).toContain('loop');
    expect(html).toContain('muted');
    expect(html).toContain('playsinline');
    expect(html).toContain('src="https://media.divine.video/x.mp4"');
    expect(html).toContain('type="video/mp4"');
    expect(html).toContain('poster="https://media.divine.video/x.jpg"');
  });

  it('plays the 720p rendition first and falls back to the original Divine blob', () => {
    const original = `https://media.divine.video/${'d'.repeat(64)}`;
    const html = renderEmbedPage({ videoUrl: original, mime: 'video/webm', poster: null, title: 'X' });

    const sources = [...html.matchAll(/<source src="([^"]+)" type="([^"]+)"/g)]
      .map((match) => [match[1], match[2]]);
    expect(sources).toEqual([[`${original}/720p.mp4`, 'video/mp4'], [original, 'video/webm']]);
  });

  it('omits poster attribute when none is provided', () => {
    const html = renderEmbedPage({
      videoUrl: 'https://media.divine.video/x.mp4',
      mime: 'video/mp4',
      poster: null,
      title: 'X',
    });
    expect(html).not.toContain('poster=');
  });

  it('escapes HTML in title and URLs', () => {
    const html = renderEmbedPage({
      videoUrl: 'https://media.divine.video/x.mp4?a="><script>',
      mime: 'video/mp4',
      poster: '',
      title: '<script>alert(1)</script>',
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain(`?a="><script>`);
    expect(html).toContain('&lt;script&gt;');
  });

  it('renders a fallback message when no videoUrl is given', () => {
    const html = renderEmbedPage({ videoUrl: null, mime: null, poster: null, title: 'X' });
    expect(html).not.toContain('<video');
    expect(html).toMatch(/video unavailable/i);
  });

  it('defaults mime to video/mp4 when not provided', () => {
    const html = renderEmbedPage({
      videoUrl: 'https://media.divine.video/x.mp4',
      mime: null,
      poster: null,
      title: 'X',
    });
    expect(html).toContain('type="video/mp4"');
  });

  it('uses the title as the document title', () => {
    const html = renderEmbedPage({
      videoUrl: 'https://media.divine.video/x.mp4',
      mime: 'video/mp4',
      poster: null,
      title: 'Hello world',
    });
    expect(html).toContain('<title>Hello world</title>');
  });

  it('does not advertise an external MP4 as HLS when an alternate imeta carries an HLS MIME type', () => {
    const meta = transformVideoApiResponse({
      event: {
        id: 'embed-mp4-hls',
        pubkey: 'a'.repeat(64),
        kind: 34236,
        created_at: 1700000000,
        content: '',
        tags: [
          ['title', 'External clip'],
          ['imeta', 'url https://external.example/clip.mp4'],
          [
            'imeta',
            'url https://external.example/stream.m3u8',
            'm application/vnd.apple.mpegurl',
            `x ${'f'.repeat(64)}`,
            'image https://external.example/poster.jpg',
          ],
        ],
      },
      stats: {},
    });

    expect(meta?.videoUrl).toBe('https://external.example/clip.mp4');
    expect(meta?.videoMime).toBeNull();
    expect(meta?.sha256).toBeNull();

    const html = renderEmbedPage({
      videoUrl: meta?.videoUrl,
      mime: meta?.videoMime,
      poster: meta?.thumbnail,
      title: meta?.title,
    });

    expect(html).toContain('<source src="https://external.example/clip.mp4" type="video/mp4">');
    expect(html).not.toContain('application/vnd.apple.mpegurl');
  });
});
