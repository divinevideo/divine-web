// ABOUTME: Likes and unlikes a video, updating the screen before the relay confirms
// ABOUTME: Finds out whether the video is already liked first, so one account never likes it twice

import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { UserInteractions } from '@/types/video';
import { useInteractionSource } from '@/hooks/useInteractionSource';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useToast } from '@/hooks/useToast';
import { debugLog } from '@/lib/debug';
import { buildVideoLikeTags, videoReference } from '@/lib/buildVideoLikeTags';
import { getRecentLikeAction, setRecentLikeAction, type RecentLikeAction } from '@/lib/recentLikeActions';
import { emptySocialMetrics, type VideoSocialMetrics } from '@/lib/videoSocialMetrics';
import { readOneVideoInteractions, videoUserInteractionsKey } from '@/lib/videoUserInteractions';

const PENDING_LIKE_EVENT_ID = 'pending';

// Shared by every like button: the same video can be on screen in more than one place.
const inFlightToggles = new Set<string>();

interface OptimisticLikeParams {
  videoId: string;
  videoPubkey: string;
  vineId: string | null;
  userPubkey: string;
  /** What the caller already loaded. Without a `hasLiked`, as after a repost alone, the like is unknown. */
  knownInteractions?: Partial<UserInteractions>;
}

/** A repost can leave a record that says nothing about the like. */
function knowsLike(interactions: Partial<UserInteractions> | undefined): interactions is UserInteractions {
  return interactions?.hasLiked !== undefined;
}

export function useOptimisticLike() {
  const queryClient = useQueryClient();
  const source = useInteractionSource();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const { toast } = useToast();
  const { t } = useTranslation();

  const toggleLike = useCallback(async ({
    videoId,
    videoPubkey,
    vineId,
    userPubkey,
    knownInteractions,
  }: OptimisticLikeParams) => {
    // Versions of an edited video share their likes, so they share the lock and the last action too.
    const reference = videoReference({ videoId, videoPubkey, vineId });
    const lockKey = `${userPubkey}:${reference}`;
    if (inFlightToggles.has(lockKey)) {
      debugLog('Ignoring like toggle while one is in flight:', videoId);
      return;
    }

    const interactionsKey = videoUserInteractionsKey(videoId, userPubkey);
    const metricsKey = ['video-social-metrics', videoId, videoPubkey, vineId];

    const show = (interactions: UserInteractions, action: RecentLikeAction | undefined) => {
      setRecentLikeAction(userPubkey, reference, action);
      queryClient.setQueryData<UserInteractions>(interactionsKey, (latest) => ({
        ...(latest ?? interactions),
        hasLiked: interactions.hasLiked,
        likeEventId: interactions.likeEventId,
      }));
    };
    const showFailure = (wasLiked: boolean) => toast({
      title: t('videoPage.errorTitle'),
      description: t(wasLiked ? 'videoPage.unlikeFailedDescription' : 'videoPage.likeFailedDescription'),
      variant: 'destructive',
    });

    inFlightToggles.add(lockKey);
    try {
      const cached = queryClient.getQueryData<Partial<UserInteractions>>(interactionsKey);
      let current = [cached, knownInteractions].find(knowsLike);
      if (!current) {
        try {
          // Not the query the cards use: its retries would keep the tap waiting.
          const found = await readOneVideoInteractions(
            source, { id: videoId, pubkey: videoPubkey, vineId }, userPubkey,
          );
          current = queryClient.setQueryData<UserInteractions>(interactionsKey, (latest) => {
            // Another read may have finished meanwhile. A like either of them found is there.
            const liked = [found, latest].find((read) => read?.hasLiked);
            return { ...found, ...latest, hasLiked: !!liked, likeEventId: liked?.likeEventId ?? null };
          }) ?? found;
        } catch (error) {
          debugLog('Not liking: could not find out whether the video is already liked', error);
          showFailure(false);
          return;
        }
        // The tap was on an empty heart. The read has now filled it in.
        if (current.hasLiked) return;
      }

      const before = current;
      const previousAction = getRecentLikeAction(userPubkey, reference);
      if (previousAction && previousAction.hasLiked !== before.hasLiked) {
        // Already done on another version of this video. Only this heart was behind.
        show({ ...before, ...previousAction }, previousAction);
        return;
      }
      const previousMetrics = queryClient.getQueryData<VideoSocialMetrics>(metricsKey);
      const showAction = (action: RecentLikeAction) => show({ ...before, ...action }, action);

      showAction({ hasLiked: !before.hasLiked, likeEventId: before.hasLiked ? null : PENDING_LIKE_EVENT_ID });
      queryClient.setQueryData<VideoSocialMetrics>(metricsKey, (old = emptySocialMetrics()) => ({
        ...old,
        likeCount: Math.max(0, (old.likeCount || 0) + (before.hasLiked ? -1 : 1)),
      }));

      try {
        if (before.hasLiked) {
          if (before.likeEventId) {
            await publishEvent({
              kind: 5, // Delete event (NIP-09)
              content: 'Unliked',
              tags: [['e', before.likeEventId]],
              expectedPubkey: userPubkey,
            });
          }
          toast({ title: t('videoPage.unlikedTitle'), description: t('videoPage.unlikedDescription') });
        } else {
          const event = await publishEvent({
            kind: 7, // Reaction event
            content: '+',
            tags: buildVideoLikeTags({ videoId, videoPubkey, vineId }),
            expectedPubkey: userPubkey,
          });
          showAction({ hasLiked: true, likeEventId: event.id });
          toast({ title: t('videoPage.likedTitle'), description: t('videoPage.likedDescription') });
        }
      } catch (error) {
        console.error('Failed to toggle like:', error);
        show(before, previousAction);
        // Only the like: other counts may have loaded or changed since.
        queryClient.setQueryData<VideoSocialMetrics>(metricsKey, (latest = emptySocialMetrics()) => ({
          ...latest,
          likeCount: previousMetrics?.likeCount ?? 0,
        }));
        showFailure(before.hasLiked);
      }
    } finally {
      inFlightToggles.delete(lockKey);
    }
  }, [publishEvent, queryClient, source, t, toast]);

  return { toggleLike };
}
