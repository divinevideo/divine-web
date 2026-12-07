// ABOUTME: Shared feed pagination defaults for REST-backed video lists
// ABOUTME: Keeps feed and detail navigation page-size math aligned

export const FEED_PAGE_SIZE = 12;

export function isPopularRestorationsEnabled(): boolean {
  return import.meta.env.VITE_POPULAR_RESTORATIONS_ENABLED === 'true';
}
