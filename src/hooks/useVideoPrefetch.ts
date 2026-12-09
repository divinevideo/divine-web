// ABOUTME: Prefetches the next 2-3 video URLs while the current video plays
// ABOUTME: Separates browser image hints from cancellable video cache warming

import { useEffect, useMemo } from 'react';
import type { ParsedVideoData } from '@/types/video';
import { debugLog } from '@/lib/debug';
import { buildPlaybackUrls, getInitialHlsUrl } from '@/lib/divineMediaUrls';
import { getContentWarningBackdropUrl } from '@/lib/contentWarnings';
import { subscribeActiveVideoBuffering, warmVideoUrls } from '@/lib/videoPreloader';

const PREFETCH_COUNT = 2;

interface VideoPrefetchOptions {
  prefetchVideos?: boolean;
}

function preconnectToMediaDomains() {
  const existingPreconnect = document.querySelector('link[href="https://media.divine.video"]');
  if (!existingPreconnect) {
    const preconnect = document.createElement('link');
    preconnect.rel = 'preconnect';
    preconnect.href = 'https://media.divine.video';
    preconnect.crossOrigin = 'anonymous';
    document.head.appendChild(preconnect);
  }
}

/** The video and thumbnail URLs to prefetch for these upcoming videos. */
function collectPrefetchUrls(
  nextVideos: ParsedVideoData[],
  prefetchVideos: boolean,
) {
  const imageUrls: string[] = [];
  const videoUrls: string[] = [];
  for (const video of nextVideos) {
    if (video.ageRestricted) continue;
    // A video behind a content warning loads nothing until the viewer reveals it,
    // apart from the backdrop image its overlay shows.
    const isCovered = !!video.contentWarnings?.length;
    const thumbnailUrl = isCovered ? getContentWarningBackdropUrl(video) : video.thumbnailUrl;

    if (prefetchVideos && !isCovered && video.videoUrl && !getInitialHlsUrl(video)) {
      // Prefetch the URL the player will request first, not the original blob.
      const [playbackUrl] = buildPlaybackUrls(video.videoUrl, [], { isVineMigrated: video.isVineMigrated });
      videoUrls.push(playbackUrl);
    }
    if (thumbnailUrl) imageUrls.push(thumbnailUrl);
  }
  return { imageUrls, videoUrls };
}

function appendImagePrefetchLinks(urls: string[]): HTMLLinkElement[] {
  return urls.map((url) => {
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = url;
    link.as = 'image';
    document.head.appendChild(link);
    return link;
  });
}

/** Joins URLs into a stable effect dependency; the effects split it back. */
function toUrlKey(urls: string[]): string {
  return urls.join('\n');
}

function fromUrlKey(key: string): string[] {
  return key ? key.split('\n') : [];
}

/**
 * Prefetch upcoming video URLs when the active video changes.
 * Warms the next two videos through cancellable CORS requests and hints their images.
 * The effects depend on the upcoming URLs, not on the array, so a feed that hands
 * over a new array with the same next clips keeps its in-flight warm request.
 */
export function useVideoPrefetch(
  activeVideoId: string | null,
  videos: ParsedVideoData[],
  { prefetchVideos = true }: VideoPrefetchOptions = {}
) {
  const { imageKey, videoKey } = useMemo(() => {
    const activeIndex = activeVideoId ? videos.findIndex(v => v.id === activeVideoId) : -1;
    const nextVideos = activeIndex === -1
      ? []
      : videos.slice(activeIndex + 1, activeIndex + 1 + PREFETCH_COUNT);
    const { imageUrls, videoUrls } = collectPrefetchUrls(nextVideos, prefetchVideos);
    return { imageKey: toUrlKey(imageUrls), videoKey: toUrlKey(videoUrls) };
  }, [activeVideoId, prefetchVideos, videos]);

  useEffect(() => {
    preconnectToMediaDomains();
    const links = appendImagePrefetchLinks(fromUrlKey(imageKey));
    if (links.length > 0) {
      debugLog(`[VideoPrefetch] Hinting ${links.length} upcoming thumbnails`);
    }
    return () => {
      for (const link of links) link.remove();
    };
  }, [imageKey]);

  useEffect(() => {
    const videoUrls = fromUrlKey(videoKey);
    if (videoUrls.length === 0) return;

    let warmController: AbortController | null = null;
    const stopWarming = () => {
      warmController?.abort();
      warmController = null;
    };
    const startWarming = () => {
      stopWarming();
      warmController = new AbortController();
      void warmVideoUrls(videoUrls, warmController.signal);
    };

    debugLog(`[VideoPrefetch] Warming ${videoUrls.length} upcoming videos`);
    startWarming();

    const unsubscribeBuffering = subscribeActiveVideoBuffering((buffering) => {
      if (buffering) {
        stopWarming();
      } else {
        startWarming();
      }
    });

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopWarming();
      } else {
        startWarming();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsubscribeBuffering();
      stopWarming();
    };
  }, [videoKey]);
}
