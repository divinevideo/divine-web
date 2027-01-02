// ABOUTME: End-to-end Vitest suite for the unified Cloudflare Worker + Static Assets entrypoint.
// ABOUTME: Verifies divine-router parity, identity endpoints, /embed, APIs, error caching, and wrangler cost rules.

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCloudflareWorker } from './index.js';

const ALICE_PUBKEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const INDEX_HTML = '<!doctype html><html><head><title>Divine</title><link rel="stylesheet" href="/assets/index-abc.css"></head>'
  + '<body><div id="root"></div><script type="module" src="/assets/index-abc.js"></script></body></html>';
const EMBED_HTML = '<!doctype html><html><head><title>Divine Video Widget</title></head><body><script src="/embed-viewer.js"></script></body></html>';
const FAQ_HTML = '<!doctype html><html><head><title>FAQ - Divine</title></head><body><h1>FAQ</h1></body></html>';
const AASA_JSON = JSON.stringify({ applinks: { details: [{ appIDs: ['TEAM.co.openvine.app'] }] } });
const ASSETLINKS_JSON = JSON.stringify([{ target: { package_name: 'co.openvine.app' } }]);

function createMemoryCache() {
  const store = new Map<string, Response>();
  return {
    store,
    async match(req: Request) {
      const hit = store.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req: Request, resp: Response) {
      store.set(req.url, resp.clone());
    },
    async delete(req: Request) {
      return store.delete(req.url);
    },
  };
}

function createMockAssets(overrides: Record<string, { body: string; contentType: string; status?: number }> = {}) {
  const files: Record<string, { body: string; contentType: string; status?: number }> = {
    '/index.html': { body: INDEX_HTML, contentType: 'text/html; charset=utf-8' },
    '/embed.html': { body: EMBED_HTML, contentType: 'text/html; charset=utf-8' },
    '/faq/index.html': { body: FAQ_HTML, contentType: 'text/html; charset=utf-8' },
    '/sw.js': { body: 'self.addEventListener("install", () => {});', contentType: 'application/javascript' },
    '/assets/index-abc.js': { body: 'console.log("app");', contentType: 'application/javascript' },
    '/.well-known/apple-app-site-association': { body: AASA_JSON, contentType: 'application/octet-stream' },
    '/.well-known/assetlinks.json': { body: ASSETLINKS_JSON, contentType: 'application/json' },
    ...overrides,
  };

  const fetchSpy = vi.fn(async (req: Request) => {
    const pathname = new URL(req.url).pathname;
    const entry = files[pathname];
    if (!entry) {
      return new Response('Not Found', { status: 404 });
    }
    const etag = `"etag-${pathname}"`;
    if (req.headers.get('If-None-Match') === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return new Response(entry.body, {
      status: entry.status ?? 200,
      headers: { 'Content-Type': entry.contentType, ETag: etag },
    });
  });

  return { fetch: fetchSpy };
}

function createCtx() {
  const pending: Promise<unknown>[] = [];
  return {
    waitUntil(p: Promise<unknown>) {
      pending.push(p);
    },
    async flush() {
      await Promise.all(pending);
    },
  };
}

function varyTokens(resp: Response) {
  return (resp.headers.get('Vary') || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
}

describe('Cloudflare Worker unified divine-web + divine-router handler', () => {
  let cache: ReturnType<typeof createMemoryCache>;
  let assets: ReturnType<typeof createMockAssets>;
  let fetcher: ReturnType<typeof vi.fn>;
  let env: Record<string, unknown>;
  let worker: ReturnType<typeof createCloudflareWorker>;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    cache = createMemoryCache();
    assets = createMockAssets();
    fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url === 'https://names.divine.video/api/username/lookup/alice') {
        return Response.json({
          username_canonical: 'alice',
          pubkey: ALICE_PUBKEY,
          relays: ['wss://relay.divine.video'],
          status: 'active',
          atproto_did: 'did:plc:alice123',
          atproto_state: 'ready',
        });
      }
      if (url === 'https://names.divine.video/api/username/lookup/nobody') {
        return Response.json({ ok: false, error: 'not found' }, { status: 404 });
      }
      if (url === 'https://names.divine.video/api/username/lookup/broken') {
        return new Response('Bad Gateway', { status: 502, headers: { 'Content-Type': 'text/plain' } });
      }
      if (url.startsWith('https://names.divine.video/.well-known/lnurlp/')) {
        return Response.json({ tag: 'payRequest', callback: 'https://names.divine.video/cb' });
      }
      if (url === `https://relay.divine.video/api/users/${ALICE_PUBKEY}`) {
        return Response.json({
          profile: { display_name: 'Alice Wonder', about: 'Loop maker', nip05: '_@alice.divine.video' },
          social: { follower_count: 42, following_count: 7 },
          stats: { video_count: 3 },
        });
      }
      if (url.startsWith(`https://relay.divine.video/api/users/${ALICE_PUBKEY}/videos`)) {
        return Response.json({ videos: [] });
      }
      if (url.startsWith('https://relay.divine.video/feed/')) {
        return new Response('<rss version="2.0"></rss>', {
          status: 200,
          headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' },
        });
      }
      if (url.startsWith('https://relay.divine.video/api/videos') || url.startsWith('https://relay.divine.video/api/v2/videos')) {
        return Response.json({
          videos: [
            {
              id: 'b'.repeat(64),
              pubkey: ALICE_PUBKEY,
              kind: 34236,
              created_at: 1700000000,
              d_tag: 'clip-1',
              title: 'Cool loop',
              video_url: 'https://media.divine.video/clip-1.mp4',
              thumbnail: 'https://media.divine.video/clip-1.jpg',
            },
          ],
        });
      }
      if (url.startsWith('https://divine-activity-pub.protestnet.workers.dev/')) {
        return Response.json({ links: [{ rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0', href: 'https://divine.video/nodeinfo/2.0' }] });
      }
      if (url.startsWith('https://vaguely-robust-ant.edgecompute.app/')) {
        return new Response(null, { status: 302, headers: { Location: 'https://divine.video/video/xyz' } });
      }
      if (url.startsWith('https://moderation-api.divine.video/check-result/')) {
        return Response.json({ status: 'safe', blocked: false });
      }
      return new Response('Unhandled upstream ' + url, { status: 502 });
    });

    env = {
      ASSETS: assets,
      NAME_SERVER_ORIGIN: 'https://names.divine.video',
      SHORTENER_ORIGIN: 'https://vaguely-robust-ant.edgecompute.app',
      ACTIVITYPUB_ORIGIN: 'https://divine-activity-pub.protestnet.workers.dev',
    };
    worker = createCloudflareWorker({ fetcher, cache });
  });

  describe('retired hosts and www redirects', () => {
    it('returns uncacheable 410 Gone for invite.divine.video and stream.divine.video', async () => {
      for (const host of ['invite.divine.video', 'stream.divine.video', 'invite.dvines.org']) {
        const res = await worker.fetch(new Request(`https://${host}/`), env, createCtx());
        expect(res.status).toBe(410);
        expect(await res.text()).toBe('Gone\n');
        expect(res.headers.get('Cache-Control')).toContain('no-store');
        expect(varyTokens(res)).toContain('host');
      }
    });

    it('redirects www.divine.video and www.dvine.video to canonical apex preserving query string', async () => {
      const r1 = await worker.fetch(new Request('https://www.divine.video/discovery/hot?ref=nav&x=1'), env, createCtx());
      expect(r1.status).toBe(301);
      expect(r1.headers.get('Location')).toBe('https://divine.video/discovery/hot?ref=nav&x=1');
      expect(r1.headers.get('Cache-Control')).toBe('no-store');
      expect(varyTokens(r1)).toContain('host');

      const r2 = await worker.fetch(new Request('https://www.dvine.video/profile?a=b'), env, createCtx());
      expect(r2.status).toBe(301);
      expect(r2.headers.get('Location')).toBe('https://dvine.video/profile?a=b');
    });

    it('serves /.well-known/* on www.divine.video and www.dvine.video with 200 without redirecting', async () => {
      const aasa = await worker.fetch(new Request('https://www.divine.video/.well-known/apple-app-site-association'), env, createCtx());
      expect(aasa.status).toBe(200);
      expect(aasa.headers.get('Content-Type')).toBe('application/json');

      const nip05 = await worker.fetch(new Request('https://www.divine.video/.well-known/nostr.json?name=alice'), env, createCtx());
      expect(nip05.status).toBe(200);
      expect(await nip05.json()).toEqual({
        names: { alice: ALICE_PUBKEY },
        relays: { [ALICE_PUBKEY]: ['wss://relay.divine.video'] },
      });

      const dvineAasa = await worker.fetch(new Request('https://www.dvine.video/.well-known/assetlinks.json'), env, createCtx());
      expect(dvineAasa.status).toBe(200);
      expect(dvineAasa.headers.get('Content-Type')).toBe('application/json');
    });

    it('blocks X-Original-Host spoofing on production domains while honoring it on workers.dev preview hosts', async () => {
      const spoofed = await worker.fetch(
        new Request('https://divine.video/.well-known/nostr.json?name=alice', {
          headers: { 'X-Original-Host': 'invite.divine.video' },
        }),
        env,
        createCtx(),
      );
      expect(spoofed.status).toBe(200);

      const preview = await worker.fetch(
        new Request('https://divine-web-worker.example.workers.dev/', {
          headers: { 'X-Original-Host': 'invite.divine.video' },
        }),
        env,
        createCtx(),
      );
      expect(preview.status).toBe(410);
    });
  });

  describe('dvines.org and dvine.video apex parity', () => {
    it('serves dvines.org /.well-known/nostr.json at 200 without redirecting', async () => {
      const res = await worker.fetch(new Request('https://dvines.org/.well-known/nostr.json?name=alice'), env, createCtx());
      expect(res.status).toBe(200);
      expect(res.headers.get('Location')).toBeNull();
      expect(await res.json()).toEqual({
        names: { alice: ALICE_PUBKEY },
        relays: { [ALICE_PUBKEY]: ['wss://relay.divine.video'] },
      });
    });

    it('serves dvines.org/ and dvine.video/ at 200 HTML', async () => {
      const dvines = await worker.fetch(new Request('https://dvines.org/'), env, createCtx());
      expect(dvines.status).toBe(200);
      expect(dvines.headers.get('Content-Type')).toContain('text/html');

      const dvine = await worker.fetch(new Request('https://dvine.video/'), env, createCtx());
      expect(dvine.status).toBe(200);
      expect(dvine.headers.get('Content-Type')).toContain('text/html');
    });
  });

  describe('creator subdomains (<user>.divine.video, <user>.dvines.org, <user>.dvine.video)', () => {
    it('serves subdomain NIP-05, WebFinger, ATProto DID, and pre-rendered profile HTML', async () => {
      const ctx = createCtx();
      const nip05 = await worker.fetch(new Request('https://alice.divine.video/.well-known/nostr.json'), env, ctx);
      await ctx.flush();
      expect(nip05.status).toBe(200);
      expect(await nip05.json()).toEqual({
        names: { _: ALICE_PUBKEY },
        relays: { [ALICE_PUBKEY]: ['wss://relay.divine.video'] },
      });

      // Second lookup hits caches.default (no second upstream call to names.divine.video)
      const beforeCalls = fetcher.mock.calls.filter(([u]) => String(u).includes('/api/username/lookup/alice')).length;
      expect(beforeCalls).toBe(1);

      const did = await worker.fetch(new Request('https://alice.divine.video/.well-known/atproto-did'), env, createCtx());
      expect(did.status).toBe(200);
      expect(did.headers.get('Content-Type')).toBe('text/plain');
      expect(await did.text()).toBe('did:plc:alice123');

      const wf = await worker.fetch(
        new Request('https://alice.divine.video/.well-known/webfinger?resource=acct:_@alice.divine.video'),
        env,
        createCtx(),
      );
      expect(wf.status).toBe(200);
      expect(wf.headers.get('Content-Type')).toBe('application/jrd+json');
      expect((await wf.json()).subject).toBe('acct:alice@divine.video');

      const afterCalls = fetcher.mock.calls.filter(([u]) => String(u).includes('/api/username/lookup/alice')).length;
      expect(afterCalls).toBe(1);

      // Profile HTML across divine.video, dvines.org, and dvine.video
      for (const apex of ['divine.video', 'dvines.org', 'dvine.video']) {
        const profile = await worker.fetch(new Request(`https://alice.${apex}/`), env, createCtx());
        expect(profile.status).toBe(200);
        expect(profile.headers.get('X-Divine-Subdomain')).toBe('alice');
        expect(varyTokens(profile)).toContain('host');
        const html = await profile.text();
        expect(html).toContain('Alice Wonder');
        expect(html).toContain(`https://alice.${apex}/`);
      }
    });

    it('returns uncacheable 404 on unknown user and uncacheable 503 on name-server failure', async () => {
      const unknownProfile = await worker.fetch(new Request('https://nobody.divine.video/'), env, createCtx());
      expect(unknownProfile.status).toBe(404);
      expect(unknownProfile.headers.get('Cache-Control')).toContain('no-store');

      const unknownNip05 = await worker.fetch(new Request('https://nobody.divine.video/.well-known/nostr.json?name=_'), env, createCtx());
      expect(unknownNip05.status).toBe(200);
      expect(unknownNip05.headers.get('Content-Type')).toBe('application/json');
      expect(unknownNip05.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(unknownNip05.headers.get('Cache-Control')).toContain('no-store');
      expect(await unknownNip05.json()).toEqual({ names: {} });

      const brokenProfile = await worker.fetch(new Request('https://broken.divine.video/'), env, createCtx());
      expect(brokenProfile.status).toBe(503);
      expect(brokenProfile.headers.get('Cache-Control')).toContain('no-store');

      const brokenNip05 = await worker.fetch(new Request('https://broken.divine.video/.well-known/nostr.json?name=_'), env, createCtx());
      expect(brokenNip05.status).toBe(503);
      expect(brokenNip05.headers.get('Cache-Control')).toContain('no-store');

      // Upstream 503 must NOT have been cached
      const brokenCalls = fetcher.mock.calls.filter(([u]) => String(u).includes('/api/username/lookup/broken')).length;
      expect(brokenCalls).toBe(2);
    });
  });

  describe('apex /.well-known/* endpoints', () => {
    it('serves WebFinger, NodeInfo, AASA, assetlinks, and guarded LUD-16 lnurlp', async () => {
      const wf = await worker.fetch(
        new Request('https://divine.video/.well-known/webfinger?resource=acct:alice@divine.video'),
        env,
        createCtx(),
      );
      expect(wf.status).toBe(200);
      expect(wf.headers.get('Content-Type')).toBe('application/jrd+json');

      const nodeinfo = await worker.fetch(new Request('https://divine.video/.well-known/nodeinfo'), env, createCtx());
      expect(nodeinfo.status).toBe(200);
      expect((await nodeinfo.json()).links).toHaveLength(1);

      const lnurlp = await worker.fetch(new Request('https://divine.video/.well-known/lnurlp/alice'), env, createCtx());
      expect(lnurlp.status).toBe(200);
      expect((await lnurlp.json()).tag).toBe('payRequest');

      // Traversal guard and non-divine.video host rejection
      const traversal = await worker.fetch(new Request('https://divine.video/.well-known/lnurlp/..%2fetc'), env, createCtx());
      expect(traversal.status).toBe(404);
      expect(traversal.headers.get('Cache-Control')).toContain('no-store');

      const wrongHost = await worker.fetch(new Request('https://dvines.org/.well-known/lnurlp/alice'), env, createCtx());
      expect(wrongHost.status).toBe(404);
      expect(wrongHost.headers.get('Cache-Control')).toContain('no-store');

      const aasa = await worker.fetch(new Request('https://divine.video/.well-known/apple-app-site-association'), env, createCtx());
      expect(aasa.status).toBe(200);
      expect(aasa.headers.get('Content-Type')).toBe('application/json');

      const assetlinks = await worker.fetch(new Request('https://divine.video/.well-known/assetlinks.json'), env, createCtx());
      expect(assetlinks.status).toBe(200);
      expect(assetlinks.headers.get('Content-Type')).toBe('application/json');
    });
  });

  describe('/l/* shortener, /feed/*, /embed, /sw.js, APIs, and redirects', () => {
    it('forwards /l/* and /api/links/* to SHORTENER Service Binding when bound, else SHORTENER_ORIGIN', async () => {
      // Fallback to SHORTENER_ORIGIN (redirect: manual preserves 302!)
      const originRes = await worker.fetch(new Request('https://divine.video/l/abc123'), env, createCtx());
      expect(originRes.status).toBe(302);
      expect(originRes.headers.get('Location')).toBe('https://divine.video/video/xyz');

      // Service Binding preferred when bound
      const shortenerBinding = {
        fetch: vi.fn(async () => Response.json({ shortUrl: 'https://divine.video/l/new1' }, { status: 201 })),
      };
      const bindingRes = await worker.fetch(
        new Request('https://divine.video/api/links/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'https://divine.video/video/1' }),
        }),
        { ...env, SHORTENER: shortenerBinding },
        createCtx(),
      );
      expect(bindingRes.status).toBe(201);
      expect(shortenerBinding.fetch).toHaveBeenCalledTimes(1);
    });

    it('serves /embed and /embed/ cleanly at 200 with widget headers and no 308 loop', async () => {
      for (const path of ['/embed', '/embed/']) {
        const res = await worker.fetch(new Request(`https://divine.video${path}?npub=npub1abc`), env, createCtx());
        expect(res.status).toBe(200);
        expect(res.headers.get('Location')).toBeNull();
        expect(res.headers.get('Content-Security-Policy')).toBe('frame-ancestors *');
        expect(res.headers.get('Cache-Control')).toBe('public, max-age=1800');
        expect(await res.text()).toContain('embed-viewer.js');
      }
    });

    it('serves /sw.js with Cache-Control: no-cache', async () => {
      const res = await worker.fetch(new Request('https://divine.video/sw.js'), env, createCtx());
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-cache');
    });

    it('serves /api/auth/time, /api/auth/persist-cookie, /api/report, and /api/moderation/check-result/:sha256', async () => {
      const timeRes = await worker.fetch(new Request('https://divine.video/api/auth/time'), env, createCtx());
      expect(timeRes.status).toBe(204);
      expect(timeRes.headers.get('Cache-Control')).toBe('no-store');
      expect(Number(timeRes.headers.get('X-Divine-Time'))).toBeGreaterThan(0);

      const cookieRes = await worker.fetch(
        new Request('https://divine.video/api/auth/persist-cookie', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'divine_jwt', value: btoa('jwt-val'), maxAge: 3600 }),
        }),
        env,
        createCtx(),
      );
      expect(cookieRes.status).toBe(204);
      expect(cookieRes.headers.get('Set-Cookie')).toContain('Domain=.divine.video');

      // Moderation proxy: invalid sha256 -> 400 no-store; valid sha256 -> 200
      const badMod = await worker.fetch(new Request('https://divine.video/api/moderation/check-result/not-a-hash'), env, createCtx());
      expect(badMod.status).toBe(400);
      expect(badMod.headers.get('Cache-Control')).toContain('no-store');

      const sha = 'a'.repeat(64);
      const okMod = await worker.fetch(new Request(`https://divine.video/api/moderation/check-result/${sha}`), env, createCtx());
      expect(okMod.status).toBe(200);
      expect(okMod.headers.get('Cache-Control')).toBe('public, max-age=300');
      expect(await okMod.json()).toEqual({ status: 'safe', blocked: false });

      // /api/report using Worker env secrets
      fetcher.mockImplementationOnce(async () => Response.json({ ticket: { id: 999 } }, { status: 201 }));
      const reportRes = await worker.fetch(
        new Request('https://divine.video/api/report', {
          method: 'POST',
          headers: {
            Origin: 'https://divine.video',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            contentType: 'video',
            reason: 'spam',
            timestamp: Date.now(),
            eventId: 'c'.repeat(64),
            reporterPubkey: ALICE_PUBKEY,
          }),
        }),
        {
          ...env,
          ZENDESK_SUBDOMAIN: 'divine',
          ZENDESK_API_EMAIL: 'ops@divine.video',
          ZENDESK_API_TOKEN: 'test-token',
        },
        createCtx(),
      );
      expect(reportRes.status).toBe(201);
      expect(await reportRes.json()).toEqual({ success: true, ticketId: 999 });
    });

    it('matches Fastly content redirects, /faq prerendered 200, /account-portability -> /exit, and /feed/latest RSS', async () => {
      const redirects: Array<[string, number, string]> = [
        ['/about', 301, 'https://about.divine.video/'],
        ['/press', 301, 'https://about.divine.video/press/'],
        ['/news', 301, 'https://about.divine.video/news/'],
        ['/discord', 302, 'https://discord.gg/d6HpB6XnHp'],
        ['/account-portability?from=settings', 301, 'https://divine.video/exit?from=settings'],
      ];
      for (const [path, status, location] of redirects) {
        const res = await worker.fetch(new Request(`https://divine.video${path}`), env, createCtx());
        expect(res.status, path).toBe(status);
        expect(res.headers.get('Location'), path).toBe(location);
      }

      const faq = await worker.fetch(new Request('https://divine.video/faq'), env, createCtx());
      expect(faq.status).toBe(200);
      expect(await faq.text()).toContain('<title>FAQ - Divine</title>');

      const rss = await worker.fetch(new Request('https://divine.video/feed/latest'), env, createCtx());
      expect(rss.status).toBe(200);
      expect(rss.headers.get('Content-Type')).toContain('application/rss+xml');
    });

    it('caches eligible SSR HTML in caches.default and serves separate variants for Googlebot vs Twitterbot', async () => {
      const ctx1 = createCtx();
      const first = await worker.fetch(
        new Request('https://divine.video/', { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/126.0' } }),
        env,
        ctx1,
      );
      await ctx1.flush();
      expect(first.status).toBe(200);
      expect(first.headers.get('X-Divine-Edge')).toBe('template');

      const second = await worker.fetch(
        new Request('https://divine.video/', { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/126.0' } }),
        env,
        createCtx(),
      );
      expect(second.status).toBe(200);
      expect(second.headers.get('X-Divine-Cache')).toBe('HIT');

      const twitter = await worker.fetch(
        new Request('https://divine.video/', { headers: { 'User-Agent': 'Twitterbot/1.0' } }),
        env,
        createCtx(),
      );
      expect(twitter.status).toBe(200);
      expect(twitter.headers.get('X-Divine-Cache')).toBeNull();
      expect(await twitter.text()).toContain('og:title');
    });

    it('returns uncompressed UTF-8 HTML on Accept-Encoding: gzip so Cloudflare edge handles compression cleanly', async () => {
      const ctx = createCtx();
      const first = await worker.fetch(
        new Request('https://divine.video/', {
          headers: {
            'User-Agent': 'Mozilla/5.0 Chrome/126.0',
            'Accept-Encoding': 'gzip, deflate, br',
          },
        }),
        env,
        ctx,
      );
      await ctx.flush();
      expect(first.status).toBe(200);
      expect(first.headers.get('Content-Encoding')).toBeNull();
      const body1 = await first.text();
      expect(body1.trimStart().toLowerCase()).toContain('<!doctype html');

      const cached = await worker.fetch(
        new Request('https://divine.video/', {
          headers: {
            'User-Agent': 'Mozilla/5.0 Chrome/126.0',
            'Accept-Encoding': 'gzip',
          },
        }),
        env,
        createCtx(),
      );
      expect(cached.status).toBe(200);
      expect(cached.headers.get('X-Divine-Cache')).toBe('HIT');
      expect(cached.headers.get('Content-Encoding')).toBeNull();
      expect((await cached.text()).trimStart().toLowerCase()).toContain('<!doctype html');
    });

    it('prefers NAME_SERVER, ACTIVITYPUB, and MODERATION_SERVICE Service Bindings when bound', async () => {
      const nameServerBinding = {
        fetch: vi.fn(async (input, init) => {
          // Cloudflare workerd throws on redirect: 'error'; enforce workerd-compatible mode.
          expect(init?.redirect).not.toBe('error');
          const reqUrl = typeof input === 'string' ? input : input.url;
          if (reqUrl.includes('/api/username/lookup/bounduser')) {
            return Response.json({
              username_canonical: 'bounduser',
              pubkey: 'b'.repeat(64),
              status: 'active',
              relays: ['wss://relay.divine.video'],
            });
          }
          if (reqUrl.includes('/.well-known/lnurlp/bounduser')) {
            return Response.json({ tag: 'payRequest', callback: 'https://names.divine.video/cb' });
          }
          return Response.json({ ok: false }, { status: 404 });
        }),
      };
      const moderationBinding = {
        fetch: vi.fn(async () => Response.json({ status: 'safe', blocked: false })),
      };
      const apBinding = {
        fetch: vi.fn(async () => Response.json({ version: '2.0' })),
      };

      const boundEnv = {
        ...env,
        NAME_SERVER: nameServerBinding,
        MODERATION_SERVICE: moderationBinding,
        ACTIVITYPUB: apBinding,
      };

      const nip05 = await worker.fetch(
        new Request('https://bounduser.divine.video/.well-known/nostr.json?name=_'),
        boundEnv,
        createCtx(),
      );
      expect(nip05.status).toBe(200);
      expect(await nip05.json()).toMatchObject({ names: { _: 'b'.repeat(64) } });

      const lnurlp = await worker.fetch(
        new Request('https://divine.video/.well-known/lnurlp/bounduser'),
        boundEnv,
        createCtx(),
      );
      expect(lnurlp.status).toBe(200);
      expect(nameServerBinding.fetch).toHaveBeenCalledTimes(2);

      const mod = await worker.fetch(
        new Request(`https://divine.video/api/moderation/check-result/${'c'.repeat(64)}`),
        boundEnv,
        createCtx(),
      );
      expect(mod.status).toBe(200);
      expect(moderationBinding.fetch).toHaveBeenCalledTimes(1);

      const nodeinfo = await worker.fetch(
        new Request('https://divine.video/.well-known/nodeinfo'),
        boundEnv,
        createCtx(),
      );
      expect(nodeinfo.status).toBe(200);
      expect(apBinding.fetch).toHaveBeenCalledTimes(1);
    });

    it('ignores untrusted X-Divine-Client-Class headers so clients cannot poison the browser SSR cache', async () => {
      const ctx1 = createCtx();
      const spoofed = await worker.fetch(
        new Request('https://divine.video/', {
          headers: {
            'User-Agent': 'Mozilla/5.0 Chrome/126.0',
            'X-Divine-Client-Class': 'social',
          },
        }),
        env,
        ctx1,
      );
      await ctx1.flush();
      expect(spoofed.status).toBe(200);
      expect(spoofed.headers.get('X-Divine-Edge')).toBe('template');

      const nextBrowser = await worker.fetch(
        new Request('https://divine.video/', {
          headers: { 'User-Agent': 'Mozilla/5.0 Chrome/126.0' },
        }),
        env,
        createCtx(),
      );
      expect(nextBrowser.status).toBe(200);
      expect(nextBrowser.headers.get('X-Divine-Cache')).toBe('HIT');
      expect(nextBrowser.headers.get('X-Divine-Edge')).toBe('template');
    });

    it('falls back to SPA index.html for dotted SPA routes while returning 404 no-store for missing static assets', async () => {
      for (const spaPath of ['/@alice.smith', '/t/v2.0', '/list/30005:pubkey:my.list']) {
        const res = await worker.fetch(new Request(`https://divine.video${spaPath}`), env, createCtx());
        expect(res.status, spaPath).toBe(200);
        expect(res.headers.get('Content-Type')).toContain('text/html');
        expect(await res.text()).toContain('<div id="root"></div>');
      }

      for (const missingAsset of ['/assets/missing-chunk.js', '/missing-image.png', '/missing-data.json', '/.well-known/missing']) {
        const res = await worker.fetch(new Request(`https://divine.video${missingAsset}`), env, createCtx());
        expect(res.status, missingAsset).toBe(404);
        expect(res.headers.get('Cache-Control')).toContain('no-store');
      }
    });

    it('handles conditional If-None-Match requests without turning prerendered pages or well-known files into 404s', async () => {
      const faqFirst = await worker.fetch(new Request('https://divine.video/faq'), env, createCtx());
      const faqEtag = faqFirst.headers.get('ETag')!;
      expect(faqFirst.status).toBe(200);

      const faqReval = await worker.fetch(
        new Request('https://divine.video/faq', { headers: { 'If-None-Match': faqEtag } }),
        env,
        createCtx(),
      );
      expect(faqReval.status).toBe(200);
      expect(await faqReval.text()).toContain('<title>FAQ - Divine</title>');

      const assetlinksFirst = await worker.fetch(new Request('https://divine.video/.well-known/assetlinks.json'), env, createCtx());
      const assetlinksEtag = assetlinksFirst.headers.get('ETag')!;
      const assetlinksReval = await worker.fetch(
        new Request('https://divine.video/.well-known/assetlinks.json', { headers: { 'If-None-Match': assetlinksEtag } }),
        env,
        createCtx(),
      );
      expect(assetlinksReval.status).toBe(200);
      expect(assetlinksReval.headers.get('Content-Type')).toBe('application/json');
    });

    it('blocks AI scrapers with uncacheable 403 before SSR cache while exempting legal/info pages', async () => {
      for (const ua of ['GPTBot/1.0', 'ClaudeBot/1.0', 'Bytespider']) {
        const res = await worker.fetch(
          new Request('https://divine.video/', { headers: { 'User-Agent': ua } }),
          env,
          createCtx(),
        );
        expect(res.status, ua).toBe(403);
        expect(res.headers.get('Cache-Control')).toContain('no-store');
        expect(await res.text()).toBe('Forbidden\n');
      }

      const faqAllowed = await worker.fetch(
        new Request('https://divine.video/faq', { headers: { 'User-Agent': 'GPTBot/1.0' } }),
        env,
        createCtx(),
      );
      expect(faqAllowed.status).toBe(200);
    });
  });

  describe('wrangler.worker.toml cost & safety guardrails', () => {
    it('does not set global run_worker_first = true, enables global_fetch_strictly_public, and bypasses immutable static assets', () => {
      const config = readFileSync('wrangler.worker.toml', 'utf8');
      expect(config).not.toMatch(/^\s*run_worker_first\s*=\s*true\b/m);
      expect(config).toContain('global_fetch_strictly_public');
      expect(config).toContain('html_handling = "none"');
      expect(config).toContain('not_found_handling = "none"');
      expect(config).toContain('"!/assets/*"');
      expect(config).toContain('"!/favicon*"');
      expect(config).toContain('"!/manifest.webmanifest"');
      expect(config).toContain('"!/robots.txt"');
      expect(config).toContain('"!/sitemap*.xml"');
      // Must NOT bypass Worker for /sw.js, /.well-known/*, or /embed
      expect(config).not.toContain('"!/*.js"');
      expect(config).not.toContain('"!/*.json"');
      expect(config).not.toContain('"!/*.html"');
    });
  });
});
