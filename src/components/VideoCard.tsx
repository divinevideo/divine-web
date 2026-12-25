// ABOUTME: Video card component for displaying individual videos in feeds
// ABOUTME: Shows video player, metadata, author info, and social interactions

import { lazy, useState, useCallback, useRef, useMemo, useEffect, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Heart, Repeat as Repeat2, ChatCircle as MessageCircle, Share, Eye, DotsThreeVertical as MoreVertical, Flag, UserMinus as UserX, Trash as Trash2, SpeakerHigh as Volume2, SpeakerX as VolumeX, Code, Users, ListPlus, DownloadSimple as Download, ArrowsOutSimple as Maximize2, ClosedCaptioning as Captions, PushPin as Pin, PushPinSlash as PinOff, ArrowClockwise } from '@phosphor-icons/react';
import { Card, CardContent, type CardAccent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { VideoPlayer } from '@/components/VideoPlayer';
import { useVideoReactions } from '@/hooks/useVideoReactions';
import { ThumbnailPlayer } from '@/components/ThumbnailPlayer';
import { NoteContent } from '@/components/NoteContent';
import { InlineNostrText } from '@/components/InlineNostrText';
import { VideoVerificationBadgeRow } from '@/components/VideoVerificationBadgeRow';
import { SeriesChip } from '@/components/series/SeriesChip';
import { useAuthor } from '@/hooks/useAuthor';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useMuteItem } from '@/hooks/useModeration';
import { useDeleteVideo } from '@/hooks/useDeleteVideo';
import { useIsOwnVideo } from '@/hooks/useIsOwnVideo';
import { useIsVideoPinned, usePinVideo, useUnpinVideo } from '@/hooks/usePinnedVideos';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAdultVerification } from '@/hooks/useAdultVerification';
import { useAgeConfirmationFeedback } from '@/hooks/useAgeConfirmationFeedback';
import { useAgeRestrictedHideChoice } from '@/hooks/useAgeRestrictedHideChoice';
import { useVideoPlayback } from '@/hooks/useVideoPlayback';
import { useVideosInLists } from '@/hooks/useVideoLists';
import { enhanceAuthorData } from '@/lib/generateProfile';
import { genUserName } from '@/lib/genUserName';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { formatDistanceToNow } from '@/lib/dateFormat';
import type { ParsedVideoData } from '@/types/video';
import { SHORT_VIDEO_KIND, supportsDivineVideoInteractions } from '@/types/video';
import { ZapButton } from '@/components/ZapButton';
import { zapTargetFromVideo } from '@/lib/zaps/zapTarget';
import type { NostrMetadata } from '@nostrify/nostrify';
import { cn } from '@/lib/utils';
import { formatClassicVineViewBreakdown, formatLoopCount, formatCount } from '@/lib/formatUtils';
import { getSafeProfileImage } from '@/lib/imageUtils';
import type { ViewTrafficSource } from '@/hooks/useViewEventPublisher';
import { buildVideoNavigationUrl, type VideoNavigationContext } from '@/hooks/useVideoNavigation';
import { useToast } from '@/hooks/useToast';
import { useShortLinkShare } from '@/hooks/useShortLinkShare';
import { getVideoShareData } from '@/lib/shareUtils';
import { getInitialHlsUrl, isClassicVineVideo, isHlsUnavailable } from '@/lib/divineMediaUrls';
import { applyBunnyHlsUrl, extractBunnyParentHash, getCachedBunnyPlaybackPaths, isBunnySelectionCircuitOpen } from '@/lib/bunnyPlayback';
import { notifyActiveVideoBuffering } from '@/lib/videoPreloader';
import { SmartLink } from '@/components/SmartLink';
import { MuteType } from '@/types/moderation';
import { getOptimalVideoUrl } from '@/lib/bandwidthTracker';
import { useBandwidthTier } from '@/hooks/useBandwidthTier';
import { usePlayerAgeGate } from '@/hooks/useAgeRestrictedPreference';
import { useSubtitles } from '@/hooks/useSubtitles';
import { debugLog } from '@/lib/debug';
import { useLoginDialog } from '@/contexts/LoginDialogContext';
import { AgeRestrictedMediaPlaceholder } from '@/components/AgeRestrictedMediaPlaceholder';
import { ContentWarningOverlay } from '@/components/ContentWarningOverlay';
import { contentWarningRevealKey, getContentWarningBackdropUrl, mediaAuthKey, requiresAgeVerification } from '@/lib/contentWarnings';
import { useValidatedProfileLinkPath } from '@/hooks/useValidatedProfileLinkPath';
import { LazyOverlay } from '@/components/LazyOverlay';
import { prefetchWhenIdle } from '@/lib/prefetchWhenIdle';

const loadVideoCommentsModal = () => import('@/components/VideoCommentsModal');
const loadVideoReactionsModal = () => import('@/components/VideoReactionsModal');
const loadAddToListDialog = () => import('@/components/AddToListDialog');
const loadReportContentDialog = () => import('@/components/ReportContentDialog');
const loadDeleteVideoDialog = () => import('@/components/DeleteVideoDialog');
const loadViewSourceDialog = () => import('@/components/ViewSourceDialog');

// Kept out of the entry chunk, then fetched once the page is idle (see the effect in
// VideoCard) so a first tap opens them at once.
const DIALOG_LOADERS = [
  loadVideoCommentsModal,
  loadVideoReactionsModal,
  loadAddToListDialog,
  loadReportContentDialog,
  loadDeleteVideoDialog,
  loadViewSourceDialog,
];

const VideoCommentsModal = lazy(() =>
  loadVideoCommentsModal().then((m) => ({ default: m.VideoCommentsModal }))
);
const VideoReactionsModal = lazy(() =>
  loadVideoReactionsModal().then((m) => ({ default: m.VideoReactionsModal }))
);
const AddToListDialog = lazy(() =>
  loadAddToListDialog().then((m) => ({ default: m.AddToListDialog }))
);
const ReportContentDialog = lazy(() =>
  loadReportContentDialog().then((m) => ({ default: m.ReportContentDialog }))
);
const DeleteVideoDialog = lazy(() =>
  loadDeleteVideoDialog().then((m) => ({ default: m.DeleteVideoDialog }))
);
const ViewSourceDialog = lazy(() =>
  loadViewSourceDialog().then((m) => ({ default: m.ViewSourceDialog }))
);

// Shared by the controls laid over a playing video. The ghost button's base
// classes already round and center them and size their icons. Only colors and the
// press scale animate: an animated padding would let the Unmute fit check measure
// a pill that has not reached its final width.
const PLAYER_CONTROL_CLASS = 'bg-black/75 hover:bg-black/90 text-white hover:text-white backdrop-blur-sm h-11 transition-[color,background-color,transform]';

function canTryHlsFallback(url: string, ageRestricted: boolean | undefined): boolean {
  if (!isHlsUnavailable(url)) return true;
  const parent = ageRestricted ? null : extractBunnyParentHash(url);
  if (!parent) return false;
  const paths = getCachedBunnyPlaybackPaths(parent);
  return paths === undefined
    ? !isBunnySelectionCircuitOpen()
    : applyBunnyHlsUrl(url, paths) !== url;
}

interface VideoCardProps {
  video: ParsedVideoData;
  shareUrl?: string;
  className?: string;
  mode?: 'thumbnail' | 'auto-play';
  isPriority?: boolean; // First video in feed - skip observer wait for faster load
  layout?: 'horizontal' | 'vertical'; // horizontal = Vine-style side-by-side, vertical = stacked
  onLike?: () => void;
  onRepost?: () => void;
  onOpenComments?: (video: ParsedVideoData) => void;
  onCloseComments?: () => void;
  onPlay?: () => void;
  onLoadedData?: () => void;
  onEnterFullscreen?: () => void;
  onPlaybackStarted?: () => void;
  onEnded?: () => void;
  loopPlayback?: boolean;
  prepareMedia?: boolean;
  maxPlaybackDuration?: number;
  isLiked?: boolean;
  isReposted?: boolean;
  likeCount?: number;
  repostCount?: number;
  commentCount?: number;
  viewCount?: number;
  showComments?: boolean;
  // Navigation context for maintaining feed position
  navigationContext?: VideoNavigationContext;
  videoIndex?: number;
  navigationIndex?: number;
  trafficSource?: ViewTrafficSource;
  /**
   * Brand accent color that drives the card's offset shadow. Used to
   * visually distinguish feed types (trending=pink, classic=violet, etc.)
   * without changing copy or layout. Defaults to green.
   */
  accent?: CardAccent;
}

export function VideoCard({
  video,
  shareUrl,
  className,
  mode = 'auto-play',
  isPriority,
  layout,
  onLike,
  onRepost,
  onOpenComments,
  onCloseComments,
  onPlay,
  onLoadedData,
  onEnterFullscreen,
  onPlaybackStarted,
  onEnded,
  loopPlayback = true,
  prepareMedia = false,
  maxPlaybackDuration,
  isLiked = false,
  isReposted = false,
  likeCount = 0,
  repostCount = 0,
  commentCount = 0,
  viewCount = 0,
  showComments = false,
  navigationContext,
  videoIndex,
  navigationIndex,
  trafficSource,
  accent = 'green',
}: VideoCardProps) {
  const { t } = useTranslation();
  const authorData = useAuthor(video.pubkey, {
    initialName: video.authorName,
    initialAvatar: video.authorAvatar,
  });
  // Subscribe to bandwidth tier changes - triggers re-render when tier changes
  // The tier itself is used internally by getOptimalVideoUrl
  const _bandwidthTier = useBandwidthTier();

  const isClassicVine = isClassicVineVideo(video);
  // When direct MP4 fails, retry with HLS as fallback (blob may be missing but transcode exists)
  const sourceKey = mediaAuthKey(video);
  const [mp4Failed, setMp4Failed] = useState(false);
  // When MP4 blob is missing (404), fall back to HLS if available (transcoded copy may exist)
  const hlsFallbackUrl = video.videoUrl?.includes('media.divine.video')
    ? video.hlsUrl || getOptimalVideoUrl(video.videoUrl)
    : undefined;
  const effectiveHlsUrl = getInitialHlsUrl(video) || (mp4Failed ? hlsFallbackUrl : undefined);
  const { user: currentUser } = useCurrentUser();
  // Determine layout: use prop if provided, otherwise always vertical (text below video)
  const effectiveLayout = layout ?? 'vertical';
  const isHorizontal = effectiveLayout === 'horizontal';
  // Only query list membership over WebSocket when signed in or in detail layout
  // (avoids opening a WebSocket subscription on anonymous feed loads).
  const supportsDivineInteractions = supportsDivineVideoInteractions(video);
  const { data: lists } = useVideosInLists(
    supportsDivineInteractions && (currentUser || isHorizontal) ? (video.vineId ?? undefined) : undefined,
    supportsDivineInteractions ? video.id : undefined,
  );

  // NEW: Get reposter data from reposts array
  const hasReposts = video.reposts && video.reposts.length > 0;
  const latestRepost = hasReposts ? video.reposts[video.reposts.length - 1] : null;
  const reposterPubkey = latestRepost?.reposterPubkey;
  const reposterData = useAuthor(reposterPubkey || '');
  const playbackCountLabel = video.isVineMigrated
    ? formatClassicVineViewBreakdown(viewCount, video.loopCount ?? 0)
    : formatLoopCount(viewCount);
  const [videoError, setVideoError] = useState(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  // Always start with video player visible in auto-play mode, but let VideoPlaybackContext control actual playback
  // The VideoPlayer component will only play when it's the activeVideoId (most visible)
  const [isPlaying, setIsPlaying] = useState(mode === 'auto-play');
  const [showThumbnailDuringStartup, setShowThumbnailDuringStartup] = useState(false);
  const [showAddToListDialog, setShowAddToListDialog] = useState(false);
  const [showReportDialog, setShowReportDialog] = useState(false);
  const [showReportUserDialog, setShowReportUserDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showViewSourceDialog, setShowViewSourceDialog] = useState(false);
  const [showReactionsModal, setShowReactionsModal] = useState<'likes' | 'reposts' | null>(null);
  const [lastReactionsModalType, setLastReactionsModalType] = useState<'likes' | 'reposts' | null>(null);
  const [hasOpenedComments, setHasOpenedComments] = useState(showComments);

  useEffect(() => {
    if (showComments) {
      setHasOpenedComments(true);
    }
  }, [showComments]);

  useEffect(() => {
    if (showReactionsModal !== null) {
      setLastReactionsModalType(showReactionsModal);
    }
  }, [showReactionsModal]);

  useEffect(() => {
    prefetchWhenIdle(DIALOG_LOADERS);
  }, []);
  // Keyed by video so a card reused for another video covers it again.
  const [revealedWarningsFor, setRevealedWarningsFor] = useState<string | null>(null);
  // Calculate initial aspect ratio from video dimensions, or use sensible defaults
  // Classic Vine videos were ALWAYS 1:1 square — ignore any dim tag or transcoder dimensions
  const hasDeclaredDimensions = !!video.dimensions;

  // Log once per video mount to trace aspect ratio decisions
  useMemo(() => {
    debugLog(`[AspectRatio] video=${video.id} isClassicVine=${isClassicVine}`,
      `loopCount=${video.loopCount} isVineMigrated=${video.isVineMigrated}`,
      `dimensions=${video.dimensions} vineTimestamp=${video.originalVineTimestamp}`);
  }, [video.id, isClassicVine, video.loopCount, video.isVineMigrated, video.dimensions, video.originalVineTimestamp]);

  const getInitialAspectRatio = (): number => {
    // Classic Vines are always square, regardless of what dim tag says
    if (isClassicVine) return 1;
    // Try to parse dimensions from video data (format: "WIDTHxHEIGHT", e.g., "1080x1920")
    if (video.dimensions) {
      const [width, height] = video.dimensions.split('x').map(Number);
      if (width && height && !isNaN(width) && !isNaN(height)) {
        return width / height;
      }
    }
    // Fallback: most modern videos are 9:16 vertical
    return 9 / 16;
  };
  const initialAspectRatio = getInitialAspectRatio();
  const [videoAspectRatio, setVideoAspectRatio] = useState<number>(initialAspectRatio);
  // Track thumbnail-reported aspect ratio as ground truth
  const thumbnailRatioRef = useRef<number | null>(null);

  // NO useEffect here — useState(initialAspectRatio) sets the right value on mount,
  // and effectiveAspectRatio below overrides for classic Vines anyway.

  // For classic Vines, ALWAYS force 1:1 regardless of state — state might be
  // stale if video data changed after mount or component was recycled
  const effectiveAspectRatio = isClassicVine ? 1 : videoAspectRatio;

  // Thumbnail dimensions are the source of truth for content aspect ratio.
  // Thumbnails are simple images that preserve the original aspect ratio,
  // unlike HLS streams which may be transcoded to different dimensions.
  const handleThumbnailDimensions = useCallback((d: { width: number; height: number }) => {
    const newRatio = d.width / d.height;
    debugLog(`[AspectRatio] THUMBNAIL video=${video.id} dims=${d.width}x${d.height} ratio=${newRatio.toFixed(3)} isClassicVine=${isClassicVine} → ${isClassicVine ? 'IGNORED (classic vine)' : 'APPLIED'}`);
    if (isClassicVine) return; // Classic Vines locked to 1:1
    thumbnailRatioRef.current = newRatio;
    setVideoAspectRatio(newRatio);
  }, [isClassicVine, video.id]);

  // Video player dimensions may be wrong due to HLS transcoding.
  // If thumbnail already established the correct ratio, don't override
  // unless the difference is trivial (< 10%, just codec rounding).
  const handleVideoDimensions = useCallback((d: { width: number; height: number }) => {
    const newRatio = d.width / d.height;
    const thumbRatio = thumbnailRatioRef.current;

    if (isClassicVine) {
      debugLog(`[AspectRatio] VIDEO video=${video.id} dims=${d.width}x${d.height} ratio=${newRatio.toFixed(3)} → IGNORED (classic vine, forcing 1:1)`);
      return;
    }

    // If thumbnail already set the ratio, trust it over HLS
    if (thumbRatio !== null) {
      const ratioChange = Math.abs(newRatio - thumbRatio) / thumbRatio;
      if (ratioChange > 0.1) {
        debugLog(`[AspectRatio] VIDEO video=${video.id} dims=${d.width}x${d.height} ratio=${newRatio.toFixed(3)} → IGNORED (${(ratioChange * 100).toFixed(0)}% off thumbnail=${thumbRatio.toFixed(3)})`);
        return; // >10% difference = HLS distortion, ignore
      }
    }

    if (hasDeclaredDimensions) {
      const isInitialPortraitOrSquare = initialAspectRatio <= 1.1;
      const isNewLandscape = newRatio > 1.1;
      // Don't let HLS flip a video with declared portrait/square dimensions to landscape
      if (isInitialPortraitOrSquare && isNewLandscape) {
        debugLog(`[AspectRatio] VIDEO video=${video.id} dims=${d.width}x${d.height} ratio=${newRatio.toFixed(3)} → IGNORED (declared ${initialAspectRatio.toFixed(3)} but HLS says landscape)`);
        return;
      }
    }

    debugLog(`[AspectRatio] VIDEO video=${video.id} dims=${d.width}x${d.height} ratio=${newRatio.toFixed(3)} → APPLIED (was ${videoAspectRatio.toFixed(3)})`);
    setVideoAspectRatio(newRatio);
  }, [initialAspectRatio, hasDeclaredDimensions, isClassicVine, video.id, videoAspectRatio]);
  const _isMobile = useIsMobile();
  const { toast } = useToast();
  const muteUser = useMuteItem();
  const { activeVideoId, setActiveVideo, globalMuted, setGlobalMuted } = useVideoPlayback();
  const unmuteLabel = t('videoCard.ariaUnmute');
  const soundControlsRef = useRef<HTMLDivElement>(null);
  const unmuteLabelRef = useRef<HTMLSpanElement>(null);

  const { mutate: deleteVideo, isPending: isDeleting } = useDeleteVideo();
  const isOwnVideo = useIsOwnVideo(video);
  const { share, prepare } = useShortLinkShare();
  const coordinate = supportsDivineInteractions && video.vineId ? `${SHORT_VIDEO_KIND}:${video.pubkey}:${video.vineId}` : undefined;
  const isPinned = useIsVideoPinned(coordinate);
  const { mutateAsync: pinVideo } = usePinVideo();
  const { mutateAsync: unpinVideo } = useUnpinVideo();
  const { isVerified: isAdultVerified, confirmAdult, isLoading: isCheckingAge, isProtectedMinor } = useAdultVerification();
  const { confirmFor, failedFor } = useAgeConfirmationFeedback(confirmAdult, `${currentUser?.pubkey ?? ''}:${isCheckingAge}:${isProtectedMinor}`);
  const confirmationFailed = failedFor(video.id);
  const { hideAgeRestricted, setHideAgeRestricted } = useAgeRestrictedHideChoice();
  const { openLoginDialog } = useLoginDialog();

  // Get reactions data for the modal
  const { data: reactions } = useVideoReactions(video.id, video.pubkey, video.vineId, { enabled: supportsDivineInteractions });

  // Enhance author data with generated profiles
  const author = enhanceAuthorData(authorData.data, video.pubkey);
  const metadata: NostrMetadata = author.metadata;

  // Use raw author data (pre-enhancement) to detect real vs generated names
  // enhanceAuthorData fills in generated names like "ElectricVine742" — we don't want those
  const rawMetadata = authorData.data?.metadata;
  const hasRealName = rawMetadata?.display_name || rawMetadata?.name;
  // Display name priority: real profile name > Funnelcake cached name > shortened npub
  const displayName = hasRealName
    ? (rawMetadata.display_name || rawMetadata.name!)
    : (video.authorName || genUserName(video.pubkey));
  // Avatar priority: real profile > Funnelcake cached > generated fallback
  const profileImage = getSafeProfileImage(
    rawMetadata?.picture || video.authorAvatar || metadata.picture
  );
  const authorNip05 = rawMetadata?.nip05;
  const profileUrl = useValidatedProfileLinkPath({
    pubkey: video.pubkey,
    nip05: authorNip05,
  });

  const reposterName = reposterData.isLoading
    ? t('videoCard.loadingProfile')
    : (reposterPubkey ? resolveDisplayName(reposterData.data?.metadata, reposterPubkey) : '');

  // NEW: Get all unique reposters for display
  const allReposters = video.reposts || [];
  const uniqueReposterPubkeys = [...new Set(allReposters.map(r => r.reposterPubkey))];
  const repostCountDisplay = uniqueReposterPubkeys.length;

  // Format time - use original Vine timestamp if available, otherwise use created_at
  const timestamp = video.originalVineTimestamp || video.createdAt;

  const date = new Date(timestamp * 1000);
  const { discoveredAgeGate, playbackAuthRequired, onAuthRequired } = usePlayerAgeGate(video, effectiveHlsUrl);
  const isAgeGated = (requiresAgeVerification(video) || discoveredAgeGate) && (!currentUser || !isAdultVerified);
  // Nothing behind a content warning loads or plays until the viewer reveals it.
  const warningKey = contentWarningRevealKey(video);
  const showContentWarning = !isAgeGated && warningKey !== null && revealedWarningsFor !== warningKey;
  const isMediaCovered = isAgeGated || showContentWarning;
  const { cues: subtitleCues, hasSubtitles } = useSubtitles(isMediaCovered ? null : video);
  // Subtitles default to ON when available, independent of mute state
  const [subtitlesVisible, setSubtitlesVisible] = useState(true);
  const showSubtitles = subtitlesVisible && hasSubtitles;

  useEffect(() => {
    if (activeVideoId === video.id && (isMediaCovered || videoError)) {
      notifyActiveVideoBuffering(video.id, false);
    }
  }, [activeVideoId, isMediaCovered, videoError, video.id]);

  // The Unmute label shows only while it fits on one row beside captions. A
  // wrapped row climbs over the subtitles, and a squeezed pill spills its label,
  // so a narrow player or a long translation falls back to the bare icon.
  // Toggling `hidden` directly measures both states in one pass, with no render loop.
  useLayoutEffect(() => {
    const group = soundControlsRef.current;
    const label = unmuteLabelRef.current;
    const pill = label?.parentElement;
    if (!group || !label || !pill) return;
    const fitLabel = () => {
      label.hidden = false;
      const wrapped = Array.from(group.children).some(
        (control) => (control as HTMLElement).offsetTop !== pill.offsetTop
      );
      label.hidden = wrapped || pill.offsetWidth > group.clientWidth;
    };
    fitLabel();
    void document.fonts?.ready.then(fitLabel);
    const observer = new ResizeObserver(fitLabel);
    observer.observe(group.parentElement ?? group);
    return () => observer.disconnect();
  }, [globalMuted, hasSubtitles, unmuteLabel, isPlaying, videoError, isMediaCovered]);

  // Calculate timeAgo only for pre-2025 videos
  const isFrom2025 = date.getFullYear() >= 2025;
  let timeAgo: string | null = null;
  if (!isFrom2025) {
    const now = new Date();
    const yearsDiff = now.getFullYear() - date.getFullYear();
    // If more than 1 year old, show the actual date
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

  const handleCommentsClick = () => {
    onOpenComments?.(video);
  };

  const handleAgeGateAction = () => {
    if (currentUser) {
      if (isCheckingAge || isProtectedMinor) return;
      confirmFor(video.id);
      return;
    }

    openLoginDialog();
  };

  const closeComments = () => onCloseComments?.();
  const closeAddToListDialog = () => setShowAddToListDialog(false);
  const closeReportDialog = () => setShowReportDialog(false);
  const closeReportUserDialog = () => setShowReportUserDialog(false);
  const closeDeleteDialog = () => setShowDeleteDialog(false);
  const closeViewSourceDialog = () => setShowViewSourceDialog(false);
  const closeReactions = () => setShowReactionsModal(null);

  const handleCloseCommentsModal = (open: boolean) => {
    if (!open) {
      closeComments();
    }
  };

  // In thumbnail mode (grid view), the thumbnail is a real link to the video
  // page so native browser behaviors (middle-click, open in new tab) work.
  const thumbnailLinkTo = mode === 'thumbnail'
    ? (navigationContext
        ? buildVideoNavigationUrl(video.id, navigationContext, navigationIndex ?? videoIndex)
        : `/video/${video.id}`)
    : undefined;

  const handleThumbnailClick = () => {
    // Thumbnail mode: navigation is handled by the real link inside ThumbnailPlayer
    if (mode === 'thumbnail') return;
    setActiveVideo(video.id);
    setIsPlaying(true);
    onPlay?.();
  };

  const handleThumbnailPlayButtonClick = () => {
    setActiveVideo(video.id);
    setIsPlaying(true);
    setShowThumbnailDuringStartup(mode === 'thumbnail');
    onPlay?.();
  };

  const handleVideoEnd = () => {
    if (mode === 'thumbnail') {
      if (activeVideoId === video.id) {
        setActiveVideo(null);
      }
      setIsPlaying(false);
      setShowThumbnailDuringStartup(false);
    }
    onEnded?.();
  };

  useEffect(() => {
    if (mode !== 'thumbnail') {
      return;
    }

    if (isPlaying && activeVideoId !== null && activeVideoId !== video.id) {
      setIsPlaying(false);
      setShowThumbnailDuringStartup(false);
    }
  }, [activeVideoId, isPlaying, mode, video.id]);

  useEffect(() => {
    if (!isPlaying) {
      setShowThumbnailDuringStartup(false);
    }
  }, [isPlaying]);

  useEffect(() => {
    setVideoError(false);
    setMp4Failed(false);
    setRetryAttempt(0);
  }, [sourceKey]);

  const handlePlaybackStarted = () => {
    setShowThumbnailDuringStartup(false);
    onPlaybackStarted?.();
  };

  const handleVideoError = () => {
    setShowThumbnailDuringStartup(false);
    // If MP4 failed and we haven't tried HLS yet, retry with HLS fallback
    if (!mp4Failed && !effectiveHlsUrl && hlsFallbackUrl && canTryHlsFallback(hlsFallbackUrl, video.ageRestricted)) {
      setMp4Failed(true);
    } else {
      setVideoError(true);
    }
  };

  const handleRetryVideo = () => {
    setVideoError(false);
    setMp4Failed(false);
    setShowThumbnailDuringStartup(false);
    setIsPlaying(true);
    setActiveVideo(video.id);
    setRetryAttempt(prev => prev + 1);
    onPlay?.();
  };

  const handleMuteUser = async () => {
    try {
      await muteUser.mutateAsync({
        type: MuteType.USER,
        value: video.pubkey,
        reason: 'Muted from video'
      });

      toast({
        title: t('videoCard.toast.muted.title'),
        description: t('videoCard.toast.muted.description', { name: displayName }),
      });
    } catch {
      toast({
        title: t('videoCard.toast.muteFailed.title'),
        description: t('videoCard.toast.muteFailed.description'),
        variant: 'destructive',
      });
    }
  };

  const handleDeleteVideo = (reason?: string) => {
    deleteVideo(
      { video, reason },
      {
        onSuccess: () => {
          setShowDeleteDialog(false);
        },
      }
    );
  };

  const getShareData = () => shareUrl ? { url: shareUrl } : getVideoShareData(video);
  const handleShare = () => share(getShareData());

  const handlePinToggle = async () => {
    if (!coordinate) return;
    try {
      if (isPinned) {
        await unpinVideo({ coordinate });
        toast({ title: t('videoCard.toast.unpinned.title'), description: t('videoCard.toast.unpinned.description') });
      } else {
        await pinVideo({ coordinate });
        toast({ title: t('videoCard.toast.pinned.title'), description: t('videoCard.toast.pinned.description') });
      }
    } catch (err) {
      toast({
        title: t('videoCard.toast.pinFailed.title'),
        description: err instanceof Error ? err.message : t('videoCard.toast.pinFailed.descriptionFallback'),
        variant: 'destructive',
      });
    }
  };

  const handleDownload = async () => {
    if (isMediaCovered) return;
    if (!video.videoUrl) {
      toast({
        title: t('videoCard.toast.noDownloadUrl.title'),
        description: t('videoCard.toast.noDownloadUrl.description'),
        variant: 'destructive',
      });
      return;
    }

    try {
      // Fetch the video and create a blob for download
      const response = await fetch(video.videoUrl);
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);

      // Create download link
      const a = document.createElement('a');
      a.href = url;
      a.download = `${video.title || video.id}.mp4`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);

      toast({
        title: t('videoCard.toast.downloading.title'),
        description: t('videoCard.toast.downloading.description'),
      });
    } catch (error) {
      console.error('Download failed:', error);
      // Fallback: open in new tab
      window.open(video.videoUrl, '_blank');
    }
  };

  return (
    <>
      {/* Comments Modal */}
      {supportsDivineInteractions && (showComments || hasOpenedComments) && (
        <LazyOverlay open={showComments} onClose={closeComments}>
          <VideoCommentsModal
            video={video}
            open={showComments}
            onOpenChange={handleCloseCommentsModal}
          />
        </LazyOverlay>
      )}

      {/* Add to List Dialog */}
      {supportsDivineInteractions && video.vineId && showAddToListDialog && (
        <LazyOverlay onClose={closeAddToListDialog}>
          <AddToListDialog
            videoId={video.vineId}
            videoEventId={video.id}
            videoPubkey={video.pubkey}
            open={showAddToListDialog}
            onClose={closeAddToListDialog}
          />
        </LazyOverlay>
      )}

    <Card variant="brand" accent={accent} className={cn('overflow-hidden', className)}>
      {/* Repost indicator - NEW: Show repost count */}
      {hasReposts && (
        <div className="flex items-center gap-2 px-4 pt-3 text-sm text-muted-foreground">
          <Repeat2 className="h-4 w-4" />
          <span>
            {repostCountDisplay === 1
              ? t('videoCard.repostedBySingle', { name: reposterName })
              : t('videoCard.repostedByMultiple', { name: reposterName, count: repostCountDisplay - 1 })}
          </span>
        </div>
      )}

      {/* Main content - horizontal or vertical layout */}
      <div className={cn(
        isHorizontal ? "flex flex-row" : "flex flex-col"
      )}>
        {/* Video section - fixed width in horizontal mode, full width in vertical */}
        <div className={cn(
          isHorizontal ? "w-[280px] flex-shrink-0" : "w-full"
        )}>
          {/* Author info - only show here in vertical layout */}
          {!isHorizontal && (
            <div className="flex items-center gap-3 p-4 pb-2">
              <SmartLink to={profileUrl} ownerPubkey={video.pubkey}>
                <Avatar size="md">
                  <AvatarImage src={profileImage} alt={displayName} />
                  <AvatarFallback>{displayName[0]?.toUpperCase()}</AvatarFallback>
                </Avatar>
              </SmartLink>
              <div className="flex-1 min-w-0">
                <SmartLink to={profileUrl} ownerPubkey={video.pubkey} className="font-semibold hover:underline truncate">
                  {displayName}
                </SmartLink>
                {timeAgo && (
                  <SmartLink to={`/video/${video.id}`} ownerPubkey={video.pubkey} className="text-sm text-muted-foreground block hover:underline" title={new Date(timestamp * 1000).toLocaleString()}>
                    {timeAgo}
                  </SmartLink>
                )}
              </div>
              {/* Badges - right aligned */}
              <div className="flex items-center gap-2 shrink-0">
                <VideoVerificationBadgeRow video={video} />
              </div>
            </div>
          )}

          {/* Video player or thumbnail */}
          <CardContent className={cn("p-0", isHorizontal && "p-2")}>
            <div
              className={cn(
                "relative rounded-lg overflow-hidden w-full max-h-[70vh] bg-black",
                // Center non-landscape videos when height-constrained
                effectiveAspectRatio <= 1.1 && "mx-auto"
              )}
              style={{
                aspectRatio: effectiveAspectRatio.toString(),
                // For non-landscape videos, limit width so max-h-[70vh] doesn't stretch them wide
                maxWidth: effectiveAspectRatio <= 1.1 ? `calc(70vh * ${effectiveAspectRatio})` : undefined,
              }}
            >
              {isAgeGated ? (
                <AgeRestrictedMediaPlaceholder
                  actionLabel={currentUser && isCheckingAge ? t('ageVerificationOverlay.checkingAgeStatus') : currentUser ? t('videoCard.verifyAgeToView') : t('videoCard.logInToView')}
                  actionDisabled={!!currentUser && (isCheckingAge || isProtectedMinor)}
                  actionMessage={currentUser && isProtectedMinor ? t('ageVerificationOverlay.unavailableForAccount') : confirmationFailed ? t('ageVerificationOverlay.confirmationFailed') : undefined}
                  actionMessageRole={confirmationFailed ? 'alert' : undefined}
                  onAction={handleAgeGateAction}
                  onHide={() => setHideAgeRestricted(!hideAgeRestricted)}
                  hideLabel={hideAgeRestricted ? t('moderationSettings.showAgeRestrictedVideos') : undefined}
                  title={video.title || video.content}
                />
              ) : showContentWarning ? (
                <ContentWarningOverlay
                  labels={video.contentWarnings ?? []}
                  thumbnailUrl={getContentWarningBackdropUrl(video)}
                  onReveal={() => setRevealedWarningsFor(warningKey)}
                />
              ) : !isPlaying ? (
                <ThumbnailPlayer
                  videoData={video}
                  videoId={video.id}
                  src={video.videoUrl}
                  thumbnailUrl={video.thumbnailUrl}
                  duration={video.duration}
                  ageRestricted={video.ageRestricted}
                  className="w-full h-full"
                  linkTo={thumbnailLinkTo}
                  linkOwnerPubkey={video.pubkey}
                  onClick={handleThumbnailClick}
                  onPlayButtonClick={handleThumbnailPlayButtonClick}
                  onError={() => setVideoError(true)}
                  onVideoDimensions={handleThumbnailDimensions}
                />
              ) : !videoError ? (
                <>
                  <VideoPlayer
                    key={`${sourceKey}-${effectiveHlsUrl}-${retryAttempt}-${mp4Failed ? 'hls' : 'direct'}`}
                    videoId={video.id}
                    src={video.videoUrl}
                    hlsUrl={effectiveHlsUrl}
                    fallbackUrls={video.fallbackVideoUrls}
                    poster={video.thumbnailUrl}
                    blurhash={video.blurhash}
                    isPriority={isPriority}
                    prepareMedia={prepareMedia}
                    loopPlayback={loopPlayback}
                    className="w-full h-full"
                    onLoadStart={() => setVideoError(false)}
                    onError={handleVideoError}
                    onEnded={handleVideoEnd}
                    maxPlaybackDuration={maxPlaybackDuration}
                    onLoadedData={onLoadedData}
                    onPlaybackStarted={handlePlaybackStarted}
                    onVideoDimensions={handleVideoDimensions}
                    subtitleCues={subtitleCues}
                    subtitlesVisible={showSubtitles}
                    onAuthRequired={onAuthRequired}
                    playbackAuthRequired={playbackAuthRequired}
                    videoData={video}
                    trafficSource={trafficSource}
                    analyticsPosition={videoIndex ?? 0}
                    objectFit={isClassicVine ? 'cover' : 'contain'}
                  />
                  {mode === 'thumbnail' && showThumbnailDuringStartup && (
                    <div className="absolute inset-0 z-20 pointer-events-none">
                      <ThumbnailPlayer
                        videoData={video}
                        videoId={video.id}
                        src={video.videoUrl}
                        thumbnailUrl={video.thumbnailUrl}
                        duration={video.duration}
                        ageRestricted={video.ageRestricted}
                        className="w-full h-full"
                        onVideoDimensions={handleThumbnailDimensions}
                      />
                    </div>
                  )}
                </>
              ) : (
                <div className="flex items-center justify-center h-full text-muted-foreground">
                  <div className="text-center space-y-3">
                    <p>{t('videoCard.failedToLoad')}</p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleRetryVideo}
                      className="gap-2"
                    >
                      <ArrowClockwise className="h-4 w-4" />
                      {t('videoCard.retry')}
                    </Button>
                  </div>
                </div>
              )}

              {isPlaying && !videoError && !isMediaCovered && (
                <div
                  ref={soundControlsRef}
                  className={cn(
                    // Only the buttons take taps; the gaps between them belong to the video.
                    // The group is pinned to the physical right edge, so its order is too:
                    // sound keeps the corner in right-to-left locales as well.
                    "pointer-events-none absolute bottom-3 right-3 z-30 flex flex-wrap items-center justify-end gap-2 rtl:flex-row-reverse",
                    onEnterFullscreen ? "max-w-[calc(100%-5rem)]" : "max-w-[calc(100%-1.5rem)]"
                  )}
                  // Taps on these buttons still bubble through it; stop them here, once.
                  onTouchStart={(e) => { e.stopPropagation(); }}
                  onTouchEnd={(e) => { e.stopPropagation(); }}
                >
                  {hasSubtitles && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className={cn(
                        "pointer-events-auto w-11 shrink-0 p-0",
                        PLAYER_CONTROL_CLASS,
                        !showSubtitles && "text-white/50"
                      )}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setSubtitlesVisible(prev => !prev);
                      }}
                      aria-label={showSubtitles ? t('videoCard.ariaHideSubtitles') : t('videoCard.ariaShowSubtitles')}
                    >
                      <Captions />
                    </Button>
                  )}

                  <Button
                    variant="ghost"
                    size="sm"
                    className={cn(
                      "pointer-events-auto min-w-11",
                      PLAYER_CONTROL_CLASS,
                      globalMuted ? "shrink-0 px-3" : "w-11 p-0"
                    )}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setGlobalMuted(!globalMuted);
                    }}
                    aria-label={globalMuted ? unmuteLabel : t('videoCard.ariaMute')}
                  >
                    {globalMuted ? (
                      <>
                        <VolumeX />
                        <span ref={unmuteLabelRef}>{unmuteLabel}</span>
                      </>
                    ) : (
                      <Volume2 />
                    )}
                  </Button>
                </div>
              )}

              {/* Fullscreen button overlay - bottom left corner */}
              {isPlaying && !videoError && !isMediaCovered && onEnterFullscreen && (
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn("absolute bottom-3 left-3 z-30 w-11 p-0", PLAYER_CONTROL_CLASS)}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onEnterFullscreen();
                  }}
                  onTouchStart={(e) => {
                    e.stopPropagation();
                  }}
                  onTouchEnd={(e) => {
                    e.stopPropagation();
                  }}
                  aria-label={t('videoCard.ariaEnterFullscreen')}
                >
                  <Maximize2 />
                </Button>
              )}
            </div>
          </CardContent>
        </div>

        {/* Info panel - right side in horizontal, below video in vertical */}
        <div className={cn(
          "flex flex-col",
          isHorizontal ? "flex-1 p-3 justify-between min-w-0 overflow-hidden" : "w-full"
        )}>
          {/* Author info - horizontal layout only (shown above video in vertical) */}
          {isHorizontal && (
            <div className="flex items-start gap-2 mb-2">
              <SmartLink to={profileUrl} ownerPubkey={video.pubkey}>
                <Avatar size="sm">
                  <AvatarImage src={profileImage} alt={displayName} />
                  <AvatarFallback className="text-xs">{displayName[0]?.toUpperCase()}</AvatarFallback>
                </Avatar>
              </SmartLink>
              <div className="flex-1 min-w-0">
                <SmartLink to={profileUrl} ownerPubkey={video.pubkey} className="font-semibold text-sm hover:underline block truncate">
                  {displayName}
                </SmartLink>
                {timeAgo && (
                  <SmartLink to={`/video/${video.id}`} ownerPubkey={video.pubkey} className="text-xs text-muted-foreground hover:underline" title={new Date(timestamp * 1000).toLocaleString()}>
                    {timeAgo}
                  </SmartLink>
                )}
              </div>
              {/* Badges - right aligned */}
              <div className="flex items-center gap-2 shrink-0">
                <VideoVerificationBadgeRow video={video} />
              </div>
            </div>
          )}

          {/* Title, description, hashtags */}
          <div className={cn(
            "flex-1 overflow-hidden",
            isHorizontal ? "space-y-1" : "p-4 space-y-2"
          )}>
            {video.seriesCoordinate && (
              <SeriesChip video={video} />
            )}
            {video.title && (
              <h3 className={cn("font-semibold line-clamp-2 break-words", isHorizontal ? "text-sm" : "text-lg")}>
                <InlineNostrText text={video.title} textLinkTo={`/video/${video.id}`} textLinkOwnerPubkey={video.pubkey} textLinkClassName="hover:underline" />
              </h3>
            )}

            {video.content && video.content.trim() !== video.title?.trim() && (
              <div className={cn("whitespace-pre-wrap break-words", isHorizontal && "line-clamp-2")}>
                <NoteContent
                  linkifyBareDomains
                  event={{
                    id: video.id,
                    pubkey: video.pubkey,
                    created_at: video.createdAt,
                    kind: 1,
                    content: video.content,
                    tags: [],
                    sig: ''
                  }}
                  className={cn(isHorizontal ? "text-xs" : "text-sm")}
                />
              </div>
            )}

            {/* Hashtags - Vine green color in horizontal layout */}
            {video.hashtags.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {video.hashtags.map((tag) => (
                  <SmartLink
                    key={tag}
                    to={`/hashtag/${tag}`}
                    className={cn(
                      "hover:underline",
                      isHorizontal ? "text-xs text-[#0d7a50] dark:text-[#00bf8f]" : "text-sm text-[#0d7a50] dark:text-primary"
                    )}
                  >
                    #{tag}
                  </SmartLink>
                ))}
              </div>
            )}

          </div>

          {/* Stats row - horizontal layout: show view/loop count only (likes/comments shown on buttons) */}
          {isHorizontal && viewCount > 0 && playbackCountLabel && (
            <SmartLink to={`/video/${video.id}`} ownerPubkey={video.pubkey} className="py-2 mt-auto hover:underline block">
              <span className="block text-sm text-muted-foreground">
                {playbackCountLabel}
              </span>
            </SmartLink>
          )}

          {/* Vertical layout: Video metadata row */}
          {!isHorizontal && (
            <div className="px-4 py-2" data-testid="video-metadata">
              <div className="flex items-center gap-3 text-sm text-muted-foreground">
                {viewCount > 0 && playbackCountLabel && (
                  <SmartLink to={`/video/${video.id}`} ownerPubkey={video.pubkey} className="flex items-center gap-1 hover:underline">
                    <Eye className="h-3 w-3" />
                    <span>{playbackCountLabel}</span>
                  </SmartLink>
                )}
              </div>
            </div>
          )}

          {/* Interaction buttons - wrap on narrow cards; the card clips anything past its edge */}
          <div data-testid="video-card-actions" className={cn(
            "flex flex-wrap items-center",
            isHorizontal ? "pt-2 gap-1" : "px-4 pb-4 gap-0.5"
          )}>
          {supportsDivineInteractions && <>
          {/* Like button - icon toggles, count shows modal */}
          <div className="flex items-center">
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                isHorizontal ? 'gap-2 pr-1' : 'gap-1 px-2 pr-1',
                isLiked && 'text-red-500 bg-red-50 hover:bg-red-100 dark:bg-red-900/20 dark:hover:bg-red-900/30'
              )}
              onClick={onLike}
              aria-label={isLiked ? t('videoCard.ariaUnlike') : t('videoCard.ariaLike')}
            >
              <Heart className="h-4 w-4" weight={isLiked ? 'fill' : 'bold'} />
            </Button>
            {likeCount > 0 && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setShowReactionsModal('likes');
                }}
                className={cn(
                  "text-xs text-muted-foreground hover:text-foreground transition-colors px-1",
                  isLiked && 'text-red-500 hover:text-red-600'
                )}
                aria-label={t('videoCard.ariaViewLikes')}
              >
                {formatCount(likeCount)}
              </button>
            )}
          </div>

          {/* Repost button - icon toggles, count shows modal */}
          <div className="flex items-center">
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                isHorizontal ? 'gap-2 pr-1' : 'gap-1 px-2 pr-1',
                isReposted && 'text-green-500 bg-green-50 hover:bg-green-100 dark:bg-green-900/20 dark:hover:bg-green-900/30'
              )}
              onClick={onRepost}
              aria-label={isReposted ? t('videoCard.ariaRemoveRepost') : t('videoCard.ariaRepost')}
            >
              <Repeat2 className="h-4 w-4" weight={isReposted ? 'fill' : 'bold'} />
            </Button>
            {repostCount > 0 && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setShowReactionsModal('reposts');
                }}
                className={cn(
                  "text-xs text-muted-foreground hover:text-foreground transition-colors px-1",
                  isReposted && 'text-green-500 hover:text-green-600'
                )}
                aria-label={t('videoCard.ariaViewReposts')}
              >
                {formatCount(repostCount)}
              </button>
            )}
          </div>

          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "gap-2",
              !isHorizontal && "gap-1 px-2"
            )}
            onClick={handleCommentsClick}
            aria-label={t('videoCard.ariaComment')}
          >
            <MessageCircle className="h-4 w-4" />
            {commentCount > 0 && <span className="text-xs">{formatCount(commentCount)}</span>}
          </Button>

          {/* Keep ZapButton mounted and reachable whenever zaps are enabled:
              Funnelcake's has_nutzap_info hint cannot authoritatively establish
              absence (it also returns false on stats read failure), and keeping
              ZapButton mounted preserves both verified zap history and any open
              ZapDialog holding an issued invoice. */}
          <ZapButton
            target={zapTargetFromVideo(video)}
            className={cn(!isHorizontal && 'px-2')}
          />
          </>}

          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "gap-2",
              !isHorizontal && "px-2"
            )}
            onPointerDown={(event) => { if (event.button === 0) void prepare(getShareData().url); }}
            onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') void prepare(getShareData().url); }}
            onClick={handleShare}
            aria-label={t('videoCard.ariaShare')}
          >
            <Share className="h-4 w-4" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "gap-2",
              !isHorizontal && "px-2"
            )}
            disabled={isMediaCovered}
            onClick={handleDownload}
            aria-label={t('videoCard.ariaDownload')}
          >
            <Download className="h-4 w-4" />
          </Button>

          {/* Lists button */}
          {supportsDivineInteractions && video.vineId && (
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                "gap-2",
                !isHorizontal && "gap-1 px-2"
              )}
              onClick={() => setShowAddToListDialog(true)}
              aria-label={t('videoCard.ariaLists')}
            >
              {(lists?.length ?? 0) > 0 ? <Users className="h-4 w-4" /> : <ListPlus className="h-4 w-4" />}
              {isHorizontal && <span className="text-xs">{t('videoCard.lists')}</span>}
              {lists && lists.length > 0 && isHorizontal && <span className="text-xs">{formatCount(lists.length)}</span>}
            </Button>
          )}

          {/* More options menu */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="px-2"
                aria-label={t('videoCard.ariaMoreOptions')}
              >
                <MoreVertical className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {currentUser && coordinate && (
                <>
                  <DropdownMenuItem onClick={handlePinToggle}>
                    {isPinned ? (
                      <><PinOff className="h-4 w-4 mr-2" />{t('videoCard.menu.unpinFromProfile')}</>
                    ) : (
                      <><Pin className="h-4 w-4 mr-2" />{t('videoCard.menu.pinToProfile')}</>
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              {supportsDivineInteractions && isOwnVideo && (
                <>
                  <DropdownMenuItem
                    onClick={() => setShowDeleteDialog(true)}
                    className="text-destructive focus:text-destructive"
                  >
                    <Trash2 className="h-4 w-4 mr-2" />
                    {t('videoCard.menu.deleteVideo')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              {!isOwnVideo && (
                <>
                  <DropdownMenuItem onClick={() => setShowReportDialog(true)}>
                    <Flag className="h-4 w-4 mr-2" />
                    {t('videoCard.menu.reportVideo')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setShowReportUserDialog(true)}>
                    <Flag className="h-4 w-4 mr-2" />
                    {t('videoCard.menu.reportUser')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={handleMuteUser} className="text-destructive focus:text-destructive">
                    <UserX className="h-4 w-4 mr-2" />
                    {t('videoCard.menu.muteUser', { name: displayName })}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem onClick={() => setShowViewSourceDialog(true)}>
                <Code className="h-4 w-4 mr-2" />
                {t('videoCard.menu.viewSource')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </div>
        </div>
      </div>
    </Card>

    {/* Dialogs */}
    {showReportDialog && (
      <LazyOverlay onClose={closeReportDialog}>
        <ReportContentDialog
          open={showReportDialog}
          onClose={closeReportDialog}
          eventId={video.id}
          pubkey={video.pubkey}
          contentType="video"
        />
      </LazyOverlay>
    )}

    {showReportUserDialog && (
      <LazyOverlay onClose={closeReportUserDialog}>
        <ReportContentDialog
          open={showReportUserDialog}
          onClose={closeReportUserDialog}
          pubkey={video.pubkey}
          contentType="user"
        />
      </LazyOverlay>
    )}

    {supportsDivineInteractions && showDeleteDialog && (
      <LazyOverlay onClose={closeDeleteDialog}>
        <DeleteVideoDialog
          open={showDeleteDialog}
          onClose={closeDeleteDialog}
          onConfirm={handleDeleteVideo}
          video={video}
          isDeleting={isDeleting}
        />
      </LazyOverlay>
    )}

    {showViewSourceDialog && (
      <LazyOverlay onClose={closeViewSourceDialog}>
        <ViewSourceDialog
          open={showViewSourceDialog}
          onClose={closeViewSourceDialog}
          video={video}
          title={t('videoCard.viewSourceDialogTitle')}
        />
      </LazyOverlay>
    )}

    {/* Reactions Modal - shows who liked/reposted */}
    {(showReactionsModal !== null || lastReactionsModalType !== null) && (
      <LazyOverlay open={showReactionsModal !== null} onClose={closeReactions}>
        <VideoReactionsModal
          open={showReactionsModal !== null}
          onOpenChange={(open) => !open && closeReactions()}
          reactions={reactions}
          type={showReactionsModal ?? lastReactionsModalType ?? 'likes'}
        />
      </LazyOverlay>
    )}
    </>
  );
}
