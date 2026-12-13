// ABOUTME: Header normalization for static content served through Fastly Compute.
// ABOUTME: Keeps HTML fresh while preserving long-lived caching for hashed assets.

import { HOST_VARY_HEADERS, mergeVary } from './hostCachePolicy.js';

const STATIC_VARY_HEADERS = [...HOST_VARY_HEADERS, 'Accept-Encoding'];

export function applyStaticResponseHeaders(headers, { isHtml = false, decoded = false } = {}) {
  const next = new Headers(headers);
  // @fastly/compute-js-static-publish negotiates pre-compressed br/gzip/identity
  // variants from KV using Accept-Encoding, but only emits Vary:
  // X-Publisher-Server-Collection. Without Accept-Encoding in Vary, Fastly
  // caches a Brotli variant and serves it to gzip-only or identity clients.
  // Decoded responses were fetched as identity unconditionally, so they only
  // vary by host.
  mergeVary(next, decoded ? HOST_VARY_HEADERS : STATIC_VARY_HEADERS);

  if (isHtml) {
    next.set('Cache-Control', 'no-store');
    // Fastly supports TTL directives for Surrogate-Control; zero keeps HTML stale at the edge.
    next.set('Surrogate-Control', 'max-age=0');
  }

  // When the caller has read the body back as a string (e.g. response.text() to
  // inject feed data), it is now identity-encoded plain text. The original headers
  // were copied from the compressed publisher response, so they still advertise
  // Content-Encoding: br/gzip plus a now-wrong Content-Length/ETag. Serving identity
  // bytes under those headers makes the browser fail to decompress -> "Content
  // Encoding Error". Drop the headers that are coupled to the original byte stream.
  if (decoded) {
    next.delete('Content-Encoding');
    next.delete('Content-Length');
    next.delete('ETag');
  }

  return next;
}
