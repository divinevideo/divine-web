// Fallback list of search-engine user agents for unstamped traffic;
// isSocialMediaCrawler in index.js reuses it so the two fallback lists don't
// drift apart. In production, divine-router (SEARCH_CRAWLER_PATTERNS in
// divine-router/src/main.rs) is the source of truth via X-Divine-Client-Class.
const SEARCH_CRAWLERS = ['googlebot', 'bingbot', 'yandexbot', 'duckduckbot', 'baiduspider', 'applebot'];
const FEED_PATHS = new Set(['/', '/index.html', '/discovery', '/discovery/hot', '/discovery/classics']);

export function isSearchCrawler(userAgent = '') {
  const normalized = userAgent.toLowerCase();
  return SEARCH_CRAWLERS.some((crawler) => normalized.includes(crawler));
}

export function isSearchFeedPath(pathname) {
  return FEED_PATHS.has(pathname);
}

export function shouldServeFeedToSearchCrawler(pathname, userAgent = '') {
  return FEED_PATHS.has(pathname) && isSearchCrawler(userAgent);
}

/**
 * The feed page a search crawler gets for a path. The app sends visitors on
 * the bare `/discovery` to Classics, so crawlers get that page and its
 * canonical URL.
 */
export function searchFeedPathname(pathname) {
  return pathname === '/discovery' ? '/discovery/classics' : pathname;
}

/**
 * The discovery tab whose metadata a search crawler gets when its feed page
 * can't render. `/` needs none: the SPA shell it falls through to already
 * carries the homepage's metadata, which is wrong for a discovery page.
 */
export function searchFeedFallbackTab(pathname) {
  return searchFeedPathname(pathname).match(/^\/discovery\/(hot|classics)$/)?.[1] ?? null;
}
