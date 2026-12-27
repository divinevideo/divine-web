// ABOUTME: Hook for fetching profile statistics from Funnelcake REST API with WebSocket fallback
// ABOUTME: Aggregates data from REST API for speed, falls back to WebSocket when unavailable

import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { debugLog } from '@/lib/debug';
import type { ParsedVideoData } from '@/types/video';
import { API_CONFIG } from '@/config/api';
import { fetchUserProfile, fetchUserLoopStats } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { isAbortError, reportFunnelcakeFallback } from '@/lib/funnelcakeFallbackReporting';
import type { ProfileStats } from '@/lib/profileStats';
import { countContactListFollows } from '@/lib/contactListSelection';

/**
 * Fetch comprehensive profile statistics for a user
 * Uses Funnelcake REST API when available for fast response,
 * falls back to WebSocket queries when Funnelcake is unavailable
 */
export function useProfileStats(pubkey: string, videos?: ParsedVideoData[]) {
  const { nostr } = useNostr();
  const apiUrl = API_CONFIG.funnelcake.baseUrl;

  return useQuery({
    queryKey: ['profile-stats-v2', pubkey, videos?.length || 0],
    queryFn: async (context) => {
      if (!pubkey) throw new Error('No pubkey provided');

      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(10000)]);

      // Calculate video-based stats from provided videos array
      // These are always computed locally regardless of API source
      const videosCount = videos?.length || 0;
      const vineVideos = videos?.filter(v => v.isVineMigrated) || [];
      const originalLoopCount = vineVideos.reduce((sum, v) => sum + (v.loopCount || 0), 0);
      const isClassicViner = vineVideos.length > 0;

      if (isClassicViner) {
        debugLog(`[useProfileStats] Classic Viner detected with ${originalLoopCount} original loops`);
      }

      const reportFallback = (reason: string, error?: unknown) => {
        reportFunnelcakeFallback({
          source: 'useProfileStats',
          apiUrl,
          reason,
          error,
          dedupeKey: `useProfileStats:${pubkey}:${reason}`,
          context: {
            pubkey,
            videoCount: videosCount,
            isClassicViner,
          },
        });
      };

      // Try Funnelcake REST API first (much faster than WebSocket)
      if (isFunnelcakeAvailable(apiUrl, 'users')) {
        try {
          debugLog(`[useProfileStats] Using Funnelcake REST API for ${pubkey}`);

          // Fetch profile first — GET /api/users/{pubkey} already returns
          // engagement.total_views and engagement.total_loops. Only fall back
          // to scanning the 500-entry creator leaderboard when those fields are
          // absent on an older backend.
          const profile = await fetchUserProfile(apiUrl, pubkey, signal);

          if (profile) {
            const hasProfileLoopStats =
              profile.total_views != null || profile.total_loops != null;
            const loopStats = !hasProfileLoopStats && isFunnelcakeAvailable(apiUrl, 'feeds')
              ? await fetchUserLoopStats(apiUrl, pubkey, signal)
              : null;

            // Get total reactions from videos if available, otherwise use API
            let totalReactions = 0;
            if (videos && videos.length > 0) {
              totalReactions = videos.reduce((sum, v) => sum + (v.likeCount || 0), 0);
            } else {
              totalReactions = profile.total_reactions || 0;
            }

            const firstActivityMs = profile.first_activity
              ? Date.parse(profile.first_activity)
              : Number.NaN;
            const joinedDate = Number.isFinite(firstActivityMs) && firstActivityMs > 0
              ? new Date(firstActivityMs)
              : null;

            const totalViews = profile.total_views ?? loopStats?.views ?? 0;
            const totalLoops = Math.round(profile.total_loops ?? loopStats?.loops ?? 0);
            const archivedLoops =
              typeof profile.archived_loops === 'number'
              && Number.isFinite(profile.archived_loops)
              && profile.archived_loops > 0
                ? Math.floor(profile.archived_loops)
                : undefined;

            const resolvedOriginalLoopCount = archivedLoops !== undefined
              ? Math.max(archivedLoops, originalLoopCount)
              : (isClassicViner ? originalLoopCount : undefined);

            const stats: ProfileStats = {
              videosCount,
              totalViews,
              totalLoops,
              totalReactions,
              joinedDate,
              followersCount: profile.follower_count || 0,
              followingCount: profile.following_count || 0,
              originalLoopCount: resolvedOriginalLoopCount,
              isClassicViner: isClassicViner || archivedLoops !== undefined,
              classicVineCount: vineVideos.length,
            };

            debugLog(`[useProfileStats] REST API success: ${stats.followersCount} followers, ${stats.totalLoops} loops`);
            return stats;
          }

          // HTTP 404. Funnelcake itself answers 200 with `profile: null` for a
          // pubkey it has no profile for, so that case returned above.
          // Check WebSocket without reporting a Sentry warning (#823).
          debugLog(`[useProfileStats] REST returned 404 (no profile) for ${pubkey}, checking WebSocket`);
        } catch (err) {
          // Cancelled queries are not failures — surface the abort to
          // React Query without reporting or falling back (#459)
          if (isAbortError(err)) {
            throw err;
          }
          debugLog(`[useProfileStats] REST API failed, falling back to WebSocket:`, err);
          reportFallback(err instanceof Error ? err.message : String(err), err);
          // Fall through to WebSocket fallback
        }
      } else {
        reportFallback('Funnelcake unavailable or circuit breaker open');
      }

      // WebSocket fallback - original implementation
      debugLog(`[useProfileStats] Using WebSocket fallback for ${pubkey}`);

      try {
        // Query contact list for social metrics
        const allEvents = await nostr.query([
          {
            kinds: [3],
            authors: [pubkey],
            limit: 1,
          }
        ], { signal });

        const userContactList = allEvents.filter(e => e.kind === 3 && e.pubkey === pubkey);

        // Get video IDs for social metrics calculation
        const videoIds = videos?.map(v => v.id) || [];

        // Fetch social interactions for all videos
        let totalViews = 0;
        if (videoIds.length > 0) {
          const socialInteractions = await nostr.query([{
            kinds: [6, 7, 9735], // reposts, reactions, zap receipts
            '#e': videoIds, // Events referencing user's videos
            limit: 2000, // Large limit to capture all interactions
          }], { signal });

          // Calculate total views (likes + reposts + zaps as proxy for engagement)
          totalViews = socialInteractions.filter(event => {
            return (
              event.kind === 7 && (event.content === '+' || event.content === '❤️' || event.content === '👍') ||
              event.kind === 6 ||
              event.kind === 9735
            );
          }).length;
        }

        // Query follower count with much higher limit across multiple relays
        debugLog(`[useProfileStats] Querying followers for ${pubkey}`);

        const followerEvents = await nostr.query([{
          kinds: [3],
          '#p': [pubkey],
          limit: 10000, // Large limit to capture more followers
        }], { signal });

        // Calculate follower count (unique pubkeys following this user)
        const followerPubkeys = new Set(followerEvents.map(event => event.pubkey));
        const followersCount = followerPubkeys.size;

        debugLog(`[useProfileStats] Found ${followerEvents.length} follower events, ${followersCount} unique followers`);

        // Calculate following count (people this user follows)
        const latestContactList = userContactList
          .sort((a, b) => b.created_at - a.created_at)[0];

        const followingCount = countContactListFollows(latestContactList ?? null);

        // Calculate joined date (earliest video or contact list)
        let joinedDate: Date | null = null;
        if (userContactList.length > 0) {
          const earliestTimestamp = Math.min(...userContactList.map(event => event.created_at));
          joinedDate = new Date(earliestTimestamp * 1000);
        }

        const stats: ProfileStats = {
          videosCount,
          totalViews: 0, // WebSocket doesn't have view tracking
          totalLoops: 0, // WebSocket doesn't have loop tracking
          totalReactions: totalViews, // This is actually reactions from WebSocket
          joinedDate,
          followersCount,
          followingCount,
          originalLoopCount: isClassicViner ? originalLoopCount : undefined,
          isClassicViner,
          classicVineCount: vineVideos.length,
        };

        return stats;
      } catch (error) {
        console.error('Failed to fetch profile stats:', error);
        // Return default stats on error
        return {
          videosCount,
          totalViews: 0,
          totalLoops: 0,
          totalReactions: 0,
          joinedDate: null,
          followersCount: 0,
          followingCount: 0,
          originalLoopCount: isClassicViner ? originalLoopCount : undefined,
          isClassicViner,
          classicVineCount: vineVideos.length,
        } as ProfileStats;
      }
    },
    enabled: !!pubkey,
    staleTime: 60000, // Consider data stale after 1 minute
    gcTime: 300000, // Keep in cache for 5 minutes
    retry: 2,
  });
}
