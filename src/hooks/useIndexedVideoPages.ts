// ABOUTME: Retains source positions for bounded navigation through cursor feeds.
// ABOUTME: Page slots stay stable when filtering removes earlier rows.
import { useCallback } from 'react';
import type { InfiniteData } from '@tanstack/react-query';
import type { ParsedVideoData } from '@/types/video';

export function useIndexedVideoPages<Page extends { videos: ParsedVideoData[] }>(pageSize: number) {
  return useCallback((data: InfiniteData<Page>) => ({
    ...data,
    pages: data.pages.map((page, pageIndex) => ({
      ...page,
      videos: page.videos.map((video, index) => ({
        ...video,
        navigationIndex: pageIndex * pageSize + (video.navigationIndex ?? index),
      })),
    })),
  }), [pageSize]);
}
