import { useCallback } from 'react';
import { type InfiniteData, useInfiniteQuery } from '@tanstack/react-query';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { FEED_PAGE_SIZE } from '@/config/feed';
import { fetchFeaturedTabVideos } from '@/lib/featuredTabsClient';
import { transformToVideoPage } from '@/lib/funnelcakeTransform';
import type { ParsedVideoData } from '@/types/video';

export interface FeaturedTabVideoPage {
  videos: ParsedVideoData[];
  nextCursor: number | undefined;
  rawCursor?: string;
  hasMore: boolean;
}

export function useFeaturedTabVideos({
  configId,
  apiUrl = getFunnelcakeBaseUrl(),
  pageSize = FEED_PAGE_SIZE,
  enabled = true,
}: {
  configId?: string;
  apiUrl?: string;
  pageSize?: number;
  enabled?: boolean;
}) {
  // A featured cursor is opaque. Record its page number so the detail
  // page can seek to the selected clip even when earlier rows were hidden.
  const indexPages = useCallback((data: InfiniteData<FeaturedTabVideoPage>) => ({
    ...data,
    pages: data.pages.map((page, pageIndex) => ({
      ...page,
      videos: page.videos.map((video, index) => ({
        ...video,
        navigationIndex: pageIndex * pageSize + (video.navigationIndex ?? index),
      })),
    })),
  }), [pageSize]);

  return useInfiniteQuery<FeaturedTabVideoPage, Error>({
    select: indexPages,
    queryKey: ['featured-tab-videos', apiUrl, configId, pageSize],
    queryFn: async ({ pageParam, signal }) => {
      if (!configId) {
        throw new Error('Featured tab config id is required');
      }

      const response = await fetchFeaturedTabVideos(
        apiUrl,
        configId,
        typeof pageParam === 'string' ? pageParam : undefined,
        pageSize,
        signal
      );

      return transformToVideoPage(response, 'cursor', 0);
    },
    getNextPageParam: (lastPage) => lastPage.rawCursor,
    initialPageParam: undefined,
    enabled: enabled && !!configId,
    staleTime: 60 * 1000,
    gcTime: 10 * 60 * 1000,
    meta: {
      source: 'funnelcake',
      apiUrl,
    },
  });
}
