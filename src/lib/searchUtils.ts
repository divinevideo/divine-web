// ABOUTME: Shared search query utilities
// ABOUTME: Guards and sanitizers reused across search hooks

/**
 * Detect URL-like input that causes Funnelcake 500 errors.
 * Catches both explicit URLs (https://vine.co/v/abc) and bare hostnames
 * with paths (vine.co/v/abc), aligned with parseHttpUrl() in directSearch.
 * See: https://github.com/divinevideo/divine-web/issues/166
 */
export function isUrlLikeQuery(query: string): boolean {
  const trimmed = query.trim();
  if (/^https?:\/\//i.test(trimmed)) return true;

  // Bare hostname with path (e.g. vine.co/v/abc):
  // prepend https:// and try to parse — same approach as parseHttpUrl().
  // Require pathname beyond "/" to avoid false positives on "funny.cats".
  try {
    const url = new URL(`https://${trimmed}`);
    if (url.hostname.includes('.') && url.pathname.length > 1) return true;
  } catch {
    // not parseable — not a URL
  }

  return false;
}

/**
 * Detect input that contains a Nostr secret key (nsec), anywhere in the text
 * and in any case. Search skips such input and shows a warning instead.
 * Matches from the "nsec1" prefix on, so part of a key is handled the same
 * as a whole one. Bech32 data never contains "1", so npub, note, nevent and
 * naddr strings cannot match.
 */
export function looksLikeSecretKey(text: string): boolean {
  return /nsec1/i.test(text);
}

/**
 * Detect whether a search query contains at least one letter, number or
 * emoji. Without one there is nothing to search for, and Funnelcake rejects some such
 * input, like a bare "#", with HTTP 400 (#824).
 */
export function hasSearchableCharacters(query: string): boolean {
  return /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(query);
}

// Funnelcake rejects a longer search query, counted in UTF-8 bytes, with HTTP 400
const FUNNELCAKE_SEARCH_MAX_BYTES = 500;

/**
 * Detect whether Funnelcake's search can use a query. Its cleanup
 * (`normalize_search_query`) drops every word that contains ":", and every
 * character other than a letter, a number and "-_.@". Without a letter or
 * number in a word it keeps, such as for emoji alone, it rejects the query with
 * HTTP 400, fails with 503 or finds nothing, so search it on relays only (#824).
 */
export function hasFunnelcakeSearchTerms(query: string): boolean {
  return new TextEncoder().encode(query).length <= FUNNELCAKE_SEARCH_MAX_BYTES
    && query.split(/\s+/).some(word => !word.includes(':') && /[\p{Alphabetic}\p{N}]/u.test(word));
}
