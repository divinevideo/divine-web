// ABOUTME: Prefetches the next 2-3 video URLs while the current video plays
// ABOUTME: Uses <link rel="prefetch"> elements in the document head for browser-native preloading

import { useEffect, useRef } from 'react';
import type { ParsedVideoData } from '@/types/video';
import { debugLog } from '@/lib/debug';
import { buildPlaybackUrls } from '@/lib/divineMediaUrls';
import { getContentWarningBackdropUrl } from '@/lib/contentWarnings';
import { subscribeActiveVideoBuffering, warmVideoUrls } from '@/lib/videoPreloader';

const PREFETCH_COUNT = 2;
const FULLSCREEN_PREFIX = 'fullscreen:';

interface VideoPrefetchOptions {
  prefetchVideos?: boolean;
}

function normalizeActiveVideoId(activeVideoId: string | null): string | null {
  if (!activeVideoId) return null;
  return activeVideoId.startsWith(FULLSCREEN_PREFIX)
    ? activeVideoId.slice(FULLSCREEN_PREFIX.length)
    : activeVideoId;
}

function isProtectedDivineMediaUrl(url: string): boolean {
  try {
    return new URL(url).hostname === 'media.divine.video';
  } catch {
    return false;
  }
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
): { url: string; as: string }[] {
  const urlsToPrefetch: { url: string; as: string }[] = [];
  for (const video of nextVideos) {
    const shouldSkipProtectedMediaPrefetch = !!video.ageRestricted;
    // A video behind a content warning loads nothing until the viewer reveals it,
    // apart from the backdrop image its overlay shows.
    const isCovered = !!video.contentWarnings?.length;
    const thumbnailUrl = isCovered ? getContentWarningBackdropUrl(video) : video.thumbnailUrl;

    if (prefetchVideos && !isCovered && video.videoUrl && !(shouldSkipProtectedMediaPrefetch && isProtectedDivineMediaUrl(video.videoUrl))) {
      // Prefetch the URL the player will request first, not the original blob.
      const [playbackUrl] = buildPlaybackUrls(video.videoUrl, [], { isVineMigrated: video.isVineMigrated });
      urlsToPrefetch.push({ url: playbackUrl, as: 'video' });
    }
    if (thumbnailUrl && !(shouldSkipProtectedMediaPrefetch && isProtectedDivineMediaUrl(thumbnailUrl))) {
      urlsToPrefetch.push({ url: thumbnailUrl, as: 'image' });
    }
  }
  return urlsToPrefetch;
}

/** Adds a `<link rel="prefetch">` to `<head>` for each URL and returns the links. */
function appendPrefetchLinks(urls: { url: string; as: string }[]): HTMLLinkElement[] {
  return urls.map(({ url, as }) => {
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = url;
    link.as = as;
    if (as === 'video') {
      link.crossOrigin = 'anonymous';
    }
    document.head.appendChild(link);
    return link;
  });
}

/**
 * Prefetch upcoming video URLs when the active video changes.
 * Combines CORS-matched <link rel="prefetch"> hints with active HTTP-cache
 * warming (matching <video crossOrigin="anonymous">) for the next 2 videos.
 */
export function useVideoPrefetch(
  activeVideoId: string | null,
  videos: ParsedVideoData[],
  { prefetchVideos = true }: VideoPrefetchOptions = {}
) {
  const prefetchLinksRef = useRef<HTMLLinkElement[]>([]);

  useEffect(() => {
    preconnectToMediaDomains();

    let warmController: AbortController | null = null;
    const stopWarming = () => {
      warmController?.abort();
      warmController = null;
    };

    const cleanupLinks = () => {
      for (const link of prefetchLinksRef.current) {
        link.remove();
      }
      prefetchLinksRef.current = [];
    };

    const normalizedId = normalizeActiveVideoId(activeVideoId);
    const activeIndex = normalizedId ? videos.findIndex(v => v.id === normalizedId) : -1;
    if (activeIndex === -1) {
      cleanupLinks();
      return cleanupLinks;
    }

    const nextVideos = videos.slice(activeIndex + 1, activeIndex + 1 + PREFETCH_COUNT);
    if (nextVideos.length === 0) {
      cleanupLinks();
      return cleanupLinks;
    }

    const urlsToPrefetch = collectPrefetchUrls(nextVideos, prefetchVideos);

    cleanupLinks();

    const newLinks = appendPrefetchLinks(urlsToPrefetch);
    prefetchLinksRef.current = newLinks;

    const videoUrls = urlsToPrefetch
      .filter((entry) => entry.as === 'video')
      .map((entry) => entry.url);

    const startWarming = () => {
      if (!prefetchVideos || videoUrls.length === 0) return;
      stopWarming();
      warmController = new AbortController();
      void warmVideoUrls(videoUrls, warmController.signal);
    };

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

    debugLog(
      `[VideoPrefetch] Prefetching ${nextVideos.length} upcoming videos (${newLinks.length} resources) from index ${activeIndex + 1}`
    );

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsubscribeBuffering();
      stopWarming();
      cleanupLinks();
    };
  }, [activeVideoId, prefetchVideos, videos]);
}
