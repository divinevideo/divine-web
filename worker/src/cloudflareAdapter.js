// ABOUTME: Cloudflare Workers RuntimeAdapter for the shared divine-web edgeHandler.
// ABOUTME: Bridges env.ASSETS, names.divine.video lookups, caches.default, Service Bindings, and env secrets.

import {
  isOwnedHost,
  normalizeHostname,
  OWNED_APEX_DOMAINS,
} from '../../compute-js/src/routerRules.js';
import { uncacheableHostResponse } from '../../compute-js/src/hostCachePolicy.js';

export const DEFAULT_NAME_SERVER_ORIGIN = 'https://names.divine.video';
export const DEFAULT_SHORTENER_ORIGIN = 'https://vaguely-robust-ant.edgecompute.app';
export const DEFAULT_ACTIVITYPUB_ORIGIN = 'https://divine-activity-pub.protestnet.workers.dev';

const USERNAME_CACHE_TTL_ACTIVE_SECS = 60;
const USERNAME_CACHE_TTL_NOT_FOUND_SECS = 30;
const USERNAME_LOOKUP_TIMEOUT_MS = 3000;
const KV_CACHE_TTL_SECS = 3600;

const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
];

// Isolate-level memoization keyed by the ASSETS binding object so atomic
// Worker+Assets deploys avoid repeated reads while unit tests with fresh
// mock bindings never bleed state across test cases.
const staticFileCacheByBinding = new WeakMap();

function getDefaultCache() {
  try {
    if (typeof caches !== 'undefined' && caches?.default) {
      return caches.default;
    }
  } catch {
    // Cache API unavailable in non-Workers test environments
  }
  return null;
}

function getBindingFileCache(assetsBinding) {
  if (!assetsBinding || typeof assetsBinding !== 'object') return null;
  let map = staticFileCacheByBinding.get(assetsBinding);
  if (!map) {
    map = new Map();
    staticFileCacheByBinding.set(assetsBinding, map);
  }
  return map;
}

async function computeSha256Hex(text) {
  if (typeof crypto !== 'undefined' && crypto?.subtle?.digest) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic fallback for runtimes without WebCrypto
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').repeat(8);
}

export function isCloudflarePreviewHost(hostname, env = {}) {
  if (env?.TRUST_ORIGINAL_HOST_HEADER === 'true') return true;
  const normalized = normalizeHostname(hostname);
  if (!normalized) return false;
  return normalized.endsWith('.workers.dev')
    || normalized === 'localhost'
    || normalized === '127.0.0.1'
    || normalized === '[::1]';
}

export function resolveCloudflareHostname(request, url, env = {}) {
  const urlHost = normalizeHostname(url.hostname);
  // On real owned production domains, request.url hostname is authoritative so
  // external clients cannot spoof X-Original-Host / X-Forwarded-Host.
  if (isOwnedHost(urlHost) && env?.TRUST_ORIGINAL_HOST_HEADER !== 'true') {
    return urlHost;
  }
  if (isCloudflarePreviewHost(urlHost, env)) {
    const forwarded = request.headers.get('X-Original-Host') || request.headers.get('X-Forwarded-Host');
    if (forwarded) return normalizeHostname(forwarded);
  }
  return urlHost;
}

function buildAbortSignal(timeoutMs) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

/**
 * Look up a username via names.divine.video with short Cloudflare edge cache
 * on active/not_found results and uncached unavailable status on upstream errors.
 */
export async function lookupUsernameFromNameServer(
  username,
  { env = {}, ctx = null, fetcher = fetch, cache = getDefaultCache() } = {},
) {
  const raw = String(username || '');
  if (!raw || raw.length > 253 || /\s/u.test(raw) || raw === '.' || raw === '..') {
    return { status: 'not_found' };
  }

  const normalized = raw.toLowerCase();
  const origin = (env.NAME_SERVER_ORIGIN || DEFAULT_NAME_SERVER_ORIGIN).replace(/\/+$/, '');
  const lookupUrl = `${origin}/api/username/lookup/${encodeURIComponent(normalized)}`;
  const cacheKey = new Request(lookupUrl, { method: 'GET' });
  const nameServerFetch = env?.NAME_SERVER && typeof env.NAME_SERVER.fetch === 'function'
    ? (input, init) => env.NAME_SERVER.fetch(input, init)
    : fetcher;

  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const parsed = await cached.json();
        if (parsed?.kind === 'active' && parsed.user) {
          return { status: 'ok', user: parsed.user };
        }
        if (parsed?.kind === 'not_found') {
          return { status: 'not_found' };
        }
      }
    } catch {
      // Ignore cache read failures and fetch from origin
    }
  }

  try {
    // Cloudflare workerd only supports redirect: 'follow' | 'manual' (throws on 'error').
    // Using 'manual' prevents following redirects; any 3xx fails the 200/404 status check below.
    const response = await nameServerFetch(lookupUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: buildAbortSignal(USERNAME_LOOKUP_TIMEOUT_MS),
    });

    const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if ((response.status !== 200 && response.status !== 404) || mediaType !== 'application/json') {
      void response.body?.cancel?.().catch(() => {});
      return { status: 'unavailable' };
    }

    let record;
    try {
      record = await response.json();
    } catch {
      return { status: 'unavailable' };
    }

    if (response.status === 404 && record?.ok === false) {
      if (cache) {
        const cacheWrite = cache.put(
          cacheKey,
          new Response(JSON.stringify({ kind: 'not_found' }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': `public, max-age=${USERNAME_CACHE_TTL_NOT_FOUND_SECS}`,
            },
          }),
        ).catch(() => {});
        if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(cacheWrite);
        else await cacheWrite;
      }
      return { status: 'not_found' };
    }

    if (response.status === 200 && record?.status && record.status !== 'active') {
      return {
        status: 'ok',
        user: {
          username_canonical: typeof record.username_canonical === 'string' ? record.username_canonical : undefined,
          pubkey: typeof record.pubkey === 'string' ? record.pubkey : null,
          status: record.status,
          relays: [],
          atproto_state: null,
          atproto_did: null,
        },
      };
    }

    if (
      response.status !== 200
      || record?.status !== 'active'
      || typeof record.pubkey !== 'string'
      || !/^[0-9a-f]{64}$/i.test(record.pubkey)
      || !Array.isArray(record.relays)
      || !record.relays.every((r) => typeof r === 'string')
    ) {
      return { status: 'unavailable' };
    }

    const ready = record.atproto_state === 'ready'
      && typeof record.atproto_did === 'string'
      && record.atproto_did.startsWith('did:');

    const user = {
      username_canonical: typeof record.username_canonical === 'string' ? record.username_canonical : undefined,
      pubkey: record.pubkey.toLowerCase(),
      status: 'active',
      relays: record.relays,
      atproto_state: ready ? 'ready' : null,
      atproto_did: ready ? record.atproto_did : null,
    };

    if (cache) {
      const cacheWrite = cache.put(
        cacheKey,
        new Response(JSON.stringify({ kind: 'active', user }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': `public, max-age=${USERNAME_CACHE_TTL_ACTIVE_SECS}`,
          },
        }),
      ).catch(() => {});
      if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(cacheWrite);
      else await cacheWrite;
    }

    return { status: 'ok', user };
  } catch {
    return { status: 'unavailable' };
  }
}

/**
 * Create a KV-compatible content cache backed by Cloudflare caches.default.
 */
export function createCloudflareContentCache(cache = getDefaultCache()) {
  const keyToRequest = (key) => new Request(`https://kv-cache.internal.divine.video/${encodeURIComponent(key)}`, {
    method: 'GET',
  });

  return {
    async get(key) {
      if (!cache) return null;
      try {
        const hit = await cache.match(keyToRequest(key));
        if (!hit) return null;
        return { text: () => hit.text() };
      } catch {
        return null;
      }
    },

    async put(key, value) {
      if (!cache) return;
      try {
        await cache.put(
          keyToRequest(key),
          new Response(String(value), {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': `public, max-age=${KV_CACHE_TTL_SECS}`,
            },
          }),
        );
      } catch {
        // Ignore cache write errors
      }
    },

    async delete(key) {
      if (!cache) return;
      try {
        await cache.delete(keyToRequest(key));
      } catch {
        // Ignore cache delete errors
      }
    },
  };
}

function buildAssetRequest(pathname, incomingRequest) {
  const headers = new Headers(incomingRequest?.headers || {});
  headers.delete('host');
  // Strip conditional validators so env.ASSETS never returns 304 to internal
  // existence/prerendered-page/well-known checks that expect a 200 payload.
  headers.delete('if-none-match');
  headers.delete('if-modified-since');
  const method = incomingRequest?.method === 'HEAD' ? 'HEAD' : 'GET';
  return new Request(`https://assets.local${pathname}`, { method, headers });
}

const STATIC_ASSET_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'css', 'map', 'html', 'htm', 'json', 'webmanifest',
  'xml', 'txt', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'ico', 'webp',
  'avif', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'wasm', 'mp4', 'webm',
  'mp3', 'ogg', 'wav', 'zip',
]);

function getFileExtension(pathname) {
  const lastSegment = pathname.split('/').pop() || '';
  const dotIdx = lastSegment.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === lastSegment.length - 1) return null;
  return lastSegment.slice(dotIdx + 1).toLowerCase();
}

/**
 * Serve a static request from Cloudflare env.ASSETS configured with
 * html_handling = "none" and not_found_handling = "none".
 */
async function serveCloudflareStaticRequest(assetsBinding, request) {
  if (!assetsBinding || typeof assetsBinding.fetch !== 'function') {
    return null;
  }

  const url = new URL(request.url);
  const pathname = url.pathname;

  // Exact-only paths: never serve SPA index.html for /.well-known/*, /assets/*, or /sw.js.
  const isStrictExactPath = pathname.startsWith('/.well-known/')
    || pathname.startsWith('/assets/')
    || pathname === '/sw.js';

  if (isStrictExactPath) {
    const resp = await assetsBinding.fetch(buildAssetRequest(pathname, request));
    return resp && resp.status !== 404 ? resp : null;
  }

  // Direct file with extension (e.g., /embed.html, /index.html, /favicon.png, /iconic-classics.json).
  // Try ASSETS first; on 404, only return null for known static asset extensions so dotted SPA
  // routes (/@alice.smith, /t/v2.0, /video/34236:pubkey:d.tag, /list/30005:pubkey:my.list) still
  // fall back to index.html.
  const ext = getFileExtension(pathname);
  if (ext) {
    const resp = await assetsBinding.fetch(buildAssetRequest(pathname, request));
    if (resp && resp.status !== 404) {
      return resp;
    }
    if (STATIC_ASSET_EXTENSIONS.has(ext)) {
      return null;
    }
  }

  // Extensionless routes (e.g., /faq, /terms, /privacy, /family, /discovery/classics/restored):
  // Try <path>/index.html first so prerendered pages serve 200 directly without tripping
  // legacy Cloudflare Pages rules in public/_redirects.
  const trimmed = pathname.replace(/\/+$/, '');
  const indexCandidate = trimmed === '' ? '/index.html' : `${trimmed}/index.html`;
  const prerendered = await assetsBinding.fetch(buildAssetRequest(indexCandidate, request));
  if (prerendered && prerendered.status === 200) {
    return prerendered;
  }

  // Fall back to SPA index.html (200)
  if (indexCandidate !== '/index.html') {
    const spa = await assetsBinding.fetch(buildAssetRequest('/index.html', request));
    if (spa && spa.status === 200) {
      return spa;
    }
  }

  return null;
}

async function readCloudflareStaticFile(assetsBinding, pathname) {
  if (!assetsBinding || typeof assetsBinding.fetch !== 'function') {
    throw new Error('ASSETS binding unavailable');
  }
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const fileCache = getBindingFileCache(assetsBinding);
  if (fileCache?.has(normalized)) {
    return fileCache.get(normalized);
  }

  const resp = await assetsBinding.fetch(new Request(`https://assets.local${normalized}`, { method: 'GET' }));
  if (!resp || resp.status !== 200) {
    throw new Error(`${normalized} not found in ASSETS (status ${resp?.status ?? 'null'})`);
  }

  const body = await resp.text();
  const sha256 = await computeSha256Hex(body);
  const result = { body, sha256 };
  fileCache?.set(normalized, result);
  return result;
}

async function proxyUpstream(request, targetUrl, originalHost, fetcher) {
  const headers = new Headers(request.headers);
  for (const h of HOP_BY_HOP_HEADERS) {
    headers.delete(h);
  }
  headers.set('X-Original-Host', originalHost);
  headers.set('X-Forwarded-Host', originalHost);
  headers.set('X-Forwarded-Proto', 'https');

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const forwardReq = new Request(targetUrl, {
    method: request.method,
    headers,
    ...(hasBody && request.body != null ? { body: request.body, duplex: 'half' } : {}),
    redirect: 'manual',
  });

  try {
    return await fetcher(forwardReq);
  } catch (err) {
    console.error('[proxy] Upstream fetch error:', targetUrl, err?.message);
    return uncacheableHostResponse('Bad Gateway', 502, {
      'Content-Type': 'text/plain; charset=utf-8',
    });
  }
}

/**
 * Create the Cloudflare Workers RuntimeAdapter injected into createEdgeHandler().
 */
export function createCloudflareRuntime(env = {}, ctx = null, options = {}) {
  const fetcher = options.fetcher || fetch;
  const cache = options.cache !== undefined ? options.cache : getDefaultCache();
  const contentCache = createCloudflareContentCache(cache);

  return {
    platform: 'cloudflare',
    compressHtml: false,
    enableRouterFeatures: true,
    apexDomains: OWNED_APEX_DOMAINS,
    extraVaryHeaders: ['Host'],

    getEnv(name) {
      return typeof env?.[name] === 'string' ? env[name] : undefined;
    },

    isPreviewHost(hostname) {
      return isCloudflarePreviewHost(hostname, env);
    },

    resolveHostname(request, url) {
      return resolveCloudflareHostname(request, url, env);
    },

    lookupUsername(username) {
      return lookupUsernameFromNameServer(username, { env, ctx, fetcher, cache });
    },

    async getSecret(name) {
      const value = env?.[name];
      return typeof value === 'string' && value.length > 0 ? value : null;
    },

    getContentCache() {
      return contentCache;
    },

    serveStaticRequest(request) {
      return serveCloudflareStaticRequest(env?.ASSETS, request);
    },

    readStaticFile(pathname) {
      return readCloudflareStaticFile(env?.ASSETS, pathname);
    },

    async readStaticIndex() {
      const index = {};
      const shell = await readCloudflareStaticFile(env?.ASSETS, '/index.html');
      index['/index.html'] = { key: `sha256:${shell.sha256}` };

      try {
        const classics = await readCloudflareStaticFile(env?.ASSETS, '/iconic-classics.json');
        index['/iconic-classics.json'] = { key: `sha256:${classics.sha256}` };
      } catch {
        // Optional preburned snapshot; fall back to Funnelcake if absent
      }
      return index;
    },

    fetchBackend(backendName, url, init = {}) {
      const { backend: _ignored, ...rest } = init || {};
      const headers = new Headers(rest.headers || {});
      // Cloudflare Workers rejects or ignores mismatched Host overrides on external fetch;
      // the target URL already carries the authoritative upstream host.
      headers.delete('Host');
      if (backendName === 'archive-moderation' && env?.MODERATION_SERVICE && typeof env.MODERATION_SERVICE.fetch === 'function') {
        return env.MODERATION_SERVICE.fetch(url, { ...rest, headers });
      }
      return fetcher(url, { ...rest, headers });
    },

    proxyShortener(request, url, originalHost) {
      if (env?.SHORTENER && typeof env.SHORTENER.fetch === 'function') {
        const headers = new Headers(request.headers);
        for (const h of HOP_BY_HOP_HEADERS) headers.delete(h);
        headers.set('X-Original-Host', originalHost);
        headers.set('X-Forwarded-Host', originalHost);
        headers.set('X-Forwarded-Proto', 'https');
        const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
        const bindingReq = new Request(`https://shortener.internal${url.pathname}${url.search}`, {
          method: request.method,
          headers,
          ...(hasBody && request.body != null ? { body: request.body, duplex: 'half' } : {}),
          redirect: 'manual',
        });
        return env.SHORTENER.fetch(bindingReq).catch((err) => {
          console.error('[shortener] Service binding error:', err?.message);
          return uncacheableHostResponse('Bad Gateway', 502, {
            'Content-Type': 'text/plain; charset=utf-8',
          });
        });
      }

      const origin = (env?.SHORTENER_ORIGIN || DEFAULT_SHORTENER_ORIGIN).replace(/\/+$/, '');
      return proxyUpstream(request, `${origin}${url.pathname}${url.search}`, originalHost, fetcher);
    },

    proxyActivityPub(request, url, originalHost) {
      const origin = (env?.ACTIVITYPUB_ORIGIN || DEFAULT_ACTIVITYPUB_ORIGIN).replace(/\/+$/, '');
      const apFetcher = env?.ACTIVITYPUB && typeof env.ACTIVITYPUB.fetch === 'function'
        ? (req) => env.ACTIVITYPUB.fetch(req)
        : fetcher;
      return proxyUpstream(request, `${origin}${url.pathname}${url.search}`, originalHost, apFetcher);
    },

    proxyLnurlp(request, url, originalHost) {
      const origin = (env?.NAME_SERVER_ORIGIN || DEFAULT_NAME_SERVER_ORIGIN).replace(/\/+$/, '');
      const nsFetcher = env?.NAME_SERVER && typeof env.NAME_SERVER.fetch === 'function'
        ? (req) => env.NAME_SERVER.fetch(req)
        : fetcher;
      return proxyUpstream(request, `${origin}${url.pathname}${url.search}`, originalHost, nsFetcher);
    },
  };
}
