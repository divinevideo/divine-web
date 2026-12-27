// ABOUTME: Shared feed pagination defaults for REST-backed video lists
// ABOUTME: Keeps feed and detail navigation page-size math aligned

import type { FunnelcakeSortMode } from '@/hooks/useInfiniteVideosFunnelcake';
import type { SortMode } from '@/types/nostr';

export const FEED_PAGE_SIZE = 12;

export function isPopularRestorationsEnabled(): boolean {
  return import.meta.env.VITE_POPULAR_RESTORATIONS_ENABLED === 'true';
}

/**
 * Map SortMode to FunnelcakeSortMode
 */
export function mapToFunnelcakeSortMode(sortMode?: SortMode): FunnelcakeSortMode | undefined {
  if (!sortMode) return undefined;

  switch (sortMode) {
    case 'hot':
      return 'watching';
    case 'top':
      return 'loops';
    case 'rising':
      return 'engagement';
    case 'controversial':
      return 'engagement';
    case 'classic':
      return 'classic';
    default:
      return 'trending';
  }
}
