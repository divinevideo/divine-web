// ABOUTME: Prefetches the next 2-3 video URLs while the current video plays
// ABOUTME: Separates browser image hints from cancellable video cache warming

import { useEffect, useMemo } from 'react';
import type { ParsedVideoData } from '@/types/video';
import { hasDiscoveredGate, useDiscoveredAgeRestrictedIds } from '@/hooks/useAgeRestrictedPreference';
import { debugLog } from '@/lib/debug';
import { buildPlaybackUrls, getInitialHlsUrl } from '@/lib/divineMediaUrls';
import {
  applyBunnyPlaybackSelection,
  extractBunnyParentHash,
  getCachedBunnyPlaybackPaths,
  isBunnyPlaybackSelectionEnabled,
  isBunnySelectionCircuitOpen,
  selectBunnyPlaybackPaths,
} from '@/lib/bunnyPlayback';
import { getContentWarningBackdropUrl } from '@/lib/contentWarnings';
import { canWarmAfterPlayback, subscribeActiveVideoBuffering, warmVideoUrls } from '@/lib/videoPreloader';

const DEFAULT_PREFETCH_COUNT = 2;

export interface UseVideoPrefetchOptions {
  prefetchCount?: number;
  resolveBunny?: boolean;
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

interface PrefetchVideoCandidate {
  canonicalUrl: string;
  fallbackUrls: string[];
  isVineMigrated?: boolean;
}

/** The video and thumbnail URLs to prefetch for these upcoming videos. */
function collectPrefetchUrls(nextVideos: ParsedVideoData[], discoveries: ReadonlySet<string>) {
  const imageUrls: string[] = [];
  const videoCandidates: PrefetchVideoCandidate[] = [];
  for (const video of nextVideos) {
    if (video.ageRestricted || video.inheritedAgeRestriction || hasDiscoveredGate(discoveries, video)) continue;
    // A video behind a content warning loads nothing until the viewer reveals it,
    // apart from the backdrop image its overlay shows.
    const isCovered = !!video.contentWarnings?.length;
    const thumbnailUrl = isCovered ? getContentWarningBackdropUrl(video) : video.thumbnailUrl;

    if (!isCovered && video.videoUrl && !getInitialHlsUrl(video)) {
      const [canonicalUrl] = buildPlaybackUrls(video.videoUrl, video.fallbackVideoUrls ?? [], {
        isVineMigrated: video.isVineMigrated,
        canonicalizeOriginal: true,
      });
      videoCandidates.push({
        canonicalUrl,
        fallbackUrls: video.fallbackVideoUrls ?? [],
        isVineMigrated: video.isVineMigrated,
      });
    }
    if (thumbnailUrl) imageUrls.push(thumbnailUrl);
  }
  return { imageUrls, videoCandidates };
}

function selectBunnyWarmUrl(
  candidate: PrefetchVideoCandidate,
  bunnyPaths: ReadonlySet<string> | undefined,
): string {
  if (bunnyPaths && bunnyPaths.size > 0) {
    const confirmedUrls = buildPlaybackUrls(candidate.canonicalUrl, candidate.fallbackUrls, {
      isVineMigrated: candidate.isVineMigrated,
      confirmedPaths: bunnyPaths,
    });
    return applyBunnyPlaybackSelection(confirmedUrls, bunnyPaths)[0];
  }
  return candidate.canonicalUrl;
}

/** Rewrites canonical video URLs to warm Bunny equivalents right before warming starts. */
function resolveWarmVideoUrls(candidates: PrefetchVideoCandidate[]): string[] {
  if (!isBunnyPlaybackSelectionEnabled()) {
    return candidates.map((candidate) => candidate.canonicalUrl);
  }
  return candidates.map((candidate) => {
    const parentHash = extractBunnyParentHash(candidate.canonicalUrl);
    const cachedBunnyPaths = parentHash ? getCachedBunnyPlaybackPaths(parentHash) : undefined;
    return selectBunnyWarmUrl(candidate, cachedBunnyPaths);
  });
}

async function resolveWarmVideoUrlsWithBunny(
  candidates: PrefetchVideoCandidate[],
  signal: AbortSignal,
): Promise<string[]> {
  const resolved: string[] = [];
  for (const candidate of candidates) {
    if (signal.aborted) {
      return resolved;
    }
    const parentHash = extractBunnyParentHash(candidate.canonicalUrl);
    if (!parentHash) {
      resolved.push(candidate.canonicalUrl);
      continue;
    }

    let bunnyPaths = getCachedBunnyPlaybackPaths(parentHash);
    if (bunnyPaths === undefined && !isBunnySelectionCircuitOpen()) {
      bunnyPaths = await selectBunnyPlaybackPaths(parentHash);
    }

    resolved.push(selectBunnyWarmUrl(candidate, bunnyPaths));
  }
  return resolved;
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

/**
 * Prefetch upcoming video URLs when the active video changes.
 * Warms the next two videos through cancellable CORS requests and hints their images.
 * A feed update that preserves the upcoming URLs keeps its in-flight warm request.
 */
export function useVideoPrefetch(
  activeVideoId: string | null,
  videos: ParsedVideoData[],
  playbackId = activeVideoId,
  options?: UseVideoPrefetchOptions,
) {
  const discoveries = useDiscoveredAgeRestrictedIds();
  const prefetchCount = options?.prefetchCount ?? DEFAULT_PREFETCH_COUNT;
  const resolveBunny = isBunnyPlaybackSelectionEnabled() && (options?.resolveBunny ?? false);
  const { imageKey, videoKey } = useMemo(() => {
    const activeIndex = activeVideoId ? videos.findIndex(v => v.id === activeVideoId) : -1;
    const nextVideos = activeIndex === -1
      ? []
      : videos.slice(activeIndex + 1, activeIndex + 1 + prefetchCount);
    const { imageUrls, videoCandidates } = collectPrefetchUrls(nextVideos, discoveries);
    return { imageKey: JSON.stringify(imageUrls), videoKey: JSON.stringify(videoCandidates) };
  }, [activeVideoId, discoveries, prefetchCount, videos]);

  useEffect(() => {
    preconnectToMediaDomains();
    const links = appendImagePrefetchLinks(JSON.parse(imageKey) as string[]);
    if (links.length > 0) {
      debugLog(`[VideoPrefetch] Hinting ${links.length} upcoming thumbnails`);
    }
    return () => {
      for (const link of links) link.remove();
    };
  }, [imageKey]);

  useEffect(() => {
    const videoCandidates: PrefetchVideoCandidate[] = JSON.parse(videoKey);
    if (!playbackId || videoCandidates.length === 0) return;

    let warmController: AbortController | null = null;
    const stopWarming = () => {
      warmController?.abort();
      warmController = null;
    };
    const startWarming = () => {
      stopWarming();
      if (!canWarmAfterPlayback(playbackId)) return;
      const controller = new AbortController();
      warmController = controller;
      if (resolveBunny) {
        void (async () => {
          const urlsToWarm = await resolveWarmVideoUrlsWithBunny(videoCandidates, controller.signal);
          if (controller.signal.aborted || !canWarmAfterPlayback(playbackId)) return;
          await warmVideoUrls(urlsToWarm, controller.signal);
        })();
      } else {
        void warmVideoUrls(resolveWarmVideoUrls(videoCandidates), controller.signal);
      }
    };

    debugLog(`[VideoPrefetch] Warming ${videoCandidates.length} upcoming videos`);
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
  }, [videoKey, playbackId, resolveBunny]);
}
