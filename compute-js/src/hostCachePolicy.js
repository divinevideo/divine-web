// ABOUTME: Cache headers for responses that depend on the visitor's host.
// ABOUTME: divine-router sends every host to one backend Host, so these keep cache entries apart.

// divine-router rewrites Host to the shared backend hostname and passes the
// visitor's host in these headers. Fastly keys its cache on the backend Host
// plus the path, so without these Vary tokens a response rendered for
// alice.divine.video/ is served to divine.video/ and the other way round.
export const HOST_VARY_HEADERS = ['X-Original-Host', 'X-Forwarded-Host'];

// Subdomain misses and errors must never be stored: a cached
// "Profile not found" at / once took down the apex homepage.
export const UNCACHEABLE_CACHE_CONTROL = 'private, no-store';

/**
 * Add Vary tokens to a Headers object, keeping existing tokens and dropping
 * case-insensitive duplicates. Mutates and returns `headers`.
 */
export function mergeVary(headers, tokens = HOST_VARY_HEADERS) {
  const existing = (headers.get('Vary') || '')
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean);

  if (existing.includes('*')) return headers;

  const seen = new Set(existing.map((token) => token.toLowerCase()));
  for (const token of tokens) {
    if (!seen.has(token.toLowerCase())) {
      existing.push(token);
      seen.add(token.toLowerCase());
    }
  }

  headers.set('Vary', existing.join(', '));
  return headers;
}

/**
 * Return a copy of `response` whose Vary includes the host headers.
 * Builds a new Response because some responses (e.g. Response.redirect)
 * carry immutable headers.
 */
export function withHostVary(response) {
  const headers = mergeVary(new Headers(response.headers));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Build a response that no cache may store, for host-specific misses and
 * errors.
 */
export function uncacheableHostResponse(body, status, extraHeaders = {}) {
  const headers = new Headers(extraHeaders);
  headers.set('Cache-Control', UNCACHEABLE_CACHE_CONTROL);
  mergeVary(headers);
  return new Response(body, { status, headers });
}

export function profileNotFoundResponse() {
  return uncacheableHostResponse('Profile not found', 404, {
    'Content-Type': 'text/plain; charset=utf-8',
  });
}

/**
 * Return `response` unchanged when it succeeded or redirected; otherwise a copy
 * no cache may store. Drops Surrogate-Control, which Fastly would otherwise
 * prefer over Cache-Control when picking a TTL.
 */
export function withNoStoreOnError(response) {
  if (response.status < 400) return response;

  const headers = new Headers(response.headers);
  headers.set('Cache-Control', UNCACHEABLE_CACHE_CONTROL);
  headers.delete('Surrogate-Control');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
