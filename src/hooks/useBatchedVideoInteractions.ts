// ABOUTME: Batched hook for fetching user interactions with multiple videos at once
// ABOUTME: Solves N+1 query problem when viewing video feeds with many videos

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useInteractionSource } from '@/hooks/useInteractionSource';
import type { UserInteractions } from '@/types/video';
import { debugLog } from '@/lib/debug';
import {
  mergeWithNewerRecord,
  readVideoInteractions,
  rememberLikedVersion,
  videoUserInteractionsKey,
  writeLike,
  type InteractionTarget,
} from '@/lib/videoUserInteractions';

export interface BatchedVideoInteractionsResult {
  /** Has no entry for a video whose interactions are still loading or could not be read. */
  interactions: Map<string, UserInteractions>;
  isLoading: boolean;
}

/**
 * Fetch user interactions for multiple videos in a single batched query
 * Much more efficient than calling useVideoUserInteractions for each video
 *
 * @param videos - Array of videos with id, pubkey, and vineId
 * @param userPubkey - The current user's pubkey
 */
export function useBatchedVideoInteractions(
  videos: InteractionTarget[],
  userPubkey?: string
): BatchedVideoInteractionsResult {
  const source = useInteractionSource();
  const queryClient = useQueryClient();

  // Create stable query key from video IDs
  const videoIds = videos.map(v => v.id).sort().join(',');

  const query = useQuery({
    queryKey: ['batched-video-interactions', videoIds, userPubkey],
    enabled: !!userPubkey && videos.length > 0,
    queryFn: async (context) => {
      if (!userPubkey || videos.length === 0) {
        return new Map<string, UserInteractions>();
      }

      debugLog(`[useBatchedVideoInteractions] Fetching interactions for ${videos.length} videos`);
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(10000)]);
      const recordOf = (videoId: string) =>
        queryClient.getQueryData<UserInteractions>(videoUserInteractionsKey(videoId, userPubkey));
      const before = new Map(videos.map(({ id }) => [id, recordOf(id)]));
      const interactions = await readVideoInteractions(source, userPubkey, videos, signal);

      // Each video's own record is what its like button reads, so bring its like up to
      // date, without losing what changed there while this was reading. Whether it was
      // reposted stays as it is, since the relay may not serve a recent repost yet.
      for (const video of videos) {
        const videoId = video.id;
        const found = interactions.get(videoId);
        if (!found) continue;
        rememberLikedVersion(queryClient, userPubkey, video, found);
        const record = recordOf(videoId);
        const newer = record === before.get(videoId) ? undefined : record;
        writeLike(queryClient, videoId, userPubkey, mergeWithNewerRecord(found, newer));
      }
      return interactions;
    },
    staleTime: 30000, // 30 seconds
    gcTime: 300000,   // 5 minutes
  });

  return {
    interactions: query.data ?? new Map(),
    isLoading: query.isLoading,
  };
}
