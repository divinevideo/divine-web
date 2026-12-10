// Fallback list of search-engine user agents for unstamped traffic;
// isSocialMediaCrawler in index.js reuses it so the two fallback lists don't
// drift apart. In production, divine-router (SEARCH_CRAWLER_PATTERNS in
// divine-router/src/main.rs) is the source of truth via X-Divine-Client-Class.
const SEARCH_CRAWLERS = ['googlebot', 'bingbot', 'yandexbot', 'duckduckbot', 'baiduspider', 'applebot'];
const FEED_PATHS = new Set(['/', '/index.html', '/discovery/hot']);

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
 * The discovery tab whose metadata a search crawler gets when its feed page
 * can't render. `/` needs none: the SPA shell it falls through to already
 * carries the homepage's metadata, which is wrong for `/discovery/hot`.
 */
export function searchFeedFallbackTab(pathname) {
  return pathname === '/discovery/hot' ? 'hot' : null;
}
