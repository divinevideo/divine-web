// ABOUTME: Dispatches requests through the real Fastly entry point with stubbed runtime modules.
// ABOUTME: Pins the host-dependent cache headers divine-router relies on (issue #811).
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractStaticAssetsFromHtml, getStaticAssetCacheKey } from './staticContent.js';

const kv = vi.hoisted(() => new Map());
const publisher = vi.hoisted(() => ({ serveRequest: async () => null }));

vi.mock('fastly:env', () => ({ env: () => 'test' }));
vi.mock('fastly:secret-store', () => ({ SecretStore: class {} }));
vi.mock('fastly:kv-store', () => ({
  KVStore: class {
    async get(key) {
      const value = kv.get(key);
      return value == null ? null : { text: async () => value };
    }
    async put(key, value) {
      kv.set(key, value);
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

async function dispatch(path, host, headers = {}) {
  const request = new Request(`https://divine-web.edgecompute.app${path}`, {
    headers: { 'X-Original-Host': host, 'X-Forwarded-Host': host, ...headers },
  });
  let responsePromise;
  fetchHandler({ request, respondWith: (p) => { responsePromise = p; }, waitUntil: () => {} });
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
