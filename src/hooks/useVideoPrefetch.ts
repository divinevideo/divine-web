// ABOUTME: Prefetches the next 2-3 video URLs while the current video plays
// ABOUTME: Uses <link rel="prefetch"> elements in the document head for browser-native preloading

import { useEffect, useRef } from 'react';
import type { ParsedVideoData } from '@/types/video';
import { debugLog } from '@/lib/debug';
import { buildPlaybackUrls } from '@/lib/divineMediaUrls';
import { getContentWarningBackdropUrl } from '@/lib/contentWarnings';

const PREFETCH_COUNT = 2;

interface VideoPrefetchOptions {
  prefetchVideos?: boolean;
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
    document.head.appendChild(link);
    return link;
  });
}

/**
 * Prefetch upcoming video URLs when the active video changes.
 * Inserts <link rel="prefetch"> elements into <head> for the next
 * 2-3 videos in the list, allowing the browser to load them in idle time.
 * Cleans up old prefetch links when the active video changes.
 */
export function useVideoPrefetch(
  activeVideoId: string | null,
  videos: ParsedVideoData[],
  { prefetchVideos = true }: VideoPrefetchOptions = {}
) {
  const prefetchLinksRef = useRef<HTMLLinkElement[]>([]);

  useEffect(() => {
    preconnectToMediaDomains();

    // Clean up previous prefetch links
    const cleanup = () => {
      for (const link of prefetchLinksRef.current) {
        link.remove();
      }
      prefetchLinksRef.current = [];
    };

    // Also -1 for an empty list.
    const activeIndex = activeVideoId ? videos.findIndex(v => v.id === activeVideoId) : -1;
    if (activeIndex === -1) {
      cleanup();
      return cleanup;
    }

    // Get next videos to prefetch
    const nextVideos = videos.slice(activeIndex + 1, activeIndex + 1 + PREFETCH_COUNT);
    if (nextVideos.length === 0) {
      cleanup();
      return cleanup;
    }

    const urlsToPrefetch = collectPrefetchUrls(nextVideos, prefetchVideos);

    // Remove old links before adding new ones
    cleanup();

    const newLinks = appendPrefetchLinks(urlsToPrefetch);
    prefetchLinksRef.current = newLinks;

    debugLog(
      `[VideoPrefetch] Prefetching ${nextVideos.length} upcoming videos (${newLinks.length} resources) from index ${activeIndex + 1}`
    );

    return cleanup;
  }, [activeVideoId, prefetchVideos, videos]);
}
