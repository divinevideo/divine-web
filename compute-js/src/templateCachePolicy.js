import { HOST_VARY_HEADERS, mergeVary } from './hostCachePolicy.js';

export const CLIENT_CLASS_HEADER = 'X-Divine-Client-Class';
const VALID_CLIENT_CLASSES = new Set(['browser', 'search', 'social']);

const ORIGINAL_HOST_VARY = HOST_VARY_HEADERS.join(', ');
const CRAWLER_VARY = `${ORIGINAL_HOST_VARY}, User-Agent`;
const CLIENT_CLASS_VARY = `${ORIGINAL_HOST_VARY}, ${CLIENT_CLASS_HEADER}`;

/**
 * Read the router-normalized client class when present.
 * divine-router unconditionally overwrites X-Divine-Client-Class with one of
 * browser | search | social so Fastly's edge cache keys on 3 buckets instead of
 * thousands of raw User-Agent strings.
 */
export function getClientClass(request) {
  const raw = request?.headers?.get?.(CLIENT_CLASS_HEADER);
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  return VALID_CLIENT_CLASSES.has(normalized) ? normalized : null;
}

export function getCrawlerVaryHeader(request) {
  return getClientClass(request) ? CLIENT_CLASS_HEADER : 'User-Agent';
}

export function createEdgeTemplateHeaders({
  cacheControl,
  subdomain,
  varyByUserAgent = true,
  request = null,
  noindex = false,
}) {
  const vary = !varyByUserAgent
    ? ORIGINAL_HOST_VARY
    : getClientClass(request)
      ? CLIENT_CLASS_VARY
      : CRAWLER_VARY;
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': cacheControl,
    'Vary': vary,
    'X-Divine-Edge': 'template',
  });

  if (subdomain) {
    headers.set('X-Divine-Subdomain', subdomain);
  }

  if (noindex) {
    headers.set('X-Robots-Tag', 'noindex');
  }

  return headers;
}

/**
 * Check whether the incoming request advertises support for gzip encoding
 * (with non-zero q-value).
 */
export function acceptsGzip(request) {
  const acceptEncoding = request?.headers?.get?.('Accept-Encoding') || '';
  if (!acceptEncoding) return false;

  return acceptEncoding
    .split(',')
    .some((part) => {
      const [encoding, ...params] = part.trim().toLowerCase().split(';');
      if (encoding !== 'gzip' && encoding !== 'x-gzip') return false;
      const qParam = params.map((param) => param.trim()).find((param) => param.startsWith('q='));
      if (!qParam) return true;
      const q = Number.parseFloat(qParam.slice(2));
      return Number.isNaN(q) || q > 0;
    });
}

/**
 * Build an HTML Response, gzip-compressing with CompressionStream when the
 * runtime supports it and the client advertises gzip in Accept-Encoding.
 * Falls back cleanly to plain uncompressed UTF-8 HTML otherwise.
 */
export function compressHtmlResponse(html, request, headers, status = 200) {
  const responseHeaders = new Headers(headers);
  const bodyText = String(html);

  if (
    typeof CompressionStream === 'function' &&
    typeof ReadableStream === 'function' &&
    typeof TextEncoder === 'function' &&
    acceptsGzip(request)
  ) {
    const encoded = new TextEncoder().encode(bodyText);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    }).pipeThrough(new CompressionStream('gzip'));

    responseHeaders.set('Content-Encoding', 'gzip');
    responseHeaders.delete('Content-Length');
    mergeVary(responseHeaders, ['Accept-Encoding']);

    return new Response(stream, { status, headers: responseHeaders });
  }

  return new Response(bodyText, { status, headers: responseHeaders });
}
