import { HOST_VARY_HEADERS } from './hostCachePolicy.js';

const ORIGINAL_HOST_VARY = HOST_VARY_HEADERS.join(', ');
const CRAWLER_VARY = `${ORIGINAL_HOST_VARY}, User-Agent`;

export function createEdgeTemplateHeaders({
  cacheControl,
  subdomain,
  varyByUserAgent = true,
  noindex = false,
}) {
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': cacheControl,
    'Vary': varyByUserAgent ? CRAWLER_VARY : ORIGINAL_HOST_VARY,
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
