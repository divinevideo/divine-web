// ABOUTME: Video grid component displaying videos in responsive grid layout
// ABOUTME: Shows video thumbnails with play overlays and metadata on hover

import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Play, Repeat } from '@phosphor-icons/react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { AgeRestrictedMediaPlaceholder } from '@/components/AgeRestrictedMediaPlaceholder';
import { AgeRestrictedPreferenceCard } from '@/components/AgeRestrictedPreferenceCard';
import { ContentWarningOverlay } from '@/components/ContentWarningOverlay';
import { Button } from '@/components/ui/button';
import { SmartLink } from '@/components/SmartLink';
import { useLoginDialog } from '@/contexts/LoginDialogContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { checkMediaAuth, useAdultVerification } from '@/hooks/useAdultVerification';
import { useAgeConfirmationFeedback } from '@/hooks/useAgeConfirmationFeedback';
import { useAgeRestrictedPreference, useDiscoveredAgeRestrictedIds } from '@/hooks/useAgeRestrictedPreference';
import { useAuthenticatedMediaUrl } from '@/hooks/useAuthenticatedMediaUrl';
import { contentWarningLabelKey, getContentWarningBackdropUrl, mediaAuthKey, requiresAgeVerification } from '@/lib/contentWarnings';
import { cn } from '@/lib/utils';
import { videoAddress } from '@/lib/videoAddress';
import { isVideoThumbnailUrl } from '@/lib/videoThumbnail';
import type { ParsedVideoData } from '@/types/video';
import { buildVideoNavigationUrl, type VideoNavigationContext } from '@/hooks/useVideoNavigation';
import { getVisiblePlaybackCount } from '@/lib/playbackCount';

interface VideoGridProps {
  videos: ParsedVideoData[];
  loading?: boolean;
  className?: string;
  navigationContext?: VideoNavigationContext;
  navigationState?: Record<string, unknown>;
  navigationIndices?: ReadonlyMap<string, number>;
  episodeNumbers?: ReadonlyMap<string, number>;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  prioritizeFirstThumbnail?: boolean;
}

interface VideoGridMediaProps {
  video: ParsedVideoData;
  thumbnailFailed: boolean;
  onThumbnailError: (videoId: string) => void;
  videoRefs: React.MutableRefObject<Map<string, HTMLVideoElement>>;
  priority?: boolean;
}

function formatLoops(loops?: number): string {
  if (!loops) return '0 loops';

  if (loops >= 1000000) {
    return `${(loops / 1000000).toFixed(1)}M loops`;
  }
  if (loops >= 1000) {
    return `${(loops / 1000).toFixed(1)}K loops`;
  }
  return `${loops} loops`;
}

function truncateText(text: string, maxLength: number = 50): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength) + '...';
}

function VideoGridMedia({
  video,
  thumbnailFailed,
  onThumbnailError,
  videoRefs,
  priority = false,
}: VideoGridMediaProps) {
  const shouldShowVideo = !video.thumbnailUrl || thumbnailFailed;
  const baseThumbnailUrl = video.thumbnailUrl || video.videoUrl;
  const { mediaUrl: authenticatedMediaUrl, isLoading } = useAuthenticatedMediaUrl(baseThumbnailUrl, {
    enabled: true,
    ageRestricted: !!video.ageRestricted,
  });

  if (isLoading) {
    return (
      <div
        className="w-full h-full bg-muted flex items-center justify-center"
        data-testid={`video-placeholder-${video.id}`}
      >
        <Play className="w-12 h-12 text-muted-foreground" />
      </div>
    );
  }

  if (shouldShowVideo && authenticatedMediaUrl) {
    return (
      <video
        ref={(el) => {
          if (el) {
            videoRefs.current.set(video.id, el);
          } else {
            videoRefs.current.delete(video.id);
          }
        }}
        className="w-full h-full object-cover"
        src={authenticatedMediaUrl}
        muted
        loop
        playsInline
        preload={priority ? 'metadata' : 'none'}
        crossOrigin="anonymous"
        data-testid={`video-player-${video.id}`}
        onError={() => onThumbnailError(video.id)}
      />
    );
  }

  if (authenticatedMediaUrl) {
    // shouldShowVideo returned above when there is no thumbnail URL.
    const isVideoThumbnail = !!video.thumbnailUrl && isVideoThumbnailUrl(video.thumbnailUrl, video.videoUrl);

    if (isVideoThumbnail) {
      return (
        <video
          className="w-full h-full object-cover"
          src={`${authenticatedMediaUrl}#t=0.1`}
          muted
          playsInline
          preload={priority ? 'metadata' : 'none'}
          crossOrigin="anonymous"
          data-testid={`video-thumbnail-${video.id}`}
          onError={() => onThumbnailError(video.id)}
        />
      );
    }

    return (
      <img
        className="w-full h-full object-cover"
        src={authenticatedMediaUrl}
        alt={video.content || 'Video thumbnail'}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        fetchPriority={priority ? 'high' : 'auto'}
        crossOrigin="anonymous"
        data-testid={`video-thumbnail-${video.id}`}
        onError={() => onThumbnailError(video.id)}
      />
    );
  }

  return (
    <div
      className="w-full h-full bg-muted flex items-center justify-center"
      data-testid={`video-placeholder-${video.id}`}
    >
      <Play className="w-12 h-12 text-muted-foreground" />
    </div>
  );
}

interface VideoGridTileProps {
  video: ParsedVideoData;
  index: number;
  videoUrl: string;
  navigationState?: Record<string, unknown>;
  episodeNumber?: number;
  priority: boolean;
  thumbnailFailed: boolean;
  isAgeGated: boolean;
  isKnownAgeRestricted: boolean;
  hasUser: boolean;
  isCheckingAge: boolean;
  isProtectedMinor: boolean;
  ageConfirmationFailed: boolean;
  hideAgeRestricted: boolean;
  videoRefs: React.MutableRefObject<Map<string, HTMLVideoElement>>;
  onThumbnailError: (video: ParsedVideoData) => void;
  onAgeGateAction: (videoId: string) => void;
  onToggleHideAgeRestricted: () => void;
}

const VideoGridTile = memo(function VideoGridTile({
  video,
  videoUrl,
  navigationState,
  episodeNumber,
  priority,
  thumbnailFailed,
  isAgeGated,
  isKnownAgeRestricted,
  hasUser,
  isCheckingAge,
  isProtectedMinor,
  ageConfirmationFailed,
  hideAgeRestricted,
  videoRefs,
  onThumbnailError,
  onAgeGateAction,
  onToggleHideAgeRestricted,
}: VideoGridTileProps) {
  const { t } = useTranslation();
  const [isHovered, setIsHovered] = useState(false);

  const gridVideo = useMemo(
    () => (isKnownAgeRestricted && !video.ageRestricted ? { ...video, ageRestricted: true } : video),
    [isKnownAgeRestricted, video],
  );
  // The tile only names the warnings; the video page asks before it plays.
  const hasContentWarning = !isAgeGated && !!video.contentWarnings?.length;
  const isMediaCovered = isAgeGated || hasContentWarning;
  // The link's aria-label replaces the overlay's text as its name, so it names the warnings too.
  const warningNames = hasContentWarning
    ? [t('contentWarningOverlay.heading'), ...(video.contentWarnings ?? []).map((label) => t(contentWarningLabelKey(label)))]
    : [];
  const visiblePlaybackCount = getVisiblePlaybackCount({
    isVineMigrated: video.isVineMigrated,
    loopCount: video.loopCount,
    viewStartCount: video.divineViewCount,
  });

  const handleMouseEnter = () => {
    if (isMediaCovered) return;
    setIsHovered(true);
    if (thumbnailFailed) {
      const videoEl = videoRefs.current.get(video.id);
      if (videoEl) {
        videoEl.play().catch(() => {
          // Ignore play errors
        });
      }
    }
  };

  const handleMouseLeave = () => {
    if (isMediaCovered) return;
    setIsHovered(false);
    if (thumbnailFailed) {
      const videoEl = videoRefs.current.get(video.id);
      if (videoEl) {
        videoEl.pause();
        videoEl.currentTime = 0;
      }
    }
  };

  // Keyboard activation for age-gated tiles only — unrestricted tiles are
  // real links, so Enter activation comes for free from the anchor element.
  const handleGatedKeyDown = (event: React.KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onAgeGateAction(video.id);
    }
  };

  const tile = (
    <div className="aspect-square relative bg-muted" data-thumbnail-container="true">
      {episodeNumber !== undefined && (
        <div className="pointer-events-none absolute left-2 top-2 z-10">
          <Badge
            variant="secondary"
            className="border border-white/25 bg-black/80 text-xs font-bold text-white tabular-nums"
          >
            {t('series.episodeShort', { number: episodeNumber, defaultValue: 'Ep {{number}}' })}
          </Badge>
        </div>
      )}
      {/* Video Thumbnail or Actual Video */}
      {isAgeGated ? (
        <AgeRestrictedMediaPlaceholder
          actionLabel={hasUser && isCheckingAge ? t('ageVerificationOverlay.checkingAgeStatus') : hasUser ? t('videoCard.verifyAgeToView') : t('videoCard.logInToView')}
          actionDisabled={hasUser && (isCheckingAge || isProtectedMinor)}
          actionMessage={hasUser && isProtectedMinor ? t('ageVerificationOverlay.unavailableForAccount') : ageConfirmationFailed ? t('ageVerificationOverlay.confirmationFailed') : undefined}
          actionMessageRole={ageConfirmationFailed ? 'alert' : undefined}
          onAction={() => onAgeGateAction(video.id)}
          onHide={onToggleHideAgeRestricted}
          hideLabel={hideAgeRestricted ? t('moderationSettings.showAgeRestrictedVideos') : undefined}
          title={video.title || video.content}
        />
      ) : hasContentWarning ? (
        <ContentWarningOverlay labels={video.contentWarnings ?? []} thumbnailUrl={getContentWarningBackdropUrl(video)} />
      ) : (
        <VideoGridMedia
          key={mediaAuthKey(gridVideo)}
          video={gridVideo}
          thumbnailFailed={thumbnailFailed}
          onThumbnailError={() => onThumbnailError(gridVideo)}
          videoRefs={videoRefs}
          priority={priority}
        />
      )}

      {/* Play Overlay */}
      {!isMediaCovered && (
        <div
          className="absolute inset-0 bg-black/20 flex items-center justify-center transition-opacity group-hover:bg-black/40"
          data-testid={`play-overlay-${video.id}`}
        >
          <div className="bg-white/90 rounded-full p-3 transition-transform group-hover:scale-110">
            <Play className="w-6 h-6 text-black fill-black" />
          </div>
        </div>
      )}

      {/* Loop Count Badge */}
      {!isMediaCovered && visiblePlaybackCount > 0 && (
        <div className="absolute bottom-2 right-2">
          <Badge variant="secondary" className="text-xs bg-black/80 text-white">
            <Repeat className="w-3 h-3 mr-1" />
            {formatLoops(visiblePlaybackCount)}
          </Badge>
        </div>
      )}

      {/* Metadata Overlay */}
      {!isMediaCovered && isHovered && (video.content || video.hashtags.length > 0) && (
        <div
          className="absolute inset-x-0 bottom-0 bg-brand-dark-green/85 p-4 text-brand-off-white"
          data-testid={`metadata-overlay-${video.id}`}
        >
          {video.content && video.content.trim() && (
            <p className="text-sm font-medium mb-1">
              {truncateText(video.content)}
            </p>
          )}
          {video.hashtags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {video.hashtags.slice(0, 3).map((tag) => (
                <span key={tag} className="text-xs text-blue-300">
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <Card
      className="overflow-hidden cursor-pointer transition-transform hover:scale-105 group [content-visibility:auto] [contain-intrinsic-size:auto_320px]"
      data-testid="video-grid-item"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      data-video-id={video.id}
      {...(isAgeGated
        ? {
            onClick: () => onAgeGateAction(video.id),
            onKeyDown: handleGatedKeyDown,
            tabIndex: 0,
          }
        : {})}
    >
      {isAgeGated ? (
        tile
      ) : (
        // Real link so middle-click / right-click → open in new tab work;
        // plain left-click stays SPA navigation via SmartLink.
        <SmartLink
          to={videoUrl}
          state={navigationState}
          ownerPubkey={video.pubkey}
          className="block"
          aria-label={[video.title || video.content || 'Open video', ...warningNames].join(', ')}
        >
          {tile}
        </SmartLink>
      )}
    </Card>
  );
});

export function VideoGrid({ videos, loading = false, className, navigationContext, navigationState, navigationIndices, episodeNumbers, onLoadMore, isLoadingMore, prioritizeFirstThumbnail = false }: VideoGridProps) {
  const { t } = useTranslation();
  const { user } = useCurrentUser();
  const { isVerified: isAdultVerified, confirmAdult, isLoading: isCheckingAge, isProtectedMinor } = useAdultVerification();
  const { confirmFor, failedFor } = useAgeConfirmationFeedback(confirmAdult, `${user?.pubkey ?? ''}:${isCheckingAge}:${isProtectedMinor}`);
  const { markAgeRestricted, hideAgeRestricted, setHideAgeRestricted, shouldHideVideo } = useAgeRestrictedPreference();
  const { openLoginDialog } = useLoginDialog();
  const [failedThumbnails, setFailedThumbnails] = useState<Set<string>>(new Set());
  const discoveries = useDiscoveredAgeRestrictedIds();
  const [refusedMedia, setRefusedMedia] = useState<Set<string>>(new Set());
  const videoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());

  const handleThumbnailError = useCallback(async (video: ParsedVideoData) => {
    const urlToCheck = video.thumbnailUrl || video.videoUrl;

    if (urlToCheck) {
      const { authorized, status } = await checkMediaAuth(urlToCheck);
      if (!authorized && (status === 401 || status === 403)) {
        markAgeRestricted(video);
        setRefusedMedia((prev) => new Set(prev).add(mediaAuthKey(video)));
        return;
      }
    }

    setFailedThumbnails((prev) => new Set(prev).add(video.id));
  }, [markAgeRestricted]);

  const handleAgeGateAction = useCallback((videoId: string) => {
    if (user) {
      if (isCheckingAge || isProtectedMinor) return;
      confirmFor(videoId);
      return;
    }

    openLoginDialog();
  }, [user, isCheckingAge, isProtectedMinor, confirmFor, openLoginDialog]);

  const handleToggleHideAgeRestricted = useCallback(() => {
    setHideAgeRestricted(!hideAgeRestricted);
  }, [hideAgeRestricted, setHideAgeRestricted]);

  const isKnownAgeRestrictedVideo = useCallback(
    (video: ParsedVideoData) =>
      video.ageRestricted === true || refusedMedia.has(mediaAuthKey(video)),
    [refusedMedia],
  );
  const isAgeGatedVideo = useCallback(
    (video: ParsedVideoData) =>
      (!user || !isAdultVerified) && (requiresAgeVerification(video) || isKnownAgeRestrictedVideo(video)
        || discoveries.has(videoAddress(video)) || discoveries.has(video.id)),
    [isKnownAgeRestrictedVideo, discoveries, user, isAdultVerified],
  );

  const visibleVideos = useMemo(
    () => videos
      .map((video, index) => ({ video, index }))
      .filter(({ video }) => !shouldHideVideo(video)),
    [videos, shouldHideVideo],
  );
  const priorityVideoId = prioritizeFirstThumbnail
    ? visibleVideos.find(({ video }) => !isAgeGatedVideo(video) && !video.contentWarnings?.length)?.video.id
    : undefined;
  const pagingControl = onLoadMore && visibleVideos.length < videos.length ? (
    <Button type="button" variant="outline" disabled={isLoadingMore} aria-busy={isLoadingMore} onClick={onLoadMore}>
      {isLoadingMore ? t('profilePage.loadingMore') : t('uiPagination.goToNext')}
    </Button>
  ) : null;

  if (loading) {
    return (
      <div
        className={cn("grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4", className)}
        data-testid="video-grid"
      >
        {[...Array(6)].map((_, i) => (
          <Card key={i} className="overflow-hidden" data-testid="video-skeleton">
            <div className="aspect-square relative bg-black/80 flex items-center justify-center">
              <div className="w-8 h-8 border-2 border-brand-light-green border-t-brand-green rounded-full animate-spin" />
            </div>
          </Card>
        ))}
      </div>
    );
  }

  if (visibleVideos.length === 0) {
    if (videos.length > 0) {
      return (
        <div className={cn('col-span-full space-y-4', className)} data-testid="video-grid-empty">
          <AgeRestrictedPreferenceCard />
          {pagingControl}
        </div>
      );
    }
    return (
      <div
        className={cn("col-span-full", className)}
        data-testid="video-grid-empty"
      >
        <Card className="border-dashed">
          <CardContent className="py-12 px-8 text-center">
            <div className="max-w-sm mx-auto space-y-4">
              <p className="text-muted-foreground">
                No videos to display
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div
      className={cn("grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4", className)}
      data-testid="video-grid"
    >
      {visibleVideos.map(({ video, index }) => {
        const videoUrl = navigationContext
          ? buildVideoNavigationUrl(video.id, navigationContext, navigationIndices?.get(video.id) ?? index)
          : `/video/${video.id}`;
        return (
          <VideoGridTile
            key={video.id}
            video={video}
            index={index}
            videoUrl={videoUrl}
            navigationState={navigationState}
            episodeNumber={episodeNumbers?.get(video.id)}
            priority={video.id === priorityVideoId}
            thumbnailFailed={failedThumbnails.has(video.id)}
            isAgeGated={isAgeGatedVideo(video)}
            isKnownAgeRestricted={isKnownAgeRestrictedVideo(video)}
            hasUser={!!user}
            isCheckingAge={isCheckingAge}
            isProtectedMinor={isProtectedMinor}
            ageConfirmationFailed={failedFor(video.id)}
            hideAgeRestricted={hideAgeRestricted}
            videoRefs={videoRefs}
            onThumbnailError={handleThumbnailError}
            onAgeGateAction={handleAgeGateAction}
            onToggleHideAgeRestricted={handleToggleHideAgeRestricted}
          />
        );
      })}
      {pagingControl && <div className="col-span-full">{pagingControl}</div>}
    </div>
  );
}
