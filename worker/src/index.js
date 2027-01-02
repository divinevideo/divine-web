// ABOUTME: Unified Cloudflare Worker + Static Assets entrypoint for divine-web.
// ABOUTME: Absorbs divine-router web/profile/wildcard/identity routing and shares edgeHandler with Fastly.

import { createEdgeHandler } from '../../compute-js/src/edgeHandler.js';
import { classifyClientClass } from '../../compute-js/src/routerRules.js';
import { acceptsGzip } from '../../compute-js/src/templateCachePolicy.js';
import {
  createCloudflareRuntime,
  resolveCloudflareHostname,
} from './cloudflareAdapter.js';

function getDefaultEdgeCache() {
  try {
    if (typeof caches !== 'undefined' && caches?.default) {
      return caches.default;
    }
  } catch {
    // Cache API unavailable outside Workers runtime
  }
  return null;
}

function isCacheableHtmlResponse(response) {
  if (!response || response.status !== 200) return false;
  if (response.headers.get('Set-Cookie')) return false;

  const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
  if (!contentType.includes('text/html')) return false;

  const cc = (response.headers.get('Cache-Control') || '').toLowerCase();
  if (!cc.includes('public')) return false;
  if (/(?:^|,|\s)(?:no-store|private|no-cache)(?:$|,|\s|=)/.test(cc)) return false;

  const ttlMatch = cc.match(/(?:s-maxage|max-age)\s*=\s*(\d+)/);
  return Boolean(ttlMatch && Number.parseInt(ttlMatch[1], 10) > 0);
}

function shouldAttemptSsrCache(request, url) {
  if (request.method !== 'GET') return false;
  const path = url.pathname;
  if (
    path.startsWith('/api/')
    || path.startsWith('/.well-known/')
    || path.startsWith('/l/')
    || path === '/l'
    || path === '/sw.js'
    || path.startsWith('/ap/')
    || path === '/ap'
  ) {
    return false;
  }
  return true;
}

function buildSsrCacheKey(hostname, request, url) {
  const clientClass = classifyClientClass(request.headers.get('User-Agent'));
  const encoding = acceptsGzip(request) ? 'gzip' : 'identity';
  return new Request(
    `https://ssr-cache.internal.divine.video/__ssr__/${encodeURIComponent(hostname)}/${clientClass}/${encoding}${url.pathname}${url.search}`,
    { method: 'GET' },
  );
}

export function createCloudflareWorker(options = {}) {
  return {
    async fetch(request, env = {}, ctx = null) {
      const runtime = createCloudflareRuntime(env, ctx, options);
      const handleRequest = createEdgeHandler(runtime);
      const edgeCache = options.cache !== undefined ? options.cache : getDefaultEdgeCache();
      const url = new URL(request.url);
      const hostname = resolveCloudflareHostname(request, url, env);

      const canUseEdgeCache = Boolean(edgeCache) && shouldAttemptSsrCache(request, url);
      const cacheKey = canUseEdgeCache ? buildSsrCacheKey(hostname, request, url) : null;

      if (cacheKey) {
        try {
          const cached = await edgeCache.match(cacheKey);
          if (cached) {
            const hitHeaders = new Headers(cached.headers);
            hitHeaders.set('X-Divine-Cache', 'HIT');
            return new Response(cached.body, {
              status: cached.status,
              statusText: cached.statusText,
              headers: hitHeaders,
            });
          }
        } catch {
          // Ignore Cache API read errors and render fresh
        }
      }

      const event = {
        request,
        waitUntil: (promise) => {
          if (typeof ctx?.waitUntil === 'function') {
            ctx.waitUntil(promise);
          }
        },
      };

      const response = await handleRequest(event);

      if (cacheKey && isCacheableHtmlResponse(response)) {
        const toStore = response.clone();
        const storePromise = edgeCache.put(cacheKey, toStore).catch(() => {});
        event.waitUntil(storePromise);
      }

      return response;
    },
  };
}

export default createCloudflareWorker();
