// ABOUTME: Classifies Funnelcake REST API endpoints into isolated circuit-breaker scopes
// ABOUTME: Keeps slow search/hashtag queries from opening circuits for profile or video reads

/**
 * Endpoint classes with independent circuit breakers so slow or failing
 * search/hashtag queries never force unrelated user profiles or video pages
 * onto slow WebSocket fallbacks.
 *
 * `'default'` represents host-wide health (e.g. `/api/health`).
 */
export type FunnelcakeCircuitScope =
  | 'default'
  | 'feeds'
  | 'search'
  | 'users'
  | 'videos'
  | 'social';

/**
 * Classify a Funnelcake API endpoint path (and optional query params) into an
 * isolated circuit breaker scope. A query string in the endpoint counts the
 * same as params, since the request sends both.
 */
export function getFunnelcakeCircuitScope(
  endpoint: string,
  params?: Record<string, string | number | boolean | undefined>,
): FunnelcakeCircuitScope {
  const queryStart = endpoint.indexOf('?');
  const rawPath = queryStart === -1 ? endpoint : endpoint.slice(0, queryStart);
  const path = rawPath.replace(/\/+$/, '') || '/';

  // The query the request sends: the endpoint's own query string, with each
  // set param on top, as `buildUrl` in funnelcakeClient.ts builds it
  const query: Record<string, string> = queryStart === -1
    ? {}
    : Object.fromEntries(new URLSearchParams(endpoint.slice(queryStart + 1)));
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value !== undefined && value !== null && value !== '') {
      query[key] = String(value);
    }
  }

  if (path === '/api/search' || path.startsWith('/api/search/')) {
    return 'search';
  }

  // Tag-filtered video feeds hit heavier hashtag/tag query paths than global
  // snapshots; isolate them with search so hashtag timeouts cannot trip
  // profile or single-video reads.
  if ((path === '/api/videos' || path === '/api/v2/videos') && query.tag) {
    return 'search';
  }

  // Hashtag search sends the user's substring as `q`; only the unfiltered
  // trending list is a discovery feed.
  if (path.startsWith('/api/hashtags') && query.q) {
    return 'search';
  }

  if (
    path === '/api/videos/recent-restorations'
    || /^\/api\/users\/[^/]+\/(?:feed|recommendations)$/.test(path)
  ) {
    return 'feeds';
  }

  if (
    path === '/api/videos/bulk'
    || path === '/api/videos/stats/bulk'
    || path.startsWith('/api/event/')
    || /^\/api\/videos\/[^/]+(?:\/stats)?$/.test(path)
  ) {
    return 'videos';
  }

  if (
    path === '/api/videos'
    || path === '/api/v2/videos'
    || path.startsWith('/api/hashtags')
    || path.startsWith('/api/categories')
    || path.startsWith('/api/viners')
    || path.startsWith('/api/classic-viners')
    || path.startsWith('/api/leaderboard')
    || path.startsWith('/api/recommendations')
    || path.startsWith('/api/featured')
    || path.startsWith('/api/restorations')
  ) {
    return 'feeds';
  }

  if (path.startsWith('/api/users')) {
    return 'users';
  }

  if (
    path.startsWith('/api/polls')
    || path.startsWith('/api/notifications')
    || path.startsWith('/api/analytics')
  ) {
    return 'social';
  }

  return 'default';
}
