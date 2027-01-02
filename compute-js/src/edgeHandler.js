// ABOUTME: Runtime-agnostic shared edge request handler for divine-web (Fastly Compute + Cloudflare Workers).
// ABOUTME: Injects KV/name-server lookups, secrets, static assets, and upstream fetch via a RuntimeAdapter.

import { archiveMediaHash, checkArchiveMedia, isArchiveClip, isArchiveMediaBlocked } from '../../src/lib/archiveMedia.ts';
import { revisionEmbed } from '../../src/lib/revisionEmbed.ts';
import { buildFunnelcakeUrl, getFunnelcakeOriginForApiHost } from './funnelcakeOrigin.js';
import { handleAuthPersistCookie } from './authPersistCookie.js';
import { isJsonWellKnownPath, shouldServeWellKnownBeforeWwwRedirect } from './wellKnownPaths.js';
import { buildCrawlerHtml, cleanText } from './ogTags.js';
import { hexToNpub, decodeNpubToHex, profilePath } from './bech32.js';
import { buildAccountPortabilityRedirectResponse, buildWwwRedirectResponse } from './hostRedirect.js';
import { applyStaticResponseHeaders } from './staticResponseHeaders.js';
import { extractStaticAssetsFromHtml, getStaticAssetCacheKey } from './staticAssets.js';
import {
  handleAtUsernameOgWithRuntime,
  handleHashtagOgTags,
  handleSearchOgTags,
  handleDiscoveryOgTags,
  handleApexOgTags,
  isVanishedProfile,
} from './crawlerHandlersCore.js';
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
  HOST_VARY_HEADERS,
  mergeVary,
  profileNotFoundResponse,
  uncacheableHostResponse,
  withHostVary,
  withNoStoreOnError,
} from './hostCachePolicy.js';
import { canPreviewFeedVideo } from './templates/components.js';
import { feedPagePath, renderCategoryPage, renderFeedPage, renderVideoPage, renderProfilePage, renderSearchPage } from './templates/pages.js';
import { isSearchCrawler, isSearchFeedPath, searchFeedFallbackTab, searchFeedPathname, shouldServeFeedToSearchCrawler } from './searchCrawler.js';
import {
  blockedScraperResponse,
  buildAtprotoDidResponse,
  buildWebFingerJrd,
  classifyHost,
  isActivityPubPath,
  isLnurlpRoute,
  isOwnedApexDomain,
  isRetiredSystemSubdomain,
  isShortLinkRoute,
  normalizeHostname,
  parseWebFingerResource,
  retiredSystemResponse,
  shouldBlockScraperForHost,
  usernameLookupUnavailableResponse,
  webFingerBadRequestResponse,
  webFingerNotFoundResponse,
} from './routerRules.js';

const DEFAULT_OG_IMAGE = 'https://divine.video/og.png';
const DEFAULT_SITE_DESCRIPTION = 'Watch and share 6-second looping videos on the decentralized Nostr network.';

// Apex domains served by default (Fastly mode). Cloudflare mode expands this to include dvines.org.
const DEFAULT_APEX_DOMAINS = ['dvine.video', 'divine.video'];

// External redirects - always redirect to about.divine.video (Option A)
export const EXTERNAL_REDIRECTS = {
  // public/_redirects only covers the Cloudflare Pages deploy, so /about has to be
  // listed here too or edge workers serve the SPA shell and the route 404s.
  '/about': { url: 'https://about.divine.video/', status: 301 },
  '/about/': { url: 'https://about.divine.video/', status: 301 },
  '/press': { url: 'https://about.divine.video/press/', status: 301 },
  '/news': { url: 'https://about.divine.video/news/', status: 301 },
  '/media-resources': { url: 'https://about.divine.video/media-resources/', status: 301 },
  '/news/vine-revisited': { url: 'https://about.divine.video/vine-revisited-a-return-to-the-halcyon-days-of-the-internet/', status: 301 },
  '/discord': { url: 'https://discord.gg/d6HpB6XnHp', status: 302 },
};

const MODERATION_SERVICE_URL = 'https://moderation-api.divine.video';

function normalizeSha256(value) {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length !== 64) return null;
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : null;
}

/**
 * Create the unified edge request handler bound to a platform RuntimeAdapter.
 */
export function createEdgeHandler(runtime) {
  const enableRouterFeatures = Boolean(runtime.enableRouterFeatures);
  const apexDomains = runtime.apexDomains || DEFAULT_APEX_DOMAINS;
  const extraVaryHeaders = runtime.extraVaryHeaders || [];

  // Cached static asset paths (extracted from built index.html)
  let _staticAssets = null;
  let _staticShellKey = null;

  /**
   * Extract JS/CSS asset paths from the built index.html.
   * Reuses the parsed shell when the caller specifies the same published version.
   */
  async function getStaticAssets(options) {
    const shellKey = options?.index?.['/index.html']?.key;
    if (_staticAssets && (!options || (shellKey && shellKey === _staticShellKey))) {
      return _staticAssets;
    }

    try {
      const { body, sha256 } = await runtime.readStaticFile('/index.html', options);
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

  const shouldCompressHtml = runtime.compressHtml !== false;

  function respondHtml(html, request, headers, status = 200) {
    if (!shouldCompressHtml) {
      return new Response(String(html), { status, headers: new Headers(headers) });
    }
    return compressHtmlResponse(html, request, headers, status);
  }

  function applyFinalHostVary(response) {
    const varied = withHostVary(response);
    if (extraVaryHeaders.length === 0) return varied;
    const headers = mergeVary(new Headers(varied.headers), [...HOST_VARY_HEADERS, ...extraVaryHeaders]);
    return new Response(varied.body, {
      status: varied.status,
      statusText: varied.statusText,
      headers,
    });
  }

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
    return applyFinalHostVary(response);
  }

  async function routeRequest(event) {
    const version = runtime.getEnv('FASTLY_SERVICE_VERSION') ?? runtime.getEnv('DEPLOY_VERSION');
    if (runtime.platform === 'fastly') {
      console.log('FASTLY_SERVICE_VERSION', version);
    }

    const request = event.request;
    const url = new URL(request.url);

    const hostnameToUse = runtime.resolveHostname
      ? runtime.resolveHostname(request, url)
      : (request.headers.get('X-Original-Host') || request.headers.get('X-Forwarded-Host') || url.hostname);
    const normalizedHost = normalizeHostname(hostnameToUse);
    const hostClass = enableRouterFeatures ? classifyHost(normalizedHost) : null;
    const isPreviewHost = typeof runtime.isPreviewHost === 'function'
      ? runtime.isPreviewHost(url.hostname)
      : false;
    const funnelcakeTarget = getFunnelcakeOriginForApiHost(normalizedHost);
    const isApexDomain = apexDomains.includes(normalizedHost)
      || normalizedHost.endsWith('.edgecompute.app')
      || (isPreviewHost && !normalizedHost.includes('.'));
    const isApexOrPreview = isApexDomain || (isPreviewHost && hostClass?.kind === 'Apex' && !hostClass?.apexDomain);
    const isSearchEngine = isSearchRequest(request, { trustClientClassHeader: !enableRouterFeatures });
    const serveSearchFeed = isApexOrPreview && (
      !enableRouterFeatures && getClientClass(request) !== null
        ? isSearchEngine && isSearchFeedPath(url.pathname)
        : shouldServeFeedToSearchCrawler(url.pathname, request.headers.get('User-Agent') || '')
    );

    console.log('Request hostname:', url.hostname, 'resolved:', hostnameToUse, 'path:', url.pathname);

    // 0. Block AI training and aggressive SEO scrapers before any routing/origin calls
    // (mirrors divine-router src/main.rs).
    if (
      enableRouterFeatures
      && shouldBlockScraperForHost(normalizedHost, request.method, url.pathname, request.headers.get('User-Agent'))
    ) {
      return blockedScraperResponse();
    }

    // 0a. Retired system subdomains (invite.divine.video, stream.divine.video, etc.) -> 410 Gone
    if (enableRouterFeatures && hostClass?.kind === 'System' && isRetiredSystemSubdomain(hostClass.subdomain)) {
      return retiredSystemResponse();
    }

    // 0b. Link shortener routes (/l/*, /api/links/*) on divine.video / www.divine.video
    // Handled before the www redirect to match divine-router parity.
    if (
      enableRouterFeatures
      && typeof runtime.proxyShortener === 'function'
      && isShortLinkRoute(normalizedHost, url.pathname, isPreviewHost)
    ) {
      return withNoStoreOnError(await runtime.proxyShortener(request, url, normalizedHost));
    }

    // App-link verification files (and on CF Worker, all /.well-known/*) must be served
    // directly on www.* without redirecting to apex.
    if (enableRouterFeatures && normalizedHost.startsWith('www.') && url.pathname.startsWith('/.well-known/')) {
      return await handleApexWellKnown(request, url, normalizedHost);
    }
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
      const response = await runtime.serveStaticRequest(request);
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

    // Moderation check-result proxy (ported from functions/api/moderation/check-result/[sha256].ts).
    if (url.pathname.startsWith('/api/moderation/check-result/')) {
      return withNoStoreOnError(await handleModerationCheckResult(request, url));
    }

    // 2. Check if this is a subdomain request (e.g., alice.divine.video, alice.dvines.org, alice.dvine.video)
    const subdomain = enableRouterFeatures
      ? (hostClass?.kind === 'Username' ? hostClass.username : null)
      : getSubdomain(hostnameToUse);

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
      if (isSocialMediaCrawler(request, { trustClientClassHeader: !enableRouterFeatures }) && !isSearchEngine) {
        try {
          const ogResponse = await handleAtUsernameOgWithRuntime(username, url, runtime);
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

    // 4. Handle .well-known requests and ActivityPub apex paths
    if (url.pathname.startsWith('/.well-known/')) {
      return await handleApexWellKnown(request, url, normalizedHost);
    }

    if (
      enableRouterFeatures
      && typeof runtime.proxyActivityPub === 'function'
      && (isOwnedApexDomain(normalizedHost) || isPreviewHost)
      && isActivityPubPath(url.pathname)
    ) {
      return withNoStoreOnError(await runtime.proxyActivityPub(request, url, normalizedHost));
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
    const isCrawler = isSocialMediaCrawler(request, { trustClientClassHeader: !enableRouterFeatures });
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
      return withNoStoreOnError(await fetchFromFunnelcake(funnelcakeTarget, `${url.pathname}${url.search}`, {
        method: request.method,
        accept: request.headers.get('Accept') || '*/*',
      }));
    }

    // 9. Serve static content with SPA fallback
    // Detect pages that benefit from edge-injected feed data
    const isApexLanding = isApexOrPreview && (url.pathname === '/' || url.pathname === '/index.html');
    const feedPathname = serveSearchFeed ? searchFeedPathname(url.pathname) : url.pathname;
    const discoveryFeedType = isApexOrPreview ? getDiscoveryFeedType(feedPathname) : null;
    const isSearchPage = isApexOrPreview && url.pathname === '/search';
    const shouldRenderFeedPage = isApexLanding || discoveryFeedType;

    if (isApexLanding && isSocialMediaCrawler(request, { trustClientClassHeader: !enableRouterFeatures }) && !serveSearchFeed) {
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
    // public/embed.html, and it is what GetEmbedPage hands users.
    // Note this is distinct from the `/embed/:id` video player handled above;
    // that check requires the trailing slash, so the two do not collide.
    if (request.method === 'GET' && isEmbedWidgetPath(url.pathname)) {
      const widgetUrl = new URL(EMBED_WIDGET_ASSET, url.origin);
      widgetUrl.search = url.search;
      const widgetHeaders = new Headers(request.headers);
      widgetHeaders.delete('Accept-Encoding');
      widgetHeaders.delete('If-None-Match');
      widgetHeaders.delete('If-Modified-Since');
      const widgetResponse = await runtime.serveStaticRequest(
        new Request(widgetUrl, { method: request.method, headers: widgetHeaders }),
      );
      if (widgetResponse != null && widgetResponse.status === 200) {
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

    return uncacheableHostResponse('Not Found', 404);
  }

  /**
   * Handle apex (and www.* on CF) /.well-known/* endpoints.
   */
  async function handleApexWellKnown(request, url, normalizedHost) {
    // Lightning address lookups (LUD-16): divine.video apex only, single-segment traversal guard.
    if (enableRouterFeatures && url.pathname.startsWith('/.well-known/lnurlp/')) {
      if (
        typeof runtime.proxyLnurlp === 'function'
        && isLnurlpRoute(normalizedHost, request.method, url.pathname)
      ) {
        return withNoStoreOnError(await runtime.proxyLnurlp(request, url, normalizedHost));
      }
      return uncacheableHostResponse('Not Found', 404);
    }

    // NIP-05
    if (url.pathname === '/.well-known/nostr.json') {
      console.log('Handling NIP-05 request');
      try {
        return withNoStoreOnError(await handleNip05(url));
      } catch (err) {
        console.error('NIP-05 handler error:', err.message, err.stack);
        return uncacheableHostResponse(JSON.stringify({ error: 'Handler error', details: err.message }), 500, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
      }
    }

    // WebFinger (RFC 7033)
    if (enableRouterFeatures && url.pathname === '/.well-known/webfinger') {
      return withNoStoreOnError(await handleWebFinger(url, null));
    }

    // ActivityPub NodeInfo discovery
    if (
      enableRouterFeatures
      && typeof runtime.proxyActivityPub === 'function'
      && url.pathname === '/.well-known/nodeinfo'
    ) {
      return withNoStoreOnError(await runtime.proxyActivityPub(request, url, normalizedHost));
    }

    // Other .well-known files (apple-app-site-association, assetlinks.json)
    console.log('Handling .well-known file:', url.pathname);
    return await serveStaticWellKnownFile(request, url.pathname);
  }

  /**
   * Handle /api/moderation/check-result/:sha256 proxy.
   */
  async function handleModerationCheckResult(request, url) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return uncacheableHostResponse(JSON.stringify({ error: 'Method not allowed' }), 405, {
        'Content-Type': 'application/json',
        'Allow': 'GET, HEAD',
      });
    }

    const rawParam = url.pathname.slice('/api/moderation/check-result/'.length);
    if (rawParam.includes('/')) {
      return uncacheableHostResponse(JSON.stringify({ error: 'Invalid sha256' }), 400, {
        'Content-Type': 'application/json',
      });
    }

    const sha256 = normalizeSha256(rawParam);
    if (!sha256) {
      return uncacheableHostResponse(JSON.stringify({ error: 'Invalid sha256' }), 400, {
        'Content-Type': 'application/json',
      });
    }

    try {
      const upstream = await runtime.fetchBackend(
        'archive-moderation',
        `${MODERATION_SERVICE_URL}/check-result/${sha256}`,
        {
          method: request.method,
          headers: { 'Accept': 'application/json' },
        },
      );

      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          'Content-Type': upstream.headers.get('content-type') || 'application/json',
          'Cache-Control': 'public, max-age=300',
        },
      });
    } catch (err) {
      console.error('[moderation] Upstream error:', err?.message);
      return uncacheableHostResponse(JSON.stringify({ error: 'Moderation service unavailable' }), 502, {
        'Content-Type': 'application/json',
      });
    }
  }

  /**
   * Handle RFC 7033 WebFinger lookups from the username store.
   */
  async function handleWebFinger(url, subdomainContext = null) {
    const resource = url.searchParams.get('resource') || '';
    const parsed = parseWebFingerResource(resource, subdomainContext);
    if (parsed.kind === 'BadRequest') {
      return webFingerBadRequestResponse();
    }
    if (parsed.kind === 'NotFound') {
      return webFingerNotFoundResponse();
    }

    const lookup = await runtime.lookupUsername(parsed.user);
    if (lookup.status === 'unavailable') {
      return usernameLookupUnavailableResponse();
    }
    if (lookup.status !== 'ok' || !lookup.user || lookup.user.status !== 'active') {
      return webFingerNotFoundResponse();
    }

    const canonicalUser = (lookup.user.username_canonical || parsed.user).toLowerCase();
    const jrd = buildWebFingerJrd(canonicalUser);
    return new Response(JSON.stringify(jrd), {
      status: 200,
      headers: {
        'Content-Type': 'application/jrd+json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=300',
      },
    });
  }

  /**
   * Whether the static asset layer answered for index.html because the file is missing.
   */
  async function isSpaFallback(request, response) {
    let answer = response;
    if (response.status === 304) {
      const headers = new Headers(request.headers);
      headers.delete('If-None-Match');
      headers.delete('If-Modified-Since');
      answer = await runtime.serveStaticRequest(new Request(request.url, { method: request.method, headers }));
    }
    return answer == null || (answer.headers.get('Content-Type')?.includes('text/html') ?? false);
  }

  async function servePublisherResponse(request) {
    const response = await runtime.serveStaticRequest(request);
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
   * Handle every request on a user subdomain (e.g. alice.divine.video/...):
   * NIP-05, WebFinger, ATProto DID, other .well-known files, and the edge-rendered profile page.
   */
  async function handleSubdomainRequest(subdomain, url, request, hostnameToUse) {
    // Subdomain .well-known requests
    if (url.pathname.startsWith('/.well-known/')) {
      if (url.pathname === '/.well-known/nostr.json') {
        console.log('Handling subdomain NIP-05 for:', subdomain);
        try {
          return await handleSubdomainNip05(subdomain, url);
        } catch (err) {
          console.error('Subdomain NIP-05 error:', err.message, err.stack);
          return uncacheableHostResponse(JSON.stringify({ error: 'Handler error' }), 500, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
        }
      }
      if (enableRouterFeatures && url.pathname === '/.well-known/atproto-did') {
        const lookup = await runtime.lookupUsername(subdomain);
        if (lookup.status === 'unavailable') {
          return usernameLookupUnavailableResponse();
        }
        return buildAtprotoDidResponse(lookup.status === 'ok' ? lookup.user : null);
      }
      if (enableRouterFeatures && url.pathname === '/.well-known/webfinger') {
        return await handleWebFinger(url, subdomain);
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
    const wkResponse = await runtime.serveStaticRequest(request);
    // Guard: if static layer returns text/html, it's the SPA fallback, not the real file.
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

  function fetchFromFunnelcake(target, path, options = {}) {
    const {
      method = 'GET',
      accept = 'application/json',
    } = options;

    return runtime.fetchBackend(target.backend, buildFunnelcakeUrl(target, path), {
      method,
      headers: {
        'Accept': accept,
        'Host': target.hostHeader,
      },
    });
  }

  /**
   * Fetch feed data with edge cache (stale-while-revalidate pattern).
   */
  async function fetchFeedData(
    feedType = 'trending',
    funnelcakeTarget = getFunnelcakeOriginForApiHost(),
    event = null,
    { forceRefresh = false } = {},
  ) {
    const CACHE_KEY = feedType === 'classics'
      ? `cache:feed:${feedType}:${funnelcakeTarget.apiHost}`
      : `cache:feed:${feedType}`;
    const CACHE_TTL_SECONDS = 60;
    const STALE_MAX_AGE_SECONDS = 3600;

    const contentStore = runtime.getContentCache();
    let staleData = null;

    // 1. Check cache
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

    if (!forceRefresh && staleData && typeof event?.waitUntil === 'function') {
      event.waitUntil(refreshFeed().catch((e) => {
        console.error(`Background feed ${feedType} refresh failed:`, e.message);
      }));
      return staleData;
    }

    return (await refreshFeed()) ?? staleData;
  }

  /**
   * Handle apex NIP-05 requests.
   * Returns JSON in NIP-05 format: { "names": { "username": "pubkey" }, "relays": { "pubkey": [...] } }
   */
  async function handleNip05(url) {
    const name = url.searchParams.get('name');

    if (!name) {
      return jsonResponse({ error: 'Name is required.' }, 400);
    }

    try {
      const lookup = await runtime.lookupUsername(name.toLowerCase());
      if (lookup.status === 'unavailable') {
        return usernameLookupUnavailableResponse();
      }
      if (lookup.status !== 'ok' || !lookup.user || (enableRouterFeatures && lookup.user.status !== 'active')) {
        return jsonResponse({ names: {} });
      }

      const userData = lookup.user;
      const response = {
        names: {
          [name.toLowerCase()]: userData.pubkey,
        },
      };

      if (userData.relays && userData.relays.length > 0) {
        response.relays = {
          [userData.pubkey]: userData.relays,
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
   * Creates Zendesk tickets for content reports from the web client.
   */
  async function handleReport(req) {
    const REPORT_ALLOWED_ORIGINS = [
      'https://divine.video',
      'https://www.divine.video',
      'https://staging.divine.video',
      'https://dvine.video',
      'https://www.dvine.video',
      'https://dvines.org',
      'https://www.dvines.org',
      'http://localhost:5173',
      'http://localhost:4173',
      'http://localhost:8080',
      'https://localhost:8080',
    ];
    const PAGES_PREVIEW_RE = /^https:\/\/[a-z0-9-]+\.divine-web-fm8\.pages\.dev$/;
    const CREATOR_SUBDOMAIN_RE = /^https:\/\/[a-z0-9-]+\.(?:(?:divine|dvine)\.video|dvines\.org)$/;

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

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (req.method !== 'POST') {
      return new Response(JSON.stringify({ error: 'Method not allowed' }), {
        status: 405,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!isAllowed) {
      return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    try {
      const [subdomain, email, token] = await Promise.all([
        runtime.getSecret('ZENDESK_SUBDOMAIN'),
        runtime.getSecret('ZENDESK_API_EMAIL'),
        runtime.getSecret('ZENDESK_API_TOKEN'),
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

      let priority = 'normal';
      if (reason === 'csam' || reason === 'illegal') priority = 'urgent';
      else if (reason === 'violence' || reason === 'harassment' || reason === 'impersonation') priority = 'high';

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

      const zendeskUrl = `https://${subdomain}.zendesk.com/api/v2/tickets.json`;
      const authHeader = btoa(`${email}/token:${token}`);

      const zendeskResponse = await runtime.fetchBackend('zendesk', zendeskUrl, {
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
   * Extract subdomain from hostname if it's a user subdomain (Fastly legacy path).
   */
  function getSubdomain(hostname) {
    for (const apex of apexDomains) {
      if (hostname === apex) {
        return null;
      }
      if (hostname.endsWith('.' + apex)) {
        const subdomain = hostname.slice(0, -(apex.length + 1));
        if (
          subdomain === 'www' ||
          subdomain === 'admin' ||
          subdomain === 'api'
        ) {
          return null;
        }
        if (subdomain.includes('.')) {
          return null;
        }
        return subdomain.toLowerCase();
      }
    }
    return null;
  }

  /**
   * Handle subdomain NIP-05 requests (e.g., alice.divine.video/.well-known/nostr.json)
   * Returns { "names": { "_": "pubkey" }, "relays": { "pubkey": [...] } }
   */
  async function handleSubdomainNip05(subdomain, url) {
    const lookup = await runtime.lookupUsername(subdomain);
    if (lookup.status === 'unavailable') {
      return usernameLookupUnavailableResponse();
    }
    if (lookup.status !== 'ok' || !lookup.user) {
      if (enableRouterFeatures) {
        return uncacheableHostResponse(JSON.stringify({ names: {} }), 200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
      }
      return uncacheableHostResponse('Not Found', 404);
    }

    const userData = lookup.user;
    if (userData.status !== 'active') {
      if (enableRouterFeatures) {
        return uncacheableHostResponse(JSON.stringify({ names: {} }), 200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
      }
      return uncacheableHostResponse('Not Found', 404);
    }

    const queriedName = enableRouterFeatures
      ? (url.searchParams.get('name') || '_').toLowerCase()
      : '_';

    const response = {
      names: {
        [queriedName]: userData.pubkey,
      },
    };

    if (userData.relays && userData.relays.length > 0) {
      response.relays = {
        [userData.pubkey]: userData.relays,
      };
    }

    return jsonResponse(response);
  }

  /**
   * Handle subdomain profile requests (e.g., alice.divine.video/)
   */
  async function handleSubdomainProfile(subdomain, url, request, originalHostname, isVanitySubdomain) {
    const assetExtensions = ['.js', '.css', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp', '.avif', '.woff', '.woff2', '.ttf', '.otf', '.json', '.webmanifest', '.map'];
    const isAsset = assetExtensions.some(ext => url.pathname.endsWith(ext)) || url.pathname.startsWith('/assets/');

    const hostnameToUse = originalHostname || url.hostname;
    const funnelcakeTarget = getFunnelcakeOriginForApiHost(hostnameToUse);

    if (isAsset) {
      const response = await servePublisherResponse(request);
      if (response != null) {
        return response;
      }
      return uncacheableHostResponse('Not Found', 404);
    }

    const lookup = await runtime.lookupUsername(subdomain);
    if (lookup.status === 'unavailable') {
      return usernameLookupUnavailableResponse();
    }
    if (lookup.status !== 'ok' || !lookup.user) {
      return profileNotFoundResponse();
    }

    const userData = lookup.user;
    if (userData.status !== 'active' || !userData.pubkey) {
      return profileNotFoundResponse();
    }

    const npub = hexToNpub(userData.pubkey);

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

    let apexDomain = 'dvine.video';
    const normalizedForApex = normalizeHostname(hostnameToUse);
    for (const apex of apexDomains) {
      if (normalizedForApex === apex || normalizedForApex.endsWith(`.${apex}`)) {
        apexDomain = apex;
        break;
      }
    }

    const profileNip05 = profileData?.profile?.nip05 || null;
    const nip05Stale = profileNip05
      ? !isNip05MatchForSubdomain(profileNip05, subdomain, apexDomain)
      : false;

    if (nip05Stale) {
      console.log(`NIP-05 mismatch detected: subdomain=${subdomain}, profile nip05=${profileNip05}, expected _@${subdomain}.${apexDomain}`);
    }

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

    const listed = isVanished
      ? null
      : await fetchVideoList(funnelcakeTarget, `/api/users/${userData.pubkey}/videos?limit=12`);
    const userVideos = (listed ?? []).filter(canPreviewFeedVideo);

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

    return respondHtml(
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
    return runtime.fetchBackend('archive-moderation', url);
  }

  async function fetchVideoMetadataWithStatus(
    videoId,
    funnelcakeTarget = getFunnelcakeOriginForApiHost(),
    { isLegacyAlias = false, verifyExactEvent = isLegacyAlias, requireArchiveMedia = false, author = null } = {},
  ) {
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

      const requestedId = decodeRouteId(videoId);
      if (!lookup && !isLegacyAlias && /^[0-9a-f]{64}$/i.test(requestedId)
        && primary.meta.id?.toLowerCase() !== requestedId.toLowerCase() && primary.dTag !== requestedId) {
        return { status: 'not_found', revisionId: requestedId };
      }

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

  async function handleVideoOgTags(request, videoId, isLegacyAlias, funnelcakeTarget, author = null) {
    try {
      let videoMeta = null;
      try {
        videoMeta = await fetchVideoMetadata(videoId, funnelcakeTarget, { isLegacyAlias, author });
      } catch (e) {
        console.error('Failed to fetch video metadata:', e.message);
      }

      const isAgeRestricted = videoMeta?.age_restricted === true;
      const title = videoMeta?.title || 'Video on Divine';
      const description = videoMeta?.description || `Watch this video on Divine. ${DEFAULT_SITE_DESCRIPTION}`;
      const thumbnail = isAgeRestricted ? DEFAULT_OG_IMAGE : (videoMeta?.thumbnail || DEFAULT_OG_IMAGE);
      const authorName = videoMeta?.authorName || '';
      const authorQuery = author ? `?author=${author}` : '';
      const pageUrl = `${videoPageCanonicalUrl(videoId, isLegacyAlias)}${authorQuery}`;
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

  function handleVideoPage(event, request, { videoId, isLegacyAlias, author, staticAssets, funnelcakeTarget }) {
    return resolveCachedVideoPage({
      videoId,
      isLegacyAlias,
      author,
      staticAssets,
      contentStore: runtime.getContentCache(),
      fetchVideoMetadataWithStatus: (id) => fetchVideoMetadataWithStatus(id, funnelcakeTarget, {
        isLegacyAlias,
        author,
        requireArchiveMedia: true,
      }),
      renderVideoPage,
      createHeaders: createEdgeTemplateHeaders,
      createResponse: (html, headers) => respondHtml(html, request, headers),
      waitUntil: typeof event?.waitUntil === 'function' ? (p) => event.waitUntil(p) : undefined,
    });
  }

  async function handleFeedPage(event, feedType, funnelcakeTarget, pathname) {
    const feedApiBaseUrl = feedType === 'classics' ? `https://${funnelcakeTarget.apiHost}` : undefined;
    const CACHE_KEY = `page:feed:${feedPagePath(pathname)}`;
    const CACHE_TTL = 60;
    const STALE_MAX_AGE = 3600;
    const contentStore = runtime.getContentCache();
    const classicsIndex = feedType === 'classics'
      ? await runtime.readStaticIndex({ store: contentStore }).catch(() => null)
      : null;
    const classicsOptions = classicsIndex ? { store: contentStore, index: classicsIndex } : undefined;
    const classicsSnapshotKey = feedType === 'classics'
      ? classicsIndex?.[PREBURNED_ICONIC_CLASSICS_PATH]?.key ?? null
      : undefined;
    const staticAssets = await getStaticAssets(classicsOptions);
    if (!staticAssets) return null;

    const assetKey = getStaticAssetCacheKey(staticAssets);
    let staleHtml = null;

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
            return respondHtml(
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
        readStaticFile: (path) => runtime.readStaticFile(path, classicsOptions),
        apiBaseUrl: feedApiBaseUrl,
      });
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

    if (staleHtml && typeof event?.waitUntil === 'function') {
      event.waitUntil(refreshFeedPage(true).catch((e) => {
        console.error(`Background feed page refresh failed for ${pathname}:`, e.message);
      }));
      return respondHtml(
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

    return respondHtml(
      html,
      event?.request,
      createEdgeTemplateHeaders({
        cacheControl: 'public, s-maxage=60, stale-while-revalidate=300',
      }),
    );
  }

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

      return respondHtml(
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

  async function handleCategoryPage(request, name, funnelcakeTarget) {
    const staticAssets = await getStaticAssets();
    if (!staticAssets) return null;

    const CACHE_KEY = `page:category:${funnelcakeTarget.apiHost}:${name}`;
    const CACHE_TTL = 1800;
    const EMPTY_TTL = 300;
    const assetKey = getStaticAssetCacheKey(staticAssets);
    const contentStore = runtime.getContentCache();
    const respond = (html) => respondHtml(html, request, createEdgeTemplateHeaders({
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
      const listed = await fetchVideoList(
        funnelcakeTarget,
        `/api/videos?category=${encodeURIComponent(name)}&sort=trending&limit=24&include=sticker_tags`,
      );
      videos = (listed ?? []).filter(canPreviewFeedVideo);
    }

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

  async function getProfileCanonicalUrl(pubkey, nip05) {
    const apexUrl = `https://divine.video${profilePath(pubkey)}`;
    const name = (nip05 || '').toLowerCase().match(/^(?:_@([a-z0-9-]+)\.divine\.video|([a-z0-9-]+)@divine\.video)$/);
    const subdomain = name?.[1] || name?.[2];
    if (!subdomain) return apexUrl;
    try {
      const lookup = await runtime.lookupUsername(subdomain);
      const user = lookup.status === 'ok' ? lookup.user : null;
      return user?.status === 'active' && user.pubkey === pubkey
        ? `https://${subdomain}.divine.video/`
        : apexUrl;
    } catch (e) {
      console.error('Failed to look up the name for a profile:', e.message);
      return apexUrl;
    }
  }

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
      canonicalUrl: videos.length > 0
        ? await getProfileCanonicalUrl(pubkey, profile.nip05)
        : `https://divine.video${profilePath(pubkey)}`,
      injectUser: false,
    });

    return respondHtml(html, request, createEdgeTemplateHeaders({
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

  return handleRequest;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=300',
    },
  });
}

function getDiscoveryFeedType(pathname) {
  const match = pathname.match(/^\/discovery\/(new|hot|classics|top)$/);
  if (!match) return null;
  const tab = match[1];
  if (tab === 'new' || tab === 'top') return null;
  if (tab === 'hot') return 'trending';
  if (tab === 'classics') return 'classics';
  return null;
}

function getFeedApiUrl(feedType) {
  switch (feedType) {
    case 'trending': return '/api/v2/videos?sort=watching&limit=10';
    case 'recent': return '/api/videos?sort=recent&limit=10';
    case 'classics': return '/api/videos?sort=loops&limit=12&classic=true&platform=vine&offset=0';
    default: return '/api/videos?sort=trending&limit=10';
  }
}

function isSearchRequest(request, { trustClientClassHeader = true } = {}) {
  const clientClass = trustClientClassHeader ? getClientClass(request) : null;
  if (clientClass !== null) return clientClass === 'search';
  return isSearchCrawler(request.headers.get('User-Agent') || '');
}

function isSocialMediaCrawler(request, { trustClientClassHeader = true } = {}) {
  const clientClass = trustClientClassHeader ? getClientClass(request) : null;
  if (clientClass !== null) {
    return clientClass === 'social' || clientClass === 'search';
  }
  const userAgent = (request.headers.get('User-Agent') || '').toLowerCase();

  if (isSearchCrawler(userAgent)) return true;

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

function isNip05MatchForSubdomain(nip05, subdomain, apexDomain) {
  if (!nip05 || !subdomain || !apexDomain) return false;
  const lower = nip05.toLowerCase();
  const subLower = subdomain.toLowerCase();
  if (lower === `_@${subLower}.${apexDomain}`) return true;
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
