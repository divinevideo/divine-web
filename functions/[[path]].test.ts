import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { onRequest } from './[[path]]';
import { DISCOVERY_DESCRIPTION } from '../src/lib/discoveryMeta';

const INDEX_HTML = readFileSync('index.html', 'utf8');
const SHELL_META = new DOMParser().parseFromString(INDEX_HTML, 'text/html');
const SHELL_TITLE = SHELL_META.title;
const OLD_BLOB_HASH = '9'.repeat(64);
const ARCHIVE_EVENT_ID = 'a'.repeat(64);

describe('functions/[[path]]', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

      if (url === `https://moderation-api.divine.video/check-result/${OLD_BLOB_HASH}`) {
        return Response.json({ sha256: OLD_BLOB_HASH, moderated: true, action: 'SAFE', status: 'safe', needs_review: false, quarantined: false, blocked: false, age_restricted: false });
      }
      if (url.endsWith('/index.html')) {
        return new Response(INDEX_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        });
      }

      if (
        url.includes('/api/videos/abc123')
        || url.endsWith('/api/videos/legacy12345')
        || url.endsWith('/api/videos/legacy%3Ftitle')
        || url.endsWith(`/api/videos/${ARCHIVE_EVENT_ID}`)
      ) {
        return new Response(JSON.stringify({
          event: {
            id: url.includes('/api/videos/abc123') ? 'abc123' : ARCHIVE_EVENT_ID,
            content: '',
            tags: [
              ['d', 'nostr-address'],
              ['origin', 'vine', 'legacy12345'],
              ['title', 'Bangkok rooftop'],
              ['summary', 'Skyline views over Bangkok'],
              ['imeta', `url https://media.divine.video/${OLD_BLOB_HASH}.mp4`, 'm video/mp4', 'image https://media.divine.video/abc123.jpg', 'dim 1080x1080'],
            ],
          },
          stats: {
            author_name: 'TravelTelly',
            sha256: OLD_BLOB_HASH, moderation_labels: [],
          },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.includes('/api/videos/old-blob')) {
        return new Response(JSON.stringify({
          event: {
            id: 'old-blob',
            content: 'Clip',
            created_at: 1_700_000_000,
            tags: [
              ['imeta', `url https://media.divine.video/${OLD_BLOB_HASH}`, 'm video/webm', 'dim 1080x1920'],
            ],
          },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.includes('/api/videos/blank-title')) {
        return new Response(JSON.stringify({
          event: {
            id: 'blank-title',
            content: 'Choo choo!\n\nInspired by nostr:npub15l5atkgtzladdezjdnjc7zhej7uvzjpxaj7mctpe2hnwyk85qqxqjuecgm',
            tags: [
              ['title', ''],
              ['summary', 'Choo choo!'],
              ['alt', ''],
              ['imeta', 'url https://media.divine.video/blank-title.mp4', 'm video/mp4', 'image https://media.divine.video/blank-title.jpg'],
            ],
          },
          stats: {
            author_name: 'The Wall!',
          },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.includes('/api/users/076c979382b90f5d3a2b21f95e1ee86b6033f14c92e79b7fad3fe1f1073f4886')) {
        return new Response(JSON.stringify({
          pubkey: '076c979382b90f5d3a2b21f95e1ee86b6033f14c92e79b7fad3fe1f1073f4886',
          profile: {
            name: '',
            display_name: 'The Wall!',
            about: 'How can you have any pudding if you have not eaten your meat? ',
            picture: 'https://media.divine.video/545aff83f83b4643f340747213e86520fac83596f899e8ea3117e0aa8b260f7b',
          },
          stats: {
            video_count: 125,
          },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.includes('/.well-known/nostr.json?name=jalcine')) {
        return new Response(JSON.stringify({
          names: {
            jalcine: '076c979382b90f5d3a2b21f95e1ee86b6033f14c92e79b7fad3fe1f1073f4886',
          },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.includes('/api/categories')) {
        return new Response(JSON.stringify([
          { name: 'dance', video_count: 895 },
          { name: 'music', video_count: 1812 },
        ]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response('not found', { status: 404 });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['/video/abc123', '/video/abc123/'])('injects playable social metadata for %s', async (path) => {
    const response = await onRequest({
      request: new Request(`https://divine.video${path}`),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('Location')).toBeNull();
    expect(html).toContain('<title>Bangkok rooftop</title>');
    expect(html).toContain('property="og:url" content="https://divine.video/video/abc123"');
    expect(html).toContain('property="og:type" content="video.other"');
    expect(html).toContain('property="og:title" content="Bangkok rooftop"');
    expect(html).toContain('property="og:description" content="Skyline views over Bangkok"');
    expect(html).toContain('property="og:image" content="https://media.divine.video/abc123.jpg"');
    expect(html).toContain(`property="og:video" content="https://media.divine.video/${OLD_BLOB_HASH}.mp4"`);
    expect(html).toContain('property="og:video:type" content="video/mp4"');
    expect(html).toContain('name="twitter:card" content="player"');
    expect(html).toContain('name="twitter:player" content="https://divine.video/embed/abc123"');
    expect(html).toContain('property="og:video:width" content="1080"');
    expect(html).toContain('property="og:video:height" content="1080"');
    expect(html).toContain('name="twitter:player:width" content="1080"');
    expect(html).toContain('name="twitter:player:height" content="1080"');
    expect(html).toContain('name="twitter:title" content="Bangkok rooftop"');
    expect(html).toContain('rel="alternate" type="application/json+oembed"');
    expect(html).toContain('href="https://relay.divine.video/api/oembed?url=https%3A%2F%2Fdivine.video%2Fvideo%2Fabc123"');
  });

  it.each(['/v/legacy12345', '/v/legacy12345/', '/v/%6Cegacy12345/', '/v/legacy%3Ftitle'])(
    'injects the video preview and a canonical archive link at %s',
    async (path) => {
      const response = await onRequest({
        request: new Request(`https://divine.video${path}?utm_source=archive`),
        next: async () => new Response('not found', { status: 404 }),
        env: {},
      });

      const html = await response.text();
      expect(response.status).toBe(200);
      expect(response.headers.get('Location')).toBeNull();
      expect(html).toContain('<title>Bangkok rooftop</title>');
      const canonicalUrl = `https://divine.video${path.replace(/\/$/, '')}`;
      expect(html).toContain(`property="og:url" content="${canonicalUrl}"`);
      expect(html).toContain(`rel="canonical" href="${canonicalUrl}"`);
      expect(html).toContain('property="og:type" content="video.other"');
      expect(html).toContain('property="og:description" content="Skyline views over Bangkok"');
      expect(html).toContain('property="og:image" content="https://media.divine.video/abc123.jpg"');
      expect(html).toContain('property="og:image:alt" content="Bangkok rooftop"');
      expect(html).toContain(`property="og:video" content="https://media.divine.video/${OLD_BLOB_HASH}.mp4"`);
      expect(html).toContain('name="twitter:card" content="player"');
      expect(html).toContain(`name="twitter:player" content="https://divine.video/embed/${ARCHIVE_EVENT_ID}"`);
      expect(html).not.toContain('application/json+oembed');
    },
  );

  it('ignores ?author= on an archive link, which names the original clip', async () => {
    const response = await onRequest({
      request: new Request(`https://divine.video/v/legacy12345?author=${'c'.repeat(64)}`),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();
    expect(html).toContain('<title>Bangkok rooftop</title>');
    expect(html).toContain('rel="canonical" href="https://divine.video/v/legacy12345"');
  });

  it('points the archive canonical link at divine.video from any host', async () => {
    const response = await onRequest({
      request: new Request('https://preview.pages.dev/v/legacy12345'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();
    // The app and Fastly both declare this origin for /v/ pages.
    expect(html).toContain('rel="canonical" href="https://divine.video/v/legacy12345"');
    expect(html).toContain('property="og:url" content="https://divine.video/v/legacy12345"');
    expect(html).not.toContain('preview.pages.dev/v/');
  });

  it.each(['ordinary-d', ARCHIVE_EVENT_ID])('serves ordinary embeds without an archive hash (%s)', async (identifier) => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      event: { id: ARCHIVE_EVENT_ID, tags: [['d', 'ordinary-d'], ['imeta', 'url https://media.example/ordinary.mp4']] },
      stats: {},
    }));
    const response = await onRequest({
      request: new Request(`https://divine.video/embed/${identifier}`),
      next: async () => new Response(null, { status: 404 }),
      env: {},
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('https://media.example/ordinary.mp4');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps player cards and embeds for an unscanned archive clip', async () => {
    const baseFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith(`/check-result/${OLD_BLOB_HASH}`)) {
        return Response.json({ sha256: OLD_BLOB_HASH, status: 'unknown', moderated: false, blocked: false, age_restricted: false });
      }
      return baseFetch(input, init);
    });
    const request = (path: string) => onRequest({
      request: new Request(`https://divine.video${path}`),
      next: async () => new Response(null, { status: 404 }),
      env: {},
    });
    for (const path of ['/v/legacy12345', `/video/${ARCHIVE_EVENT_ID}`]) {
      const html = await (await request(path)).text();
      expect(html).toContain('name="twitter:card" content="player"');
      expect(html).toContain('https://media.divine.video/abc123.jpg');
    }
    const embed = await request(`/embed/${ARCHIVE_EVENT_ID}`);
    expect(embed.status).toBe(200);
    expect(await embed.text()).toContain(`https://media.divine.video/${OLD_BLOB_HASH}.mp4`);
  });

  it.each(['age', 'unavailable', 'conflict', 'quarantine'])('covers archive media for the %s blob result', async (result) => {
    const sha256 = 'e'.repeat(64);
    const withheld = result === 'conflict' ? sha256 : 'media.example/clip';
    const media = result === 'conflict'
      ? ['imeta', `url https://media.divine.video/${sha256}.mp4 `, `x ${'a'.repeat(64)}`]
      : ['imeta', 'url https://media.example/clip.mp4', 'image https://media.example/clip.jpg'];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/index.html')) return new Response(INDEX_HTML);
      if (url === `https://moderation-api.divine.video/check-result/${sha256}`) {
        if (result === 'unavailable') return new Response(null, { status: 503 });
        const action = result === 'age' ? 'AGE_RESTRICTED' : 'QUARANTINE';
        return Response.json({
          sha256, moderated: true, action, status: action.toLowerCase(),
          age_restricted: result === 'age', blocked: false,
          quarantined: result === 'quarantine', needs_review: result !== 'age',
        });
      }
      return Response.json({
        event: { id: ARCHIVE_EVENT_ID, tags: [['platform', 'vine'], media] },
        stats: { sha256, moderation_labels: [] },
      });
    }));
    const request = (path: string) => onRequest({
      request: new Request(`https://divine.video${path}`),
      next: async () => new Response(null, { status: 404 }),
      env: {},
    });
    expect(await (await request('/v/classic')).text()).not.toContain(withheld);
    expect(await (await request(`/video/${ARCHIVE_EVENT_ID}`)).text()).not.toContain(withheld);
    const embed = await request(`/embed/${ARCHIVE_EVENT_ID}`);
    expect(embed.status).toBe(404);
    expect(embed.headers.get('cache-control')).toBe('no-store');
  });

  it.each(['QUARANTINE', 'SAFE'])('applies a %s blob answer to an age-labelled archive clip', async (action) => {
    const sha256 = 'f'.repeat(64);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/index.html')) return new Response(INDEX_HTML);
      if (url === `https://moderation-api.divine.video/check-result/${sha256}`) {
        return Response.json({
          sha256, moderated: true, action, status: action.toLowerCase(),
          blocked: false, quarantined: action === 'QUARANTINE', age_restricted: false,
          needs_review: action === 'QUARANTINE',
        });
      }
      return Response.json({
        event: {
          id: ARCHIVE_EVENT_ID,
          content: 'Labelled classic',
          tags: [
            ['platform', 'vine'],
            ['title', 'Labelled classic'],
            ['l', 'nudity', 'content-warning'],
            ['imeta', 'url https://media.example/labelled.mp4', 'image https://media.example/labelled.jpg'],
          ],
        },
        stats: { sha256, moderation_labels: [] },
      });
    }));
    for (const path of ['/v/labelled', `/video/${ARCHIVE_EVENT_ID}`]) {
      const html = await (await onRequest({
        request: new Request(`https://divine.video${path}`),
        next: async () => new Response(null, { status: 404 }),
        env: {},
      })).text();
      expect(html.includes('Labelled classic')).toBe(action === 'SAFE');
      expect(html).not.toContain('media.example/labelled');
    }
  });

  it.each(['age', 'warning', 'wrong event', 'conflicting hash'])('withholds /v/ media when the exact event adds a restriction or differs (%s)', async reason => {
    const restrictedEventId = 'e'.repeat(64);
    const baseFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/videos/legacy-stale-mod')) {
        return new Response(JSON.stringify({
          event: {
            id: restrictedEventId,
            content: 'Stale unflagged alias',
            tags: [
              ['d', 'stale-mod-d'],
              ['title', 'Stale unflagged alias'],
              ['imeta', `url https://media.divine.video/${OLD_BLOB_HASH}.mp4`, 'm video/mp4', 'image https://media.divine.video/secret.jpg'],
            ],
          },
          stats: {},
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith(`/api/videos/${restrictedEventId}`)) {
        return new Response(JSON.stringify({
          event: {
            id: reason === 'wrong event' ? 'f'.repeat(64) : restrictedEventId,
            content: 'Restricted exact event',
            tags: [
              ['d', 'stale-mod-d'],
              ['title', 'Restricted exact event'],
              ...(reason === 'warning' ? [['content-warning']] : []),
              ['imeta', `url https://media.divine.video/${OLD_BLOB_HASH}.mp4`, 'm video/mp4', 'image https://media.divine.video/secret.jpg'],
            ],
          },
          stats: { sha256: reason === 'conflicting hash' ? 'b'.repeat(64) : OLD_BLOB_HASH },
          age_restricted: reason === 'age',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return baseFetch(input, init);
    });

    const response = await onRequest({
      request: new Request('https://divine.video/v/legacy-stale-mod'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).not.toContain('https://media.divine.video/secret.jpg');
    expect(html).not.toContain(`https://media.divine.video/${OLD_BLOB_HASH}.mp4`);
    expect(html).not.toContain('name="twitter:card" content="player"');
  });

  it('returns 404 from /embed/ when an archive alias resolves to a removed or age-restricted exact event', async () => {
    const removedEventId = 'd'.repeat(64);
    const restrictedEventId = 'e'.repeat(64);
    const baseFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/videos/legacy-removed-embed')) {
        return new Response(JSON.stringify({
          event: {
            id: removedEventId,
            content: 'Removed alias',
            tags: [
              ['title', 'Removed alias'],
              ['imeta', 'url https://media.divine.video/removed.mp4', 'm video/mp4', 'image https://media.divine.video/removed.jpg'],
            ],
          },
          stats: {},
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith(`/api/videos/${removedEventId}`)) {
        return new Response('Gone', { status: 410 });
      }
      if (url.endsWith('/api/videos/legacy-restricted-embed')) {
        return new Response(JSON.stringify({
          event: {
            id: restrictedEventId,
            content: 'Stale unflagged embed alias',
            tags: [
              ['title', 'Stale unflagged embed alias'],
              ['imeta', 'url https://media.divine.video/secret-embed.mp4', 'm video/mp4', 'image https://media.divine.video/secret-embed.jpg'],
            ],
          },
          stats: {},
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith(`/api/videos/${restrictedEventId}`)) {
        return new Response(JSON.stringify({
          event: {
            id: restrictedEventId,
            content: 'Restricted exact event',
            tags: [
              ['title', 'Restricted exact event'],
              ['imeta', 'url https://media.divine.video/secret-embed.mp4', 'm video/mp4', 'image https://media.divine.video/secret-embed.jpg'],
            ],
          },
          stats: {},
          age_restricted: true,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return baseFetch(input, init);
    });

    const removedResponse = await onRequest({
      request: new Request('https://divine.video/embed/legacy-removed-embed'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });
    expect(removedResponse.status).toBe(404);
    expect(await removedResponse.text()).toBe('Video not found');

    const restrictedResponse = await onRequest({
      request: new Request('https://divine.video/embed/legacy-restricted-embed'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });
    expect(restrictedResponse.status).toBe(404);
    expect(await restrictedResponse.text()).toBe('Video not found');
  });

  it('keeps an encoded video identifier intact when the path has a trailing slash', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/video/legacy%3Ftitle/'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();
    expect(html).toContain('property="og:title" content="Bangkok rooftop"');
    expect(html).toContain('property="og:url" content="https://divine.video/video/legacy%3Ftitle"');
  });

  it('keeps direct unfurls on the original when rendition availability is unknown', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/video/old-blob'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();
    const original = `https://media.divine.video/${OLD_BLOB_HASH}`;

    expect(html).toContain(`property="og:video" content="${original}"`);
    expect(html).toContain(`property="og:video:secure_url" content="${original}"`);
    expect(html).toContain(`name="twitter:player:stream" content="${original}"`);
  });

  it('embeds the 720p rendition with the original as fallback', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/embed/old-blob'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();
    const sources = [...html.matchAll(/<source src="([^"]+)" type="([^"]+)"/g)]
      .map((match) => [match[1], match[2]]);

    expect(sources).toEqual([
      [`https://media.divine.video/${OLD_BLOB_HASH}/720p.mp4`, 'video/mp4'],
      [`https://media.divine.video/${OLD_BLOB_HASH}`, 'video/webm'],
    ]);
  });

  it('serves the video embed with iframe and indexing headers', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/embed/abc123'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toBe('frame-ancestors *');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    expect(html).toContain('html,body{margin:0;padding:0;height:100%;background:#000;overflow:hidden}');
    expect(html).toContain('video{width:100vw;height:100vh;object-fit:contain;display:block}');
    expect(html).toContain('<video autoplay loop muted playsinline');
    expect(html).toContain(`src="https://media.divine.video/${OLD_BLOB_HASH}.mp4"`);
  });

  it('leaves the trailing-slash embed widget route to static routing', async () => {
    const next = vi.fn(async () => new Response('Divine Video Widget', { status: 200 }));
    const response = await onRequest({
      request: new Request('https://divine.video/embed/'),
      next,
      env: {},
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('Divine Video Widget');
    expect(next).toHaveBeenCalledOnce();
  });

  it('returns a normal not-found response for a malformed embed identifier', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/embed/%zz'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Video not found');
  });

  it.each([
    ['a standard naddr', 'naddr1qqvxxmrfwqkkvun0d5kkzmn0w35x2u3dvdkxjetwwspzp242424242424242424242424242424242424242424242424242qvzqqqy9hsc93kfd'],
    ['a d tag', `34236:${'a'.repeat(64)}:${'c'.repeat(64)}`],
    ['an empty d tag', `34236:${'a'.repeat(64)}:`],
    ['percent-encoded separators', `34236%3A${'a'.repeat(64)}%3A${'c'.repeat(64)}`],
  ])('serves the generic shell for an author-named video route with %s, without a d-tag lookup', async (_label, route) => {
    // `/api/videos/{id}` would read the whole coordinate as one d tag, which
    // can name a different video than the coordinate's author and d tag.
    const fetchMock = vi.mocked(fetch);

    const response = await onRequest({
      request: new Request(`https://divine.video/video/${route}`),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(`<title>${SHELL_TITLE}</title>`);
    expect(html).not.toContain('application/json+oembed');
    const requested = fetchMock.mock.calls.map(([input]) => String(input instanceof Request ? input.url : input));
    expect(requested.some(url => url.includes('/api/videos/'))).toBe(false);
  });

  describe('links that name an author (#778)', () => {
    const author = 'b'.repeat(64);
    const eventId = 'c'.repeat(64);
    const dTag = 'shared-d-tag';

    function stubVideoBy(pubkey: string, videoDTag = dTag) {
      const fallback = fetch;
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        return url.includes('/api/videos/')
          ? Response.json({
            event: {
              id: eventId, pubkey, content: '',
              tags: [['d', videoDTag], ['title', 'Red algae'], ['imeta', 'url https://media.example/algae.mp4', 'm video/mp4']],
            },
          })
          : fallback(input);
      }));
    }

    const get = (path: string) => onRequest({
      request: new Request(`https://divine.video${path}`),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    it('withholds previews and embeds for an unverified replacement', async () => {
      stubVideoBy(author);
      const old = '1'.repeat(64);
      const html = await (await get(`/video/${old}`)).text();
      expect(html).not.toContain('https://media.example/algae');
      expect(html).not.toContain('application/json+oembed');
      const embed = await get(`/embed/${old}`);
      expect(embed.status).toBe(200);
      expect(embed.headers.get('cache-control')).toBe('no-store');
      const body = await embed.text();
      expect(body).toContain(`https://divine.video/video/${old}`);
      expect(body).not.toContain('https://media.example/algae');
      expect(body).not.toContain('<video');
    });

    it.each([
      ['d tag', dTag, author],
      ['event ID', eventId, author],
      ['d tag and an uppercase author', dTag, author.toUpperCase()],
    ])('previews and embeds the author\'s video by %s', async (_name, id, param) => {
      stubVideoBy(author);

      const html = await (await get(`/video/${id}?author=${param}`)).text();
      expect(html).toContain('<title>Red algae</title>');
      expect(html).toContain(`https://divine.video/video/${id}?author=${author}`);
      expect(html).not.toContain('application/json+oembed');
      const page = new DOMParser().parseFromString(html, 'text/html');
      const playerUrl = page.querySelector('meta[name="twitter:player"]')?.getAttribute('content');
      expect(playerUrl).toBe(`https://divine.video/embed/${eventId}?author=${author}`);

      const embed = await get(`/embed/${id}?author=${param}`);
      expect(embed.status).toBe(200);
      expect(await embed.text()).toContain('https://media.example/algae.mp4');
    });

    it.each([
      ['another author', 'd'.repeat(64), dTag],
      ['the same author with a different video ID', author, 'different-d-tag'],
    ])('rejects a response from %s', async (_reason, pubkey, videoDTag) => {
      stubVideoBy(pubkey, videoDTag);

      const response = await get(`/video/${dTag}?author=${author}`);
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(html).toContain(`<title>${SHELL_TITLE}</title>`);
      expect(html).not.toContain('Red algae');
      expect(html).not.toContain('application/json+oembed');

      const embed = await get(`/embed/${dTag}?author=${author}`);
      expect(embed.status).toBe(404);
      expect(embed.headers.get('cache-control')).toBe('no-store');
    });
  });

  it('ignores an invalid ?author= query param on /video/<id> and resolves the bare video id', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/video/abc123?author=not-a-hex-pubkey'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<title>Bangkok rooftop</title>');
    expect(html).toContain('application/json+oembed');
  });

  it('falls back to the generic shell when video metadata is unavailable', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/video/missing'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(`<title>${SHELL_TITLE}</title>`);
    expect(html).not.toContain('property="og:video"');
  });

  it('uses summary text when the video title is blank', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/video/blank-title'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<title>Choo choo!</title>');
    expect(html).toContain('property="og:title" content="Choo choo!"');
    expect(html).toContain('name="twitter:title" content="Choo choo!"');
  });

  it('injects profile metadata for apex profile routes', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/profile/npub1qakf0yuzhy846w3ty8u4u8hgddsr8u2vjtneklad8lslzpelfzrqsy63m7'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<title>The Wall! on Divine</title>');
    expect(html).toContain('property="og:title" content="The Wall! on Divine"');
    expect(html).toContain('property="og:description" content="How can you have any pudding if you have not eaten your meat?"');
    expect(html).toContain('property="og:image" content="https://media.divine.video/545aff83f83b4643f340747213e86520fac83596f899e8ea3117e0aa8b260f7b"');
  });

  it('leaves a static fixed page untouched', async () => {
    const pageHtml = INDEX_HTML.replace('Divine Web - Short-form Looping Videos on Nostr</title>', 'Kids - Divine</title>');
    const response = await onRequest({
      request: new Request('https://divine.video/kids/'),
      next: async () => new Response(pageHtml, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } }),
      env: {},
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(pageHtml);
  });

  it('leaves a static fixed page untouched at a route a removed handler used to match', async () => {
    const pageHtml = INDEX_HTML.replace('Divine Web - Short-form Looping Videos on Nostr</title>', 'Download Divine</title>');
    const response = await onRequest({
      request: new Request('https://divine.video/download'),
      next: async () => new Response(pageHtml, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } }),
      env: {},
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(pageHtml);
  });

  it('injects category metadata for category routes', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/category/dance'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<title>Dance Videos - Divine</title>');
    expect(html).toContain('property="og:title" content="Dance Videos - Divine"');
    expect(html).toContain('property="og:description" content="Explore 895 dance videos on Divine."');
  });

  it('serves the SPA shell for /v/ coordinates whose d-tag contains a dot', async () => {
    const pubkey = 'a'.repeat(64);
    const response = await onRequest({
      request: new Request(`https://divine.video/v/34236:${pubkey}:clip.v1`),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('<div id="root"></div>');
  });

  it.each([
    ['top-level age_restricted', { age_restricted: true, tags: [], stats: { author_name: 'Creator' } }],
    ['stats.age_restricted', { tags: [], stats: { author_name: 'Creator', age_restricted: true } }],
    ['NIP-32 nudity label', { tags: [['l', 'nudity', 'content-warning']], stats: { author_name: 'Creator' } }],
    ['NIP-36 content-warning tag', { tags: [['content-warning']], stats: { author_name: 'Creator' } }],
  ])('suppresses clip-specific media metadata on /v/ previews for %s', async (_label, variant) => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith(`/check-result/${OLD_BLOB_HASH}`)) {
        return Response.json({ sha256: OLD_BLOB_HASH, status: 'unknown', moderated: false, blocked: false, age_restricted: false });
      }
      if (url.endsWith('/index.html')) {
        return new Response(INDEX_HTML, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
      }
      return new Response(JSON.stringify({
        ...(variant.age_restricted ? { age_restricted: true } : {}),
        event: {
          id: 'd'.repeat(64),
          content: 'Restricted clip',
          tags: [
            ['title', 'Restricted classic'],
            ['imeta', 'url https://media.example/restricted.mp4', 'm video/mp4', 'image https://media.example/restricted.jpg'],
            ...variant.tags,
          ],
        },
        stats: { ...variant.stats, sha256: OLD_BLOB_HASH },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    const response = await onRequest({
      request: new Request('https://divine.video/v/legacy-restricted'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('property="og:image" content="https://divine.video/og.png"');
    expect(html).not.toContain('https://media.example/restricted.jpg');
    expect(html).not.toContain('https://media.example/restricted.mp4');
    expect(html).not.toContain('twitter:player');
  });

  it('keeps clip media metadata on /v/ previews for warn-only labels like flashing-lights', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === `https://moderation-api.divine.video/check-result/${OLD_BLOB_HASH}`) {
        return Response.json({ sha256: OLD_BLOB_HASH, moderated: true, action: 'SAFE', status: 'safe', needs_review: false, quarantined: false, blocked: false, age_restricted: false });
      }
      if (url.endsWith('/index.html')) {
        return new Response(INDEX_HTML, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
      }
      return new Response(JSON.stringify({
        event: {
          id: 'd'.repeat(64),
          content: 'Strobe clip',
          tags: [
            ['title', 'Strobe classic'],
            ['l', 'flashing-lights', 'content-warning'],
            ['imeta', 'url https://media.example/strobe.mp4', 'm video/mp4', 'image https://media.example/strobe.jpg'],
          ],
        },
        stats: { author_name: 'Creator', sha256: OLD_BLOB_HASH, moderation_labels: [] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    const response = await onRequest({
      request: new Request('https://divine.video/v/legacy-strobe'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('https://media.example/strobe.jpg');
    expect(html).toContain('https://media.example/strobe.mp4');
  });

  it.each([
    ['/t/funny', '#funny videos on Divine', 'https://divine.video/t/funny'],
    ['/search?q=cats', '&quot;cats&quot; on Divine', 'https://divine.video/search?q=cats'],
    ['/discovery', 'Discover Videos - Divine', 'https://divine.video/discovery'],
    // The app redirects new to hot and top to classics, so they share those titles.
    ['/discovery/new', 'Trending Videos - Divine', 'https://divine.video/discovery/new'],
    ['/discovery/hot', 'Trending Videos - Divine', 'https://divine.video/discovery/hot'],
    ['/discovery/classics', 'Classic Vines - Divine', 'https://divine.video/discovery/classics'],
    ['/discovery/top', 'Classic Vines - Divine', 'https://divine.video/discovery/top'],
    ['/discovery/foryou', 'For You Videos - Divine', 'https://divine.video/discovery/foryou'],
    ['/@jalcine', 'The Wall! on Divine', 'https://divine.video/@jalcine'],
    ['/', SHELL_TITLE, 'https://divine.video/'],
  ])('injects route metadata for %s', async (path, title, canonicalUrl) => {
    const response = await onRequest({
      request: new Request(`https://divine.video${path}`),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(`<title>${title}</title>`);
    expect(html).toContain(`property="og:url" content="${canonicalUrl}"`);
  });

  it('describes discovery pages with the copy the app writes after hydration', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/discovery/classics'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');

    for (const selector of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) {
      expect(page.querySelector(selector)?.getAttribute('content')).toBe(DISCOVERY_DESCRIPTION);
    }
  });

  it('treats dollar sequences in route text as literal characters', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/search?q=%24%26'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<title>&quot;$&amp;&quot; on Divine</title>');
    expect(html).toContain('property="og:title" content="&quot;$&amp;&quot; on Divine"');
    // A `$&` in the replacement string would splice the matched tag back in.
    expect(html).not.toContain('<title><title>');
    expect(html).not.toContain('content="&quot;<meta');
  });

  it('keeps a dollar sequence in the query string out of the injected og:url', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/no-such-route?a=$&'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('property="og:url" content="https://divine.video/no-such-route?a=$&amp;"');
    expect(html).not.toContain('content="https://divine.video/no-such-route?a=<meta');
  });

  it('does not throw on a malformed hashtag escape', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/t/%zz'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<title>#%zz videos on Divine</title>');
  });

  it.each(['/profile/%zz', '/category/%zz'])(
    'does not throw on a malformed dynamic segment at %s',
    async (path) => {
      const response = await onRequest({
        request: new Request(`https://divine.video${path}`),
        next: async () => new Response('not found', { status: 404 }),
        env: {},
      });

      expect(response.status).toBe(200);
    }
  );

  it('keeps generic metadata for an unknown at-username route', async () => {
    const response = await onRequest({
      request: new Request('https://divine.video/@missing'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });

    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(`<title>${SHELL_TITLE}</title>`);
    expect(html).not.toContain('missing on Divine');
  });

  it('restores generic metadata when the index fetch resolves through the home route', async () => {
    const homeHtml = INDEX_HTML
      .replaceAll(SHELL_TITLE, 'Unexpected home title')
      .replace('https://divine.video/', 'https://preview.pages.dev/');
    vi.mocked(fetch).mockResolvedValueOnce(new Response(homeHtml, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=UTF-8' },
    }));

    const response = await onRequest({
      request: new Request('https://preview.pages.dev/no-such-route'),
      next: async () => new Response('not found', { status: 404 }),
      env: {},
    });
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(`<title>${SHELL_TITLE}</title>`);
    expect(html).toContain('property="og:url" content="https://preview.pages.dev/no-such-route"');
  });

  it.each([
    ['/', 200],
    ['/', 404],
    ['/profile/invalid-npub', 404],
  ] as const)('keeps the shipped homepage copy for %s with an asset status of %s', async (path, status) => {
    const response = await onRequest({
      request: new Request(`https://divine.video${path}`),
      next: async () => new Response(status === 200 ? INDEX_HTML : 'not found', {
        status,
        headers: { 'content-type': 'text/html; charset=UTF-8' },
      }),
      env: {},
    });
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');

    expect(page.title).toBe(SHELL_TITLE);
    for (const selector of ['meta[name="description"]', 'meta[property="og:title"]', 'meta[property="og:description"]', 'meta[property="og:image:alt"]', 'meta[name="twitter:title"]', 'meta[name="twitter:description"]']) {
      expect(page.querySelector(selector)?.getAttribute('content')).toBe(SHELL_META.querySelector(selector)?.getAttribute('content'));
    }
  });
});
