// ABOUTME: Wrapper component that adds social metrics to VideoCard
// ABOUTME: MUST be defined outside of parent component to prevent remounting on re-renders

import { useTranslation } from 'react-i18next';
import { VideoCard } from '@/components/VideoCard';
import type { CardAccent } from '@/components/ui/card';
import { useDeferredVideoMetrics } from '@/hooks/useDeferredVideoMetrics';
import { useOptimisticLike } from '@/hooks/useOptimisticLike';
import { useOptimisticRepost } from '@/hooks/useOptimisticRepost';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useToast } from '@/hooks/useToast';
import { useLoginDialog } from '@/contexts/LoginDialogContext';
import { debugLog } from '@/lib/debug';
import { getVisiblePlaybackCount } from '@/lib/playbackCount';
import { supportsDivineVideoInteractions, type ParsedVideoData } from '@/types/video';
import type { VideoNavigationContext } from '@/hooks/useVideoNavigation';
import React from 'react';

interface VideoCardWithMetricsProps {
  video: ParsedVideoData;
  index: number;
  navigationIndex?: number;
  mode?: 'auto-play' | 'thumbnail';
  isPriority?: boolean;
  showComments: boolean;
  onOpenComments: () => void;
  onCloseComments: () => void;
  onEnterFullscreen?: () => void;
  onPlaybackStarted?: () => void;
  onEnded?: () => void;
  loopPlayback?: boolean;
  navigationContext?: VideoNavigationContext;
  accent?: CardAccent;
  skipStatsFetch?: boolean;
}

// IMPORTANT: This component is defined at module level to prevent React from
// unmounting/remounting it when parent re-renders. Defining components inside
// other components causes React to see them as new types on each render.
function VideoCardWithMetricsInner({
  video,
  index,
  navigationIndex,
  mode = 'auto-play',
  isPriority,
  showComments,
  onOpenComments,
  onCloseComments,
  onEnterFullscreen,
  onPlaybackStarted,
  onEnded,
  loopPlayback,
  navigationContext,
  accent,
  skipStatsFetch = false,
}: VideoCardWithMetricsProps) {
  const { t } = useTranslation();
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const { toggleLike } = useOptimisticLike();
  const { toggleRepost } = useOptimisticRepost();
  const { openLoginDialog } = useLoginDialog();

  // Use deferred loading: render video immediately, load metrics after a short delay
  // First 3 videos load immediately, rest have a staggered delay for progressive enhancement
  const delay = index < 3 ? 0 : Math.min(index * 50, 500);
  const { socialMetrics, userInteractions } = useDeferredVideoMetrics({
    enabled: supportsDivineVideoInteractions(video),
    videoId: video.id,
    videoPubkey: video.pubkey,
    vineId: video.vineId,
    userPubkey: user?.pubkey,
    delay,
    immediate: index < 3, // Load first 3 immediately for perceived speed
    skipStatsFetch,
  });

  const handleVideoLike = async () => {
    // Check authentication first, show login dialog if not authenticated
    if (!user) {
      openLoginDialog();
      return;
    }

    debugLog('Toggle like for video:', video.id);
    await toggleLike({
      videoId: video.id,
      videoPubkey: video.pubkey,
      vineId: video.vineId,
      userPubkey: user.pubkey,
      knownInteractions: userInteractions.data,
    });
  };

  const handleVideoRepost = async () => {
    // Check authentication first, show login dialog if not authenticated
    if (!user) {
      openLoginDialog();
      return;
    }

    if (!video.vineId) {
      toast({
        title: t('videoCardWithMetrics.repostErrorTitle'),
        description: t('videoCardWithMetrics.repostErrorDescription'),
        variant: 'destructive',
      });
      return;
    }

    debugLog('Toggle repost for video:', video.id);
    await toggleRepost({
      videoId: video.id,
      videoPubkey: video.pubkey,
      vineId: video.vineId,
      userPubkey: user.pubkey,
      isCurrentlyReposted: userInteractions.data?.hasReposted || false,
      currentRepostEventId: userInteractions.data?.repostEventId || null,
    });
  };

  const loopCount = video.isVineMigrated
    ? (video.loopCount ?? 0)
    : Math.max(video.loopCount ?? 0, socialMetrics.data?.loopCount ?? 0);
  const viewStartCount = Math.max(video.divineViewCount ?? 0, socialMetrics.data?.viewCount ?? 0);
  const displayCount = getVisiblePlaybackCount({
    isVineMigrated: video.isVineMigrated,
    loopCount,
    viewStartCount,
  });
  const videoForCard = React.useMemo(
    () => loopCount !== (video.loopCount ?? 0)
      ? { ...video, loopCount }
      : video,
    [loopCount, video]
  );

  return (
    <VideoCard
      video={videoForCard}
      mode={mode}
      isPriority={isPriority}
      onLike={handleVideoLike}
      onRepost={handleVideoRepost}
      onOpenComments={onOpenComments}
      onCloseComments={onCloseComments}
      onEnterFullscreen={onEnterFullscreen}
      onPlaybackStarted={onPlaybackStarted}
      onEnded={onEnded}
      loopPlayback={loopPlayback}
      isLiked={userInteractions.data?.hasLiked || false}
      isReposted={userInteractions.data?.hasReposted || false}
      likeCount={Math.max(0, (video.likeCount ?? 0) + (socialMetrics.data?.likeCount ?? 0))}
      repostCount={(video.repostCount ?? 0) + (socialMetrics.data?.repostCount ?? 0)}
      commentCount={(video.commentCount ?? 0) + (socialMetrics.data?.commentCount ?? 0)}
      viewCount={displayCount}
      showComments={showComments}
      navigationContext={navigationContext}
      videoIndex={index}
      navigationIndex={navigationIndex}
      accent={accent}
      data-testid="video-card"
    />
  );
}

// Use React.memo to prevent unnecessary re-renders when props haven't changed
export const VideoCardWithMetrics = React.memo(VideoCardWithMetricsInner);
