// ABOUTME: Dispatches requests through the real Fastly entry point with stubbed runtime modules.
// ABOUTME: Pins the host-dependent cache headers divine-router relies on (issue #811).
import { gunzipSync } from 'node:zlib';
import { nip19 } from 'nostr-tools';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractStaticAssetsFromHtml, getStaticAssetCacheKey } from './staticContent.js';

const kv = vi.hoisted(() => new Map());
const secrets = vi.hoisted(() => new Map());
const publisher = vi.hoisted(() => ({ serveRequest: async () => null }));

vi.mock('fastly:env', () => ({ env: () => 'test' }));
vi.mock('fastly:secret-store', () => ({
  SecretStore: class {
    async get(key) {
      const value = secrets.get(key);
      return value == null ? null : { plaintext: () => value };
    }
  },
}));
vi.mock('fastly:kv-store', () => ({
  KVStore: class {
    async get(key) {
      const value = kv.get(key);
      return value == null ? null : { text: async () => value };
    }
    async put(key, value) {
      kv.set(key, value);
    }
    async delete(key) {
      kv.delete(key);
    }
  },
}));
vi.mock('@fastly/compute-js-static-publish', () => ({
  PublisherServer: { fromStaticPublishRc: () => ({ serveRequest: (req) => publisher.serveRequest(req) }) },
}));

const INDEX_HTML = '<html><head><link rel="stylesheet" href="/assets/index-abc.css"></head>'
  + '<body><script type="module" src="/assets/index-abc.js"></script></body></html>';
const ALICE_PUBKEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

let fetchHandler;

function seedKv() {
  kv.clear();
  kv.set('default_index_live', JSON.stringify({ '/index.html': { key: 'sha256:abc' } }));
  kv.set('default_files_sha256_abc', INDEX_HTML);
  kv.set('page:feed:/', JSON.stringify({
    html: '<html>feed</html>',
    timestamp: Math.floor(Date.now() / 1000),
    assetKey: getStaticAssetCacheKey(extractStaticAssetsFromHtml(INDEX_HTML)),
    classicsSnapshotKey: null,
    feedApiBaseUrl: 'https://api.divine.video',
  }));
  kv.set('user:alice', JSON.stringify({ status: 'active', pubkey: ALICE_PUBKEY }));
  kv.set('user:gone', JSON.stringify({ status: 'reserved', pubkey: ALICE_PUBKEY }));
}

async function dispatch(path, host, headers = {}, waitUntilTasks = null, requestInit = {}) {
  const request = new Request(`https://divine-web.edgecompute.app${path}`, {
    ...requestInit,
    headers: { 'X-Original-Host': host, 'X-Forwarded-Host': host, ...headers },
  });
  let responsePromise;
  fetchHandler({
    request,
    respondWith: (p) => { responsePromise = p; },
    waitUntil: (p) => { waitUntilTasks?.push(p); },
  });
  return responsePromise;
}

function varyTokens(response) {
  return (response.headers.get('Vary') || '').split(',').map((token) => token.trim());
}

function expectHostVary(response) {
  expect(varyTokens(response)).toEqual(expect.arrayContaining(['X-Original-Host', 'X-Forwarded-Host']));
}

function expectNotStorable(response) {
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(response.headers.get('Surrogate-Control')).toBeNull();
}

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('addEventListener', (type, handler) => {
    if (type === 'fetch') fetchHandler = handler;
  });
  // Funnelcake is unreachable; the worker must still render from KV.
  vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
  await import('./index.js');
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  seedKv();
  secrets.clear();
  publisher.serveRequest = async () => null;
});

describe('fixed restoration page metadata', () => {
  it.each(['/discovery/classics/restored', '/discovery/classics/restored/'])(
    'serves the static link preview for %s',
    async (path) => {
      const body = '<html><head><title>Popular restorations - Divine</title></head></html>';
      publisher.serveRequest = async () => new Response(body, {
        headers: { 'Content-Type': 'text/html' },
      });

      const response = await dispatch(path, 'divine.video', { 'User-Agent': 'Slackbot-LinkExpanding 1.0' });

      expect(response.status).toBe(200);
      expect(await response.text()).toBe(body);
    },
  );
});

describe('original classic video paths', () => {
  const eventId = 'a'.repeat(64);
  const publicHash = 'b'.repeat(64);

  function publicResponse(url, payload) {
    if (url === `https://moderation-api.divine.video/check-result/${publicHash}`) {
      return Response.json({ sha256: publicHash, moderated: true, action: 'SAFE', status: 'safe', needs_review: false, quarantined: false, blocked: false, age_restricted: false });
    }
    return Response.json({ ...payload, stats: { ...payload.stats, sha256: publicHash, moderation_labels: [] } });
  }

  it('keeps the clip preview for search crawlers when the static asset index is missing', async () => {
    vi.resetModules();
    kv.delete('default_index_live');
    await import('./index.js');
    publisher.serveRequest = async () => new Response('<html><title>Divine</title></html>', {
      headers: { 'Content-Type': 'text/html' },
    });
    const fetchVideo = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => publicResponse(url, {
      event: {
        id: eventId, pubkey: ALICE_PUBKEY, kind: 34236, created_at: 1_700_000_000,
        content: '',
        tags: [
          ['title', 'Classic clip'],
          ['imeta', 'url https://media.example/classic.mp4', 'image https://media.example/classic.jpg'],
        ],
      },
      stats: {},
    }));
    try {
      const response = await dispatch('/v/legacy12345', 'divine.video', { 'User-Agent': 'Googlebot/2.1' });
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(html).toContain('<title>Classic clip</title>');
      expect(html).toContain('rel="canonical" href="https://divine.video/v/legacy12345"');
      expect(html).toContain('property="og:image" content="https://media.example/classic.jpg"');
      expect(fetchVideo).toHaveBeenCalledTimes(3);
      expect(fetchVideo).toHaveBeenCalledWith(
        `https://moderation-api.divine.video/check-result/${publicHash}`,
        { backend: 'archive-moderation' },
      );
    } finally {
      fetchVideo.mockRestore();
    }
  });

  it.each([
    ['Mozilla/5.0', 'legacy12345', ''],
    ['Googlebot/2.1', 'legacy12345', ''],
    ['Twitterbot/1.0', 'legacy12345', ''],
    ['Mozilla/5.0', '%6Cegacy12345', '/?utm_source=archive'],
    ['Twitterbot/1.0', '%6Cegacy12345', '/'],
    // An archive link names the original clip, so ?author= has no say in it.
    ['Mozilla/5.0', 'legacy12345', `?author=${'c'.repeat(64)}`],
    ['Twitterbot/1.0', 'legacy12345', `?author=${'c'.repeat(64)}`],
  ])(
    'looks up the original clip ID and serves video metadata for %s at %s%s',
    async (userAgent, encodedId, suffix) => {
      const fetchVideo = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => publicResponse(url, {
        event: {
          id: eventId, pubkey: ALICE_PUBKEY, kind: 34236, created_at: 1_700_000_000,
          content: '',
          tags: [
            ['d', 'nostr-address'], ['title', 'Classic clip'], ['origin', 'vine', 'legacy12345'],
            ['imeta', 'url https://media.example/classic.mp4', 'm video/mp4', 'image https://media.example/classic.jpg', 'dim 1080x1920'],
          ],
        },
        stats: {},
      }));
      try {
        const response = await dispatch(`/v/${encodedId}${suffix}`, 'divine.video', { 'User-Agent': userAgent });
        const html = await response.text();

        expect(response.status).toBe(200);
        expect(response.headers.get('Location')).toBeNull();
        expect(html).toContain('Classic clip');
        expect(html).toContain(`rel="canonical" href="https://divine.video/v/${encodedId}"`);
        expect(html).toContain(`property="og:url" content="https://divine.video/v/${encodedId}"`);
        expect(html).toContain('property="og:image" content="https://media.example/classic.jpg"');
        expect(html).toContain('https://media.example/classic.mp4');
        expect(html).toContain(`https://divine.video/embed/${encodedId}`);
        if (userAgent.startsWith('Twitterbot')) {
          expect(html).not.toContain('rel="alternate"');
          expect(html).toContain('name="twitter:card" content="player"');
          expect(html).toContain('property="og:image:width" content="1080"');
          expect(html).toContain('property="og:image:height" content="1920"');
        } else {
          expect(html).toContain('VideoObject');
        }
        expect(fetchVideo).toHaveBeenCalledWith(
          expect.stringContaining(`/api/videos/${encodedId}`), expect.anything(),
        );
      } finally {
        fetchVideo.mockRestore();
      }
    },
  );

  it.each(['Mozilla/5.0', 'Googlebot/2.1'])(
    'serves the cached video HTML without redirecting for %s',
    async (userAgent) => {
      const html = '<html><body><h1>Classic clip</h1></body></html>';
      kv.set('page:v:legacy12345', JSON.stringify({
        html,
        timestamp: Math.floor(Date.now() / 1000),
        assetKey: getStaticAssetCacheKey(extractStaticAssetsFromHtml(INDEX_HTML)),
      }));
      kv.set('page:video:legacy12345', JSON.stringify({
        html: '<html>Regular video route</html>',
        timestamp: Math.floor(Date.now() / 1000),
        assetKey: getStaticAssetCacheKey(extractStaticAssetsFromHtml(INDEX_HTML)),
      }));

      const response = await dispatch('/v/legacy12345', 'divine.video', { 'User-Agent': userAgent });

      expect(response.status).toBe(200);
      expect(response.headers.get('Location')).toBeNull();
      expect(await response.text()).toBe(html);
      expectHostVary(response);
    },
  );

  it('trusts the router client class and compresses the archive page', async () => {
    const html = '<html><body><h1>Classic clip</h1></body></html>';
    kv.set('page:v:legacy12345', JSON.stringify({
      html,
      timestamp: Math.floor(Date.now() / 1000),
      assetKey: getStaticAssetCacheKey(extractStaticAssetsFromHtml(INDEX_HTML)),
    }));

    const response = await dispatch('/v/legacy12345', 'divine.video', {
      'User-Agent': 'Twitterbot/1.0',
      'X-Divine-Client-Class': 'search',
      'Accept-Encoding': 'gzip',
    });

    expect(response.headers.get('Content-Encoding')).toBe('gzip');
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(html);
  });

  it('falls back to the compact archive card for search crawlers when template rendering fails after loading assets', async () => {
    globalThis.fetch = vi.fn(async () => new Response('upstream unavailable', { status: 503 }));

    const response = await dispatch('/v/legacy12345', 'divine.video', {
      'User-Agent': 'Googlebot/2.1',
    });
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<link rel="canonical" href="https://divine.video/v/legacy12345" />');
    expect(html).toContain('<meta property="og:url" content="https://divine.video/v/legacy12345" />');
  });

  it('percent-encodes special characters in generated /v/ alternate links', async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      event: {
        id: 'd'.repeat(64),
        pubkey: 'a'.repeat(64),
        kind: 34236,
        created_at: 1700000000,
        content: 'Encoded origin test',
        tags: [
          ['d', 'some-d-tag'],
          ['title', 'Encoded origin clip'],
          ['origin', 'vine', 'literal%2Fid'],
        ],
      },
      stats: { loops: 10 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const response = await dispatch('/video/some-d-tag', 'divine.video', {
      'User-Agent': 'Twitterbot/1.0',
    });
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('href="https://divine.video/v/literal%252Fid"');
  });

  it.each([
    ['top-level age_restricted', { age_restricted: true, tags: [], stats: { loops: 10 } }],
    ['stats.age_restricted', { tags: [], stats: { loops: 10, age_restricted: true } }],
    ['NIP-32 nudity label', { tags: [['l', 'nudity', 'content-warning']], stats: { loops: 10 } }],
    ['NIP-36 content-warning tag', { tags: [['content-warning']], stats: { loops: 10 } }],
  ])('suppresses clip media on /v/ full template, crawler OG, and /embed/ for %s', async (_label, variant) => {
    const restrictedId = `restricted-${_label.replace(/[^a-z0-9]/gi, '-')}`;
    kv.set('default_index_live', JSON.stringify({ '/index.html': { key: 'sha256:abc' } }));
    kv.set('default_files_sha256_abc', INDEX_HTML);
    const payload = {
      ...(variant.age_restricted ? { age_restricted: true } : {}),
      event: {
        id: 'd'.repeat(64),
        pubkey: 'a'.repeat(64),
        kind: 34236,
        created_at: 1700000000,
        content: 'Restricted classic',
        tags: [
          ['d', restrictedId],
          ['title', 'Restricted classic'],
          ['imeta', 'url https://media.example/secret.mp4', 'm video/mp4', 'image https://media.example/secret.jpg'],
          ...variant.tags,
        ],
      },
      stats: variant.stats,
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    try {
      const fullResp = await dispatch(`/v/${restrictedId}`, 'divine.video');
      const fullHtml = await fullResp.text();
      expect(fullResp.status).toBe(200);
      expect(fullHtml).not.toContain('https://media.example/secret.jpg');
      expect(fullHtml).not.toContain('https://media.example/secret.mp4');
      expect(fullHtml).not.toContain('"@type":"VideoObject"');

      const crawlerResp = await dispatch(`/v/${restrictedId}`, 'divine.video', {
        'User-Agent': 'Twitterbot/1.0',
      });
      const crawlerHtml = await crawlerResp.text();
      expect(crawlerResp.status).toBe(200);
      expect(crawlerHtml).toContain('property="og:image" content="https://divine.video/og.png"');
      expect(crawlerHtml).not.toContain('https://media.example/secret.jpg');
      expect(crawlerHtml).not.toContain('https://media.example/secret.mp4');
      expect(crawlerHtml).not.toContain('twitter:player');

      const embedResp = await dispatch(`/embed/${restrictedId}`, 'divine.video');
      expect(embedResp.status).toBe(404);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps public /v/ crawler metadata for warn-only content warnings while omitting inline <video> from the browser shell', async () => {
    kv.set('default_index_live', JSON.stringify({ '/index.html': { key: 'sha256:abc' } }));
    kv.set('default_files_sha256_abc', INDEX_HTML);
    const payload = {
      event: {
        id: 'd'.repeat(64),
        pubkey: 'a'.repeat(64),
        kind: 34236,
        created_at: 1700000000,
        content: 'Strobe clip',
        tags: [
          ['d', 'warn-only-clip'],
          ['title', 'Strobe clip'],
          ['l', 'flashing-lights', 'content-warning'],
          ['imeta', 'url https://media.example/strobe.mp4', 'm video/mp4', 'image https://media.example/strobe.jpg'],
        ],
      },
      stats: { loops: 10 },
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => publicResponse(url, payload));
    try {
      const crawlerResp = await dispatch('/v/warn-only-clip', 'divine.video', {
        'User-Agent': 'Twitterbot/1.0',
      });
      const crawlerHtml = await crawlerResp.text();
      expect(crawlerResp.status).toBe(200);
      expect(crawlerHtml).toContain('https://media.example/strobe.jpg');
      expect(crawlerHtml).toContain('https://media.example/strobe.mp4');

      const browserResp = await dispatch('/v/warn-only-clip', 'divine.video');
      const browserHtml = await browserResp.text();
      expect(browserResp.status).toBe(200);
      expect(browserHtml).not.toContain('<video');
      expect(browserHtml).not.toContain('rel="preload" href="https://media.example/strobe.jpg"');
      const bodyHtml = browserHtml.split('<body')[1] ?? '';
      expect(bodyHtml).not.toContain('https://media.example/strobe.jpg');
      expect(browserHtml).toContain('property="og:image" content="https://media.example/strobe.jpg"');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each([
    '/v/restored-clip-1?source=restorations&batch=batch-1',
    '/v/restored-clip-1?source=search&q=classic',
    '/v/restored-clip-1?source=profile&pubkey=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  ])('skips the edge video shell for browser contextual feed route %s while keeping crawler metadata', async (path) => {
    kv.set('default_index_live', JSON.stringify({ '/index.html': { key: 'sha256:abc' } }));
    kv.set('default_files_sha256_abc', INDEX_HTML);
    publisher.serveRequest = async () => new Response(INDEX_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => publicResponse(url, {
      event: {
        id: 'e'.repeat(64),
        pubkey: 'a'.repeat(64),
        kind: 34236,
        created_at: 1700000000,
        content: 'Restored clip',
        tags: [
          ['d', 'restored-clip-1'],
          ['title', 'Restored clip'],
          ['imeta', 'url https://media.example/restored.mp4', 'm video/mp4', 'image https://media.example/restored.jpg'],
        ],
      },
      stats: { loops: 10 },
    }));
    try {
      const browserResp = await dispatch(path, 'divine.video');
      const browserHtml = await browserResp.text();
      expect(browserResp.status).toBe(200);
      expect(browserHtml).toBe(INDEX_HTML);
      expect(fetchSpy).not.toHaveBeenCalled();

      const crawlerResp = await dispatch(path, 'divine.video', {
        'User-Agent': 'Twitterbot/1.0',
      });
      const crawlerHtml = await crawlerResp.text();
      expect(crawlerResp.status).toBe(200);
      expect(crawlerHtml).toContain('Restored clip');
      expect(crawlerHtml).toContain('https://media.example/restored.jpg');

      const searchCrawlerResp = await dispatch(path, 'divine.video', {
        'User-Agent': 'Googlebot/2.1',
      });
      const searchCrawlerHtml = await searchCrawlerResp.text();
      expect(searchCrawlerResp.status).toBe(200);
      expect(searchCrawlerHtml).toContain('VideoObject');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each(['ordinary-d', eventId])('keeps ordinary player cards and embeds working without archive checks (%s)', async (identifier) => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
      event: { id: eventId, tags: [['d', 'ordinary-d'], ['imeta', 'url https://media.example/ordinary.mp4']] },
      stats: {},
    }));
    try {
      const card = await dispatch(`/video/${eventId}`, 'divine.video', { 'User-Agent': 'Twitterbot/1.0' });
      expect(await card.text()).toContain('name="twitter:card" content="player"');
      const embed = await dispatch(`/embed/${identifier}`, 'divine.video');
      expect(embed.status).toBe(200);
      expect(await embed.text()).toContain('https://media.example/ordinary.mp4');
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['PERMANENT_BAN', 'SAFE'])('applies a %s blob answer to an age-labelled archive clip', async (action) => {
    const sha256 = 'f'.repeat(64);
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === `https://moderation-api.divine.video/check-result/${sha256}`) {
        return Response.json({
          sha256, moderated: true, action, status: action.toLowerCase(),
          blocked: action === 'PERMANENT_BAN', quarantined: false, age_restricted: false,
          needs_review: action === 'PERMANENT_BAN',
        });
      }
      return Response.json({
        event: {
          id: eventId,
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
    });
    try {
      for (const [path, agent] of [['/v/labelled', 'Mozilla/5.0'], ['/v/labelled', 'Twitterbot/1.0'], [`/video/${eventId}`, 'Twitterbot/1.0']]) {
        const html = await (await dispatch(path, 'divine.video', { 'User-Agent': agent })).text();
        expect(html.includes('Labelled classic')).toBe(action === 'SAFE');
        expect(html).not.toContain('media.example/labelled');
      }
      expect(kv.has('page:v:labelled')).toBe(action === 'SAFE');
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps player cards and embeds for an unscanned archive clip', async () => {
    const media = 'https://media.example/unscanned.mp4';
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (String(url).endsWith(`/check-result/${publicHash}`)) {
        return Response.json({ sha256: publicHash, status: 'unknown', moderated: false, blocked: false, age_restricted: false });
      }
      return publicResponse(url, {
        event: { id: eventId, tags: [['platform', 'vine'], ['imeta', `url ${media}`, 'image https://media.example/clip.jpg']] },
      });
    });
    try {
      for (const path of ['/v/classic', `/video/${eventId}`]) {
        const card = await dispatch(path, 'divine.video', { 'User-Agent': 'Twitterbot/1.0' });
        const html = await card.text();
        expect(html).toContain('name="twitter:card" content="player"');
        expect(html).toContain('https://media.example/clip.jpg');
      }
      const embed = await dispatch(`/embed/${eventId}`, 'divine.video');
      expect(embed.status).toBe(200);
      expect(await embed.text()).toContain(media);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['age', 'unavailable', 'conflict', 'blocked'])('withholds archive media and embeds for the %s blob result', async (result) => {
    const sha256 = 'e'.repeat(64);
    const withheld = result === 'conflict' ? sha256 : 'media.example/clip';
    const media = result === 'conflict'
      ? ['imeta', `url https://media.divine.video/${sha256}.mp4 `, `x ${'a'.repeat(64)}`]
      : ['imeta', 'url https://media.example/clip.mp4', 'image https://media.example/clip.jpg'];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === `https://moderation-api.divine.video/check-result/${sha256}`) {
        if (result === 'unavailable') return new Response(null, { status: 503 });
        const action = result === 'age' ? 'AGE_RESTRICTED' : 'PERMANENT_BAN';
        return Response.json({
          sha256, moderated: true, action, status: action.toLowerCase(),
          age_restricted: result === 'age', blocked: result === 'blocked',
          quarantined: false, needs_review: result !== 'age',
        });
      }
      return Response.json({
        event: { id: eventId, tags: [['platform', 'vine'], media] },
        stats: { sha256, moderation_labels: [] },
      });
    });
    try {
      for (const agent of ['Mozilla/5.0', 'Twitterbot/1.0']) {
        const page = await dispatch('/v/classic', 'divine.video', { 'User-Agent': agent });
        expect(await page.text()).not.toContain(withheld);
      }
      const card = await dispatch(`/video/${eventId}`, 'divine.video', { 'User-Agent': 'Twitterbot/1.0' });
      expect(await card.text()).not.toContain(withheld);
      const embed = await dispatch(`/embed/${eventId}`, 'divine.video');
      expect(embed.status).toBe(404);
      expect(embed.headers.get('cache-control')).toBe('no-store');
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['age', 'wrong event', 'conflicting hash', 'missing hash'])('withholds /v/ and /embed/ media when exact verification fails (%s)', async reason => {
    kv.set('default_index_live', JSON.stringify({ '/index.html': { key: 'sha256:abc' } }));
    kv.set('default_files_sha256_abc', INDEX_HTML);
    const exactId = '9'.repeat(64);
    const baseEvent = {
      id: exactId,
      pubkey: ALICE_PUBKEY,
      kind: 34236,
      created_at: 1_700_000_000,
      content: 'Disputed archive clip',
      tags: [
        ['d', 'disputed-d'],
        ['platform', 'vine'],
        ['title', 'Disputed archive clip'],
        ['imeta', 'url https://media.example/secret.mp4', 'm video/mp4', 'image https://media.example/secret.jpg'],
      ],
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith(`/check-result/${publicHash}`)) return publicResponse(url, {});
      if (url.includes(`/api/videos/${exactId}`)) {
        return new Response(JSON.stringify({
          event: reason === 'wrong event' ? { ...baseEvent, id: 'c'.repeat(64) } : baseEvent,
          stats: { loops: 10, sha256: reason === 'conflicting hash' ? 'c'.repeat(64)
            : reason === 'missing hash' ? undefined : publicHash },
          age_restricted: reason === 'age',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        event: baseEvent,
        stats: { loops: 10, sha256: publicHash },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    try {
      const browserResp = await dispatch('/v/legacy-disputed', 'divine.video');
      const browserHtml = await browserResp.text();
      expect(browserResp.status).toBe(reason === 'age' ? 200 : 404);
      expect(browserHtml).not.toContain('https://media.example/secret.jpg');
      expect(browserHtml).not.toContain('https://media.example/secret.mp4');
      expect(browserHtml).not.toContain('VideoObject');

      const crawlerResp = await dispatch('/v/legacy-disputed', 'divine.video', {
        'User-Agent': 'Twitterbot/1.0',
      });
      const crawlerHtml = await crawlerResp.text();
      expect(crawlerResp.status).toBe(200);
      expect(crawlerHtml).not.toContain('https://media.example/secret.jpg');
      expect(crawlerHtml).not.toContain('https://media.example/secret.mp4');

      const embedResp = await dispatch('/embed/legacy-disputed', 'divine.video');
      expect(embedResp.status).toBe(404);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each(['wrong event', 'conflicting hash', 'media-free', 'blocked'])('preserves a previously verified cached /v/ page on %s unless confirmed blocked', async reason => {
    kv.set('default_index_live', JSON.stringify({ '/index.html': { key: 'sha256:abc' } }));
    kv.set('default_files_sha256_abc', INDEX_HTML);
    const cachedHtml = '<html><body><h1>Previously verified classic</h1></body></html>';
    kv.set('page:v:legacy-disputed', JSON.stringify({
      html: cachedHtml,
      timestamp: Math.floor(Date.now() / 1000) - 600,
      assetKey: getStaticAssetCacheKey(extractStaticAssetsFromHtml(INDEX_HTML)),
      ageRestricted: false,
    }));
    const exactId = '9'.repeat(64);
    const baseEvent = {
      id: exactId,
      pubkey: ALICE_PUBKEY,
      kind: 34236,
      created_at: 1_700_000_000,
      content: 'Disputed archive clip',
      tags: [
        ['d', 'disputed-d'],
        ['platform', 'vine'],
        ['title', 'Disputed archive clip'],
        ...(reason === 'media-free'
          ? []
          : [['imeta', 'url https://media.example/verified.mp4', 'm video/mp4', 'image https://media.example/verified.jpg']]),
      ],
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith(`/check-result/${publicHash}`)) {
        if (reason === 'blocked') {
          return Response.json({
            sha256: publicHash,
            moderated: true,
            action: 'PERMANENT_BAN',
            status: 'permanent_ban',
            needs_review: false,
            quarantined: false,
            blocked: true,
            age_restricted: false,
          });
        }
        return publicResponse(url, {});
      }
      if (url.includes(`/api/videos/${exactId}`)) {
        return new Response(JSON.stringify({
          event: reason === 'wrong event' ? { ...baseEvent, id: 'c'.repeat(64) } : baseEvent,
          stats: { loops: 10, sha256: reason === 'conflicting hash' ? 'c'.repeat(64) : (reason === 'media-free' ? undefined : publicHash) },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        event: baseEvent,
        stats: { loops: 10, sha256: reason === 'media-free' ? undefined : publicHash },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    try {
      const bgTasks = [];
      const resp = await dispatch('/v/legacy-disputed', 'divine.video', {}, bgTasks);
      expect(resp.status).toBe(200);
      expect(await resp.text()).toBe(cachedHtml);
      expect(bgTasks).toHaveLength(1);
      await Promise.all(bgTasks);
      expect(kv.has('page:v:legacy-disputed')).toBe(reason !== 'blocked');
      if (reason !== 'blocked') {
        expect(JSON.parse(kv.get('page:v:legacy-disputed')).html).toBe(cachedHtml);
      }
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('subdomain misses never reach a shared cache', () => {
  it('serves an unknown subdomain root as an uncacheable 404', async () => {
    const response = await dispatch('/', 'nobody.divine.video');

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Profile not found');
    expectNotStorable(response);
    expectHostVary(response);
  });

  it('serves an inactive subdomain as an uncacheable 404', async () => {
    const response = await dispatch('/', 'gone.divine.video');

    expect(response.status).toBe(404);
    expectNotStorable(response);
    expectHostVary(response);
  });

  it('serves a missing subdomain .well-known file as uncacheable', async () => {
    const response = await dispatch('/.well-known/assetlinks.json', 'alice.divine.video');

    expect(response.status).toBe(404);
    expectNotStorable(response);
    expectHostVary(response);
  });

  it('serves a missing subdomain nostr.json as uncacheable', async () => {
    const response = await dispatch('/.well-known/nostr.json?name=_', 'nobody.divine.video');

    expect(response.status).toBe(404);
    expectNotStorable(response);
    expectHostVary(response);
  });

  it('overrides cache headers on publisher errors for subdomain assets', async () => {
    publisher.serveRequest = async () => new Response('Settings not found', {
      status: 500,
      headers: { 'Cache-Control': 'public, max-age=3600', 'Surrogate-Control': 'max-age=3600' },
    });

    const response = await dispatch('/assets/index-abc.js', 'alice.divine.video');

    expect(response.status).toBe(500);
    expectNotStorable(response);
    expectHostVary(response);
  });
});

describe('errors outside the subdomain branch are uncacheable too', () => {
  it('serves a missing www app-link file as uncacheable', async () => {
    const response = await dispatch('/.well-known/assetlinks.json', 'www.divine.video');

    expect(response.status).toBe(404);
    expectNotStorable(response);
    expectHostVary(response);
  });

  it('turns a publisher rejection on a subdomain into an uncacheable 500', async () => {
    publisher.serveRequest = async () => { throw new Error('content blob missing'); };

    const response = await dispatch('/.well-known/assetlinks.json', 'alice.divine.video');

    expect(response.status).toBe(500);
    expectNotStorable(response);
    expectHostVary(response);
  });

  it('turns a publisher rejection on the apex into an uncacheable 500', async () => {
    publisher.serveRequest = async () => { throw new Error('content blob missing'); };

    const response = await dispatch('/assets/index-abc.js', 'divine.video');

    expect(response.status).toBe(500);
    expectNotStorable(response);
    expectHostVary(response);
  });
});

describe('cacheable responses vary by host', () => {
  it('keeps the unclassified apex feed cacheable and varies by host, client and encoding', async () => {
    const response = await dispatch('/', 'divine.video');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<html>feed</html>');
    expect(response.headers.get('Cache-Control')).toBe('public, s-maxage=60, stale-while-revalidate=300');
    expect(varyTokens(response)).toEqual(['X-Original-Host', 'X-Forwarded-Host', 'X-Divine-Client-Class', 'User-Agent', 'Accept-Encoding']);
  });

  it('gzip-compresses a router-classified request and keeps User-Agent in Vary for downstream caches', async () => {
    const response = await dispatch('/', 'divine.video', {
      'X-Divine-Client-Class': 'browser',
      'Accept-Encoding': 'br, gzip',
    });
    const bytes = Buffer.from(await response.arrayBuffer());

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Encoding')).toBe('gzip');
    expect(gunzipSync(bytes).toString('utf8')).toBe('<html>feed</html>');
    expect(varyTokens(response)).toEqual(['X-Original-Host', 'X-Forwarded-Host', 'X-Divine-Client-Class', 'User-Agent', 'Accept-Encoding']);
  });

  it('keeps an active subdomain profile cacheable and varied by host', async () => {
    const response = await dispatch('/', 'alice.divine.video');

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, s-maxage=60, stale-while-revalidate=300');
    expect(response.headers.get('X-Divine-Subdomain')).toBe('alice');
    expect(varyTokens(response)).toEqual(['X-Original-Host', 'X-Forwarded-Host', 'Accept-Encoding']);
  });

  it('keeps existing Vary tokens on static content', async () => {
    publisher.serveRequest = async () => new Response('console.log(1)', {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Vary': 'Accept-Encoding',
      },
    });

    const response = await dispatch('/assets/index-abc.js', 'divine.video');

    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(varyTokens(response)).toEqual(['Accept-Encoding', 'X-Original-Host', 'X-Forwarded-Host']);
  });

  it('adds Accept-Encoding to Vary on static assets served by static-publish', async () => {
    publisher.serveRequest = async () => new Response('console.log(1)', {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript',
        'Cache-Control': 'max-age=31536000',
        'Content-Encoding': 'br',
        'Vary': 'X-Publisher-Server-Collection',
      },
    });

    const response = await dispatch('/assets/index-abc.js', 'divine.video', {
      'Accept-Encoding': 'br, gzip',
    });

    expect(response.headers.get('Cache-Control')).toBe('max-age=31536000');
    expect(varyTokens(response)).toEqual([
      'X-Publisher-Server-Collection',
      'X-Original-Host',
      'X-Forwarded-Host',
      'Accept-Encoding',
    ]);
  });

  it('adds Accept-Encoding to Vary on subdomain assets, sw.js, and .well-known files', async () => {
    publisher.serveRequest = async () => new Response('ok', {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript',
        'Content-Encoding': 'br',
        'Vary': 'X-Publisher-Server-Collection',
      },
    });

    const subdomainAsset = await dispatch('/assets/index-abc.js', 'alice.divine.video');
    expect(varyTokens(subdomainAsset)).toEqual([
      'X-Publisher-Server-Collection',
      'X-Original-Host',
      'X-Forwarded-Host',
      'Accept-Encoding',
    ]);

    const sw = await dispatch('/sw.js', 'divine.video');
    expect(sw.headers.get('Cache-Control')).toBe('no-cache');
    expect(varyTokens(sw)).toEqual([
      'X-Publisher-Server-Collection',
      'X-Original-Host',
      'X-Forwarded-Host',
      'Accept-Encoding',
    ]);

    const wellKnown = await dispatch('/.well-known/assetlinks.json', 'divine.video');
    expect(wellKnown.headers.get('Content-Type')).toBe('application/json');
    expect(varyTokens(wellKnown)).toEqual([
      'X-Publisher-Server-Collection',
      'X-Original-Host',
      'X-Forwarded-Host',
      'Accept-Encoding',
    ]);
  });

  it('adds the host headers to redirects', async () => {
    const response = await dispatch('/about', 'divine.video');

    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe('https://about.divine.video/');
    expectHostVary(response);
  });
});

describe('fallback social crawler matching aligns with divine-router', () => {
  it.each([
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile Safari/537.36 [Pinterest/Android]',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 [Pinterest/iOS]',
  ])('serves the feed page to Pinterest in-app browsers when X-Divine-Client-Class is absent (%s)', async (userAgent) => {
    const response = await dispatch('/', 'divine.video', { 'User-Agent': userAgent });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<html>feed</html>');
  });

  it.each([
    'Pinterestbot/1.0 (+https://www.pinterest.com/bot.html)',
    'Pinterest/0.2 (+https://www.pinterest.com/bot.html)',
  ])('serves social OG HTML to Pinterest preview fetchers when X-Divine-Client-Class is absent (%s)', async (userAgent) => {
    const response = await dispatch('/', 'divine.video', { 'User-Agent': userAgent });

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('og:title');
    expect(html).not.toBe('<html>feed</html>');
  });
});

describe('pre-burned iconic classics on edge feed routes', () => {
  function publishClassics(version, title, apiBaseUrl = 'https://api.divine.video') {
    kv.set('default_index_live', JSON.stringify({
      '/index.html': { key: `sha256:${version}` },
      '/iconic-classics.json': { key: `sha256:iconic-${version}` },
    }));
    kv.set(`default_files_sha256_${version}`, INDEX_HTML.replaceAll('abc', version));
    kv.set(`default_files_sha256_iconic-${version}`, JSON.stringify({
      apiBaseUrl,
      videos: [{
        id: '11'.repeat(32),
        pubkey: ALICE_PUBKEY,
        kind: 34236,
        d_tag: 'iconic-edge-1',
        created_at: 1371871069,
        title,
        thumbnail: 'https://media.divine.video/iconic-edge-1.jpg',
        video_url: 'https://media.divine.video/iconic-edge-1.mp4',
        platform: 'vine',
        loops: 99000000,
        author_name: 'Classic Creator',
      }],
    }));
  }

  it.each(['/', '/discovery/classics'])(
    'renders %s from published /iconic-classics.json without calling Funnelcake',
    async (path) => {
      publishClassics('release-a', 'Iconic Edge Classic');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      try {
        const response = await dispatch(path, 'divine.video');
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain('Iconic Edge Classic');
        expect(html).toContain('window.__DIVINE_FEED_TYPE__="classics"');
        expect(html).toContain('window.__DIVINE_FEED_API__="https://api.divine.video"');
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    },
  );

  it('uses the newly published HTML and snapshot together on a warm worker', async () => {
    publishClassics('release-a', 'First release classic');
    const first = await (await dispatch('/', 'divine.video')).text();
    expect(first).toContain('/assets/index-release-a.js');
    expect(first).toContain('First release classic');

    publishClassics('release-b', 'Second release classic');
    const second = await (await dispatch('/', 'divine.video')).text();
    expect(second).toContain('/assets/index-release-b.js');
    expect(second).toContain('Second release classic');
    expect(second).not.toContain('First release classic');
  });

  it('falls back to the archive when the current release has no snapshot', async () => {
    kv.delete('page:feed:/');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([{
      id: '22'.repeat(32),
      title: 'Archive fallback classic',
    }]));
    try {
      const response = await dispatch('/', 'divine.video');
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('Archive fallback classic');
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/api/videos?sort=loops'), expect.anything());
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('caches archive HTML when the published snapshot belongs to another API', async () => {
    publishClassics('release-staging', 'Staging curated classic', 'https://api.staging.divine.video');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([{
      id: '22'.repeat(32),
      title: 'Production archive classic',
    }]));
    try {
      const first = await (await dispatch('/', 'divine.video')).text();
      const second = await (await dispatch('/', 'divine.video')).text();
      expect(first).toContain('Production archive classic');
      expect(first).not.toContain('Staging curated classic');
      expect(second).toBe(first);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('author-named video links', () => {
  const author = 'a'.repeat(64);
  const otherAuthor = 'b'.repeat(64);
  const eventId = 'e'.repeat(64);
  const dTag = 'c'.repeat(64);
  const discordbot = { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' };

  function videoPayload({ id = eventId, pubkey = author, d = dTag } = {}) {
    return {
      event: {
        id, pubkey, kind: 34236, created_at: 1_700_000_000,
        content: '',
        tags: [
          ['d', d],
          ['title', 'Red algae'],
          ['imeta', 'url https://media.example/algae.mp4', 'm video/mp4', 'image https://media.example/algae.jpg', 'dim 1080x1920'],
        ],
      },
      stats: {},
    };
  }

  function mockFunnelcake(apiId, payload) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => (
      String(url).endsWith(`/api/videos/${apiId}`)
        ? Response.json(payload)
        : new Response('not found', { status: 404 })
    ));
  }

  async function crawlerHtml(path) {
    const response = await dispatch(path, 'divine.video', discordbot);
    expect(response.status).toBe(200);
    return response.text();
  }

  it('defers checked bare media even when the previous cache entry could autoplay', async () => {
    cacheWrongAuthorPage(`page:video-verified:${eventId}`);
    const fetchSpy = mockFunnelcake(eventId, videoPayload());
    try {
      for (let visit = 0; visit < 2; visit++) {
        const page = await dispatch(`/video/${eventId}`, 'divine.video', { 'User-Agent': 'Mozilla/5.0' }, []);
        const html = await page.text();
        expect(html).toContain('Red algae');
        expect(html).not.toContain('<video');
        expect(html).not.toMatch(/<(?:link|img) [^>]*algae\.jpg/);
      }
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each([true, false])('withholds a replacement from edge HTML, embeds and previews (cached %s)', async cached => {
    const oldId = '1'.repeat(64);
    if (cached) cacheWrongAuthorPage(`page:video:${oldId}`);
    const fetchSpy = mockFunnelcake(oldId, videoPayload());
    try {
      const page = await dispatch(`/video/${oldId}`, 'divine.video', { 'User-Agent': 'Mozilla/5.0' }, []);
      const html = await page.text();
      expect(html).not.toContain('Wrong Author Cached Video');
      expect(html).not.toContain('https://media.example/algae');
      expect(await crawlerHtml(`/video/${oldId}`)).not.toContain('https://media.example/algae');
      const embed = await dispatch(`/embed/${oldId}`, 'divine.video', {});
      expect(embed.status).toBe(200);
      expect(embed.headers.get('cache-control')).toBe('no-store');
      const body = await embed.text();
      expect(body).toContain(`https://divine.video/video/${oldId}`);
      expect(body).not.toContain('https://media.example/algae');
      expect(body).not.toContain('<video');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('previews an naddr link with the cover of the video it names', async () => {
    const naddr = nip19.naddrEncode({ kind: 34236, pubkey: author, identifier: dTag });
    const fetchSpy = mockFunnelcake(dTag, videoPayload());
    try {
      const html = await crawlerHtml(`/video/${naddr}`);

      expect(html).toContain('property="og:title" content="Red algae"');
      expect(html).toContain('property="og:image" content="https://media.example/algae.jpg"');
      expect(html).toContain(`property="og:url" content="https://divine.video/video/${naddr}"`);
      expect(html).toContain('property="og:video" content="https://media.example/algae.mp4"');
      expect(html).toContain(`name="twitter:player" content="https://divine.video/embed/${naddr}"`);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`/api/videos/${dTag}$`)), expect.anything());
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps the generic preview when the d tag belongs to another author', async () => {
    const naddr = nip19.naddrEncode({ kind: 34236, pubkey: author, identifier: dTag });
    const fetchSpy = mockFunnelcake(dTag, videoPayload({ pubkey: otherAuthor }));
    try {
      const html = await crawlerHtml(`/video/${naddr}`);

      expect(html).toContain('property="og:title" content="Video on Divine"');
      expect(html).toContain('property="og:image" content="https://divine.video/og.png"');
      expect(html).not.toContain('https://media.example/algae');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('previews an nevent link by its event ID', async () => {
    const nevent = nip19.neventEncode({ id: eventId, kind: 34236, author });
    const fetchSpy = mockFunnelcake(eventId, videoPayload());
    try {
      const html = await crawlerHtml(`/video/${nevent}`);

      expect(html).toContain('property="og:image" content="https://media.example/algae.jpg"');
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`/api/videos/${eventId}$`)), expect.anything());
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps the generic preview when an nevent ID only matches a d tag', async () => {
    const nevent = nip19.neventEncode({ id: eventId });
    const fetchSpy = mockFunnelcake(eventId, videoPayload({ id: 'f'.repeat(64), d: eventId }));
    try {
      const html = await crawlerHtml(`/video/${nevent}`);

      expect(html).toContain('property="og:image" content="https://divine.video/og.png"');
      expect(html).not.toContain('https://media.example/algae');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('withholds age-restricted media on an naddr preview, page and embed', async () => {
    const naddr = nip19.naddrEncode({ kind: 34236, pubkey: author, identifier: dTag });
    const fetchSpy = mockFunnelcake(dTag, { ...videoPayload(), age_restricted: true });
    try {
      const html = await crawlerHtml(`/video/${naddr}`);
      expect(html).toContain('property="og:image" content="https://divine.video/og.png"');
      expect(html).not.toContain('https://media.example/algae');

      const page = await dispatch(`/video/${naddr}`, 'divine.video', { 'User-Agent': 'Mozilla/5.0' });
      expect(await page.text()).not.toContain('https://media.example/algae');

      const embed = await dispatch(`/embed/${naddr}`, 'divine.video');
      expect(embed.status).toBe(404);
      expect(embed.headers.get('Cache-Control')).toBe('no-store');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each(['SAFE', 'PERMANENT_BAN'])('checks the exact archive event and %s blob decision for an naddr', async action => {
    const naddr = nip19.naddrEncode({ kind: 34236, pubkey: author, identifier: dTag });
    const hash = 'f'.repeat(64);
    const payload = videoPayload();
    payload.event.tags.push(['platform', 'vine']);
    payload.stats.sha256 = hash;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (String(url).endsWith(`/api/videos/${dTag}`)) return Response.json(payload);
      if (String(url).endsWith(`/api/videos/${eventId}`)) return Response.json(payload);
      if (String(url).endsWith(`/check-result/${hash}`)) {
        return Response.json({
          sha256: hash, moderated: true, action, status: action.toLowerCase(),
          blocked: action === 'PERMANENT_BAN', age_restricted: false, quarantined: false, needs_review: false,
        });
      }
      return new Response(null, { status: 404 });
    });
    try {
      const html = await crawlerHtml(`/video/${naddr}`);
      expect(html.includes('https://media.example/algae.jpg')).toBe(action === 'SAFE');
      expect(html.includes('https://media.example/algae.mp4')).toBe(action === 'SAFE');
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining(`/api/videos/${eventId}`), expect.anything());
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining(`/check-result/${hash}`), expect.anything());

      const embed = await dispatch(`/embed/${naddr}`, 'divine.video');
      expect(embed.status).toBe(action === 'SAFE' ? 200 : 404);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('looks up a raw coordinate by its percent-encoded d tag', async () => {
    const fetchSpy = mockFunnelcake('folder%2Fclip', videoPayload({ d: 'folder/clip' }));
    try {
      const html = await crawlerHtml(`/video/34236:${author}:folder%2Fclip`);

      expect(html).toContain('property="og:image" content="https://media.example/algae.jpg"');
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringMatching(/\/api\/videos\/folder%2Fclip$/), expect.anything());
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps the generic preview for an naddr under the legacy /v/ route', async () => {
    const naddr = nip19.naddrEncode({ kind: 34236, pubkey: author, identifier: dTag });
    const fetchSpy = mockFunnelcake(dTag, videoPayload());
    try {
      const html = await crawlerHtml(`/v/${naddr}`);

      expect(html).toContain('property="og:image" content="https://divine.video/og.png"');
      expect(fetchSpy).not.toHaveBeenCalledWith(expect.stringContaining('/api/videos/'), expect.anything());
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('serves browsers the edge-rendered page for an naddr link', async () => {
    const naddr = nip19.naddrEncode({ kind: 34236, pubkey: author, identifier: dTag });
    const fetchSpy = mockFunnelcake(dTag, videoPayload());
    try {
      const response = await dispatch(`/video/${naddr}`, 'divine.video', { 'User-Agent': 'Mozilla/5.0' });
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(html).toContain('property="og:image" content="https://media.example/algae.jpg"');
      expect(html).toContain(`rel="canonical" href="https://divine.video/video/${naddr}"`);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('plays an naddr link in the twitter:player embed', async () => {
    const naddr = nip19.naddrEncode({ kind: 34236, pubkey: author, identifier: dTag });
    const fetchSpy = mockFunnelcake(dTag, videoPayload());
    try {
      const response = await dispatch(`/embed/${naddr}`, 'divine.video');

      expect(response.status).toBe(200);
      expect(await response.text()).toContain('https://media.example/algae.mp4');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  // Other clients of the bare ID may already have cached another author's page.
  function cacheWrongAuthorPage(key) {
    kv.set(key, JSON.stringify({
      html: '<html><title>Wrong Author Cached Video</title></html>',
      timestamp: Math.floor(Date.now() / 1000),
      assetKey: getStaticAssetCacheKey(extractStaticAssetsFromHtml(INDEX_HTML)),
      ageRestricted: false,
    }));
  }

  it.each([
    ['d tag', dTag, author],
    ['event ID', eventId, author],
    ['d tag and an uppercase author', dTag, author.toUpperCase()],
  ])('previews the named author\'s video for ?author= with its %s (#778)', async (_name, id, authorParam) => {
    const fetchSpy = mockFunnelcake(id, videoPayload());
    try {
      const html = await crawlerHtml(`/video/${id}?author=${authorParam}`);
      expect(html).toContain('property="og:title" content="Red algae"');
      expect(html).toContain('property="og:image" content="https://media.example/algae.jpg"');
      expect(html).toContain(`property="og:url" content="https://divine.video/video/${id}?author=${author}"`);
      expect(html).toContain(`name="twitter:player" content="https://divine.video/embed/${id}?author=${author}"`);

      const embed = await dispatch(`/embed/${id}?author=${authorParam}`, 'divine.video');
      expect(embed.status).toBe(200);
      expect(await embed.text()).toContain('https://media.example/algae.mp4');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each([
    ['another author', { pubkey: otherAuthor }],
    ['the same author with a different video ID', { d: 'd'.repeat(64) }],
  ])('rejects a response from %s for ?author= (#778)', async (_reason, eventOverrides) => {
    publisher.serveRequest = async () => new Response(INDEX_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    cacheWrongAuthorPage(`page:video:${dTag}`);
    const fetchSpy = mockFunnelcake(dTag, videoPayload(eventOverrides));
    try {
      const card = await crawlerHtml(`/video/${dTag}?author=${author}`);
      expect(card).toContain('property="og:title" content="Video on Divine"');
      expect(card).toContain(`property="og:url" content="https://divine.video/video/${dTag}?author=${author}"`);
      expect(card).not.toContain('https://media.example/algae');

      for (const agent of ['Mozilla/5.0', 'Googlebot/2.1']) {
        const page = await dispatch(`/video/${dTag}?author=${author}`, 'divine.video', { 'User-Agent': agent });
        expect(page.status).toBe(200);
        expect(await page.text()).toBe(INDEX_HTML);
      }

      const embed = await dispatch(`/embed/${dTag}?author=${author}`, 'divine.video');
      expect(embed.status).toBe(404);
      expect(embed.headers.get('Cache-Control')).toBe('no-store');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('renders and caches an author-held page apart from the plain video page (#778)', async () => {
    cacheWrongAuthorPage(`page:video:${dTag}`);
    const bareEntry = kv.get(`page:video:${dTag}`);
    const fetchSpy = mockFunnelcake(dTag, videoPayload());
    try {
      const page = await dispatch(`/video/${dTag}?author=${author}`, 'divine.video', { 'User-Agent': 'Mozilla/5.0' }, []);
      const html = await page.text();
      expect(html).toContain('Red algae');
      expect(html).not.toContain('Wrong Author Cached Video');
      expect(html).toContain(`rel="canonical" href="https://divine.video/video/${dTag}?author=${author}"`);
      expect(html).toContain(`property="og:url" content="https://divine.video/video/${dTag}?author=${author}"`);
      expect(html).toContain(`"embedUrl":"https://divine.video/embed/${dTag}?author=${author}"`);
      expect(kv.get(`page:video:${dTag}`)).toBe(bareEntry);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('never serves one author\'s cached page for another author\'s link (#778)', async () => {
    const fetchSpy = mockFunnelcake(dTag, videoPayload());
    const open = (pubkey) => dispatch(`/video/${dTag}?author=${pubkey}`, 'divine.video', { 'User-Agent': 'Mozilla/5.0' }, []);
    try {
      expect(await (await open(author)).text()).toContain('Red algae');
      expect(await (await open(otherAuthor)).text()).not.toContain('Red algae');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('ignores an invalid ?author= value and keeps resolving the bare video id', async () => {
    const fetchSpy = mockFunnelcake(dTag, videoPayload());
    try {
      const html = await crawlerHtml(`/video/${dTag}?author=not-a-hex-pubkey`);
      expect(html).toContain('property="og:title" content="Red algae"');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('lets an naddr route author win over ?author=', async () => {
    const naddr = nip19.naddrEncode({ kind: 34236, pubkey: author, identifier: dTag });
    const fetchSpy = mockFunnelcake(dTag, videoPayload({ pubkey: author }));
    try {
      const html = await crawlerHtml(`/video/${naddr}?author=${otherAuthor}`);
      expect(html).toContain('property="og:title" content="Red algae"');
      expect(html).toContain('property="og:image" content="https://media.example/algae.jpg"');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('discovery route OG metadata (#667)', () => {
  it.each([
    ['/discovery', 'Discover Videos - Divine', 'https://divine.video/discovery'],
    ['/discovery/hot', 'Trending Videos - Divine', 'https://divine.video/discovery/hot'],
    ['/discovery/classics', 'Classic Vines - Divine', 'https://divine.video/discovery/classics'],
    ['/discovery/hashtags', 'Videos by Hashtag - Divine', 'https://divine.video/discovery/hashtags'],
    ['/discovery/foryou', 'For You Videos - Divine', 'https://divine.video/discovery/foryou'],
  ])('emits aligned OG title and canonical URL for %s', async (path, expectedTitle, expectedUrl) => {
    const response = await dispatch(path, 'divine.video', { 'User-Agent': 'Slackbot-LinkExpanding 1.0' });

    expect(response.status).toBe(200);
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(page.title).toBe(expectedTitle);
    expect(page.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe(expectedTitle);
    expect(page.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(expectedUrl);
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(expectedUrl);
  });
});

describe('creator subdomain infrastructure routes (#817)', () => {
  it('routes POST /api/report on a creator subdomain to handleReport and returns JSON', async () => {
    secrets.set('ZENDESK_SUBDOMAIN', 'divine');
    secrets.set('ZENDESK_API_EMAIL', 'ops@divine.video');
    secrets.set('ZENDESK_API_TOKEN', 'tok');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ ticket: { id: 9876 } }, { status: 201 }),
    );
    try {
      const response = await dispatch(
        '/api/report',
        'alice.divine.video',
        {
          Origin: 'https://alice.divine.video',
          'Content-Type': 'application/json',
        },
        null,
        {
          method: 'POST',
          body: JSON.stringify({
            contentType: 'video',
            reason: 'spam',
            timestamp: Date.now(),
            eventId: 'e'.repeat(64),
            reporterPubkey: 'a'.repeat(64),
          }),
        },
      );

      expect(response.status).toBe(201);
      expect(response.headers.get('Content-Type')).toContain('application/json');
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://alice.divine.video');
      expect(await response.json()).toEqual({ success: true, ticketId: 9876 });
      expectHostVary(response);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://divine.zendesk.com/api/v2/tickets.json',
        expect.objectContaining({ method: 'POST', backend: 'zendesk' }),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('handles OPTIONS preflight and rejects disallowed origins on subdomain /api/report without HTML', async () => {
    const preflight = await dispatch(
      '/api/report',
      'alice.divine.video',
      { Origin: 'https://alice.divine.video' },
      null,
      { method: 'OPTIONS' },
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('https://alice.divine.video');
    expectHostVary(preflight);

    const rejected = await dispatch(
      '/api/report',
      'alice.divine.video',
      { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      null,
      { method: 'POST', body: '{}' },
    );
    expect(rejected.status).toBe(403);
    expect(rejected.headers.get('Content-Type')).toContain('application/json');
    expect(await rejected.json()).toEqual({ error: 'Origin not allowed' });
    expectNotStorable(rejected);
    expectHostVary(rejected);
  });

  it('routes /api/auth/persist-cookie on a creator subdomain to the cookie handler', async () => {
    const response = await dispatch(
      '/api/auth/persist-cookie',
      'alice.divine.video',
      { 'Content-Type': 'application/json' },
      null,
      {
        method: 'POST',
        body: JSON.stringify({ name: 'nostr_login', value: 'eyJ0ZXN0IjoxfQ==' }),
      },
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('Set-Cookie')).toContain('nostr_login=eyJ0ZXN0IjoxfQ==');
    expect(response.headers.get('Set-Cookie')).toContain('Domain=.divine.video');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expectHostVary(response);
  });

  it('serves /sw.js on a creator subdomain with no-cache', async () => {
    publisher.serveRequest = async () => new Response('self.addEventListener("install", () => {});', {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript',
        'Vary': 'X-Publisher-Server-Collection',
      },
    });

    const response = await dispatch('/sw.js', 'alice.divine.video');

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('application/javascript');
    expect(response.headers.get('Cache-Control')).toBe('no-cache');
    expect(varyTokens(response)).toEqual([
      'X-Publisher-Server-Collection',
      'X-Original-Host',
      'X-Forwarded-Host',
      'Accept-Encoding',
    ]);
  });
});

describe('missing /assets/* chunks return 404 instead of SPA HTML (#816)', () => {
  it.each(['divine.video', 'alice.divine.video'])(
    'returns uncacheable 404 when publisher falls back to text/html for a missing asset on %s',
    async (host) => {
      publisher.serveRequest = async () => new Response(INDEX_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });

      const response = await dispatch('/assets/AuthenticityPage-stale123.js', host);

      expect(response.status).toBe(404);
      expect(response.headers.get('Content-Type')).not.toContain('text/html');
      expectNotStorable(response);
      expectHostVary(response);
    },
  );

  it.each(['divine.video', 'alice.divine.video'])(
    'returns uncacheable 404 when publisher returns null for a missing asset on %s',
    async (host) => {
      publisher.serveRequest = async () => null;

      const response = await dispatch('/assets/MissingChunk-abc.css', host);

      expect(response.status).toBe(404);
      expectNotStorable(response);
      expectHostVary(response);
    },
  );
});

describe('conditional requests for files that may be missing (#816)', () => {
  // Like the publisher: preconditions are answered before anything names the
  // file served, so a 304 for the SPA fallback looks like one for a real file.
  function publishOnly(files) {
    publisher.serveRequest = async (request) => {
      if (request.headers.has('If-None-Match') || request.headers.has('If-Modified-Since')) {
        return new Response(null, { status: 304, headers: { ETag: '"etag"' } });
      }
      const type = files[new URL(request.url).pathname];
      return type
        ? new Response('file', { status: 200, headers: { 'Content-Type': type } })
        : new Response(INDEX_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } });
    };
  }

  describe.each(['divine.video', 'alice.divine.video'])('on %s', (host) => {
    it.each([
      ['/assets/Gone-abc.js', { 'If-None-Match': '*' }],
      ['/assets/Gone-abc.css', { 'If-Modified-Since': 'Sun, 20 Dec 2026 00:00:00 GMT' }],
      ['/sw.js', { 'If-None-Match': '"etag"' }],
    ])('answers 404, uncached, for a missing %s', async (path, headers) => {
      publishOnly({});
      const response = await dispatch(path, host, headers);
      expect(response.status).toBe(404);
      expect(response.headers.get('Cache-Control')).toContain('no-store');
    });

    it.each(['/assets/page-abc.js', '/sw.js'])('still answers 304 for an unchanged %s', async (path) => {
      publishOnly({ '/assets/page-abc.js': 'text/javascript', '/sw.js': 'text/javascript' });
      const response = await dispatch(path, host, { 'If-None-Match': '"etag"' });
      expect(response.status).toBe(304);
    });
  });
});

describe('search crawler pages', () => {
  const SEARCH = { 'User-Agent': 'Googlebot/2.1' };
  const SOCIAL = { 'User-Agent': 'Twitterbot/1.0' };
  const videoId = '7'.repeat(64);
  const aliceNpub = nip19.npubEncode(ALICE_PUBKEY);
  const categories = [{ name: 'comedy', video_count: 71667 }, { name: 'art', video_count: 15998 }];
  const clip = {
    id: videoId, pubkey: ALICE_PUBKEY, title: 'Funny clip', author_name: 'Alice',
    thumbnail: 'https://media.example/funny.jpg', video_url: 'https://media.example/funny.mp4',
  };
  const aliceProfile = {
    pubkey: ALICE_PUBKEY,
    has_vanish_request: false,
    profile: { name: 'alice', display_name: 'Alice Loops', about: 'Six seconds at a time', nip05: '_@alice.divine.video' },
    social: { follower_count: 12, following_count: 3 },
    stats: { video_count: 1 },
  };
  let api;
  let fetchSpy;

  // Answers by API path so a test only states what differs from the healthy API.
  beforeEach(() => {
    api = {
      '/api/categories': () => Response.json(categories),
      '/api/videos': () => Response.json([clip]),
      [`/api/users/${ALICE_PUBKEY}`]: () => Response.json(aliceProfile),
      [`/api/users/${ALICE_PUBKEY}/videos`]: () => Response.json([clip]),
    };
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const answer = api[new URL(input).pathname];
      return answer ? answer() : new Response('missing', { status: 404 });
    });
  });

  afterEach(() => fetchSpy.mockRestore());

  const categoryKey = (name) => `page:category:api.divine.video:${name}`;
  const ageCategoryEntry = (seconds) => {
    const entry = JSON.parse(kv.get(categoryKey('comedy')));
    kv.set(categoryKey('comedy'), JSON.stringify({ ...entry, timestamp: entry.timestamp - seconds }));
  };
  const requestedPaths = () => fetchSpy.mock.calls.map(([input]) => {
    const { pathname, search } = new URL(input);
    return `${pathname}${search}`;
  });

  it.each(['/discovery', '/discovery/classics'])('serves the Classics feed at %s', async (path) => {
    const response = await dispatch(path, 'divine.video', SEARCH);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(`href="/video/${videoId}"`);
    expect(html).toContain('rel="canonical" href="https://divine.video/discovery/classics"');
  });

  it('keeps the link-preview card for social bots at /discovery/classics', async () => {
    const html = await (await dispatch('/discovery/classics', 'divine.video', SOCIAL)).text();

    expect(html).not.toContain(`/video/${videoId}`);
    expect(html).toContain('content="https://divine.video/discovery/classics"');
  });

  it('serves a category page with its videos, creators and the other categories', async () => {
    const response = await dispatch('/category/comedy', 'divine.video', SEARCH);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<title>Comedy Videos - Divine</title>');
    expect(html).toContain('rel="canonical" href="https://divine.video/category/comedy"');
    expect(html).toContain(`href="/video/${videoId}"`);
    expect(html).toContain(`href="/profile/${aliceNpub}"`);
    expect(html).toContain('href="/category/art"');
    expect(html).not.toContain('<video');
    expect(varyTokens(response)).toEqual(expect.arrayContaining(['X-Divine-Client-Class', 'User-Agent']));
    expect(requestedPaths()).toContain('/api/videos?category=comedy&sort=trending&limit=24&include=sticker_tags');
  });

  it('answers a repeat category visit from KV', async () => {
    await dispatch('/category/comedy', 'divine.video', SEARCH);
    fetchSpy.mockClear();

    const html = await (await dispatch('/category/comedy', 'divine.video', SEARCH)).text();

    expect(html).toContain(`href="/video/${videoId}"`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('drops a cached category page once its videos are gone', async () => {
    await dispatch('/category/comedy', 'divine.video', SEARCH);
    ageCategoryEntry(1801);
    api['/api/videos'] = () => Response.json([]);

    const html = await (await dispatch('/category/comedy', 'divine.video', SEARCH)).text();

    expect(html).not.toContain(videoId);
    expect(kv.get(categoryKey('comedy'))).not.toContain(videoId);
  });

  it('shares one entry between spellings of a category', async () => {
    const html = await (await dispatch('/category/Comedy', 'divine.video', SEARCH)).text();

    expect(html).toContain('rel="canonical" href="https://divine.video/category/comedy"');
    expect(kv.has(categoryKey('comedy'))).toBe(true);
    expect(kv.has(categoryKey('Comedy'))).toBe(false);
  });

  it('spends no video query or KV entry on a category that does not exist', async () => {
    const response = await dispatch('/category/made-up', 'divine.video', SEARCH);

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('https://divine.video/category/made-up');
    expect(requestedPaths().some((path) => path.startsWith('/api/videos'))).toBe(false);
    expect([...kv.keys()].some((key) => key.startsWith('page:category:'))).toBe(false);
  });

  it('falls back to the category card when its videos cannot load', async () => {
    api['/api/videos'] = () => new Response('down', { status: 500 });
    const response = await dispatch('/category/comedy', 'divine.video', SEARCH);

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<title>Comedy Videos - Divine</title>');
  });

  it('waits five minutes before repeating a category query that failed', async () => {
    const videoQueries = () => requestedPaths().filter((path) => path.startsWith('/api/videos')).length;
    api['/api/videos'] = () => new Response('down', { status: 500 });
    await dispatch('/category/comedy', 'divine.video', SEARCH);
    await dispatch('/category/comedy', 'divine.video', SEARCH);
    expect(videoQueries()).toBe(1);

    ageCategoryEntry(301);
    api['/api/videos'] = () => Response.json([clip]);
    const html = await (await dispatch('/category/comedy', 'divine.video', SEARCH)).text();

    expect(videoQueries()).toBe(2);
    expect(html).toContain(`href="/video/${videoId}"`);
  });

  it('survives a malformed category escape', async () => {
    publisher.serveRequest = async () => new Response(INDEX_HTML, { headers: { 'Content-Type': 'text/html' } });
    expect((await dispatch('/category/%E0%A4%A', 'divine.video', SEARCH)).status).toBe(200);
  });

  // Category rows have no age or warning fields; the tags are the only sign.
  const warned = {
    ...clip, id: '8'.repeat(64), title: 'Gated',
    tags: [['content-warning', 'alcohol'], ['l', 'alcohol', 'content-warning']],
  };

  it('leaves videos with a content warning off category pages', async () => {
    api['/api/videos'] = () => Response.json([clip, warned]);
    const html = await (await dispatch('/category/comedy', 'divine.video', SEARCH)).text();

    expect(html).toContain('Funny clip');
    expect(html).not.toContain('Gated');
  });

  it('leaves restricted videos off creator pages', async () => {
    api[`/api/users/${ALICE_PUBKEY}/videos`] = () => Response.json([
      clip, warned, { ...clip, id: '9'.repeat(64), title: 'Adults only', age_restricted: true },
    ]);
    const html = await (await dispatch(`/profile/${aliceNpub}`, 'divine.video', SEARCH)).text();

    expect(html).toContain('Funny clip');
    expect(html).not.toContain('Gated');
    expect(html).not.toContain('Adults only');
  });

  it('leaves restricted videos off the creator subdomain that search engines are sent to', async () => {
    api[`/api/users/${ALICE_PUBKEY}/videos`] = () => Response.json([clip, warned]);
    const response = await dispatch('/', 'alice.divine.video', SEARCH);
    const html = await response.text();

    expect(response.headers.get('X-Robots-Tag')).toBeNull();
    expect(html).toContain('Alice Loops');
    expect(html).toContain('Funny clip');
    expect(html).not.toContain('Gated');
  });

  it('does not show someone who asked to vanish on their subdomain', async () => {
    api[`/api/users/${ALICE_PUBKEY}`] = () => Response.json({ ...aliceProfile, has_vanish_request: true, profile: null });
    const response = await dispatch('/', 'alice.divine.video', SEARCH);
    const html = await response.text();

    expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(html).not.toContain('Alice Loops');
    expect(html).not.toContain(videoId);
  });

  it('keeps showing a creator who vanished in the past and later published a new profile', async () => {
    api[`/api/users/${ALICE_PUBKEY}`] = () => Response.json({ ...aliceProfile, has_vanish_request: true });

    const browserSubdomain = await dispatch('/', 'alice.divine.video', { 'User-Agent': 'Mozilla/5.0 Chrome/143.0' });
    const browserHtml = await browserSubdomain.text();
    expect(browserSubdomain.headers.get('X-Robots-Tag')).toBeNull();
    expect(browserHtml).toContain('Alice Loops');
    expect(browserHtml).toContain(videoId);

    const searchProfile = await dispatch(`/profile/${aliceNpub}`, 'divine.video', SEARCH);
    const searchHtml = await searchProfile.text();
    expect(searchProfile.headers.get('X-Robots-Tag')).toBeNull();
    expect(searchHtml).toContain('Alice Loops');
    expect(searchHtml).toContain(videoId);
    expect(searchHtml).toContain('rel="canonical" href="https://alice.divine.video/"');
  });

  it.each(['/category/comedy', `/profile/${aliceNpub}`])('serves %s to clients the router classed as search', async (path) => {
    const html = await (await dispatch(path, 'divine.video', { 'X-Divine-Client-Class': 'search' })).text();
    expect(html).toContain(`href="/video/${videoId}"`);
  });

  it.each(['/category/comedy', `/profile/${aliceNpub}`])('leaves %s to the app in a browser', async (path) => {
    publisher.serveRequest = async () => new Response(INDEX_HTML, { headers: { 'Content-Type': 'text/html' } });
    const html = await (await dispatch(path, 'divine.video', { 'User-Agent': 'Mozilla/5.0 Chrome/143.0' })).text();
    expect(html).not.toContain(videoId);
  });

  it('links every category from the index', async () => {
    const html = await (await dispatch('/category', 'divine.video', SEARCH)).text();

    expect(html).toContain('href="/category/comedy"');
    expect(html).toContain('href="/category/art"');
    expect(html).toContain('rel="canonical" href="https://divine.video/category"');
  });

  it('keeps the link-preview card for social bots on categories', async () => {
    const html = await (await dispatch('/category/comedy', 'divine.video', SOCIAL)).text();

    expect(html).toContain('Explore 71667 comedy videos on Divine.');
    expect(html).not.toContain(`/video/${videoId}`);
  });

  it.each([
    ['a hex key', ALICE_PUBKEY],
    ['a wrong checksum', aliceNpub.slice(0, -1) + (aliceNpub.endsWith('q') ? 'p' : 'q')],
    ['capitals', aliceNpub.toUpperCase()],
  ])('looks up no videos for a creator link with %s', async (_form, id) => {
    publisher.serveRequest = async () => new Response(INDEX_HTML, { headers: { 'Content-Type': 'text/html' } });
    await dispatch(`/profile/${id}`, 'divine.video', SEARCH);
    expect(requestedPaths().some((path) => path.includes('/videos'))).toBe(false);
  });

  it('serves a creator page', async () => {
    const response = await dispatch(`/profile/${aliceNpub}`, 'divine.video', SEARCH);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Robots-Tag')).toBeNull();
    expect(html).toContain('Alice Loops');
    expect(html).toContain(`href="/video/${videoId}"`);
    // The name is registered to this pubkey, so its own site is the canonical page.
    expect(html).toContain('rel="canonical" href="https://alice.divine.video/"');
    // The apex app must not mistake this page for a creator's own subdomain.
    expect(html).not.toContain('__DIVINE_USER__');
  });

  it.each([
    ['another account holds the name', () => kv.set('user:alice', JSON.stringify({ status: 'active', pubkey: 'f'.repeat(64) }))],
    ['the name is inactive', () => kv.set('user:alice', JSON.stringify({ status: 'reserved', pubkey: ALICE_PUBKEY }))],
    ['the name is unknown', () => kv.delete('user:alice')],
  ])('is its own canonical page when %s', async (_reason, arrange) => {
    arrange();
    const html = await (await dispatch(`/profile/${aliceNpub}`, 'divine.video', SEARCH)).text();

    expect(html).toContain(`rel="canonical" href="https://divine.video/profile/${aliceNpub}"`);
  });

  it('keeps creators without videos out of the index', async () => {
    api[`/api/users/${ALICE_PUBKEY}/videos`] = () => Response.json([]);
    const response = await dispatch(`/profile/${aliceNpub}`, 'divine.video', SEARCH);

    expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(await response.text()).toContain(`rel="canonical" href="https://divine.video/profile/${aliceNpub}"`);
  });

  it.each([
    ['search engines', `/profile/${aliceNpub}`, SEARCH, 200],
    ['search engines when the video list fails', `/profile/${aliceNpub}`, SEARCH, 500],
    ['social bots on /profile/', `/profile/${aliceNpub}`, SOCIAL, 200],
    ['social bots on /@username', '/@alice', SOCIAL, 200],
  ])('does not show %s someone who asked to vanish', async (_client, path, headers, status) => {
    api[`/api/users/${ALICE_PUBKEY}`] = () => Response.json({ ...aliceProfile, has_vanish_request: true, profile: null });
    api[`/api/users/${ALICE_PUBKEY}/videos`] = () => Response.json([clip], { status });
    const response = await dispatch(path, 'divine.video', headers);
    const html = await response.text();

    expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(html).not.toContain('Alice Loops');
    expect(html).not.toContain(videoId);
    expect(html).not.toContain('>12</span>');
    expect(html).not.toContain('>3</span>');
  });

  it('falls back to the profile card, still indexable, when videos cannot load', async () => {
    api[`/api/users/${ALICE_PUBKEY}/videos`] = () => new Response('down', { status: 500 });
    const response = await dispatch(`/profile/${aliceNpub}`, 'divine.video', SEARCH);

    expect(response.headers.get('X-Robots-Tag')).toBeNull();
    expect(await response.text()).toContain('Alice Loops on Divine');
  });

  it('keeps the link-preview card for social bots on profiles', async () => {
    const html = await (await dispatch(`/profile/${aliceNpub}`, 'divine.video', SOCIAL)).text();

    expect(html).toContain('Alice Loops on Divine');
    expect(html).not.toContain(`/video/${videoId}`);
  });
});

it.each(['divine.video', 'alice.divine.video', 'dvines.org', 'alice.dvines.org'])('serves uncached signing time on %s', async host => {
  const start = Date.now();
  const response = await dispatch('/api/auth/time', host);
  expect(response.status).toBe(204);
  expectNotStorable(response);
  expectHostVary(response);
  const time = Number(response.headers.get('X-Divine-Time'));
  expect(time).toBeGreaterThanOrEqual(start);
  expect(time).toBeLessThanOrEqual(Date.now());
});
