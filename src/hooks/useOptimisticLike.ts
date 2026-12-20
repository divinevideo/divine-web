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
import {
  findLikeBeforePublish,
  likeOnAnotherVersion,
  mergeWithNewerRecord,
  rememberLikedVersion,
  readOneVideoInteractions,
  videoUserInteractionsKey,
  writeLike,
} from '@/lib/videoUserInteractions';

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
    const video = { id: videoId, pubkey: videoPubkey, vineId };
    const lockKey = `${userPubkey}:${reference}`;
    if (inFlightToggles.has(lockKey)) {
      debugLog('Ignoring like toggle while one is in flight:', videoId);
      return;
    }

    const interactionsKey = videoUserInteractionsKey(videoId, userPubkey);
    const metricsKey = ['video-social-metrics', videoId, videoPubkey, vineId];

    const show = (interactions: UserInteractions, action: RecentLikeAction | undefined) => {
      setRecentLikeAction(userPubkey, reference, action);
      writeLike(queryClient, videoId, userPubkey, interactions);
    };
    const showFailure = (wasLiked: boolean) => toast({
      title: t('videoPage.errorTitle'),
      description: t(wasLiked ? 'videoPage.unlikeFailedDescription' : 'videoPage.likeFailedDescription'),
      variant: 'destructive',
    });

    inFlightToggles.add(lockKey);
    try {
      const record = queryClient.getQueryState<Partial<UserInteractions>>(interactionsKey);
      let current = [record?.data, knownInteractions].find(knowsLike);
      if (source.mainRelayUrl === null) {
        showFailure(!!current?.hasLiked);
        return;
      }
      if (!current?.hasLiked && (record?.status === 'error' || record?.isInvalidated)) current = undefined;
      const checkedConfiguredRelays = !current;
      if (!current) {
        try {
          // Not the query the cards use: its retries would keep the tap waiting.
          const found = await readOneVideoInteractions(source, video, userPubkey);
          rememberLikedVersion(queryClient, userPubkey, video, found);
          current = queryClient.setQueryData<UserInteractions>(
            interactionsKey, (latest) => mergeWithNewerRecord(found, latest),
            { updatedAt: record?.isInvalidated ? 0 : record?.dataUpdatedAt },
          ) ?? found;
        } catch (error) {
          debugLog('Not liking: could not find out whether the video is already liked', error);
          showFailure(false);
          return;
        }
        // The tap was on an empty heart. The read has now filled it in.
        if (current.hasLiked) return;
      }

      const before = current;
      const recent = getRecentLikeAction(userPubkey, reference);
      const removedLikeIds = recent?.removedLikeIds ?? [];
      const isAlreadyDone = before.hasLiked
        ? !recent?.hasLiked && !!before.likeEventId && removedLikeIds.includes(before.likeEventId)
        : recent?.hasLiked;
      if (recent && isAlreadyDone) {
        // Done on another version of this video. Only this heart was behind.
        show({ ...before, hasLiked: recent.hasLiked, likeEventId: recent.likeEventId }, recent);
        return;
      }

      const likeToRemove = before.hasLiked ? (recent?.likeEventId ?? before.likeEventId) : null;
      const previousMetrics = queryClient.getQueryData<VideoSocialMetrics>(metricsKey);
      const showAction = (likeEventId: string | null, pendingOn?: string) => {
        const action = {
          hasLiked: !before.hasLiked,
          likeEventId,
          pendingOn,
          removedLikeIds: likeToRemove ? [...removedLikeIds, likeToRemove] : removedLikeIds,
        };
        show({ ...before, hasLiked: action.hasLiked, likeEventId }, action);
      };
      // Only the like: other counts may have loaded or changed since.
      const restoreLikeCount = () => queryClient.setQueryData<VideoSocialMetrics>(
        metricsKey,
        (latest = emptySocialMetrics()) => ({ ...latest, likeCount: previousMetrics?.likeCount ?? 0 }),
      );

      showAction(null, videoId);
      queryClient.setQueryData<VideoSocialMetrics>(metricsKey, (old = emptySocialMetrics()) => ({
        ...old,
        likeCount: (old.likeCount || 0) + (before.hasLiked ? -1 : 1),
      }));

      try {
        if (before.hasLiked) {
          if (likeToRemove) {
            await publishEvent({
              kind: 5, // Delete event (NIP-09)
              content: 'Unliked',
              tags: [['e', likeToRemove], ['k', '7']],
              expectedPubkey: userPubkey,
            });
          }
          showAction(null);
          toast({ title: t('videoPage.unlikedTitle'), description: t('videoPage.unlikedDescription') });
        } else {
          if (!checkedConfiguredRelays || source.builtInRelayUrls.length > 0) {
            const existingLikeId = await findLikeBeforePublish(source, video, userPubkey, checkedConfiguredRelays);
            if (existingLikeId) {
              showAction(existingLikeId);
              restoreLikeCount();
              return;
            }
          }
          // An identical reaction in the same whole second would reuse the deleted ID.
          if (recent && removedLikeIds.length) {
            const remaining = (Math.floor(recent.at / 1000) + 1) * 1000 - Date.now();
            if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
          }
          const earlier = likeOnAnotherVersion(queryClient, userPubkey, video);
          if (earlier && !removedLikeIds.includes(earlier)) {
            showAction(earlier);
            restoreLikeCount();
            return;
          }
          const event = await publishEvent({
            kind: 7, // Reaction event
            content: '+',
            tags: buildVideoLikeTags({ videoId, videoPubkey, vineId }),
            expectedPubkey: userPubkey,
          });
          showAction(event.id);
          toast({ title: t('videoPage.likedTitle'), description: t('videoPage.likedDescription') });
        }
      } catch (error) {
        console.error('Failed to toggle like:', error);
        show(before, recent);
        restoreLikeCount();
        showFailure(before.hasLiked);
      }
    } finally {
      inFlightToggles.delete(lockKey);
    }
  }, [publishEvent, queryClient, source, t, toast]);

  return { toggleLike };
}
