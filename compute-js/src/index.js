// ABOUTME: Fastly Compute entry point for divine-web static site
// ABOUTME: Handles www redirects, external redirects, NIP-05 from KV, subdomain profiles, dynamic OG tags, and SPA fallback

/// <reference types="@fastly/js-compute" />
import { archiveMediaHash, checkArchiveMedia, isArchiveClip, isArchiveMediaBlocked } from '../../src/lib/archiveMedia.ts';
import { revisionEmbed } from '../../src/lib/revisionEmbed.ts';
import { env } from 'fastly:env';
import { KVStore } from 'fastly:kv-store';
import { SecretStore } from 'fastly:secret-store';
import { PublisherServer } from '@fastly/compute-js-static-publish';
import rc from '../static-publish.rc.js';
import { buildFunnelcakeUrl, getFunnelcakeOriginForApiHost } from './funnelcakeOrigin.js';
import { handleAuthPersistCookie } from './authPersistCookie.js';
import { isJsonWellKnownPath, shouldServeWellKnownBeforeWwwRedirect } from './wellKnownPaths.js';
import { buildCrawlerHtml, cleanText } from './ogTags.js';
import { hexToNpub, decodeNpubToHex, profilePath } from './bech32.js';
import { buildAccountPortabilityRedirectResponse, buildWwwRedirectResponse } from './hostRedirect.js';
import { applyStaticResponseHeaders } from './staticResponseHeaders.js';
import { extractStaticAssetsFromHtml, getStaticAssetCacheKey, readPublishedStaticFile, readPublishedStaticIndex } from './staticContent.js';
import {
  handleAtUsernameOg,
  handleHashtagOgTags,
  handleSearchOgTags,
  handleDiscoveryOgTags,
  handleApexOgTags,
  isVanishedProfile,
} from './crawlerHandlers.js';
import {
  addressableVideoLookup,
  authorVideoLookup,
  decodeRouteId,
  matchesVideoLookup,
  transformVideoApiResponse,
  videoPageCanonicalUrl,
} from './videoMetadata.js';
import { resolveCachedVideoPage } from './videoPageCache.js';
import { compactVideoForHydration, normalizeFeedResponse } from './feedHydration.js';
import { loadPreburnedIconicClassics, PREBURNED_ICONIC_CLASSICS_PATH } from './iconicClassics.js';
import { renderEmbedPage } from './embedPage.js';
import {
  EMBED_WIDGET_ASSET,
  EMBED_WIDGET_MARKER,
  applyEmbedWidgetHeaders,
  isEmbedWidgetPath,
} from './embedWidget.js';
import {
  compressHtmlResponse,
  createEdgeTemplateHeaders,
  getClientClass,
  CRAWLER_VARY_HEADERS,
} from './templateCachePolicy.js';
import {
  profileNotFoundResponse,
  uncacheableHostResponse,
  withHostVary,
  withNoStoreOnError,
} from './hostCachePolicy.js';
import { canPreviewFeedVideo } from './templates/components.js';
import { feedPagePath, renderCategoryPage, renderFeedPage, renderVideoPage, renderProfilePage, renderSearchPage } from './templates/pages.js';
import { isSearchCrawler, isSearchFeedPath, searchFeedFallbackTab, searchFeedPathname, shouldServeFeedToSearchCrawler } from './searchCrawler.js';

const publisherServer = PublisherServer.fromStaticPublishRc(rc);
const DEFAULT_OG_IMAGE = 'https://divine.video/og.png';
const DEFAULT_SITE_DESCRIPTION = 'Watch and share 6-second looping videos on the decentralized Nostr network.';

// Cached static asset paths (extracted from built index.html)
let _staticAssets = null;
let _staticShellKey = null;

/**
 * Extract JS/CSS asset paths from the built index.html in KV store.
 * Reuses the parsed shell when the caller specifies the same published version.
 */
async function getStaticAssets(options) {
  const shellKey = options?.index?.['/index.html']?.key;
  if (_staticAssets && (!options || (shellKey && shellKey === _staticShellKey))) {
    return _staticAssets;
  }

  try {
    const { body, sha256 } = await readPublishedStaticFile('/index.html', options);
    _staticAssets = extractStaticAssetsFromHtml(body);
    _staticShellKey = `sha256:${sha256}`;
    if (!_staticAssets) {
      console.error('Published index.html is missing the Vite app entry script, sha256:', sha256.slice(0, 16) + '...');
      return null;
    }

    console.log('Resolved static assets:', _staticAssets, 'sha256:', sha256.slice(0, 16) + '...');
    return _staticAssets;
  } catch (e) {
    console.error('Failed to resolve static assets:', e.message);
    return null;
  }
}

// Apex domains we serve (used to detect subdomains)
const APEX_DOMAINS = ['dvine.video', 'divine.video'];

// External redirects - always redirect to about.divine.video (Option A)
const EXTERNAL_REDIRECTS = {
  // public/_redirects only covers the Cloudflare deploy, so /about has to be
  // listed here too or Fastly serves the SPA shell and the route 404s.
  '/about': { url: 'https://about.divine.video/', status: 301 },
  '/about/': { url: 'https://about.divine.video/', status: 301 },
  '/press': { url: 'https://about.divine.video/press/', status: 301 },
  '/news': { url: 'https://about.divine.video/news/', status: 301 },
  '/media-resources': { url: 'https://about.divine.video/media-resources/', status: 301 },
  '/news/vine-revisited': { url: 'https://about.divine.video/vine-revisited-a-return-to-the-halcyon-days-of-the-internet/', status: 301 },
  '/discord': { url: 'https://discord.gg/d6HpB6XnHp', status: 302 },
};

addEventListener("fetch", (event) => event.respondWith(handleRequest(event)));

// The subdomain branch below answers almost every path, so responses depend on
// the visitor's host. Vary on the host headers everywhere so a shared cache
// keyed on the backend Host never serves one host's response to another.
async function handleRequest(event) {
  let response;
  try {
    response = await routeRequest(event);
  } catch (err) {
    // An escaped error would otherwise become a runtime 500 with no cache
    // headers, which a shared cache could store under the backend key.
    console.error('Unhandled request error:', err?.message, err?.stack);
    response = uncacheableHostResponse('Internal Server Error', 500);
  }
  return withHostVary(response);
}

async function routeRequest(event) {
  const version = env('FASTLY_SERVICE_VERSION');
  console.log('FASTLY_SERVICE_VERSION', version);

  const request = event.request;
  const url = new URL(request.url);

  // Check for original host passed by divine-router
  const originalHost = request.headers.get('X-Original-Host');
  const forwardedHost = request.headers.get('X-Forwarded-Host');
  const hostnameToUse = originalHost || forwardedHost || url.hostname;
  const funnelcakeTarget = getFunnelcakeOriginForApiHost(hostnameToUse);
  const isApexDomain = APEX_DOMAINS.includes(hostnameToUse) || hostnameToUse.endsWith('.edgecompute.app');
  const isSearchEngine = isSearchRequest(request);
  const serveSearchFeed = isApexDomain && (
    getClientClass(request) !== null
      ? isSearchEngine && isSearchFeedPath(url.pathname)
      : shouldServeFeedToSearchCrawler(url.pathname, request.headers.get('User-Agent') || '')
  );

  console.log('Request hostname:', url.hostname, 'original:', originalHost, 'path:', url.pathname);

  // App-link verification files must be served directly for every claimed host.
  // Do this before the generic www redirect so iOS/Android and deploy checks get 200 JSON.
  if (shouldServeWellKnownBeforeWwwRedirect(hostnameToUse, url.pathname)) {
    return await serveStaticWellKnownFile(request, url.pathname);
  }

  // 1. Redirect www.* to apex domain (e.g., www.divine.video -> divine.video)
  const wwwRedirect = buildWwwRedirectResponse(url, hostnameToUse);
  if (wwwRedirect) {
    return wwwRedirect;
  }

  // 1a. Shared routes that must work on both apex and creator vanity subdomains (#817).
  // Serve sw.js with no-cache so browsers always get the latest service worker.
  if (url.pathname === '/sw.js') {
    const response = await publisherServer.serveRequest(request);
    if (response != null && !await isSpaFallback(request, response)) {
      const headers = applyStaticResponseHeaders(response.headers, { isHtml: false });
      headers.set('Cache-Control', 'no-cache');
      return withNoStoreOnError(new Response(response.body, {
        status: response.status,
        headers,
      }));
    }
    return uncacheableHostResponse('Not Found', 404);
  }

  if (url.pathname === '/api/auth/time' && request.method === 'GET') {
    return new Response(null, {
      status: 204,
      headers: { 'Cache-Control': 'no-store', 'X-Divine-Time': String(Date.now()) },
    });
  }

  // Content report API (creates Zendesk tickets).
  if (url.pathname === '/api/report') {
    return withNoStoreOnError(await handleReport(request));
  }

  // Server-set cross-subdomain auth cookie. Browsers handle Set-Cookie far
  // more reliably than client-side document.cookie writes, which silently fail
  // in some contexts (Brave, Firefox ETP-Strict, etc). Same-origin so no CORS.
  if (url.pathname === '/api/auth/persist-cookie') {
    return withNoStoreOnError(await handleAuthPersistCookie(request, hostnameToUse));
  }

  // 2. Check if this is a subdomain request (e.g., alice.dvine.video)
  const subdomain = getSubdomain(hostnameToUse);
  
  if (subdomain) {
    // A miss or error on one subdomain must never be stored under the shared
    // backend cache key, where another host (including the apex) would get it.
    return withNoStoreOnError(await handleSubdomainRequest(subdomain, url, request, hostnameToUse));
  }

  // 3. Handle external redirects
  const redirect = EXTERNAL_REDIRECTS[url.pathname];
  if (redirect) {
    return Response.redirect(redirect.url, redirect.status);
  }

  // 3a. /account-portability moved to /exit (#591). After the www redirect, so
  // www takes one hop to the apex and then one to /exit.
  const accountPortabilityRedirect = buildAccountPortabilityRedirectResponse(url, hostnameToUse);
  if (accountPortabilityRedirect) {
    return accountPortabilityRedirect;
  }

  // 3b. Handle /@username paths on apex domain (e.g., divine.video/@samuelgrubbs)
  const atUsernameMatch = url.pathname.match(/^\/@([a-zA-Z0-9_-]+)$/);
  if (atUsernameMatch) {
    const username = atUsernameMatch[1].toLowerCase();
    console.log('Handling @username profile for:', username);
    // Social unfurlers get compact OG cards; search engines get the full
    // edge-rendered profile HTML with video links for crawling.
    if (isSocialMediaCrawler(request) && !isSearchEngine) {
      try {
        const ogResponse = await handleAtUsernameOg(username, url);
        if (ogResponse) return ogResponse;
      } catch (err) {
        console.error('@username crawler OG error:', err.message);
      }
    }
    try {
      return await handleSubdomainProfile(username, url, request, hostnameToUse, false);
    } catch (err) {
      console.error('@username profile error:', err.message, err.stack);
      // Fall through to SPA handler which will render the client-side @username route
    }
  }

  // 4. Handle .well-known requests
  if (url.pathname.startsWith('/.well-known/')) {
    // 4a. NIP-05 from KV store
    if (url.pathname === '/.well-known/nostr.json') {
      console.log('Handling NIP-05 request');
      try {
        return await handleNip05(url);
      } catch (err) {
        console.error('NIP-05 handler error:', err.message, err.stack);
        return jsonResponse({ error: 'Handler error', details: err.message }, 500);
      }
    }

    // 4b. Serve other .well-known files (apple-app-site-association, assetlinks.json)
    // These must be served as JSON, not the SPA fallback.
    // apple-app-site-association has no file extension, so the static publisher
    // cannot detect its content type - we handle it explicitly here.
    console.log('Handling .well-known file:', url.pathname);
    return await serveStaticWellKnownFile(request, url.pathname);
  }

  // 5. Handle /embed/:id — minimal autoplaying iframe for twitter:player / Slack
  if (url.pathname.startsWith('/embed/')) {
    const videoId = url.pathname.split('/embed/')[1]?.split('?')[0];
    if (videoId) {
      let videoMeta = null;
      try {
        const result = await fetchVideoMetadataWithStatus(videoId, undefined, {
          verifyExactEvent: !/^[0-9a-f]{64}$/i.test(decodeRouteId(videoId)),
          author: url.searchParams.get('author'),
        });
        if (result.revisionId) return revisionEmbed(result.revisionId);
        if (result.status === 'ok') videoMeta = result.meta;
      } catch (e) {
        console.error('Embed: failed to fetch video metadata:', e.message);
      }
      if (!videoMeta?.videoUrl || videoMeta.age_restricted) {
        return new Response('Video not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }
      const html = renderEmbedPage({
        videoUrl: videoMeta.videoUrl,
        mime: videoMeta.videoMime,
        poster: videoMeta.thumbnail,
        title: videoMeta.title,
      });
      return new Response(html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'Content-Security-Policy': 'frame-ancestors *',
          'X-Robots-Tag': 'noindex',
        },
      });
    }
  }

  // Serve full video pages to browsers and search crawlers, except browser
  // contextual feed links (?source=...) where the SPA reconciles source-feed
  // moderation and viewer filters before rendering media.
  const isCrawler = isSocialMediaCrawler(request);
  const isContextualFeedBrowserRequest = !isCrawler && Boolean(url.searchParams.get('source'));
  const useVideoPageTemplate = (!isCrawler && !isContextualFeedBrowserRequest) || isSearchEngine;
  const videoId = url.pathname.match(/^\/(?:video|v)\/([^/]+)\/?$/)?.[1];
  const isLegacyAlias = url.pathname.startsWith('/v/');
  // A plain video ID can match another author's video, so ?author=<hex> holds
  // the page and preview to that author (#778).
  const author = videoId && !isLegacyAlias
    ? authorVideoLookup(videoId, url.searchParams.get('author'))?.pubkey ?? null
    : null;
  const videoPageAssets = videoId && useVideoPageTemplate ? await getStaticAssets() : null;
  if (videoId && videoPageAssets) {
    console.log('Handling video page, id:', videoId);
    try {
      const videoPageResponse = await handleVideoPage(event, request, {
        videoId, isLegacyAlias, author, staticAssets: videoPageAssets, funnelcakeTarget,
      });
      if (videoPageResponse) {
        return videoPageResponse;
      }
    } catch (err) {
      console.error('Video page handler error:', err.message, err.stack);
    }
    console.log('Video page fallthrough to SPA handler');
  }

  // Search engines get the videos and links on category and creator pages.
  // Link-preview bots, and searches whose page can't render, get the OG cards below.
  if (isSearchEngine) {
    try {
      const pageResponse = await handleSearchEnginePage(request, url, funnelcakeTarget);
      if (pageResponse) return pageResponse;
    } catch (err) {
      console.error('Search engine page error:', err.message, err.stack);
    }
  }

  // 6. Handle dynamic OG meta tags for crawler requests
  if (isCrawler && !serveSearchFeed) {
    if (videoId && (!useVideoPageTemplate || isLegacyAlias)) {
      console.log('Handling video OG tags for crawler, path:', url.pathname);
      const ogResponse = await handleVideoOgTags(request, videoId, isLegacyAlias, funnelcakeTarget, author);
      if (ogResponse) {
        return ogResponse;
      }
      console.log('Falling through to SPA handler');
    }

    if (url.pathname.startsWith('/profile/')) {
      const ogResponse = await handleProfileOgTags(request, url, funnelcakeTarget);
      if (ogResponse) {
        return ogResponse;
      }
    }

    if (url.pathname === '/category' || url.pathname.startsWith('/category/')) {
      const ogResponse = await handleCategoryOgTags(request, url, funnelcakeTarget);
      if (ogResponse) {
        return ogResponse;
      }
    }

    if (url.pathname.startsWith('/t/')) {
      const tag = decodeURIComponent(url.pathname.slice(3).split('?')[0]);
      const ogResponse = await handleHashtagOgTags(tag);
      if (ogResponse) return ogResponse;
    }

    if (url.pathname === '/search') {
      const ogResponse = handleSearchOgTags(url.searchParams.get('q'));
      if (ogResponse) return ogResponse;
    }

    const hasRestorationPageMetadata = /^\/discovery\/classics\/restored\/?$/.test(url.pathname);
    if (!hasRestorationPageMetadata && (url.pathname === '/discovery' || url.pathname.startsWith('/discovery/'))) {
      const type = url.pathname === '/discovery'
        ? ''
        : url.pathname.slice('/discovery/'.length).split('?')[0];
      const ogResponse = await handleDiscoveryOgTags(type);
      if (ogResponse) return ogResponse;
    }
  }

  // 7. Proxy RSS feed requests to the relay backend (serves application/rss+xml)
  if (url.pathname.startsWith('/feed/') || url.pathname === '/feed') {
    console.log('Proxying RSS feed request to relay:', url.pathname);
    return fetchFromFunnelcake(funnelcakeTarget, `${url.pathname}${url.search}`, {
      method: request.method,
      accept: request.headers.get('Accept') || '*/*',
    });
  }

  // 9. Serve static content with SPA fallback (handled by PublisherServer config)
  // Detect pages that benefit from edge-injected feed data
  const isApexLanding = isApexDomain && (url.pathname === '/' || url.pathname === '/index.html');
  const feedPathname = serveSearchFeed ? searchFeedPathname(url.pathname) : url.pathname;
  const discoveryFeedType = isApexDomain ? getDiscoveryFeedType(feedPathname) : null;
  const isSearchPage = isApexDomain && url.pathname === '/search';
  const shouldRenderFeedPage = isApexLanding || discoveryFeedType;

  if (isApexLanding && isSocialMediaCrawler(request) && !serveSearchFeed) {
    const ogResponse = await handleApexOgTags();
    if (ogResponse) return ogResponse;
  }

  // Edge-templated feed pages
  if (shouldRenderFeedPage) {
    try {
      const feedType = discoveryFeedType || 'classics';
      const feedPageResponse = await handleFeedPage(event, feedType, funnelcakeTarget, feedPathname);
      if (feedPageResponse) {
        return feedPageResponse;
      }
    } catch (err) {
      console.error('Edge template feed page error:', err.message);
      // Fall through to SPA
    }
  }

  // Search crawlers skipped the OG handlers above to get the feed page. When it
  // did not render, the SPA shell would give them the homepage's metadata.
  const searchFallbackTab = serveSearchFeed ? searchFeedFallbackTab(url.pathname) : null;
  if (searchFallbackTab) {
    const ogResponse = await handleDiscoveryOgTags(searchFallbackTab);
    if (ogResponse) return ogResponse;
  }

  // Edge-templated search page
  if (isSearchPage && url.searchParams.get('q')) {
    try {
      const searchResponse = await handleSearchPage(url.searchParams.get('q'), funnelcakeTarget, request);
      if (searchResponse) {
        return searchResponse;
      }
    } catch (err) {
      console.error('Edge template search page error:', err.message);
    }
  }

  // `/embed` is the clean URL for the profile widget that lives at
  // public/embed.html, and it is what GetEmbedPage hands users. public/_redirects
  // declares the rewrite, but that file is a Cloudflare Pages / Netlify
  // convention this worker never reads, so on Fastly the path fell through to
  // the SPA shell below. `embed` is a single segment, so the client router
  // matched `/:nip19` and rendered the 404 page inside the subscriber's iframe.
  // Note this is distinct from the `/embed/:id` video player handled above;
  // that check requires the trailing slash, so the two do not collide.
  // GET only: the marker check below reads the body, which a HEAD response does
  // not carry, so intercepting HEAD would log a false alarm and fall through to
  // the SPA anyway — exactly what the normal static path does for it.
  if (request.method === 'GET' && isEmbedWidgetPath(url.pathname)) {
    const widgetUrl = new URL(EMBED_WIDGET_ASSET, url.origin);
    widgetUrl.search = url.search;
    const widgetHeaders = new Headers(request.headers);
    // The publisher hands back the br/gzip KV variant whenever the client
    // accepts one, and those bytes are not text. Ask for identity so the body
    // can be read; the shell is 1.1KB and the edge caches it for 30 minutes.
    widgetHeaders.delete('Accept-Encoding');
    // Reading the body back drops the publisher's ETag, so never let it answer
    // a 304 from validators the response no longer issues.
    widgetHeaders.delete('If-None-Match');
    widgetHeaders.delete('If-Modified-Since');
    const widgetResponse = await publisherServer.serveRequest(
      new Request(widgetUrl, { method: request.method, headers: widgetHeaders }),
    );
    if (widgetResponse != null && widgetResponse.status === 200) {
      // The publisher answers a missing asset with the SPA shell at HTTP 200,
      // so a non-null response is not proof we got the widget. Framing and
      // caching the 404 page for half an hour is the failure this route exists
      // to prevent, so verify the body before committing to those headers.
      const body = await widgetResponse.text();
      if (body.includes(EMBED_WIDGET_MARKER)) {
        return new Response(body, {
          status: 200,
          headers: applyEmbedWidgetHeaders(
            applyStaticResponseHeaders(widgetResponse.headers, { decoded: true }),
          ),
        });
      }
      console.error('Embed widget missing from published assets; falling through to SPA');
    }
  }

  // Serve static content (JS, CSS, images, etc.) with SPA fallback
  const response = await servePublisherResponse(request);
  if (response != null) {
    return response;
  }

  return new Response('Not Found', { status: 404 });
}

/**
 * Whether the publisher answered for index.html because the file is missing. A
 * 304 doesn't say which file it is about, so ask again without the conditions.
 */
async function isSpaFallback(request, response) {
  let answer = response;
  if (response.status === 304) {
    const headers = new Headers(request.headers);
    headers.delete('If-None-Match');
    headers.delete('If-Modified-Since');
    answer = await publisherServer.serveRequest(new Request(request.url, { method: request.method, headers }));
  }
  return answer == null || (answer.headers.get('Content-Type')?.includes('text/html') ?? false);
}

async function servePublisherResponse(request) {
  const response = await publisherServer.serveRequest(request);
  const isAssetPath = new URL(request.url).pathname.startsWith('/assets/');
  if (response == null) {
    return isAssetPath ? uncacheableHostResponse('Not Found', 404) : null;
  }
  // Never serve the SPA index.html fallback for a missing hashed asset chunk (#816).
  if (isAssetPath && await isSpaFallback(request, response)) {
    return uncacheableHostResponse('Not Found', 404);
  }
  const isHtmlResponse = response.headers.get('Content-Type')?.includes('text/html') ?? false;
  const headers = applyStaticResponseHeaders(response.headers, { isHtml: isHtmlResponse });
  return new Response(response.body, {
    status: response.status,
    headers,
  });
}

/**
 * Handle every request on a user subdomain (e.g. alice.dvine.video/...):
 * NIP-05, other .well-known files, and the edge-rendered profile page.
 */
async function handleSubdomainRequest(subdomain, url, request, hostnameToUse) {
  // Subdomain .well-known requests
  if (url.pathname.startsWith('/.well-known/')) {
    if (url.pathname === '/.well-known/nostr.json') {
      console.log('Handling subdomain NIP-05 for:', subdomain);
      try {
        return await handleSubdomainNip05(subdomain);
      } catch (err) {
        console.error('Subdomain NIP-05 error:', err.message, err.stack);
        return uncacheableHostResponse(JSON.stringify({ error: 'Handler error' }), 500, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
      }
    }
    // Other .well-known files (apple-app-site-association, assetlinks.json)
    console.log('Handling subdomain .well-known file:', url.pathname);
    return await serveStaticWellKnownFile(request, url.pathname);
  }

  // Subdomain profile - serve SPA with injected user data
  console.log('Handling subdomain profile for:', subdomain);
  try {
    return await handleSubdomainProfile(subdomain, url, request, hostnameToUse, true);
  } catch (err) {
    console.error('Subdomain profile error:', err.message, err.stack);
    return profileNotFoundResponse();
  }
}

async function serveStaticWellKnownFile(request, pathname) {
  const wkResponse = await publisherServer.serveRequest(request);
  // Guard: if publisher returns text/html, it's the SPA fallback, not the real file.
  if (wkResponse != null && wkResponse.status === 200 && !wkResponse.headers.get('Content-Type')?.includes('text/html')) {
    const headers = applyStaticResponseHeaders(wkResponse.headers, { isHtml: false });
    const contentType = isJsonWellKnownPath(pathname)
      ? 'application/json'
      : headers.get('Content-Type') || 'application/octet-stream';
    headers.set('Content-Type', contentType);
    headers.set('Cache-Control', 'public, max-age=3600');
    return new Response(wkResponse.body, { status: 200, headers });
  }

  // Also reached for www and subdomain hosts before their own handling, so a
  // miss must not be stored under the shared backend key.
  return uncacheableHostResponse('Not Found', 404);
}

/**
 * Map discovery route to feed type and API params.
 */
function getDiscoveryFeedType(pathname) {
  const match = pathname.match(/^\/discovery\/(new|hot|classics|top)$/);
  if (!match) return null;
  const tab = match[1];
  // 'new' is disabled (#513: unmoderated new-video discovery) — let the SPA
  // shell serve it so the client-side redirect to /discovery/hot runs.
  if (tab === 'new' || tab === 'top') return null;
  if (tab === 'hot') return 'trending';
  if (tab === 'classics') return 'classics';
  return null;
}

/**
 * Get Funnelcake API URL for a given feed type.
 */
function getFeedApiUrl(feedType) {
  switch (feedType) {
    // v2 envelope carries the opaque cursor the client needs to keep paginating
    // past the injected first page; v1 arrays cannot express one for this feed.
    case 'trending': return '/api/v2/videos?sort=watching&limit=10';
    case 'recent': return '/api/videos?sort=recent&limit=10';
    case 'classics': return '/api/videos?sort=loops&limit=12&classic=true&platform=vine&offset=0';
    default: return '/api/videos?sort=trending&limit=10';
  }
}

function fetchFromFunnelcake(target, path, options = {}) {
  const {
    method = 'GET',
    accept = 'application/json',
  } = options;

  return fetch(buildFunnelcakeUrl(target, path), {
    backend: target.backend,
    method,
    headers: {
      'Accept': accept,
      'Host': target.hostHeader,
    },
  });
}

/**
 * Fetch feed data with KV cache (stale-while-revalidate pattern).
 * Returns cached data if fresh (<60s), otherwise fetches from Funnelcake API
 * and updates the cache for the next request.
 */
async function fetchFeedData(
  feedType = 'trending',
  funnelcakeTarget = getFunnelcakeOriginForApiHost(),
  event = null,
  { forceRefresh = false } = {}
) {
  const CACHE_KEY = feedType === 'classics'
    ? `cache:feed:${feedType}:${funnelcakeTarget.apiHost}`
    : `cache:feed:${feedType}`;
  const CACHE_TTL_SECONDS = 60;
  const STALE_MAX_AGE_SECONDS = 3600;

  const contentStore = new KVStore('divine-web-content');
  let staleData = null;

  // 1. Check KV cache
  try {
    const cached = await contentStore.get(CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(await cached.text());
      const ageSeconds = Math.floor(Date.now() / 1000) - parsed.timestamp;
      if (ageSeconds < CACHE_TTL_SECONDS) {
        console.log(`Feed ${feedType} cache hit, age:`, ageSeconds, 's');
        return parsed.data;
      }
      if (ageSeconds < STALE_MAX_AGE_SECONDS && parsed.data) {
        staleData = parsed.data;
      }
      console.log(`Feed ${feedType} cache stale, age:`, ageSeconds, 's');
    }
  } catch (e) {
    console.error('KV cache read error:', e.message);
  }

  const refreshFeed = async () => {
    try {
      const apiPath = getFeedApiUrl(feedType);
      const resp = await fetchFromFunnelcake(funnelcakeTarget, apiPath);
      if (resp.ok) {
        const freshData = normalizeFeedResponse(await resp.json());
        try {
          await contentStore.put(CACHE_KEY, JSON.stringify({
            data: freshData,
            timestamp: Math.floor(Date.now() / 1000),
          }));
          console.log(`Feed ${feedType} cached in KV`);
        } catch (e) {
          console.error('KV cache write error:', e.message);
        }
        return freshData;
      }
      console.error(`Funnelcake ${feedType} fetch failed:`, resp.status);
    } catch (e) {
      console.error(`Funnelcake ${feedType} fetch error:`, e.message);
    }
    return null;
  };

  // True SWR: return stale data immediately and revalidate in background,
  // unless caller is already a background revalidation that needs fresh data.
  if (!forceRefresh && staleData && typeof event?.waitUntil === 'function') {
    event.waitUntil(refreshFeed().catch((e) => {
      console.error(`Background feed ${feedType} refresh failed:`, e.message);
    }));
    return staleData;
  }

  return (await refreshFeed()) ?? staleData;
}

/**
 * Handle NIP-05 requests by looking up usernames in the divine-names KV store.
 * Returns JSON in NIP-05 format: { "names": { "username": "pubkey" }, "relays": { "pubkey": [...] } }
 */
async function handleNip05(url) {
  const name = url.searchParams.get('name');
  
  // NIP-05 requires a name parameter
  if (!name) {
    return jsonResponse({ error: 'Name is required.' }, 400);
  }

  try {
    const store = new KVStore('divine-names');
    const entry = await store.get(`user:${name.toLowerCase()}`);
    
    if (!entry) {
      // User not found - return empty names object per NIP-05
      return jsonResponse({ names: {} });
    }

    const userData = JSON.parse(await entry.text());
    
    // Build NIP-05 response
    const response = {
      names: {
        [name.toLowerCase()]: userData.pubkey
      }
    };

    // Include relays if available
    if (userData.relays && userData.relays.length > 0) {
      response.relays = {
        [userData.pubkey]: userData.relays
      };
    }

    return jsonResponse(response);
  } catch (error) {
    console.error('NIP-05 KV error:', error);
    return jsonResponse({ error: 'Internal server error' }, 500);
  }
}

/**
 * Handle content report API requests.
 * Ported from functions/api/report.ts (CF Pages Function) for Fastly Compute.
 * Creates Zendesk tickets for content reports from the web client.
 */
async function handleReport(req) {
  const REPORT_ALLOWED_ORIGINS = [
    'https://divine.video',
    'https://www.divine.video',
    'https://staging.divine.video',
    'https://dvine.video',
    'http://localhost:5173',
    'http://localhost:4173',
    'http://localhost:8080',
    'https://localhost:8080',
  ];
  const PAGES_PREVIEW_RE = /^https:\/\/[a-z0-9-]+\.divine-web-fm8\.pages\.dev$/;
  const CREATOR_SUBDOMAIN_RE = /^https:\/\/[a-z0-9-]+\.(?:divine|dvine)\.video$/;

  const origin = req.headers.get('Origin') || '';
  const isAllowed = REPORT_ALLOWED_ORIGINS.includes(origin)
    || PAGES_PREVIEW_RE.test(origin)
    || CREATOR_SUBDOMAIN_RE.test(origin);

  const corsHeaders = {
    'Access-Control-Allow-Origin': isAllowed ? origin : '',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };

  // OPTIONS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // POST only
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // Reject disallowed origins
  if (!isAllowed) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
      status: 403,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    // Read credentials from Fastly Secret Store
    const store = new SecretStore('divine_web_secrets');
    const [subdomain, email, token] = await Promise.all([
      store.get('ZENDESK_SUBDOMAIN').then(s => s?.plaintext()),
      store.get('ZENDESK_API_EMAIL').then(s => s?.plaintext()),
      store.get('ZENDESK_API_TOKEN').then(s => s?.plaintext()),
    ]);

    if (!subdomain || !email || !token) {
      console.error('[report] Missing Zendesk secret store keys');
      return new Response(JSON.stringify({ error: 'Server configuration error' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    let body;
    try {
      body = await req.json();
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { contentType, reason, timestamp, eventId, pubkey, reporterPubkey, reporterName, reporterEmail, details, contentUrl } = body;

    // Validate required fields
    if (!contentType || !reason || !timestamp) {
      return new Response(JSON.stringify({ error: 'Missing required fields: contentType, reason, timestamp' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!eventId && !pubkey) {
      return new Response(JSON.stringify({ error: 'Must provide either eventId or pubkey' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Determine requester identity
    let requesterEmail;
    let isAuthenticated;

    if (reporterPubkey) {
      requesterEmail = `${reporterPubkey}@reports.divine.video`;
      isAuthenticated = true;
    } else if (reporterEmail) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reporterEmail)) {
        return new Response(JSON.stringify({ error: 'Invalid email format' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      requesterEmail = reporterEmail;
      isAuthenticated = false;
    } else {
      return new Response(JSON.stringify({ error: 'Must provide either reporterPubkey or reporterEmail' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Determine priority based on reason
    let priority = 'normal';
    if (reason === 'csam' || reason === 'illegal') priority = 'urgent';
    else if (reason === 'violence' || reason === 'harassment' || reason === 'impersonation') priority = 'high';

    // Build ticket
    const subject = `[Content Report] ${reason} - ${contentType}`;
    const tags = [
      'content-report',
      'client-divine-web',
      `reason-${reason}`,
      `type-${contentType}`,
      isAuthenticated ? 'authenticated' : 'anonymous',
    ];

    const bodyParts = [
      `**Content Type:** ${contentType}`,
      `**Reason:** ${reason}`,
    ];
    if (eventId) bodyParts.push(`**Event ID:** ${eventId}`);
    if (pubkey) bodyParts.push(`**Reported Pubkey:** ${pubkey}`);
    if (contentUrl) bodyParts.push(`**Content URL:** ${contentUrl}`);
    if (details) bodyParts.push(`\n**Details:**\n${details}`);
    bodyParts.push(`\n**Reported at:** ${new Date(timestamp).toISOString()}`);
    bodyParts.push(`**Reporter:** ${isAuthenticated ? `Authenticated user (${reporterPubkey})` : `Anonymous (${reporterEmail})`}`);

    const ticketPayload = {
      ticket: {
        subject,
        comment: { body: bodyParts.join('\n') },
        requester: { email: requesterEmail, name: reporterName || reporterPubkey || reporterEmail },
        tags,
        priority,
      },
    };

    // Create Zendesk ticket via named backend.
    // The 'zendesk' backend must be created in the Fastly console pointing to
    // {subdomain}.zendesk.com. ZENDESK_SUBDOMAIN must match the backend address —
    // Fastly pins TLS to the declared backend host.
    const zendeskUrl = `https://${subdomain}.zendesk.com/api/v2/tickets.json`;
    const authHeader = btoa(`${email}/token:${token}`);

    const zendeskResponse = await fetch(zendeskUrl, {
      backend: 'zendesk',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${authHeader}`,
      },
      body: JSON.stringify(ticketPayload),
    });

    if (!zendeskResponse.ok) {
      const errorText = await zendeskResponse.text();
      console.error('[report] Zendesk API error:', zendeskResponse.status, errorText);
      return new Response(JSON.stringify({ error: 'Failed to create ticket' }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const result = await zendeskResponse.json();
    return new Response(JSON.stringify({ success: true, ticketId: result.ticket?.id }), {
      status: 201,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('[report] Error:', err);
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}

/**
 * Helper to create JSON responses with proper headers
 */
function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=300', // Cache for 5 minutes
    },
  });
}

/**
 * Extract subdomain from hostname if it's a user subdomain.
 * Returns null for apex domains, www, or other reserved subdomains.
 */
function getSubdomain(hostname) {
  for (const apex of APEX_DOMAINS) {
    if (hostname === apex) {
      return null; // Apex domain, no subdomain
    }
    if (hostname.endsWith('.' + apex)) {
      const subdomain = hostname.slice(0, -(apex.length + 1));
      // Skip reserved subdomains.
      if (
        subdomain === 'www' ||
        subdomain === 'admin' ||
        subdomain === 'api'
      ) {
        return null;
      }
      // Skip multi-level subdomains (e.g., names.admin.divine.video)
      if (subdomain.includes('.')) {
        return null;
      }
      return subdomain.toLowerCase();
    }
  }
  return null; // Unknown domain
}

/**
 * Handle subdomain NIP-05 requests (e.g., alice.dvine.video/.well-known/nostr.json)
 * Returns { "names": { "_": "pubkey" }, "relays": { "pubkey": [...] } }
 */
async function handleSubdomainNip05(subdomain) {
  const store = new KVStore('divine-names');
  const entry = await store.get(`user:${subdomain}`);
  
  if (!entry) {
    return uncacheableHostResponse('Not Found', 404);
  }

  const userData = JSON.parse(await entry.text());
  
  if (userData.status !== 'active') {
    return uncacheableHostResponse('Not Found', 404);
  }

  // Build NIP-05 response with underscore name for subdomain format
  const response = {
    names: {
      '_': userData.pubkey
    }
  };

  // Include relays if available
  if (userData.relays && userData.relays.length > 0) {
    response.relays = {
      [userData.pubkey]: userData.relays
    };
  }

  return jsonResponse(response);
}

/**
 * Handle subdomain profile requests (e.g., alice.dvine.video/)
 * Serves the SPA directly with injected user data instead of redirecting.
 */
async function handleSubdomainProfile(subdomain, url, request, originalHostname, isVanitySubdomain) {
  // Check if this is a static asset request - let publisherServer handle it
  const assetExtensions = ['.js', '.css', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp', '.avif', '.woff', '.woff2', '.ttf', '.otf', '.json', '.webmanifest', '.map'];
  const isAsset = assetExtensions.some(ext => url.pathname.endsWith(ext)) || url.pathname.startsWith('/assets/');

  // Use original hostname if provided (from divine-router), otherwise use url.hostname
  const hostnameToUse = originalHostname || url.hostname;
  const funnelcakeTarget = getFunnelcakeOriginForApiHost(hostnameToUse);

  if (isAsset) {
    // Serve static assets normally via publisherServer with Accept-Encoding Vary
    const response = await servePublisherResponse(request);
    if (response != null) {
      return response;
    }
    return uncacheableHostResponse('Not Found', 404);
  }

  // Look up user data from KV store
  const namesStore = new KVStore('divine-names');
  const entry = await namesStore.get(`user:${subdomain}`);

  if (!entry) {
    return profileNotFoundResponse();
  }

  const userData = JSON.parse(await entry.text());

  if (userData.status !== 'active' || !userData.pubkey) {
    return profileNotFoundResponse();
  }

  // Convert hex pubkey to npub for the profile URL
  const npub = hexToNpub(userData.pubkey);

  // Try to fetch user profile from Funnelcake for richer data
  let profileData = null;
  try {
    const profileResponse = await fetchFromFunnelcake(funnelcakeTarget, `/api/users/${userData.pubkey}`);
    if (profileResponse.ok) {
      profileData = await profileResponse.json();
    }
  } catch (e) {
    console.error('Failed to fetch profile from Funnelcake:', e.message);
  }
  const isVanished = isVanishedProfile(profileData);
  if (isVanished) profileData = null;

  // Find the apex domain from the current hostname (use hostnameToUse for subdomain requests)
  let apexDomain = 'dvine.video';
  for (const apex of APEX_DOMAINS) {
    if (hostnameToUse.endsWith(apex)) {
      apexDomain = apex;
      break;
    }
  }

  // Detect NIP-05 mismatch: the profile's NIP-05 doesn't match this subdomain,
  // which means the KV store may be pointing to a stale (old) pubkey.
  const profileNip05 = profileData?.profile?.nip05 || null;
  const nip05Stale = profileNip05
    ? !isNip05MatchForSubdomain(profileNip05, subdomain, apexDomain)
    : false; // No NIP-05 on profile = can't determine, assume OK

  if (nip05Stale) {
    console.log(`NIP-05 mismatch detected: subdomain=${subdomain}, profile nip05=${profileNip05}, expected _@${subdomain}.${apexDomain}`);
  }

  // Build the user data object to inject
  const divineUser = {
    subdomain: subdomain,
    pubkey: userData.pubkey,
    npub: npub,
    username: subdomain,
    displayName: profileData?.profile?.display_name || profileData?.profile?.name || subdomain,
    picture: profileData?.profile?.picture || null,
    banner: profileData?.profile?.banner || null,
    about: profileData?.profile?.about || null,
    nip05: profileData?.profile?.nip05 || `${subdomain}@${apexDomain}`,
    nip05Stale: nip05Stale,
    followersCount: profileData?.social?.follower_count || 0,
    followingCount: profileData?.social?.following_count || 0,
    videoCount: profileData?.stats?.video_count || 0,
    apexDomain: apexDomain,
  };

  // Fetch user's videos for the profile page
  const listed = isVanished
    ? null
    : await fetchVideoList(funnelcakeTarget, `/api/users/${userData.pubkey}/videos?limit=12`);
  const userVideos = (listed ?? []).filter(canPreviewFeedVideo);

  // Render full edge-templated profile page
  const staticAssets = await getStaticAssets();
  if (!staticAssets) {
    const profileUrl = `https://${apexDomain}/profile/${npub}`;
    return Response.redirect(profileUrl, 302);
  }
  const canonicalUrl = isVanitySubdomain
    ? `https://${subdomain}.${apexDomain}/`
    : `https://${apexDomain}/@${subdomain}`;
  const profileHtml = renderProfilePage({
    profile: divineUser,
    videos: userVideos,
    staticAssets,
    canonicalUrl,
  });

  return compressHtmlResponse(
    profileHtml,
    request,
    createEdgeTemplateHeaders({
      cacheControl: 'public, s-maxage=60, stale-while-revalidate=300',
      subdomain,
      varyByUserAgent: !isVanitySubdomain,
      noindex: isVanished,
    }),
  );
}

function isSearchRequest(request) {
  const clientClass = getClientClass(request);
  if (clientClass !== null) return clientClass === 'search';
  return isSearchCrawler(request.headers.get('User-Agent') || '');
}

/**
 * Detect if request is from a social media crawler (for OG tag injection)
 */
function isSocialMediaCrawler(request) {
  const clientClass = getClientClass(request);
  if (clientClass !== null) {
    return clientClass === 'social' || clientClass === 'search';
  }
  const userAgent = (request.headers.get('User-Agent') || '').toLowerCase();

  // Search engine crawlers come from searchCrawler.js, which also decides which
  // of them get the feed page instead of OG metadata.
  if (isSearchCrawler(userAgent)) return true;

  // Fallback social/preview crawler patterns for unstamped traffic.
  // Production traffic is classified by divine-router (SOCIAL_CRAWLER_PATTERNS
  // in divine-router/src/main.rs is the source of truth) via X-Divine-Client-Class.
  const crawlerPatterns = [
    'facebookexternalhit',
    'twitterbot',
    'linkedinbot',
    'slackbot',
    'discordbot',
    'telegrambot',
    'whatsapp',
    'signal',
    'embedly',
    'quora link preview',
    'showyoubot',
    'outbrain',
    'pinterestbot',
    'pinterest/0.',
    'vkshare',
    'w3c_validator',
    'facebot',
    'ia_archiver',
  ];

  return crawlerPatterns.some(pattern => userAgent.includes(pattern));
}

/**
 * Fetch a single `/api/videos/{id}` payload without following archive alias verification.
 */
async function fetchSingleVideoMetadataWithStatus(videoId, funnelcakeTarget) {
  const response = await fetchFromFunnelcake(funnelcakeTarget, `/api/videos/${videoId}`);
  if (response.status === 404 || response.status === 410) {
    console.log('Funnelcake API returned not found:', response.status);
    return { status: 'not_found' };
  }
  if (!response.ok) {
    console.log('Funnelcake API returned:', response.status);
    return { status: 'error' };
  }

  const result = await response.json();
  const meta = transformVideoApiResponse(result, { defaultOgImage: DEFAULT_OG_IMAGE });
  if (!meta) {
    return { status: 'error' };
  }
  console.log('Fetched video metadata - title:', meta.title, 'videoUrl:', meta.videoUrl);
  const dTag = result.event.tags?.find(tag => tag[0] === 'd')?.[1];
  return {
    status: 'ok',
    meta,
    dTag,
    pubkey: result.event.pubkey,
    kind: result.event.kind,
    archive: isArchiveClip(result),
    hash: archiveMediaHash(result, meta.videoUrl),
  };
}

function fetchArchiveModeration(url) {
  return fetch(url, { backend: 'archive-moderation' });
}

/**
 * Fetch video metadata from Funnelcake API with explicit status so callers can
 * distinguish definite 404/410 removals from transient upstream errors.
 * When `verifyExactEvent` is set and an archive alias resolves to a different
 * event ID, also checks `/api/videos/{eventId}` so edge HTML/previews match the
 * resolved event's moderation and removal state.
 */
async function fetchVideoMetadataWithStatus(
  videoId,
  funnelcakeTarget = getFunnelcakeOriginForApiHost(),
  { isLegacyAlias = false, verifyExactEvent = isLegacyAlias, requireArchiveMedia = false, author = null } = {},
) {
  // An naddr1, nevent1, note1 or kind:pubkey:d route is looked up by its d tag
  // or event ID, and kept only when the event is the one the route names. A
  // plain ID with an `author` is kept only when the event is by that author.
  const lookup = addressableVideoLookup(videoId)
    ?? (isLegacyAlias ? null : authorVideoLookup(videoId, author));
  if (lookup && (isLegacyAlias || !lookup.lookupId)) return { status: 'not_found' };
  const lookupId = lookup ? encodeURIComponent(lookup.lookupId) : videoId;
  try {
    const primary = await fetchSingleVideoMetadataWithStatus(lookupId, funnelcakeTarget);
    if (primary.status !== 'ok') {
      return primary;
    }
    if (lookup && !matchesVideoLookup(lookup, { ...primary, id: primary.meta.id })) {
      console.log('Funnelcake returned a different video than the route names:', videoId);
      return { status: 'not_found' };
    }

    // Only the SPA verifies the original event's labels before playing a
    // replacement. Withhold the unverified clip from HTML, OG and embeds.
    const requestedId = decodeRouteId(videoId);
    if (!lookup && !isLegacyAlias && /^[0-9a-f]{64}$/i.test(requestedId)
      && primary.meta.id?.toLowerCase() !== requestedId.toLowerCase() && primary.dTag !== requestedId) {
      return { status: 'not_found', revisionId: requestedId };
    }

    // A matching d tag identifies an ordinary direct embed, not an origin alias.
    const ordinaryEmbed = !isLegacyAlias && primary.dTag === decodeRouteId(lookupId);
    if (!primary.archive && (!verifyExactEvent || ordinaryEmbed)) return primary;
    const meta = primary.meta;
    if (!meta.id) return { status: 'error' };
    let exactHash;
    if (meta.id.toLowerCase() !== decodeRouteId(lookupId).toLowerCase()) {
      const exact = await fetchSingleVideoMetadataWithStatus(encodeURIComponent(meta.id), funnelcakeTarget);
      if (exact.status !== 'ok') return exact;
      if (exact.meta.id !== meta.id) return { status: 'error' };
      meta.age_restricted ||= exact.meta.age_restricted;
      meta.has_content_warning ||= exact.meta.has_content_warning;
      exactHash = exact.hash;
      if ((isLegacyAlias || primary.archive) && !meta.age_restricted && exact.hash !== primary.hash) {
        return { status: 'error' };
      }
    }
    if ((isLegacyAlias || primary.archive) && meta.age_restricted) {
      // The age label already omits media, but a blocked blob removes the page, as on the app's /v/ route.
      if (await isArchiveMediaBlocked([primary.hash, exactHash], fetchArchiveModeration)) {
        return { status: 'not_found' };
      }
    } else if (isLegacyAlias || primary.archive) {
      if (meta.videoUrl || meta.thumbnail !== DEFAULT_OG_IMAGE) {
        const decision = await checkArchiveMedia(primary.hash, fetchArchiveModeration);
        if (decision === 'blocked') return { status: 'not_found' };
        meta.age_restricted = decision === 'age';
      } else if (requireArchiveMedia) {
        return { status: 'error' };
      }
    }
    return primary;
  } catch (err) {
    console.error('Failed to fetch video metadata:', err.message);
    return { status: 'error' };
  }
}

/**
 * Fetch video metadata from Funnelcake API using Fastly backend
 */
async function fetchVideoMetadata(videoId, funnelcakeTarget = getFunnelcakeOriginForApiHost(), options) {
  const result = await fetchVideoMetadataWithStatus(videoId, funnelcakeTarget, options);
  return result.status === 'ok' ? result.meta : null;
}

async function fetchProfileMetadata(pubkey, funnelcakeTarget = getFunnelcakeOriginForApiHost()) {
  try {
    const response = await fetchFromFunnelcake(funnelcakeTarget, `/api/users/${pubkey}`);

    if (!response.ok) {
      console.log('Profile API returned:', response.status);
      return null;
    }

    return await response.json();
  } catch (err) {
    console.error('Failed to fetch profile metadata:', err.message);
    return null;
  }
}

async function fetchCategoriesMetadata(funnelcakeTarget = getFunnelcakeOriginForApiHost()) {
  try {
    const response = await fetchFromFunnelcake(funnelcakeTarget, '/api/categories');

    if (!response.ok) {
      console.log('Categories API returned:', response.status);
      return null;
    }

    return await response.json();
  } catch (err) {
    console.error('Failed to fetch category metadata:', err.message);
    return null;
  }
}

/**
 * Handle video page requests for social media crawlers
 * Injects dynamic OG meta tags with video-specific content
 */
async function handleVideoOgTags(request, videoId, isLegacyAlias, funnelcakeTarget, author = null) {
  try {
    // Fetch video metadata from Funnelcake
    let videoMeta = null;
    try {
      videoMeta = await fetchVideoMetadata(videoId, funnelcakeTarget, { isLegacyAlias, author });
    } catch (e) {
      console.error('Failed to fetch video metadata:', e.message);
    }

    // Default meta values if video not found; suppress clip media on age-restricted videos
    const isAgeRestricted = videoMeta?.age_restricted === true;
    const title = videoMeta?.title || 'Video on Divine';
    const description = videoMeta?.description || `Watch this video on Divine. ${DEFAULT_SITE_DESCRIPTION}`;
    const thumbnail = isAgeRestricted ? DEFAULT_OG_IMAGE : (videoMeta?.thumbnail || DEFAULT_OG_IMAGE);
    const authorName = videoMeta?.authorName || '';
    // Keep the author in the card's links: the plain ID can open another account's video.
    const authorQuery = author ? `?author=${author}` : '';
    const pageUrl = `${videoPageCanonicalUrl(videoId, isLegacyAlias)}${authorQuery}`;
    // The archive page itself needs no alternate, however its ID is spelled.
    const isOwnArchivePage = isLegacyAlias && decodeRouteId(videoId) === videoMeta?.originExternalId;
    const archiveUrl = videoMeta?.originExternalId && !isOwnArchivePage
      ? videoPageCanonicalUrl(encodeURIComponent(videoMeta.originExternalId), true)
      : null;

    const hasPlayableVideo = !isAgeRestricted && Boolean(videoMeta?.videoUrl);
    const videoBlock = hasPlayableVideo ? {
      url: videoMeta.videoUrl,
      type: videoMeta.videoMime || 'video/mp4',
      width: videoMeta.videoWidth || 720,
      height: videoMeta.videoHeight || 1280,
      embedUrl: `https://divine.video/embed/${videoId}${authorQuery}`,
    } : null;

    console.log('Generating OG HTML for video:', videoId, 'title:', title, 'player:', hasPlayableVideo);
    const html = buildCrawlerHtml({
      title,
      description,
      image: thumbnail,
      url: pageUrl,
      ogType: 'video.other',
      twitterCard: hasPlayableVideo ? 'player' : 'summary_large_image',
      twitterCreator: authorName,
      imageWidth: isAgeRestricted ? 1200 : (videoMeta?.imageWidth || 1200),
      imageHeight: isAgeRestricted ? 630 : (videoMeta?.imageHeight || 630),
      video: videoBlock,
      alternate: archiveUrl ? [{
        rel: 'alternate',
        type: 'text/html',
        href: archiveUrl,
        title: 'Legacy Vine URL',
      }] : undefined,
    });

    console.log('Generated OG HTML, length:', html.length);

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Vary': CRAWLER_VARY_HEADERS,
      },
    });
  } catch (err) {
    console.error('handleVideoOgTags error:', err.message, err.stack);
    return await servePublisherResponse(request);
  }
}

/**
 * Handle video page requests — serve full edge-templated HTML for all visitors.
 * Falls back to SPA shell on error.
 */
function handleVideoPage(event, request, { videoId, isLegacyAlias, author, staticAssets, funnelcakeTarget }) {
  return resolveCachedVideoPage({
    videoId,
    isLegacyAlias,
    author,
    staticAssets,
    contentStore: new KVStore('divine-web-content'),
    fetchVideoMetadataWithStatus: (id) => fetchVideoMetadataWithStatus(id, funnelcakeTarget, {
      isLegacyAlias,
      author,
      requireArchiveMedia: true,
    }),
    renderVideoPage,
    createHeaders: createEdgeTemplateHeaders,
    createResponse: (html, headers) => compressHtmlResponse(html, request, headers),
    waitUntil: typeof event?.waitUntil === 'function' ? (p) => event.waitUntil(p) : undefined,
  });
}

/**
 * Handle feed/discovery pages — render edge-templated HTML with video feed.
 */
async function handleFeedPage(event, feedType, funnelcakeTarget, pathname) {
  const feedApiBaseUrl = feedType === 'classics' ? `https://${funnelcakeTarget.apiHost}` : undefined;
  const CACHE_KEY = `page:feed:${feedPagePath(pathname)}`;
  const CACHE_TTL = 60;
  const STALE_MAX_AGE = 3600;
  const contentStore = new KVStore('divine-web-content');
  // Fastly publishes the worker before its static assets. Read both Classics
  // assets from one index so a warm worker can follow the live release.
  const classicsIndex = feedType === 'classics'
    ? await readPublishedStaticIndex({ store: contentStore }).catch(() => null)
    : null;
  const classicsOptions = classicsIndex ? { store: contentStore, index: classicsIndex } : undefined;
  const classicsSnapshotKey = feedType === 'classics'
    ? classicsIndex?.[PREBURNED_ICONIC_CLASSICS_PATH]?.key ?? null
    : undefined;
  const staticAssets = await getStaticAssets(classicsOptions);
  if (!staticAssets) return null;

  const assetKey = getStaticAssetCacheKey(staticAssets);
  let staleHtml = null;

  // 1. Check KV page cache
  try {
    const cached = await contentStore.get(CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(await cached.text());
      const age = Math.floor(Date.now() / 1000) - parsed.timestamp;
      if (
        parsed.assetKey === assetKey
        && parsed.classicsSnapshotKey === classicsSnapshotKey
        && parsed.feedApiBaseUrl === feedApiBaseUrl
      ) {
        if (age < CACHE_TTL) {
          console.log(`Feed page cache hit, type: ${feedType}, age: ${age}s`);
          return compressHtmlResponse(
            parsed.html,
            event?.request,
            createEdgeTemplateHeaders({
              cacheControl: 'public, s-maxage=60, stale-while-revalidate=300',
            }),
          );
        }
        if (age < STALE_MAX_AGE && parsed.html) {
          staleHtml = parsed.html;
        }
      }
    }
  } catch (e) {
    console.error('Feed page cache read error:', e.message);
  }

  const refreshFeedPage = async (isBackground = false) => {
    const preburned = classicsSnapshotKey && await loadPreburnedIconicClassics({
      readStaticFile: (path) => readPublishedStaticFile(path, classicsOptions),
      apiBaseUrl: feedApiBaseUrl,
    });
    // Always fetch fresh feed data when rebuilding the HTML cache entry so a
    // cold page:feed:* miss cannot stamp up-to-1h-stale cache:feed:* data as fresh.
    const feedData = preburned || await fetchFeedData(feedType, funnelcakeTarget, event, {
      forceRefresh: true,
    });
    if (!feedData) return null;

    const videos = feedData.videos || feedData;
    const compactVideos = (Array.isArray(videos) ? videos : []).map(compactVideoForHydration);
    const feedJson = JSON.stringify(feedData.videos ? { ...feedData, videos: compactVideos } : compactVideos);
    const html = renderFeedPage({ videos, feedType, pathname, feedJson, staticAssets, feedApiBaseUrl });
    console.log('Rendered feed page, type:', feedType, 'videos:', videos.length, 'length:', html.length);

    const putPromise = contentStore.put(CACHE_KEY, JSON.stringify({
      html,
      timestamp: Math.floor(Date.now() / 1000),
      assetKey,
      feedApiBaseUrl,
      classicsSnapshotKey,
    })).catch((e) => {
      console.error('Feed page cache write error:', e.message);
    });

    if (!isBackground && typeof event?.waitUntil === 'function') {
      event.waitUntil(putPromise);
    } else {
      await putPromise;
    }

    return html;
  };

  // True SWR: return stale KV HTML immediately instead of blocking TTFB on Funnelcake
  if (staleHtml && typeof event?.waitUntil === 'function') {
    event.waitUntil(refreshFeedPage(true).catch((e) => {
      console.error(`Background feed page refresh failed for ${pathname}:`, e.message);
    }));
    return compressHtmlResponse(
      staleHtml,
      event?.request,
      createEdgeTemplateHeaders({
        cacheControl: 'public, s-maxage=60, stale-while-revalidate=300',
      }),
    );
  }

  const html = (await refreshFeedPage(false)) ?? staleHtml;
  if (!html) {
    return null;
  }

  return compressHtmlResponse(
    html,
    event?.request,
    createEdgeTemplateHeaders({
      cacheControl: 'public, s-maxage=60, stale-while-revalidate=300',
    }),
  );
}

/**
 * Handle search page with query — render edge-templated HTML with results.
 */
async function handleSearchPage(query, funnelcakeTarget, request) {
  if (!query || !query.trim()) return null;

  try {
    const staticAssets = await getStaticAssets();
    if (!staticAssets) return null;

    const resp = await fetchFromFunnelcake(funnelcakeTarget, `/api/search?q=${encodeURIComponent(query)}&limit=20`);

    if (!resp.ok) {
      console.error('Search API error:', resp.status);
      return null;
    }

    const data = await resp.json();
    const results = data.videos || data.results || data || [];

    const html = renderSearchPage({ query, results, staticAssets });
    console.log('Rendered search page, query:', query, 'results:', results.length);

    return compressHtmlResponse(
      html,
      request,
      createEdgeTemplateHeaders({
        cacheControl: 'public, s-maxage=30, stale-while-revalidate=60',
      }),
    );
  } catch (e) {
    console.error('Search page error:', e.message);
    return null;
  }
}

/**
 * Fetch a list of videos. Null means the request failed, unlike an empty list.
 */
async function fetchVideoList(funnelcakeTarget, path) {
  try {
    const response = await fetchFromFunnelcake(funnelcakeTarget, path);
    if (!response.ok) {
      console.error(`Video list ${path} failed:`, response.status);
      return null;
    }
    const data = await response.json();
    const videos = data?.videos ?? data;
    return Array.isArray(videos) ? videos : [];
  } catch (e) {
    console.error(`Video list ${path} error:`, e.message);
    return null;
  }
}

/**
 * Full category and creator pages for search engines. Returns null for other
 * paths, and when the page can't render, so the OG cards can answer instead.
 */
async function handleSearchEnginePage(request, url, funnelcakeTarget) {
  const [, section, rawId, ...rest] = url.pathname.replace(/\/$/, '').split('/');
  if (rest.length > 0) return null;
  if (section === 'category') {
    return await handleCategoryPage(request, decodeRouteId(rawId ?? '').toLowerCase(), funnelcakeTarget);
  }
  if (section === 'profile' && rawId) {
    return await handleApexProfilePage(request, rawId, funnelcakeTarget);
  }
  return null;
}

/**
 * Category page, or the category index when no name is given. Only names the
 * API lists reach the video query and the KV cache, so made-up paths stay cheap.
 */
async function handleCategoryPage(request, name, funnelcakeTarget) {
  const staticAssets = await getStaticAssets();
  if (!staticAssets) return null;

  const CACHE_KEY = `page:category:${funnelcakeTarget.apiHost}:${name}`;
  const CACHE_TTL = 1800;
  const EMPTY_TTL = 300;
  const assetKey = getStaticAssetCacheKey(staticAssets);
  const contentStore = new KVStore('divine-web-content');
  const respond = (html) => compressHtmlResponse(html, request, createEdgeTemplateHeaders({
    cacheControl: 'public, s-maxage=300, stale-while-revalidate=300',
  }));

  try {
    const cached = await contentStore.get(CACHE_KEY);
    const entry = cached ? JSON.parse(await cached.text()) : null;
    if (entry?.assetKey === assetKey) {
      const age = Math.floor(Date.now() / 1000) - entry.timestamp;
      if (entry.html && age < CACHE_TTL) return respond(entry.html);
      if (!entry.html && age < EMPTY_TTL) return null;
    }
  } catch (e) {
    console.error('Category page cache read error:', e.message);
  }

  const categories = await fetchCategoriesMetadata(funnelcakeTarget);
  if (!Array.isArray(categories) || categories.length === 0) return null;

  const category = name ? categories.find((entry) => entry.name === name) : null;
  let videos = [];
  if (name) {
    if (!category) return null;
    // These rows carry content warnings only when sticker_tags is requested.
    const listed = await fetchVideoList(
      funnelcakeTarget,
      `/api/videos?category=${encodeURIComponent(name)}&sort=trending&limit=24&include=sticker_tags`,
    );
    videos = (listed ?? []).filter(canPreviewFeedVideo);
  }

  // An empty result is stored too: it replaces a page whose videos are gone, and
  // keeps crawlers from repeating a query that fails.
  const html = name && videos.length === 0
    ? null
    : renderCategoryPage({ category, categories, videos, staticAssets });
  try {
    await contentStore.put(CACHE_KEY, JSON.stringify({
      html,
      timestamp: Math.floor(Date.now() / 1000),
      assetKey,
    }));
  } catch (e) {
    console.error('Category page cache write error:', e.message);
  }
  return html ? respond(html) : null;
}

/**
 * The canonical URL of a creator's page: their own subdomain when the name in
 * their NIP-05 is registered to this pubkey, the apex profile otherwise.
 */
async function getProfileCanonicalUrl(pubkey, nip05) {
  const apexUrl = `https://divine.video${profilePath(pubkey)}`;
  const name = (nip05 || '').toLowerCase().match(/^(?:_@([a-z0-9-]+)\.divine\.video|([a-z0-9-]+)@divine\.video)$/);
  const subdomain = name?.[1] || name?.[2];
  if (!subdomain) return apexUrl;
  try {
    const entry = await new KVStore('divine-names').get(`user:${subdomain}`);
    const user = entry ? JSON.parse(await entry.text()) : null;
    return user?.status === 'active' && user.pubkey === pubkey
      ? `https://${subdomain}.divine.video/`
      : apexUrl;
  } catch (e) {
    console.error('Failed to look up the name for a profile:', e.message);
    return apexUrl;
  }
}

/**
 * Creator page at `/profile/<npub>`. Other spellings of the key are left to
 * the app. Not kept in KV, so removals show once the edge copy expires.
 */
async function handleApexProfilePage(request, id, funnelcakeTarget) {
  const pubkey = decodeNpubToHex(id);
  if (!pubkey || profilePath(pubkey) !== `/profile/${id}`) return null;

  const staticAssets = await getStaticAssets();
  if (!staticAssets) return null;

  const [data, listed] = await Promise.all([
    fetchProfileMetadata(pubkey, funnelcakeTarget),
    fetchVideoList(funnelcakeTarget, `/api/users/${pubkey}/videos?limit=24`),
  ]);
  if (!data) return null;
  const isVanished = isVanishedProfile(data);
  if (!isVanished && !listed) return null;

  const profile = (!isVanished && data.profile) || {};
  const videos = isVanished ? [] : listed.filter(canPreviewFeedVideo);
  const html = renderProfilePage({
    profile: {
      displayName: cleanText(profile.display_name) || cleanText(profile.name) || 'Profile',
      picture: profile.picture || null,
      banner: profile.banner || null,
      about: profile.about || null,
      nip05: profile.nip05 || null,
      followersCount: isVanished ? 0 : data.social?.follower_count || 0,
      followingCount: isVanished ? 0 : data.social?.following_count || 0,
      videoCount: isVanished ? 0 : data.stats?.video_count || 0,
    },
    videos,
    staticAssets,
    // A noindex page must not name another page as its canonical.
    canonicalUrl: videos.length > 0
      ? await getProfileCanonicalUrl(pubkey, profile.nip05)
      : `https://divine.video${profilePath(pubkey)}`,
    injectUser: false,
  });

  return compressHtmlResponse(html, request, createEdgeTemplateHeaders({
    cacheControl: 'public, s-maxage=300, stale-while-revalidate=300',
    noindex: videos.length === 0,
  }));
}

async function handleProfileOgTags(request, url, funnelcakeTarget) {
  try {
    const npub = url.pathname.split('/profile/')[1]?.split('?')[0];
    const pubkey = decodeNpubToHex(npub || '');
    if (!pubkey) {
      return null;
    }

    const profileMeta = await fetchProfileMetadata(pubkey, funnelcakeTarget);
    const isVanished = isVanishedProfile(profileMeta);
    const profile = (!isVanished && profileMeta?.profile) || {};
    const stats = (!isVanished && profileMeta?.stats) || {};
    const displayName = cleanText(profile.display_name) || cleanText(profile.name) || 'Profile on Divine';
    const about = cleanText(profile.about);
    const videoCount = typeof stats.video_count === 'number' ? stats.video_count : null;
    const description = about
      || (videoCount && videoCount > 0
        ? `Watch ${displayName}'s ${videoCount} videos on Divine.`
        : `Watch ${displayName}'s videos on Divine.`);
    const image = cleanText(profile.picture) || DEFAULT_OG_IMAGE;
    const profileUrl = `https://divine.video/profile/${npub}`;
    const html = buildCrawlerHtml({
      title: `${displayName} on Divine`,
      description,
      image,
      url: profileUrl,
      ogType: 'profile',
      twitterCard: 'summary',
    });

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Vary': CRAWLER_VARY_HEADERS,
        ...(isVanished ? { 'X-Robots-Tag': 'noindex' } : {}),
      },
    });
  } catch (err) {
    console.error('handleProfileOgTags error:', err.message, err.stack);
    return await servePublisherResponse(request);
  }
}

async function handleCategoryOgTags(request, url, funnelcakeTarget) {
  try {
    const categoryName = url.pathname === '/category'
      ? null
      : decodeURIComponent(url.pathname.split('/category/')[1]?.split('?')[0] || '');

    let title = 'Browse Categories - Divine';
    let description = 'Explore video categories on Divine - comedy, music, dance, animals, sports, food, and more.';
    let categoryUrl = 'https://divine.video/category';

    if (categoryName) {
      const categories = await fetchCategoriesMetadata(funnelcakeTarget);
      const matchedCategory = categories?.find(category => category.name.toLowerCase() === categoryName.toLowerCase()) || null;
      const label = humanizeCategoryName(categoryName);
      title = `${label} Videos - Divine`;
      description = typeof matchedCategory?.video_count === 'number'
        ? `Explore ${matchedCategory.video_count} ${categoryName.toLowerCase()} videos on Divine.`
        : `Explore ${categoryName.toLowerCase()} videos on Divine.`;
      categoryUrl = `https://divine.video/category/${encodeURIComponent(categoryName)}`;
    }

    const html = buildCrawlerHtml({
      title,
      description,
      image: DEFAULT_OG_IMAGE,
      url: categoryUrl,
      ogType: 'website',
      twitterCard: 'summary_large_image',
      imageWidth: 1200,
      imageHeight: 630,
    });

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Vary': CRAWLER_VARY_HEADERS,
      },
    });
  } catch (err) {
    console.error('handleCategoryOgTags error:', err.message, err.stack);
    return await servePublisherResponse(request);
  }
}

/**
 * Check if a profile's NIP-05 matches the expected subdomain.
 * Returns true if the NIP-05 indicates this pubkey owns this subdomain.
 *
 * Matches:
 *   _@{subdomain}.{apex}  (subdomain NIP-05 format)
 *   {subdomain}@{apex}    (apex NIP-05 format)
 */
function isNip05MatchForSubdomain(nip05, subdomain, apexDomain) {
  if (!nip05 || !subdomain || !apexDomain) return false;
  const lower = nip05.toLowerCase();
  const subLower = subdomain.toLowerCase();
  // _@alice.divine.video
  if (lower === `_@${subLower}.${apexDomain}`) return true;
  // alice@divine.video
  if (lower === `${subLower}@${apexDomain}`) return true;
  return false;
}

function humanizeCategoryName(name) {
  const normalized = cleanText(decodeURIComponent(name || '').toLowerCase());
  if (!normalized) {
    return 'Category';
  }

  if (normalized === 'diy') return 'DIY';
  if (normalized === 'vlog') return 'Vlog';
  if (normalized === 'ai') return 'AI';

  return normalized
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
