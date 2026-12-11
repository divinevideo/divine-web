// ABOUTME: React Query hook to fetch categories from Funnelcake API
// ABOUTME: Merges API data (video counts) with static label and emoji metadata

import { useQuery } from '@tanstack/react-query';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { fetchCategories } from '@/lib/funnelcakeClient';
import { getCategoryMeta, type CategoryMeta } from '@/lib/constants/categoryLabels';
import type { FunnelcakeCategory } from '@/types/funnelcake';

export interface CategoryWithConfig extends FunnelcakeCategory {
  // Every caller renders the label and emoji only. Pages that need the icon read it
  // from `getCategoryConfig`, so the icon set stays out of the app shell's startup.
  config: CategoryMeta;
}

export function useCategories() {
  return useQuery<CategoryWithConfig[]>({
    queryKey: ['categories'],
    queryFn: async ({ signal }) => {
      const categories = await fetchCategories(getFunnelcakeBaseUrl(), signal);
      // Only show categories with enough videos to be meaningful
      const MIN_VIDEO_COUNT = 5;
      return categories
        .filter(c => c.video_count >= MIN_VIDEO_COUNT)
        .map(c => ({
          ...c,
          config: getCategoryMeta(c.name),
        }))
        .sort((a, b) => b.video_count - a.video_count);
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });
}
