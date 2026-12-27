// ABOUTME: Hook for fetching video social interaction metrics (likes, reposts, views)
// ABOUTME: Fetches modern view totals from Funnelcake while keeping optimistic social deltas separate

import { useQuery } from '@tanstack/react-query';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { useAppContext } from '@/hooks/useAppContext';
import { useInteractionSource } from '@/hooks/useInteractionSource';
import { getFunnelcakeUrl, hasFunnelcake } from '@/config/relays';
import { fetchVideoStats } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { debugLog } from '@/lib/debug';
import { emptySocialMetrics } from '@/lib/videoSocialMetrics';
import { videoUserInteractionsQuery } from '@/lib/videoUserInteractions';

export type { VideoReaction, VideoSocialMetrics } from '@/lib/videoSocialMetrics';

/**
 * Fetch social interaction metrics for a video event
 * Uses batched queries to efficiently fetch likes, reposts, and views
 *
 * @param videoId - The video event ID
 * @param videoPubkey - The video author's pubkey (required for addressable events)
 * @param vineId - The video's vineId (d tag) for addressable events
 * @param options - Optional query options
 */
export function useVideoSocialMetrics(
  videoId: string,
  videoPubkey: string,
  vineId: string | null,
  options?: { enabled?: boolean }
) {
  const { config } = useAppContext();
  const apiUrl = hasFunnelcake(config.relayUrl)
    ? (getFunnelcakeUrl(config.relayUrl) || getFunnelcakeBaseUrl())
    : getFunnelcakeBaseUrl();

  return useQuery({
    queryKey: ['video-social-metrics', videoId, videoPubkey, vineId],
    enabled: options?.enabled !== false,
    // Keep like/repost/comment counts as delta-only so optimistic updates don't
    // double-count Funnelcake's embedded totals. Views are separate from Vine loops,
    // so we can safely fetch the current Divine total here.
    queryFn: async ({ signal }) => {
      const emptyMetrics = emptySocialMetrics();

      if (!isFunnelcakeAvailable(apiUrl, 'videos')) {
        return emptyMetrics;
      }

      try {
        const stats = await fetchVideoStats(apiUrl, videoId, signal);
        return {
          ...emptyMetrics,
          viewCount: stats.views ?? 0,
          loopCount: Math.max(0, Math.floor(stats.loops ?? 0)),
        };
      } catch (error) {
        debugLog('[useVideoSocialMetrics] Failed to fetch view stats:', error);
        return emptyMetrics;
      }
    },
    staleTime: 30000, // Consider data stale after 30 seconds
    gcTime: 300000, // Keep in cache for 5 minutes
    retry: 2,
  });
}

/**
 * Check if the current user has liked a specific video and get the event IDs for deletion
 */
export function useVideoUserInteractions(
  videoId: string,
  videoPubkey: string,
  vineId: string | null,
  userPubkey?: string,
  options?: { enabled?: boolean }
) {
  const source = useInteractionSource();

  return useQuery({
    ...videoUserInteractionsQuery(source, { id: videoId, pubkey: videoPubkey, vineId }, userPubkey),
    enabled: (options?.enabled !== false) && !!userPubkey,
  });
}
