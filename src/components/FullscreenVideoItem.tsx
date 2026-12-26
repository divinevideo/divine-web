// ABOUTME: Individual fullscreen video component for TikTok-style vertical swipe feed
// ABOUTME: Displays video with overlay UI including back button, author info, and action buttons

import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Heart, ChatCircle as MessageCircle, Repeat as Repeat2, Share, SpeakerHigh as Volume2, SpeakerX as VolumeX, DownloadSimple as Download, ListPlus, Users, DotsThreeVertical as MoreVertical, Flag, UserMinus as UserX, Code, Trash as Trash2, Eye, ClosedCaptioning as Captions } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { VideoPlayer } from '@/components/VideoPlayer';
import { AgeVerificationOverlay } from '@/components/AgeVerificationOverlay';
import { ContentWarningOverlay } from '@/components/ContentWarningOverlay';
import { VideoStickerOverlay } from '@/components/VideoStickerOverlay';
import { VideoCommentsModal } from '@/components/VideoCommentsModal';
import { VideoReactionsModal } from '@/components/VideoReactionsModal';
import { NoteContent } from '@/components/NoteContent';
import { AddToListDialog } from '@/components/AddToListDialog';
import { SeriesChip } from '@/components/series/SeriesChip';
import { ReportContentDialog } from '@/components/ReportContentDialog';
import { DeleteVideoDialog } from '@/components/DeleteVideoDialog';
import { ViewSourceDialog } from '@/components/ViewSourceDialog';
import { useAuthor } from '@/hooks/useAuthor';
import { useVideoPlayback } from '@/hooks/useVideoPlayback';
import { useVideoReactions } from '@/hooks/useVideoReactions';
import { useVideosInLists } from '@/hooks/useVideoLists';
import { useMuteItem } from '@/hooks/useModeration';
import { useDeleteVideo } from '@/hooks/useDeleteVideo';
import { useIsOwnVideo } from '@/hooks/useIsOwnVideo';
import { useAdultVerification } from '@/hooks/useAdultVerification';
import { contentWarningRevealKey, getContentWarningBackdropUrl, mediaAuthKey, requiresAgeVerification } from '@/lib/contentWarnings';
import { useToast } from '@/hooks/useToast';
import { enhanceAuthorData } from '@/lib/generateProfile';
import { genUserName } from '@/lib/genUserName';
import { formatDistanceToNow } from '@/lib/dateFormat';
import { formatClassicVineViewBreakdown, formatCount, formatLoopCount } from '@/lib/formatUtils';
import { getSafeProfileImage } from '@/lib/imageUtils';
import { useBadges } from '@/hooks/useBadges';
import { InlineBadges } from '@/components/InlineBadges';
import { cn } from '@/lib/utils';
import { MuteType } from '@/types/moderation';
import { getInitialHlsUrl } from '@/lib/divineMediaUrls';
import { notifyActiveVideoBuffering } from '@/lib/videoPreloader';
import { useBandwidthTier } from '@/hooks/useBandwidthTier';
import { SmartLink } from '@/components/SmartLink';
import type { ViewTrafficSource } from '@/hooks/useViewEventPublisher';
import { usePlayerAgeGate } from '@/hooks/useAgeRestrictedPreference';
import { useSubtitles } from '@/hooks/useSubtitles';
import { VideoVerificationBadgeRow } from '@/components/VideoVerificationBadgeRow';
import { supportsDivineVideoInteractions, type ParsedVideoData } from '@/types/video';
import { useValidatedProfileLinkPath } from '@/hooks/useValidatedProfileLinkPath';

interface FullscreenVideoItemProps {
  retryMutedAutoplay?: boolean;
  video: ParsedVideoData;
  isActive: boolean;
  prepareMedia?: boolean;
  playbackId?: string;
  trafficSource?: ViewTrafficSource;
  onBack: () => void;
  onEnded?: () => void;
  onPlaybackReady?: () => void;
  loopPlayback?: boolean;
  onLike: () => void;
  onRepost: () => void;
  onShare: () => void;
  onShareIntent?: () => void;
  onDownload: () => void;
  isLiked: boolean;
  isReposted: boolean;
  likeCount: number;
  repostCount: number;
  commentCount: number;
  viewCount?: number;
  activeSeriesCoordinate?: string;
  hasSeriesStrip?: boolean;
}

// The age gate unmounts once the viewer is verified, which brings the player in.
const noop = () => {};

export function FullscreenVideoItem({
  retryMutedAutoplay,
  video,
  isActive,
  prepareMedia = false,
  playbackId,
  onBack,
  onEnded,
  onPlaybackReady,
  loopPlayback = true,
  onLike,
  onRepost,
  onShare,
  onShareIntent,
  onDownload,
  isLiked,
  isReposted,
  likeCount,
  repostCount,
  commentCount,
  viewCount = 0,
  trafficSource,
  activeSeriesCoordinate,
  hasSeriesStrip = false,
}: FullscreenVideoItemProps) {
  const { t } = useTranslation();
  const { isVerified: isAdultVerified } = useAdultVerification();
  // Keyed by video so an item reused for another video covers it again.
  const [revealedWarningsFor, setRevealedWarningsFor] = useState<string | null>(null);
  const effectiveHlsUrl = getInitialHlsUrl(video);
  const { discoveredAgeGate, refusedPlaybackUrl, onAuthRequired } = usePlayerAgeGate(video, effectiveHlsUrl);
  const isAgeGated = (requiresAgeVerification(video) || discoveredAgeGate) && !isAdultVerified;
  // Nothing behind a content warning loads or plays until the viewer reveals it.
  const warningKey = contentWarningRevealKey(video);
  const showContentWarning = !isAgeGated && warningKey !== null && revealedWarningsFor !== warningKey;
  const isMediaCovered = isAgeGated || showContentWarning;
  const downloadDisabled = showContentWarning || requiresAgeVerification(video) || discoveredAgeGate;
  // Subscribe to bandwidth tier changes for adaptive HLS quality
  const _bandwidthTier = useBandwidthTier();

  const [showComments, setShowComments] = useState(false);
  const sourceKey = mediaAuthKey(video);
  const [videoError, setVideoError] = useState(false);
  const [retryVisible, setRetryVisible] = useState(false);
  useEffect(() => { setVideoError(false); }, [sourceKey]);
  const [showHeartAnimation, setShowHeartAnimation] = useState(false);
  const [showReactionsModal, setShowReactionsModal] = useState<'likes' | 'reposts' | null>(null);
  const [showAddToListDialog, setShowAddToListDialog] = useState(false);
  const [showReportDialog, setShowReportDialog] = useState(false);
  const [showReportUserDialog, setShowReportUserDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showViewSourceDialog, setShowViewSourceDialog] = useState(false);
  const videoContainerRef = useRef<HTMLDivElement>(null);
  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  // The same element in state, for the sticker buttons that follow it.
  const [videoElement, setVideoElement] = useState<HTMLVideoElement | null>(null);
  const setVideoElementRef = useCallback((node: HTMLVideoElement | null) => {
    videoElementRef.current = node;
    setVideoElement(node);
  }, []);
  const { globalMuted, setGlobalMuted, setActiveVideo, getActiveVideoId, setUserPaused } = useVideoPlayback();
  const { cues: subtitleCues, hasSubtitles } = useSubtitles(isMediaCovered ? null : video);
  // Subtitles default to ON when available, independent of mute state
  const [subtitlesVisible, setSubtitlesVisible] = useState(true);
  const showSubtitles = subtitlesVisible && hasSubtitles;

  const { toast } = useToast();
  const muteUser = useMuteItem();
  const { mutate: deleteVideo, isPending: isDeleting } = useDeleteVideo();
  const isOwnVideo = useIsOwnVideo(video);
  const supportsDivineInteractions = supportsDivineVideoInteractions(video);
  const { data: reactions } = useVideoReactions(video.id, video.pubkey, video.vineId, { enabled: isActive && supportsDivineInteractions });
  const { data: lists } = useVideosInLists(
    isActive && supportsDivineInteractions ? video.vineId ?? undefined : undefined,
    isActive && supportsDivineInteractions ? video.id : undefined,
  );
  const playbackCountLabel = video.isVineMigrated
    ? formatClassicVineViewBreakdown(viewCount, video.loopCount ?? 0)
    : formatLoopCount(viewCount);

  // Get author data
  const authorData = useAuthor(video.pubkey, {
    initialName: video.authorName,
    initialAvatar: video.authorAvatar,
  });
  const author = enhanceAuthorData(authorData.data, video.pubkey);
  const badgesQuery = useBadges(isActive ? video.pubkey : undefined);
  const metadata = author.metadata;

  // Use raw author data to detect real vs generated names
  const rawMetadata = authorData.data?.metadata;
  const hasRealName = rawMetadata?.display_name || rawMetadata?.name;
  const displayName = hasRealName
    ? (rawMetadata.display_name || rawMetadata.name!)
    : (video.authorName || genUserName(video.pubkey));
  const profileImage = getSafeProfileImage(
    rawMetadata?.picture || video.authorAvatar || metadata.picture
  );
  const profileUrl = useValidatedProfileLinkPath({
    pubkey: video.pubkey,
    nip05: rawMetadata?.nip05,
  });

  // Format timestamp
  const timestamp = video.originalVineTimestamp || video.createdAt;
  const date = new Date(timestamp * 1000);
  const isFrom2025 = date.getFullYear() >= 2025;
  let timeAgo: string | null = null;
  if (!isFrom2025) {
    const now = new Date();
    const yearsDiff = now.getFullYear() - date.getFullYear();
    if (yearsDiff > 1 || (yearsDiff === 1 && now.getTime() < new Date(date).setFullYear(date.getFullYear() + 1))) {
      timeAgo = date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      });
    } else {
      timeAgo = formatDistanceToNow(date, { addSuffix: true });
    }
  }

  // Set this video as active when it becomes visible
  useEffect(() => {
    const targetPlaybackId = playbackId ?? video.id;
    if (isActive && getActiveVideoId?.() !== targetPlaybackId) {
      setActiveVideo(targetPlaybackId);
    }
  }, [isActive, playbackId, video.id, setActiveVideo, getActiveVideoId]);

  useEffect(() => {
    if (isActive && (isMediaCovered || videoError)) {
      notifyActiveVideoBuffering(playbackId ?? video.id, false);
    }
  }, [isActive, isMediaCovered, videoError, playbackId, video.id]);

  // Handle tap on video area to toggle play/pause
  const handleOverlayClick = useCallback(() => {
    // Toggle this item's own video element. The fullscreen feed keeps its
    // immediate neighbors mounted, so multiple <video> elements can coexist;
    // document.querySelector('video') would grab the first one, not the one the
    // user tapped. Use the ref VideoPlayer forwards to its <video>.
    const videoEl = videoElementRef.current;
    if (videoEl) {
      // Record the pause in the shared playback model so the active-status and
      // mute-sync effects honor it. Without this, a mute toggle (or any effect
      // re-run) resumes a video the user paused, since this overlay bypasses
      // VideoPlayer.togglePlay. See divinevideo/divine-web#680.
      const pausedVideoId = playbackId ?? video.id;
      if (videoEl.paused) {
        setUserPaused(pausedVideoId, false);
        videoEl.play().catch(() => { /* handled by VideoPlayer */ });
      } else {
        setUserPaused(pausedVideoId, true);
        videoEl.pause();
      }
    }
  }, [playbackId, video.id, setUserPaused]);

  // Handle double-tap to like
  const handleDoubleTap = useCallback(() => {
    if (!supportsDivineInteractions) return;
    onLike();
    // Show heart animation
    setShowHeartAnimation(true);
    setTimeout(() => setShowHeartAnimation(false), 800);
  }, [onLike, supportsDivineInteractions]);

  // Handle swipe right to exit
  const handleSwipeRight = useCallback(() => {
    onBack();
  }, [onBack]);

  // Handle mute user
  const handleMuteUser = async () => {
    try {
      await muteUser.mutateAsync({
        type: MuteType.USER,
        value: video.pubkey,
        reason: 'Muted from fullscreen video'
      });
      toast({
        title: t('fullscreenVideoItem.muteSuccessTitle'),
        description: t('fullscreenVideoItem.muteSuccessDescription', { name: displayName }),
      });
    } catch {
      toast({
        title: t('fullscreenVideoItem.muteErrorTitle'),
        description: t('fullscreenVideoItem.muteErrorDescription'),
        variant: 'destructive',
      });
    }
  };

  // Handle delete video
  const handleDeleteVideo = (reason?: string) => {
    deleteVideo(
      { video, reason },
      {
        onSuccess: () => {
          setShowDeleteDialog(false);
          onBack();
        },
      }
    );
  };

  // Check if this is a migrated Vine
  return (
    <div
      ref={videoContainerRef}
      className="h-screen w-full snap-start snap-always relative bg-black flex items-center justify-center"
    >
      {/* Video player - full screen, behind overlay */}
      <div className="absolute inset-0 z-0 flex items-center justify-center">
        {isMediaCovered ? null : !videoError ? (
          <VideoPlayer
            key={sourceKey}
            ref={setVideoElementRef}
            videoId={video.id}
            playbackId={playbackId}
            src={video.videoUrl}
            hlsUrl={effectiveHlsUrl}
            fallbackUrls={video.fallbackVideoUrls}
            poster={video.thumbnailUrl}
            blurhash={video.blurhash}
            isPriority={isActive}
            prepareMedia={prepareMedia}
            manageVisibility={false}
            retryMutedAutoplay={retryMutedAutoplay}
            className="w-full h-full object-contain"
            onLoadedData={onPlaybackReady}
            onPlaybackStarted={onPlaybackReady}
            onError={() => setVideoError(true)}
            onEnded={onEnded}
            loopPlayback={loopPlayback}
            onSwipeRight={handleSwipeRight}
            onDoubleTap={handleDoubleTap}
            // Laid over the tap layer below instead, which covers the player.
            showStickers={false}
            subtitleCues={subtitleCues}
            subtitlesVisible={showSubtitles}
            onAuthRequired={onAuthRequired}
            onRetryVisibleChange={setRetryVisible}
            refusedPlaybackUrl={refusedPlaybackUrl}
            videoData={video}
            trafficSource={trafficSource}
          />
        ) : (
          <div className="flex items-center justify-center h-full text-white">
            <p>{t('fullscreenVideoItem.loadError')}</p>
          </div>
        )}
      </div>

      {/* Heart animation on double-tap */}
      {showHeartAnimation && (
        <div className="absolute inset-0 z-40 flex items-center justify-center pointer-events-none">
          <Heart
            className="h-24 w-24 text-red-500 animate-ping"
            weight="fill"
            style={{ animationDuration: '0.6s' }}
          />
        </div>
      )}

      {/* Overlay UI - z-50 */}
      <div className="absolute inset-0 z-50 pointer-events-none">
        {/* Tap area for play/pause - covers the center, behind buttons */}
        {!retryVisible && (
          <div
            className="absolute inset-0 pointer-events-auto"
            onClick={handleOverlayClick}
          />
        )}

        {/* Above the tap area so its buttons take clicks; the controls below stay on top */}
        {isMediaCovered && (
          <div className="absolute inset-0 z-0 pointer-events-auto">
            {isAgeGated ? (
              <AgeVerificationOverlay onVerified={noop} />
            ) : (
              <ContentWarningOverlay
                labels={video.contentWarnings ?? []}
                thumbnailUrl={getContentWarningBackdropUrl(video)}
                onReveal={() => setRevealedWarningsFor(warningKey)}
              />
            )}
          </div>
        )}

        {/* Buttons over the stickers in the frames, above the tap area */}
        {!videoError && !isMediaCovered && !retryVisible && (
          <VideoStickerOverlay
            videoElement={videoElement}
            video={video}
            onDoubleTap={handleDoubleTap}
            onBeforeNavigate={onBack}
            className="z-0"
          />
        )}

        {/* Back button - top left */}
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-safe-offset-4 left-safe-offset-4 bg-black/50 hover:bg-black/70 text-white backdrop-blur-sm rounded-full w-10 h-10 pointer-events-auto"
          onClick={(e) => { e.stopPropagation(); onBack(); }}
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>

        {/* CC button - top right, next to mute */}
        {hasSubtitles && (
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "absolute top-safe-offset-4 right-safe-offset-16 backdrop-blur-sm rounded-full w-10 h-10 pointer-events-auto",
              "bg-black/50 hover:bg-black/70",
              showSubtitles ? "text-white" : "text-white/50"
            )}
            onClick={(e) => {
              e.stopPropagation();
              setSubtitlesVisible(prev => !prev);
            }}
          >
            <Captions className="h-5 w-5" />
          </Button>
        )}

        {/* Mute/Unmute button - top right */}
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-safe-offset-4 right-safe-offset-4 bg-black/50 hover:bg-black/70 text-white backdrop-blur-sm rounded-full w-10 h-10 pointer-events-auto"
          onClick={(e) => { e.stopPropagation(); setGlobalMuted(!globalMuted); }}
        >
          {globalMuted ? (
            <VolumeX className="h-5 w-5" />
          ) : (
            <Volume2 className="h-5 w-5" />
          )}
        </Button>

        {/* Bottom overlay - author info and actions */}
        <div
          className={cn(
            'absolute bottom-0 left-0 right-0',
            hasSeriesStrip ? 'pb-[calc(112px+env(safe-area-inset-bottom))]' : 'pb-safe-offset-8',
          )}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-end justify-between px-safe-offset-4">
            {/* Left side - Author info */}
            <div className="flex-1 max-w-[70%]">
              <SmartLink to={profileUrl} ownerPubkey={video.pubkey} className="flex items-center gap-3 mb-2 pointer-events-auto" onClick={(e) => e.stopPropagation()}>
                <Avatar size="md" className="border-2 border-white">
                  <AvatarImage src={profileImage} alt={displayName} />
                  <AvatarFallback className="bg-gray-800 text-white">
                    {displayName[0]?.toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-white drop-shadow-lg">{displayName}</p>
                    {badgesQuery.data && badgesQuery.data.length > 0 && (
                      <InlineBadges badges={badgesQuery.data} />
                    )}
                    <VideoVerificationBadgeRow video={video} />
                  </div>
                  {timeAgo && (
                    <p className="text-sm text-white/80 drop-shadow-lg">{timeAgo}</p>
                  )}
                </div>
              </SmartLink>

              {/* Series chip when video belongs to a series outside the current series player */}
              {video.seriesCoordinate && (
                <div className="mb-2 pointer-events-auto">
                  <SeriesChip
                    video={video}
                    activeSeriesCoordinate={activeSeriesCoordinate}
                    variant="overlay"
                  />
                </div>
              )}

              {/* Title/Description with NoteContent parsing */}
              {(video.title || video.content) && (
                <div className="text-white text-sm drop-shadow-lg line-clamp-2 mb-2 pointer-events-auto">
                  <NoteContent
                    linkifyBareDomains
                    event={{
                      id: video.id,
                      pubkey: video.pubkey,
                      created_at: video.createdAt,
                      kind: 1,
                      content: video.title || video.content || '',
                      tags: [],
                      sig: ''
                    }}
                    className="text-sm text-white"
                  />
                </div>
              )}

              {/* Hashtags */}
              {video.hashtags.length > 0 && (
                <div className="flex flex-wrap gap-1 pointer-events-auto">
                  {video.hashtags.slice(0, 3).map((tag) => (
                    <SmartLink
                      key={tag}
                      to={`/hashtag/${tag}`}
                      className="text-sm text-[#00bf8f] drop-shadow-lg"
                      onClick={(e) => e.stopPropagation()}
                    >
                      #{tag}
                    </SmartLink>
                  ))}
                  {video.hashtags.length > 3 && (
                    <span className="text-sm text-white/60">+{video.hashtags.length - 3}</span>
                  )}
                </div>
              )}

              {/* View count */}
              {viewCount > 0 && playbackCountLabel && (
                <div className="flex items-center gap-1 text-sm text-white/80 drop-shadow-lg mt-1">
                  <Eye className="h-3 w-3" />
                  <span>{playbackCountLabel}</span>
                </div>
              )}
            </div>

            {/* Right side - Action buttons */}
            <div className="flex flex-col items-center gap-4 pointer-events-auto">
              {supportsDivineInteractions && (
                <>
                  {/* Like button with clickable count */}
                  <div className="flex flex-col items-center">
                    <button
                      onClick={(e) => { e.stopPropagation(); onLike(); }}
                      className="flex flex-col items-center"
                    >
                      <div className={cn(
                        "w-12 h-12 rounded-full flex items-center justify-center bg-black/50 backdrop-blur-sm",
                        isLiked && "bg-red-500/80"
                      )}>
                        <Heart className="h-6 w-6 text-white" weight={isLiked ? 'fill' : 'bold'} />
                      </div>
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); setShowReactionsModal('likes'); }}
                      className="text-white text-xs mt-1 drop-shadow-lg hover:underline"
                    >
                      {formatCount(likeCount)}
                    </button>
                  </div>

                  {/* Comment button */}
                  <button
                    onClick={(e) => { e.stopPropagation(); setShowComments(true); }}
                    className="flex flex-col items-center"
                  >
                    <div className="w-12 h-12 rounded-full flex items-center justify-center bg-black/50 backdrop-blur-sm">
                      <MessageCircle className="h-6 w-6 text-white" />
                    </div>
                    <span className="text-white text-xs mt-1 drop-shadow-lg">{formatCount(commentCount)}</span>
                  </button>

                  {/* Repost button with clickable count */}
                  <div className="flex flex-col items-center">
                    <button
                      onClick={(e) => { e.stopPropagation(); onRepost(); }}
                      className="flex flex-col items-center"
                    >
                      <div className={cn(
                        "w-12 h-12 rounded-full flex items-center justify-center bg-black/50 backdrop-blur-sm",
                        isReposted && "bg-green-500/80"
                      )}>
                        <Repeat2 className="h-6 w-6 text-white" weight={isReposted ? 'fill' : 'bold'} />
                      </div>
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); setShowReactionsModal('reposts'); }}
                      className="text-white text-xs mt-1 drop-shadow-lg hover:underline"
                    >
                      {formatCount(repostCount)}
                    </button>
                  </div>
                </>
              )}

              {/* Share button */}
              <button
                onPointerDown={(event) => { if (event.button === 0) onShareIntent?.(); }}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onShareIntent?.(); }}
                onClick={(e) => { e.stopPropagation(); onShare(); }}
                className="flex flex-col items-center"
              >
                <div className="w-12 h-12 rounded-full flex items-center justify-center bg-black/50 backdrop-blur-sm">
                  <Share className="h-6 w-6 text-white" />
                </div>
              </button>

              {/* Download button */}
              <button
                disabled={downloadDisabled}
                aria-label={t('videoCard.ariaDownload')}
                onClick={(e) => { e.stopPropagation(); if (!downloadDisabled) onDownload(); }}
                className="flex flex-col items-center"
              >
                <div className="w-12 h-12 rounded-full flex items-center justify-center bg-black/50 backdrop-blur-sm">
                  <Download className="h-6 w-6 text-white" />
                </div>
              </button>

              {/* Lists button */}
              {supportsDivineInteractions && video.vineId && (
                <button
                  onClick={(e) => { e.stopPropagation(); setShowAddToListDialog(true); }}
                  className="flex flex-col items-center"
                >
                  <div className="w-12 h-12 rounded-full flex items-center justify-center bg-black/50 backdrop-blur-sm">
                    {(lists?.length ?? 0) > 0 ? <Users className="h-6 w-6 text-white" /> : <ListPlus className="h-6 w-6 text-white" />}
                  </div>
                </button>
              )}

              {/* More menu */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="flex flex-col items-center">
                    <div className="w-12 h-12 rounded-full flex items-center justify-center bg-black/50 backdrop-blur-sm">
                      <MoreVertical className="h-6 w-6 text-white" />
                    </div>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="bg-black/90 border-white/20 text-white">
                  {supportsDivineInteractions && isOwnVideo && (
                    <>
                      <DropdownMenuItem
                        onClick={() => setShowDeleteDialog(true)}
                        className="text-red-400 focus:text-red-400 focus:bg-red-500/20"
                      >
                        <Trash2 className="h-4 w-4 mr-2" />
                        {t('fullscreenVideoItem.deleteVideo')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator className="bg-white/20" />
                    </>
                  )}
                  {!isOwnVideo && (
                    <>
                      <DropdownMenuItem
                        onClick={() => setShowReportDialog(true)}
                        className="focus:bg-white/10"
                      >
                        <Flag className="h-4 w-4 mr-2" />
                        {t('fullscreenVideoItem.reportVideo')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => setShowReportUserDialog(true)}
                        className="focus:bg-white/10"
                      >
                        <Flag className="h-4 w-4 mr-2" />
                        {t('fullscreenVideoItem.reportUser')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator className="bg-white/20" />
                      <DropdownMenuItem
                        onClick={handleMuteUser}
                        className="text-red-400 focus:text-red-400 focus:bg-red-500/20"
                      >
                        <UserX className="h-4 w-4 mr-2" />
                        {t('fullscreenVideoItem.muteUser', { name: displayName })}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator className="bg-white/20" />
                    </>
                  )}
                  <DropdownMenuItem
                    onClick={() => setShowViewSourceDialog(true)}
                    className="focus:bg-white/10"
                  >
                    <Code className="h-4 w-4 mr-2" />
                    {t('fullscreenVideoItem.viewSource')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>
      </div>

      {/* Comments modal */}
      {supportsDivineInteractions && <VideoCommentsModal
        video={video}
        open={showComments}
        onOpenChange={setShowComments}
      />}

      {/* Reactions modal - shows who liked/reposted */}
      {supportsDivineInteractions && <VideoReactionsModal
        open={showReactionsModal !== null}
        onOpenChange={(open) => !open && setShowReactionsModal(null)}
        reactions={reactions}
        type={showReactionsModal || 'likes'}
      />}

      {/* Add to List Dialog */}
      {supportsDivineInteractions && video.vineId && showAddToListDialog && (
        <AddToListDialog
          videoId={video.vineId}
          videoEventId={video.id}
          videoPubkey={video.pubkey}
          open={showAddToListDialog}
          onClose={() => setShowAddToListDialog(false)}
        />
      )}

      {/* Report video dialog */}
      {showReportDialog && (
        <ReportContentDialog
          open={showReportDialog}
          onClose={() => setShowReportDialog(false)}
          eventId={video.id}
          pubkey={video.pubkey}
          contentType="video"
        />
      )}

      {/* Report user dialog */}
      {showReportUserDialog && (
        <ReportContentDialog
          open={showReportUserDialog}
          onClose={() => setShowReportUserDialog(false)}
          pubkey={video.pubkey}
          contentType="user"
        />
      )}

      {/* Delete video dialog */}
      {supportsDivineInteractions && showDeleteDialog && (
        <DeleteVideoDialog
          open={showDeleteDialog}
          onClose={() => setShowDeleteDialog(false)}
          onConfirm={handleDeleteVideo}
          video={video}
          isDeleting={isDeleting}
        />
      )}

      {/* View source dialog */}
      {showViewSourceDialog && (
        <ViewSourceDialog
          open={showViewSourceDialog}
          onClose={() => setShowViewSourceDialog(false)}
          video={video}
          title={t('fullscreenVideoItem.videoEventSource')}
        />
      )}
    </div>
  );
}
