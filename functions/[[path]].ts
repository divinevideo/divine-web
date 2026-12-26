// ABOUTME: Cloudflare Pages Function to handle SPA routing and route-specific social metadata
// ABOUTME: Returns index.html with a 200 status for SPA routes and injects per-video OG/Twitter tags for bots

import {
  buildCategoriesIndexMeta,
  buildCategoryPageMeta,
  buildProfilePageMeta,
  buildVideoPageMeta,
  decodeNpubToHex,
  extractCategoryName,
  extractProfileNpub,
  getDefaultPageMeta,
  isVideoPreviewRestricted,
  safeDecodeURIComponent,
  videoMediaUrl,
  type PageMeta,
  type ProfileApiResponse,
  type VideoApiResponse,
} from '../src/lib/serverSocialMeta';
import { archiveMediaHash, checkArchiveMedia, isArchiveClip, isArchiveMediaBlocked } from '../src/lib/archiveMedia';
import { revisionEmbed } from '../src/lib/revisionEmbed';
import { getDiscoveryMeta } from '../src/lib/discoveryMeta';
import { getProgressive720pUrl } from '../src/lib/divineMediaUrls';
import { parseCoordinateWithOptionalDTag } from '../src/lib/nostrCoordinates';

const FUNNELCAKE_API_URL = 'https://relay.divine.video';

const HEX_PUBKEY = /^[0-9a-f]{64}$/i;

/** The author a plain `/video/{id}?author={hex}` link names, or null (#778). */
function authorParam(url: URL): string | null {
  const author = url.searchParams.get('author') ?? '';
  return HEX_PUBKEY.test(author) && !url.pathname.startsWith('/v/') ? author.toLowerCase() : null;
}

/**
 * Whether the returned event is the named author's. A plain ID is an event ID
 * or a d tag, which another author's video can share, so this follows the
 * app's `matchesVideoTarget`.
 */
function isAuthorsVideo(event: VideoApiResponse['event'], identifier: string, author: string): boolean {
  return event.pubkey?.toLowerCase() === author
    && (event.id === identifier || event.tags?.find(tag => tag[0] === 'd')?.[1] === identifier);
}

/**
 * An author-named video route (`kind:pubkey:d`, written for an naddr1).
 * Funnelcake's `/api/videos/{id}` and oEmbed read the whole segment as one d
 * tag, which can name a different video than the coordinate's author and d
 * tag, so these routes keep the generic shell and the app resolves the video.
 */
function isAddressableVideoRoute(identifier: string): boolean {
  return parseCoordinateWithOptionalDTag(identifier) !== null
    || /^(?:naddr|nevent|note)1/i.test(identifier);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// `String.prototype.replace` reads `$&`, `$'`, `` $` ``, `$1`-`$9` and `$$` in a
// replacement *string* as substitution patterns. Route text arrives straight from
// the URL, so every helper below builds its replacement in a function instead,
// where the returned value is inserted verbatim.
function replaceTitle(html: string, title: string): string {
  return html.replace(/<title>[^<]*<\/title>/i, () => `<title>${escapeHtml(title)}</title>`);
}

function upsertMetaTag(html: string, attribute: 'name' | 'property', key: string, content: string): string {
  const escapedKey = escapeRegExp(key);
  const pattern = new RegExp(`(<meta[^>]+${attribute}="${escapedKey}"[^>]+content=")[^"]*(".*?>)`, 'i');
  const escapedContent = escapeHtml(content);

  if (pattern.test(html)) {
    return html.replace(pattern, (_match, prefix: string, suffix: string) => `${prefix}${escapedContent}${suffix}`);
  }

  return html.replace(
    '</head>',
    () => `    <meta ${attribute}="${key}" content="${escapedContent}" />\n  </head>`
  );
}

function upsertLinkTag(html: string, rel: string, href: string, type?: string): string {
  const typeAttribute = type ? ` type="${type}"` : '';
  const linkTag = `<link rel="${rel}"${typeAttribute} href="${escapeHtml(href)}">`;
  const pattern = new RegExp(`<link[^>]+rel="${rel}"[^>]*>`, 'i');

  if (pattern.test(html)) {
    return html.replace(pattern, () => linkTag);
  }

  return html.replace('</head>', () => `${linkTag}</head>`);
}

function extractVideoId(path: string): string | null {
  const match = path.match(/^\/(?:video|v)\/([^/]+)\/?$/);
  return match ? match[1] : null;
}

function removeMetaTag(html: string, attribute: 'name' | 'property', key: string): string {
  const escapedKey = escapeRegExp(key);
  return html.replace(new RegExp(`\\s*<meta[^>]+${attribute}="${escapedKey}"[^>]*>\\s*`, 'ig'), '');
}

function injectMetaTags(html: string, meta: PageMeta, url: URL): string {
  const path = url.pathname;
  let updatedHtml = replaceTitle(html, meta.title);

  updatedHtml = upsertMetaTag(updatedHtml, 'name', 'description', meta.description);
  updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:type', meta.ogType);
  updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:url', meta.url);
  updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:title', meta.title);
  updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:description', meta.description);
  updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:image', meta.image);
  updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:image:alt', meta.imageAlt);
  updatedHtml = upsertMetaTag(updatedHtml, 'name', 'twitter:card', meta.twitterCard);
  updatedHtml = upsertMetaTag(updatedHtml, 'name', 'twitter:title', meta.title);
  updatedHtml = upsertMetaTag(updatedHtml, 'name', 'twitter:description', meta.description);
  updatedHtml = upsertMetaTag(updatedHtml, 'name', 'twitter:image', meta.image);

  if (meta.videoUrl) {
    updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:video', meta.videoUrl);
    updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:video:secure_url', meta.videoUrl);
    updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:video:width', String(meta.videoWidth || 720));
    updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:video:height', String(meta.videoHeight || 1280));
  } else {
    updatedHtml = removeMetaTag(updatedHtml, 'property', 'og:video');
    updatedHtml = removeMetaTag(updatedHtml, 'property', 'og:video:secure_url');
    updatedHtml = removeMetaTag(updatedHtml, 'property', 'og:video:width');
    updatedHtml = removeMetaTag(updatedHtml, 'property', 'og:video:height');
  }

  if (meta.videoMimeType) {
    updatedHtml = upsertMetaTag(updatedHtml, 'property', 'og:video:type', meta.videoMimeType);
  } else {
    updatedHtml = removeMetaTag(updatedHtml, 'property', 'og:video:type');
  }

  if (meta.twitterPlayerUrl) {
    updatedHtml = upsertMetaTag(updatedHtml, 'name', 'twitter:player', meta.twitterPlayerUrl);
    updatedHtml = upsertMetaTag(updatedHtml, 'name', 'twitter:player:width', String(meta.videoWidth || 720));
    updatedHtml = upsertMetaTag(updatedHtml, 'name', 'twitter:player:height', String(meta.videoHeight || 1280));
    updatedHtml = upsertMetaTag(updatedHtml, 'name', 'twitter:player:stream', meta.videoUrl || '');
    updatedHtml = upsertMetaTag(
      updatedHtml,
      'name',
      'twitter:player:stream:content_type',
      meta.videoMimeType || 'video/mp4'
    );
  }

  const videoId = extractVideoId(path);
  if (path.startsWith('/v/') && meta.ogType === 'video.other') {
    updatedHtml = upsertLinkTag(updatedHtml, 'canonical', meta.url);
  } else if (
    videoId
    && path.startsWith('/video/')
    && !isAddressableVideoRoute(safeDecodeURIComponent(videoId))
    && (!HEX_PUBKEY.test(safeDecodeURIComponent(videoId)) || meta.ogType === 'video.other')
    // The oEmbed API ignores author hints and can resolve another account's d tag.
    && !authorParam(url)
  ) {
    const videoUrl = `https://divine.video/video/${videoId}`;
    const oembedUrl = `https://relay.divine.video/api/oembed?url=${encodeURIComponent(videoUrl)}`;
    updatedHtml = upsertLinkTag(updatedHtml, 'alternate', oembedUrl, 'application/json+oembed');
  }

  return updatedHtml;
}

async function fetchVideoMeta(url: URL, encodedId: string): Promise<(PageMeta & { revisionId?: string }) | null> {
  const identifier = safeDecodeURIComponent(encodedId);
  const isLegacyAlias = url.pathname.startsWith('/v/');
  if (isAddressableVideoRoute(identifier)) {
    return null;
  }
  const author = authorParam(url);

  try {
    const lookupId = encodeURIComponent(identifier);
    const response = await fetch(`${FUNNELCAKE_API_URL}/api/videos/${lookupId}`);
    if (!response.ok) {
      return null;
    }

    let payload = await response.json() as VideoApiResponse;
    if (!payload.event) {
      return null;
    }
    if (author && !isAuthorsVideo(payload.event, identifier, author)) {
      return null;
    }

    // The SPA must check the original event's labels before showing a revision.
    if (!isLegacyAlias && HEX_PUBKEY.test(identifier)
      && payload.event.id?.toLowerCase() !== identifier.toLowerCase()
      && payload.event.tags?.find(tag => tag[0] === 'd')?.[1] !== identifier) {
      return url.pathname.startsWith('/embed/') ? { ...getDefaultPageMeta(url), revisionId: identifier } : null;
    }

    // Reconcile archive aliases against the resolved exact-event endpoint so
    // social previews and embeds match the hydrated player's moderation and removal state.
    const checkMedia = isLegacyAlias || isArchiveClip(payload);
    const shouldVerifyExactEvent = checkMedia
      || (url.pathname.startsWith('/embed/') && !/^[0-9a-f]{64}$/i.test(identifier)
        && payload.event.tags?.find(tag => tag[0] === 'd')?.[1] !== identifier);
    let exactPayload: VideoApiResponse | undefined;
    const resolvedEventId = payload.event.id;
    if (shouldVerifyExactEvent && !resolvedEventId) return null;
    if (shouldVerifyExactEvent && resolvedEventId.toLowerCase() !== identifier.toLowerCase()) {
      const exactResponse = await fetch(`${FUNNELCAKE_API_URL}/api/videos/${encodeURIComponent(resolvedEventId)}`);
      if (!exactResponse.ok) {
        return null;
      }
      exactPayload = await exactResponse.json() as VideoApiResponse;
      if (exactPayload.event?.id !== resolvedEventId) {
        return null;
      }
      const exactWarningTags = (exactPayload.event.tags ?? []).filter(
        (tag) => tag[0] === 'content-warning' || (tag[0] === 'l' && tag[2] === 'content-warning'),
      );
      const exactAgeRestricted =
        exactPayload.age_restricted === true
        || exactPayload.moderation_status === 'age_restricted'
        || exactPayload.stats?.age_restricted === true
        || exactPayload.stats?.moderation_status === 'age_restricted';
      payload = {
        ...payload,
        ...(exactAgeRestricted ? { age_restricted: true } : {}),
        ...(exactWarningTags.length > 0
          ? { event: { ...payload.event, tags: [...(payload.event.tags ?? []), ...exactWarningTags] } }
          : {}),
      };
    }

    // Funnelcake can resolve origin IDs that /video/ would not recognize. The
    // archive URL becomes the canonical link, so it names divine.video, as the
    // app and Fastly do, whichever host served this request.
    const pageUrl = isLegacyAlias
      ? new URL(`/v/${encodedId}`, 'https://divine.video')
      : new URL(`/video/${lookupId}${author ? `?author=${author}` : ''}`, url);
    const meta = buildVideoPageMeta(pageUrl, payload);
    if (!checkMedia) return meta;
    const requestModeration = (endpoint: string) => fetch(endpoint, { signal: AbortSignal.timeout(5000) });
    if (isVideoPreviewRestricted(payload)) {
      // The age label already omits media, but a blocked blob removes the preview, as on the app's /v/ route.
      const hashes = [payload, exactPayload].map(source => source && archiveMediaHash(source, videoMediaUrl(source)));
      return await isArchiveMediaBlocked(hashes, requestModeration) ? null : meta;
    }
    const hash = archiveMediaHash(payload, meta.videoUrl);
    if (exactPayload) {
      const exactMeta = buildVideoPageMeta(pageUrl, exactPayload);
      if (archiveMediaHash(exactPayload, exactMeta.videoUrl) !== hash) return null;
    }
    const decision = await checkArchiveMedia(hash, requestModeration);
    if (decision === 'blocked') return null;
    return decision === 'age' ? buildVideoPageMeta(pageUrl, { ...payload, age_restricted: true }) : meta;
  } catch {
    return null;
  }
}

function buildSimplePageMeta(
  url: URL,
  title: string,
  description: string,
  imageAlt = title
): PageMeta {
  return {
    ...getDefaultPageMeta(url),
    title,
    description,
    imageAlt,
  };
}

function buildSimpleRouteMeta(url: URL): PageMeta | null {
  const hashtagMatch = url.pathname.match(/^\/t\/([^/]+)$/);
  if (hashtagMatch) {
    const hashtag = safeDecodeURIComponent(hashtagMatch[1]).replace(/^#/, '').trim();
    return hashtag
      ? buildSimplePageMeta(url, `#${hashtag} videos on Divine`, `Watch the latest #${hashtag} videos on Divine.`)
      : null;
  }

  if (url.pathname === '/search') {
    const query = url.searchParams.get('q')?.trim().slice(0, 80);
    return query
      ? buildSimplePageMeta(url, `"${query}" on Divine`, `Search Divine for "${query}" — watch loops, find creators, follow what you love.`)
      : null;
  }

  const discoveryMatch = url.pathname.match(/^\/discovery(?:\/(new|hot|classics|top|hashtags|foryou))?$/);
  if (discoveryMatch) {
    // The same copy DiscoverySeo writes after hydration, so the served head and
    // the rendered head agree.
    const { title, description } = getDiscoveryMeta(url.pathname);
    return buildSimplePageMeta(url, title, description);
  }

  if (url.pathname === '/') {
    return getDefaultPageMeta(url);
  }

  return null;
}

async function fetchAtUsernameMeta(url: URL): Promise<PageMeta | null> {
  const match = url.pathname.match(/^\/@([a-zA-Z0-9_-]+)$/);
  if (!match) {
    return null;
  }

  const username = match[1].toLowerCase();

  try {
    const resolutionResponse = await fetch(
      `https://divine.video/.well-known/nostr.json?name=${encodeURIComponent(username)}`
    );
    if (!resolutionResponse.ok) {
      return null;
    }

    const resolution = await resolutionResponse.json() as { names?: Record<string, string> };
    const pubkey = resolution.names?.[username];
    if (!pubkey || !/^[0-9a-f]{64}$/i.test(pubkey)) {
      return null;
    }

    const profileResponse = await fetch(`${FUNNELCAKE_API_URL}/api/users/${pubkey}`);
    if (profileResponse.ok) {
      const profile = await profileResponse.json() as ProfileApiResponse;
      if (profile.profile) {
        return buildProfilePageMeta(url, profile);
      }
    }

    return buildProfilePageMeta(url, { profile: { name: username } });
  } catch {
    return null;
  }
}

async function fetchProfileMeta(url: URL): Promise<PageMeta | null> {
  const npub = extractProfileNpub(url.pathname);
  if (!npub) {
    return null;
  }

  const pubkey = decodeNpubToHex(npub);
  if (!pubkey) {
    return null;
  }

  try {
    const response = await fetch(`${FUNNELCAKE_API_URL}/api/users/${pubkey}`);
    if (!response.ok) {
      return null;
    }

    const payload = await response.json() as ProfileApiResponse;
    if (!payload.profile) {
      return null;
    }

    return buildProfilePageMeta(url, payload);
  } catch {
    return null;
  }
}

async function fetchCategoryMeta(url: URL): Promise<PageMeta | null> {
  if (url.pathname === '/category') {
    return buildCategoriesIndexMeta(url);
  }

  const categoryName = extractCategoryName(url.pathname);
  if (!categoryName) {
    return null;
  }

  try {
    const response = await fetch(`${FUNNELCAKE_API_URL}/api/categories`);
    if (!response.ok) {
      return buildCategoryPageMeta(url);
    }

    const payload = await response.json() as Array<{ name: string; video_count?: number }>;
    const matchedCategory = payload.find(category => category.name.toLowerCase() === categoryName.toLowerCase());

    return buildCategoryPageMeta(url, matchedCategory);
  } catch {
    return buildCategoryPageMeta(url);
  }
}

async function fetchRouteMeta(url: URL): Promise<PageMeta | null> {
  const videoId = extractVideoId(url.pathname);
  if (videoId) {
    return fetchVideoMeta(url, videoId);
  }

  if (url.pathname === '/category' || url.pathname.startsWith('/category/')) {
    return fetchCategoryMeta(url);
  }

  if (url.pathname.startsWith('/profile/')) {
    return fetchProfileMeta(url);
  }

  if (url.pathname.startsWith('/@')) {
    return fetchAtUsernameMeta(url);
  }

  return buildSimpleRouteMeta(url);
}

function renderEmbedPage(meta: PageMeta): string {
  const title = escapeHtml(meta.title);
  const poster = escapeHtml(meta.image);
  const mimeType = escapeHtml(meta.videoMimeType || 'video/mp4');
  // The player falls back to the original when the 720p rendition is missing.
  const rendition = getProgressive720pUrl(meta.videoUrl || '');
  const videoUrl = escapeHtml(meta.videoUrl || '');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    html,body{margin:0;padding:0;height:100%;background:#000;overflow:hidden}
    video{width:100vw;height:100vh;object-fit:contain;display:block}
  </style>
</head>
<body>
  <video autoplay loop muted playsinline poster="${poster}">
    ${rendition ? `<source src="${escapeHtml(rendition)}" type="video/mp4">\n    ` : ''}<source src="${videoUrl}" type="${mimeType}">
  </video>
</body>
</html>`;
}

export async function onRequest(context: {
  request: Request;
  next: () => Promise<Response>;
  env: Record<string, unknown>;
}) {
  const url = new URL(context.request.url);
  const path = url.pathname;

  // Serve .well-known files directly - don't intercept them
  if (path.startsWith('/.well-known/')) {
    return context.next();
  }

  const embedMatch = path.match(/^\/embed\/([^/]+)$/);
  if (embedMatch) {
    const meta = await fetchVideoMeta(url, embedMatch[1]);
    if (meta?.revisionId) return revisionEmbed(meta.revisionId);
    if (!meta?.videoUrl) {
      return new Response('Video not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }

    return new Response(renderEmbedPage(meta), {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=UTF-8',
        'cache-control': 'public, max-age=300',
        'content-security-policy': 'frame-ancestors *',
        'x-robots-tag': 'noindex',
      },
    });
  }

  // Try to serve the requested asset first
  const response = await context.next();
  const meta = await fetchRouteMeta(url);

  if (meta && response.ok && response.headers.get('content-type')?.includes('text/html')) {
    const html = injectMetaTags(await response.text(), meta, url);
    const headers = new Headers(response.headers);
    headers.set('content-type', 'text/html; charset=UTF-8');

    return new Response(html, {
      status: response.status,
      headers,
    });
  }

  // If the response is a 404 and not a file request (no extension or is .html),
  // serve index.html with a 200 status code
  if (response.status === 404) {
    // Check if this is a route (not a static asset); video routes may carry dotted d-tags in coordinates.
    const hasExtension = path.includes('.') && !path.endsWith('.html');
    const isVideoRoute = extractVideoId(path) !== null;

    if (!hasExtension || isVideoRoute) {
      // Fetch index.html from the static assets
      const indexUrl = new URL('/index.html', context.request.url);
      const indexResponse = await fetch(indexUrl);
      const html = injectMetaTags(
        await indexResponse.text(),
        meta || getDefaultPageMeta(url),
        url
      );
      const headers = new Headers(indexResponse.headers);
      headers.set('content-type', 'text/html; charset=UTF-8');

      return new Response(html, {
        status: 200,
        headers,
      });
    }
  }

  return response;
}
