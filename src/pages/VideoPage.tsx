import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useSubdomainNavigate } from '@/hooks/useSubdomainNavigate';
import { useContext, useEffect, useCallback, useState, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSeoMeta, useHead } from '@unhead/react';
import { Hash, User, X, CircleNotch as Loader2, Play, Repeat } from '@phosphor-icons/react';
import InfiniteScroll from 'react-infinite-scroll-component';
import { ArchiveLookupError } from '@/components/ArchiveLookupError';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { VideoCard } from '@/components/VideoCard';
import { MobileAppLink } from '@/components/MobileAppLink';
import { MoreFromCreator } from '@/components/MoreFromCreator';
import { isPopularRestorationsEnabled, mapToFunnelcakeSortMode } from '@/config/feed';
import { buildVideoNavigationUrl, parseVideoNavigationContext, useVideoNavigation, type VideoNavigationContext } from '@/hooks/useVideoNavigation';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { getFunnelcakeUrl } from '@/config/relays';
import { useAppContext } from '@/hooks/useAppContext';
import { useInfiniteVideosFunnelcake } from '@/hooks/useInfiniteVideosFunnelcake';
import { useRecentRestorations } from '@/hooks/useRecentRestorations';
import { useVideoByIdFunnelcake } from '@/hooks/useVideoByIdFunnelcake';
import { useContentModeration } from '@/hooks/useModeration';
import { hasDiscoveredGate, useAgeRestrictedPreference, useDiscoveredAgeRestrictedIds } from '@/hooks/useAgeRestrictedPreference';
import { useAuthor } from '@/hooks/useAuthor';
import { useBatchedVideoInteractions } from '@/hooks/useBatchedVideoInteractions';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useRepostVideo } from '@/hooks/usePublishVideo';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useOptimisticLike } from '@/hooks/useOptimisticLike';
import { useVideoSocialMetrics, useVideoUserInteractions } from '@/hooks/useVideoSocialMetrics';
import { useVideoPrefetch } from '@/hooks/useVideoPrefetch';
import { useCompilationFullscreen } from '@/hooks/useCompilationFullscreen';
import { mediaAuthKey, requiresAgeVerification, type VideoMediaSources } from '@/lib/contentWarnings';
import { VideoPlaybackContext, type VideoPlaybackContextType } from '@/contexts/VideoPlaybackContext';
import { useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import { useLoginDialog } from '@/contexts/LoginDialogContext';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/hooks/useToast';
import {
  buildCompilationPlaybackUrl,
  formatCompilationAnchor,
  setDetailNavigationIndex,
} from '@/lib/compilationPlayback';
import { isSubdomainOwner } from '@/lib/subdomainLinks';
import { genUserName } from '@/lib/genUserName';
import { buildProfileLinkPath } from '@/lib/profileLinks';
import { buildListPath, buildPeopleListPath } from '@/lib/eventRouting';
import { decodeRouteIdentifier, isHex64 } from '@/lib/nostrCoordinates';
import { matchesVideoTarget, parseVideoRouteId, type VideoRouteTarget } from '@/lib/videoRoute';
import { restoreExactRow } from '@/lib/funnelcakeTransform';
import { videoAddress } from '@/lib/videoAddress';
import { getVideoShareUrl } from '@/lib/shareUtils';
import { debugLog } from '@/lib/debug';
import { getVisiblePlaybackCount } from '@/lib/playbackCount';
import { isSaveDataEnabled } from '@/lib/videoPreloader';
import { reportFunnelcakeFallback } from '@/lib/funnelcakeFallbackReporting';
import { SITE_ORIGIN } from '@/seo/pageSeo';
import { NORMAL_VIDEO_KIND, supportsDivineVideoInteractions, type ParsedVideoData, type UserInteractions } from '@/types/video';
import { hasYearInReviewVideoTag, YEAR_IN_REVIEW_MAX_PLAYBACK_SECONDS } from '@/lib/videoParser';

const RESTORATIONS_PATH = '/discovery/classics/restored';

function getNavigationIndex(video: ParsedVideoData, fallbackIndex: number): number {
  const navigationIndex = (video as ParsedVideoData & { navigationIndex?: unknown }).navigationIndex;
  return typeof navigationIndex === 'number' ? navigationIndex : fallbackIndex;
}

type VideoRestrictions = Pick<ParsedVideoData, 'id' | 'pubkey' | 'kind' | 'vineId' | 'ageRestricted' | 'inheritedAgeRestriction' | 'contentWarnings'> & {
  protectedMedia?: string[];
};

function isSameVideoOrAddress(a: VideoRestrictions, b: VideoRestrictions): boolean {
  return a.id === b.id || videoAddress(a) === videoAddress(b);
}

function mergeKnownRestrictions(
  video: ParsedVideoData,
  known?: VideoRestrictions & Partial<VideoMediaSources>,
): ParsedVideoData {
  if (!known || !isSameVideoOrAddress(video, known)) return video;
  const restoreAuth = !video.ageRestricted && !!video.videoUrl && (
    (known.ageRestricted && known.videoUrl && mediaAuthKey(video) === mediaAuthKey(known))
    || known.protectedMedia?.includes(mediaAuthKey(video)));
  const inheritGate = !restoreAuth && !video.ageRestricted && !video.inheritedAgeRestriction
    && (known.ageRestricted || known.inheritedAgeRestriction);
  const mergedWarnings = known.contentWarnings?.length
    ? Array.from(new Set([...(video.contentWarnings ?? []), ...known.contentWarnings]))
    : video.contentWarnings;
  const warningsChanged = (mergedWarnings?.length ?? 0) !== (video.contentWarnings?.length ?? 0);
  if (!restoreAuth && !inheritGate && !warningsChanged) return video;
  return {
    ...video,
    ...(restoreAuth ? { ageRestricted: true } : {}),
    ...(inheritGate ? { inheritedAgeRestriction: true } : {}),
    ...(mergedWarnings?.length ? { contentWarnings: mergedWarnings } : {}),
  };
}

// A feed or relay may be the only source before the first direct lookup.
// Keep just the moderation fields in this session's query cache. Neither the
// route ID nor a shared d tag alone establishes that two clips are the same.
function useRouteRestrictions({ video, previous, revision, context, relayRows, rows }: {
  video?: ParsedVideoData | null;
  previous?: ParsedVideoData | null;
  revision?: ParsedVideoData | null;
  context?: ParsedVideoData[] | null;
  relayRows?: ParsedVideoData[];
  rows?: ParsedVideoData[];
}) {
  const client = useQueryClient();
  const discoveries = useDiscoveredAgeRestrictedIds();
  const observed = useMemo(() => {
    const restrictions = new Map<string, VideoRestrictions>();
    for (const item of [video, previous, revision, ...(context ?? []), ...(relayRows ?? []),
      ...(rows === context || rows === relayRows ? [] : rows ?? [])]) {
      if (!item || (!item.ageRestricted && !item.inheritedAgeRestriction && !item.contentWarnings?.length)) continue;
      const address = videoAddress(item);
      if (!address) continue;
      const known = restrictions.get(address)
        ?? client.getQueryData<VideoRestrictions>(['video-route-restrictions', address]);
      const { id, pubkey, kind, vineId, ageRestricted, inheritedAgeRestriction, contentWarnings } = mergeKnownRestrictions(item, known);
      // Multiple revisions can share the viewer gate. Keep the exact media
      // pairs separately so another revision cannot erase or acquire auth.
      let protectedMedia = known?.protectedMedia;
      if (item.ageRestricted && item.videoUrl) {
        const key = mediaAuthKey(item);
        if (!protectedMedia?.includes(key)) protectedMedia = [...(protectedMedia ?? []), key];
      }
      restrictions.set(address, { id, pubkey, kind, vineId, ageRestricted, inheritedAgeRestriction, contentWarnings, protectedMedia });
    }
    return restrictions;
  }, [client, context, previous, relayRows, revision, rows, video]);
  useEffect(() => {
    for (const [address, flags] of observed) {
      client.setQueryData(['video-route-restrictions', address], flags);
    }
  }, [client, observed]);
  return useMemo(() => {
    const reconcile = (item: ParsedVideoData) => {
      const address = videoAddress(item);
      const known = address ? observed.get(address)
        ?? client.getQueryData<VideoRestrictions>(['video-route-restrictions', address]) : undefined;
      const byAddress = mergeKnownRestrictions(mergeKnownRestrictions(item, previous ?? undefined), known);
      // An addressless result can restrict only the event that supplied it.
      const exact = observed.get(item.id) ?? client.getQueryData<VideoRestrictions>(['video-route-restrictions', item.id]);
      const merged = exact?.pubkey === item.pubkey && exact.kind === item.kind
        ? mergeKnownRestrictions(byAddress, exact) : byAddress;
      // A refusal observed by the player establishes a viewer gate only.
      if (!merged.ageRestricted && !merged.inheritedAgeRestriction &&
        hasDiscoveredGate(discoveries, item)) {
        return { ...merged, inheritedAgeRestriction: true };
      }
      return merged;
    };
    const preserved = video ? reconcile(video) : previous;
    return { preserved, reconciledRows: rows?.map(row => mergeKnownRestrictions(reconcile(row), preserved ?? undefined)) };
  }, [client, discoveries, observed, previous, rows, video]);
}

interface VideoPageCardActions {
  handleRepost: (video: ParsedVideoData) => Promise<unknown>;
  handleUnrepost: (id: string) => Promise<unknown>;
  handleOpenComments: (video: ParsedVideoData) => void;
  handleCloseComments: () => void;
}

function VideoCardWithMetrics({ video, shareUrl, isPriority, prepareMedia, loopPlayback = true, userInteractions, actions, showComments, navigationContext, onEnterFullscreen, onPlaybackStarted, onEnded, maxPlaybackDuration }: {
  video: ParsedVideoData;
  shareUrl?: string;
  isPriority?: boolean;
  prepareMedia?: boolean;
  loopPlayback?: boolean;
  userInteractions?: UserInteractions;
  actions: VideoPageCardActions;
  showComments: boolean;
  navigationContext: VideoNavigationContext | null;
  onEnterFullscreen?: () => void;
  onPlaybackStarted?: () => void;
  onEnded?: () => void;
  maxPlaybackDuration?: number;
}) {
  const supportsDivineInteractions = supportsDivineVideoInteractions(video);
  const socialMetrics = useVideoSocialMetrics(video.id, video.pubkey, video.vineId, { enabled: supportsDivineInteractions });
  const loopCount = video.isVineMigrated ? (video.loopCount ?? 0) : Math.max(video.loopCount ?? 0, socialMetrics.data?.loopCount ?? 0);
  const viewStartCount = Math.max(video.divineViewCount ?? 0, socialMetrics.data?.viewCount ?? 0);
  const displayCount = getVisiblePlaybackCount({ isVineMigrated: video.isVineMigrated, loopCount, viewStartCount });
  const videoForCard = useMemo(() => loopCount !== (video.loopCount ?? 0) ? { ...video, loopCount } : video, [loopCount, video]);
  const { user } = useCurrentUser();
  const { openLoginDialog } = useLoginDialog();
  const { toggleLike } = useOptimisticLike();
  // This video's own entry is the latest word: the page-wide read updates it,
  // and so does the like button, here or in a feed.
  const { data: ownInteractions } = useVideoUserInteractions(video.id, video.pubkey, video.vineId, user?.pubkey, { enabled: false });
  const hasLiked = ownInteractions?.hasLiked ?? userInteractions?.hasLiked ?? false;
  const handleVideoLike = async () => {
    if (!user) {
      openLoginDialog();
      return;
    }
    await toggleLike({
      videoId: video.id,
      videoPubkey: video.pubkey,
      vineId: video.vineId,
      userPubkey: user.pubkey,
      knownInteractions: userInteractions,
    });
  };
  const handleVideoRepost = async () => {
    if (userInteractions?.hasReposted) {
      if (userInteractions.repostEventId) await actions.handleUnrepost(userInteractions.repostEventId);
    } else await actions.handleRepost(video);
  };
  return (
    <VideoCard video={videoForCard} shareUrl={shareUrl} isPriority={isPriority} prepareMedia={prepareMedia} loopPlayback={loopPlayback} className="max-w-xl mx-auto" layout="vertical"
      onLike={handleVideoLike} onRepost={handleVideoRepost}
      onOpenComments={() => actions.handleOpenComments(video)} onCloseComments={actions.handleCloseComments}
      isLiked={hasLiked} isReposted={userInteractions?.hasReposted || false}
      likeCount={Math.max(0, (video.likeCount ?? 0) + (socialMetrics.data?.likeCount ?? 0))} repostCount={video.repostCount ?? 0} commentCount={video.commentCount ?? 0}
      viewCount={displayCount} showComments={showComments} navigationContext={navigationContext || undefined}
      onEnterFullscreen={onEnterFullscreen} onPlaybackStarted={onPlaybackStarted} onEnded={onEnded} maxPlaybackDuration={maxPlaybackDuration} />
  );
}

/** The page's active inline clip, or null while fullscreen holds playback. */
function toInlineVideoId(playbackId: string | null | undefined): string | null {
  return playbackId && !playbackId.startsWith('fullscreen:') ? playbackId : null;
}

/**
 * Warms the clips after the active one. It reads playback state itself so the
 * page doesn't re-render on every activation, pause or mute change.
 */
function NavigationPrefetcher({ videos, autoPlay = false }: { videos: ParsedVideoData[]; autoPlay?: boolean }) {
  const inlineActiveVideoId = toInlineVideoId(useContext(VideoPlaybackContext)?.activeVideoId);
  const prefetchOptions = useMemo(
    () => (autoPlay ? { prefetchCount: 3, resolveBunny: true } : undefined),
    [autoPlay],
  );
  useVideoPrefetch(inlineActiveVideoId, videos, inlineActiveVideoId, prefetchOptions);
  return null;
}

/**
 * Hands playback state to the page's Auto-play handlers. Like
 * NavigationPrefetcher, it reads the context itself so the page doesn't
 * re-render on every activation, pause or mute change: the latest value goes
 * into `playbackRef`, and the active inline clip is reported only while
 * `onInlineActiveChange` is set.
 */
function PlaybackStateMirror({ playbackRef, onInlineActiveChange }: {
  playbackRef: React.MutableRefObject<VideoPlaybackContextType | null>;
  onInlineActiveChange?: (videoId: string | null) => void;
}) {
  const playback = useContext(VideoPlaybackContext) ?? null;
  const inlineActiveVideoId = toInlineVideoId(playback?.activeVideoId);
  useEffect(() => {
    playbackRef.current = playback;
  });
  useEffect(() => {
    onInlineActiveChange?.(inlineActiveVideoId);
  }, [inlineActiveVideoId, onInlineActiveChange]);
  return null;
}

type VideoPageProps =
  | { videoId?: string; archiveEventId?: never; archiveVideo?: never }
  | { videoId?: never; archiveEventId: string; archiveVideo?: ParsedVideoData };

export function VideoPage(props: VideoPageProps = {}) {
  const [searchParams] = useSearchParams();
  const context = useMemo(() => parseVideoNavigationContext(searchParams), [searchParams]);
  if (context && ['foryou', 'classics', 'trending', 'discovery', 'recent', 'home'].includes(context.source)) {
    return <DiscoveryVideoPage context={context} {...props} />;
  }
  if (context?.source === 'restorations') {
    return isPopularRestorationsEnabled()
      ? <RestorationsVideoPage context={context} {...props} />
      : <VideoPageContent context={null} {...props} />;
  }
  return <VideoPageContent context={context} {...props} />;
}

function DiscoveryVideoPage({ context, ...props }: VideoPageProps & { context: VideoNavigationContext }) {
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const [params] = useSearchParams();
  const { id } = useParams<{ id: string }>();
  const { source, sortMode } = context;
  const discovery = source === 'foryou' || source === 'classics';
  const compilation = params.get('play') === 'compilation' && isHex64(params.get('event') ?? '')
    && !params.get('author') && !props.archiveEventId && isHex64(props.videoId ?? id ?? '');
  const enabled = (discovery || compilation) && ((source !== 'foryou' && source !== 'home') || !!user?.pubkey);
  const feedType = source === 'foryou' ? 'recommendations'
    : source === 'classics' || source === 'home' || source === 'recent' ? source : 'trending';
  const feed = useInfiniteVideosFunnelcake({
    feedType,
    enabled,
    pubkey: source === 'home' ? user?.pubkey : undefined,
    sortMode: discovery || sortMode === 'relevance' ? undefined : mapToFunnelcakeSortMode(sortMode),
    apiUrl: getFunnelcakeUrl(config.relayUrl) || getFunnelcakeBaseUrl(),
  });
  // Keep the relay fallback if the source is unavailable. A populated
  // source retains its own cursor and can continue past the relay window.
  const discoveryFeed = enabled && (discovery || feed.isLoading || feed.data?.pages.some(page => page.videos.length))
    ? feed : undefined;
  return <VideoPageContent context={context} discoveryFeed={discoveryFeed} {...props} />;
}

function RestorationsVideoPage({ context, ...props }: VideoPageProps & { context: VideoNavigationContext }) {
  const restorations = useRecentRestorations({
    enabled: Boolean(context.restorationBatch),
    visitKey: context.restorationVisitKey,
    batch: context.restorationBatch,
  });
  const playbackContext = useMemo(
    () => context.restorationVisitKey ? context : { ...context, restorationVisitKey: restorations.visitKey },
    [context, restorations.visitKey],
  );
  return <VideoPageContent context={playbackContext} restorations={restorations} {...props} />;
}

function VideoPageContent({ context, discoveryFeed, restorations, videoId, archiveEventId, archiveVideo }: VideoPageProps & {
  context: VideoNavigationContext | null;
  discoveryFeed?: ReturnType<typeof useInfiniteVideosFunnelcake>;
  restorations?: ReturnType<typeof useRecentRestorations>;
}) {
  const { t } = useTranslation();
  const [playedVideoId, setPlayedVideoId] = useState<string | null>(null);
  const { toast } = useToast();
  const { id: routeId, legacyVineId: legacyRouteId } = useParams<{ id: string; legacyVineId: string }>();
  const { pathname, search, state } = useLocation();
  const pathId = archiveEventId ?? videoId ?? decodeRouteIdentifier(pathname, routeId);
  const [searchParams] = useSearchParams();
  const legacyAuthor = searchParams.get('author');
  // Swiping in Play all updates the exact anchor without changing the
  // detail path. Recheck that event on a cold visit, even without a feed.
  const anchor = searchParams.get('play') === 'compilation' ? searchParams.get('event') : null;
  const compilationEvent = context && !archiveEventId && !restorations && !legacyAuthor && pathId && isHex64(pathId)
    && anchor && isHex64(anchor) ? anchor : undefined;
  const id = compilationEvent ?? pathId;
  // Keep the inline page's own index intact when closing Play all.
  const eventIndex = searchParams.get('eventIndex');
  const sourceIndex = anchor && id === anchor && eventIndex && /^\d{1,9}$/.test(eventIndex)
    ? Number(eventIndex) : context?.currentIndex;
  const routeTarget = useMemo<VideoRouteTarget>(() => archiveEventId
    ? { lookupId: archiveEventId, eventId: archiveEventId, address: null }
    : parseVideoRouteId(id || '', legacyAuthor, search), [archiveEventId, id, legacyAuthor, search]);
  const navigationTarget = useMemo(() => compilationEvent
    ? { ...routeTarget, eventId: compilationEvent } : routeTarget, [compilationEvent, routeTarget]);
  const { lookupId, address: routeAddress } = routeTarget;
  const routeAuthor = routeAddress?.pubkey ?? routeTarget.legacyAuthor;
  const isRouteVideo = useCallback(
    (video: ParsedVideoData) => matchesVideoTarget(video, navigationTarget),
    [navigationTarget],
  );
  const navigate = useSubdomainNavigate();
  const { shouldHideVideo: hiddenByAge } = useAgeRestrictedPreference();
  const { checkContent } = useContentModeration();
  const shouldHideVideo = useCallback((video: ParsedVideoData) =>
    hiddenByAge(video) || checkContent({
      pubkey: video.pubkey, eventId: video.id, hashtags: video.hashtags, text: video.content,
    }).shouldFilter, [checkContent, hiddenByAge]);
  const isVideoVisible = useCallback((video: ParsedVideoData) => isRouteVideo(video) || !shouldHideVideo(video), [isRouteVideo, shouldHideVideo]);
  const excludePinnedDuplicateRef = useRef<((video: ParsedVideoData) => boolean) | null>(null);
  const isContextPageVideoVisible = useCallback(
    (video: ParsedVideoData) => (
      excludePinnedDuplicateRef.current?.(video) ? false : isVideoVisible(video)
    ),
    [isVideoVisible],
  );

  // Read the URL, not `context`: with the restorations feed off, a `?source=restorations`
  // link reaches here with a null context but is still not a direct permalink.
  const isDirectPermalink = !searchParams.get('source');
  const isRecapPermalink = (video: ParsedVideoData) =>
    isDirectPermalink && isRouteVideo(video) &&
    video.kind === NORMAL_VIDEO_KIND &&
    (video.hasYearInReviewTag === true || hasYearInReviewVideoTag(video.originalEvent?.tags));
  const profileContextPubkey = context?.source === 'profile' ? context.pubkey : undefined;

  const rawArchiveVideo = archiveVideo && archiveVideo.id === archiveEventId
    ? archiveVideo
    : undefined;
  const isRestorations = restorations !== undefined;
  // Fast video loading via Funnelcake REST API (also runs exact-event
  // verification for archive clips played inside Restorations).
  const standardPlayback = useVideoByIdFunnelcake({
    videoId: lookupId,
    author: routeAuthor,
    routeTarget,
    exactAnchor: Boolean(compilationEvent),
    pubkey: profileContextPubkey,
    discoveryFeed,
    hashtag: context?.source === 'hashtag' ? context.hashtag : undefined,
    query: context?.source === 'search' ? context.query : undefined,
    featuredTabId: context?.source === 'featured' ? context.featuredTabId : undefined,
    sortMode: context?.sortMode,
    currentIndex: sourceIndex,
    enabled: Boolean(lookupId) && (!isRestorations || Boolean(archiveEventId)),
    isVideoVisible: isContextPageVideoVisible,
    preserveContextVideos: Boolean(archiveEventId),
    distinguishNotFound: Boolean(archiveEventId),
  });
  const isRequestedVideoRemoved = Boolean(
    (archiveEventId && standardPlayback.isDefinitiveNotFound) || standardPlayback.originalGone,
  );
  const archiveLookupFailed = Boolean(archiveEventId && standardPlayback.isLookupFailed);
  const awaitingVideoVerification = Boolean(
    standardPlayback.isInitialLookupPending || archiveLookupFailed,
  );
  const restorationVideosList = restorations?.videos;
  const restorationIsVideoAllowed = restorations?.isVideoAllowed;
  const restorationPages = restorations?.query.data?.pages;
  const archiveWithRestorationRestrictions = useMemo(() => {
    if (!rawArchiveVideo) return rawArchiveVideo;
    const verified = standardPlayback.directVideo ?? standardPlayback.directPreservedRestrictions;
    let merged = verified ? mergeKnownRestrictions(verified, rawArchiveVideo) : rawArchiveVideo;
    if (standardPlayback.directRevision) {
      merged = mergeKnownRestrictions(merged, standardPlayback.directRevision);
    }
    if (restorationPages?.length) {
      for (const page of restorationPages) {
        for (const video of page.videos) {
          if (isSameVideoOrAddress(video, rawArchiveVideo)) {
            merged = mergeKnownRestrictions(merged, video);
          }
        }
      }
    }
    return merged;
  }, [rawArchiveVideo, restorationPages, standardPlayback.directPreservedRestrictions, standardPlayback.directRevision, standardPlayback.directVideo]);
  const reconciledRestorationVideos = useMemo(() => {
    if (!restorationVideosList || !restorationIsVideoAllowed) return undefined;
    if (!archiveWithRestorationRestrictions && !isRequestedVideoRemoved) return restorationVideosList;
    let changed = false;
    const next: ParsedVideoData[] = [];
    for (const video of restorationVideosList) {
      if (isRequestedVideoRemoved && isRouteVideo(video)) {
        changed = true;
        continue;
      }
      const merged = mergeKnownRestrictions(video, archiveWithRestorationRestrictions);
      if (merged !== video) changed = true;
      if (restorationIsVideoAllowed(merged)) {
        next.push(merged);
      } else {
        changed = true;
      }
    }
    return changed ? next : restorationVideosList;
  }, [restorationVideosList, restorationIsVideoAllowed, archiveWithRestorationRestrictions, isRequestedVideoRemoved, isRouteVideo]);
  const restorationVideo = reconciledRestorationVideos?.find(isRouteVideo) ?? null;
  const restorationBatchMatches = !restorations?.batch || restorations.batch === context?.restorationBatch;
  const exactRestorationInPages = !routeTarget.address && Boolean(
    restorationPages?.some(
      page => page.videos.some(video => video.id === lookupId && isRouteVideo(video)),
    ),
  );
  const exactRestorationWasFiltered = !restorationVideo && !routeTarget.address && (
    restorationPages?.some(
      page => page.videos.some(video =>
        video.id === lookupId
        && isRouteVideo(video)
        && (!restorationIsVideoAllowed || !restorationIsVideoAllowed(mergeKnownRestrictions(video, archiveWithRestorationRestrictions))),
      ),
    )
    || Boolean(
      archiveWithRestorationRestrictions
      && restorationIsVideoAllowed
      && !restorationIsVideoAllowed(archiveWithRestorationRestrictions),
    )
  );
  const seekingRestoration = Boolean(
    restorations && restorationBatchMatches && !restorationVideo && !exactRestorationInPages
    && !exactRestorationWasFiltered && !isRequestedVideoRemoved
    && restorations.query.hasNextPage && !restorations.query.isError,
  );
  const retryRestorations = () => {
    if (!restorations) return;
    const { query } = restorations;
    if (query.isFetchNextPageError) void query.fetchNextPage({ cancelRefetch: false });
    else void query.refetch({ cancelRefetch: false });
  };
  const isFetchingRestorations = restorations?.query.isFetching;
  const fetchNextRestorationsPage = restorations?.query.fetchNextPage;
  const loadedRestorationPages = restorationPages?.length;
  useEffect(() => {
    if (seekingRestoration && !isFetchingRestorations && fetchNextRestorationsPage) {
      void fetchNextRestorationsPage({ cancelRefetch: false });
    }
  }, [seekingRestoration, isFetchingRestorations, fetchNextRestorationsPage, loadedRestorationPages]);

  const {
    video: funnelcakeVideo,
    videos: funnelcakeVideos,
    featuredNavigationState,
    featuredTab,
    windowOffset: funnelcakeWindowOffset,
    fetchedCount: funnelcakeFetchedCount,
    hasNextPage: funnelcakeHasNextPage,
    isFetchingNextPage: isFetchingNextFunnelcakePage,
    fetchNextPage: fetchNextFunnelcakePage,
    isLoading: funnelcakeLoading,
    error: funnelcakeError,
  } = isRestorations ? {
    ...standardPlayback,
    video: restorationBatchMatches && !isRequestedVideoRemoved ? restorationVideo : null,
    videos: isRequestedVideoRemoved
      ? undefined
      : (reconciledRestorationVideos ?? restorations.videos),
    windowOffset: 0,
    hasNextPage: restorations.query.hasNextPage && !restorations.expired,
    isFetchingNextPage: restorations.query.isFetchingNextPage,
    fetchNextPage: restorations.fetchNextVideos,
    isLoading: (Boolean(context?.restorationBatch) && restorations.query.isPending)
      || restorations.query.isLoading
      || seekingRestoration
      || (!restorationVideo && restorations.query.isFetchingNextPage),
    error: restorations.query.error,
  } : standardPlayback;

  const isFeaturedTabUnavailable = featuredNavigationState === 'tab-unavailable';
  const isFeaturedTargetOutOfRange = featuredNavigationState === 'target-out-of-range';
  const effectiveNavigationContext: VideoNavigationContext | null = useMemo(
    () => isFeaturedTabUnavailable ? { source: 'trending' } : context,
    [context, isFeaturedTabUnavailable]
  );
  // A verified revision can occupy its original slot, but it must never
  // start a new fallback feed for the superseded ID.
  const resolvedRevision = !archiveEventId && !isRestorations && funnelcakeVideo
    && standardPlayback.directVideo?.id === funnelcakeVideo.id && !isRouteVideo(funnelcakeVideo);
  // A cold shared compilation can have a checked clip before its source
  // window arrives. Only use the relay for neighbours on relay-backed feeds.
  const loadCompilationQueue = !!effectiveNavigationContext && !archiveEventId && !routeAuthor
    && !routeTarget.eventId && anchor === lookupId && !standardPlayback.contextVideos
    && ['home', 'trending', 'discovery', 'recent', 'people-list'].includes(effectiveNavigationContext.source);
  const shouldEnableWebsocketNavigation = (!resolvedRevision || loadCompilationQueue) && !isRestorations && !isRequestedVideoRemoved && !awaitingVideoVerification && !!lookupId && !funnelcakeLoading && (
    !funnelcakeVideo || loadCompilationQueue ||
    (isFeaturedTabUnavailable && !funnelcakeVideos)
  );

  // Fallback to WebSocket-based navigation (slower but handles all cases)
  const {
    context: _wsContext,
    currentVideo: wsVideo,
    videos: wsVideos,
    moderationRows: relayRows,
    hasNext: _wsHasNext,
    hasPrevious: _wsHasPrevious,
    goToNext: _wsGoToNext,
    goToPrevious: _wsGoToPrevious,
    isLoading: wsLoading,
  } = useVideoNavigation(lookupId, {
    enabled: shouldEnableWebsocketNavigation,
    context: effectiveNavigationContext,
    address: routeAddress,
    routeTarget: navigationTarget,
  });

  // ALWAYS prefer Funnelcake REST API first - it's much faster
  // Loop counts are parsed from content field by funnelcakeTransform
  // WebSocket is only used as fallback when Funnelcake fails
  // For /v/ archive routes, retain the already-resolved clip if a later event-ID lookup fails,
  // unless the restoration batch filters or disallows that clip (including while the batch is still loading).
  // Reconcile moderation restrictions in both directions between the initial
  // archive lookup and any refreshed event-ID / relay / raw-restoration / source-feed
  // lookup for the same video so both the pinned card and head metadata share one state.
  const { reconcileNeighbours } = standardPlayback;
  const rows = useMemo(() => {
    const source = funnelcakeVideos || wsVideos || (loadCompilationQueue ? relayRows : undefined);
    const queue = source && reconcileNeighbours ? reconcileNeighbours(source) : source;
    if (loadCompilationQueue && wsLoading && !queue?.length) return undefined;
    if (!resolvedRevision || !funnelcakeVideo) {
      if (archiveEventId || isRestorations || !funnelcakeVideo || routeAuthor
        || standardPlayback.directVideo?.id !== lookupId || funnelcakeVideo.id !== lookupId) return queue;
      // A tag-only hit from another author cannot stand in for a checked ID.
      const exact = queue?.find(row => row.id === lookupId);
      const slot = exact ?? queue?.find(row => row.vineId === lookupId);
      if (!queue || !slot) {
        const anchored = searchParams.get('play') === 'compilation' && searchParams.get('event') === lookupId;
        return anchored ? [funnelcakeVideo] : queue;
      }
      return queue.flatMap((row, index) => {
        if (row === slot) {
          if (!exact) return [{ ...funnelcakeVideo, navigationIndex: getNavigationIndex(row, index) }];
          return [funnelcakeVideos ? row : restoreExactRow(funnelcakeVideo, row)];
        }
        return !exact && row.vineId === lookupId ? [] : [row];
      });
    }
    const original = queue?.find(item => item.id === lookupId && videoAddress(item) === videoAddress(funnelcakeVideo));
    const slot = original ?? queue?.find(item => item.id === funnelcakeVideo.id);
    const checked = { ...funnelcakeVideo, compilationAnchorId: lookupId };
    if (!slot || !queue) return [checked];
    const replacement = { ...checked, navigationIndex: getNavigationIndex(slot, queue.indexOf(slot)) };
    return queue.flatMap(item => item === slot ? [replacement]
      : videoAddress(item) === videoAddress(replacement) ? [] : [item]);
  }, [archiveEventId, funnelcakeVideo, funnelcakeVideos, isRestorations, lookupId, resolvedRevision, routeAuthor,
    loadCompilationQueue, reconcileNeighbours, relayRows, searchParams, standardPlayback.directVideo?.id, wsLoading, wsVideos]);
  const { preserved, reconciledRows } = useRouteRestrictions(archiveEventId ? {} : {
    video: funnelcakeVideo ?? wsVideo,
    previous: standardPlayback.directPreservedRestrictions,
    revision: standardPlayback.directRevision,
    context: standardPlayback.contextVideos,
    relayRows,
    rows,
  });
  const rawVideos = archiveEventId ? rows : reconciledRows;
  const isUsingFunnelcakeVideos = Boolean(funnelcakeVideos);
  const knownArchiveRestrictions = useMemo(() => {
    if (!archiveWithRestorationRestrictions) return undefined;
    let merged = archiveWithRestorationRestrictions;
    if (standardPlayback.directVideo) merged = mergeKnownRestrictions(merged, standardPlayback.directVideo);
    if (standardPlayback.directRevision) merged = mergeKnownRestrictions(merged, standardPlayback.directRevision);
    if (standardPlayback.directPreservedRestrictions) merged = mergeKnownRestrictions(merged, standardPlayback.directPreservedRestrictions);
    if (funnelcakeVideo) merged = mergeKnownRestrictions(merged, funnelcakeVideo);
    if (wsVideo) merged = mergeKnownRestrictions(merged, wsVideo);
    if (rawVideos) {
      for (const video of rawVideos) {
        if (isSameVideoOrAddress(video, archiveWithRestorationRestrictions)) {
          merged = mergeKnownRestrictions(merged, video);
        }
      }
    }
    return merged;
  }, [archiveWithRestorationRestrictions, standardPlayback.directPreservedRestrictions, standardPlayback.directRevision, standardPlayback.directVideo, funnelcakeVideo, wsVideo, rawVideos]);
  const awaitingRestorationBatch = Boolean(
    isRestorations && (
      (Boolean(context?.restorationBatch) && restorations.query.isPending)
      || restorations.query.isLoading
      || seekingRestoration
      || (!restorationVideo && (restorations.query.isError || !restorationBatchMatches))
    ),
  );
  const fallbackArchiveVideo = knownArchiveRestrictions
    && !isRequestedVideoRemoved
    && !awaitingVideoVerification
    && !(isRestorations && (
      awaitingRestorationBatch
      || exactRestorationWasFiltered
      || (restorations.expired && !restorationVideo)
      || !restorations.isVideoAllowed(knownArchiveRestrictions)
    ))
    ? knownArchiveRestrictions
    : undefined;
  const resolvedCurrentVideo = (isRequestedVideoRemoved || awaitingVideoVerification)
    ? undefined
    : (fallbackArchiveVideo || funnelcakeVideo || wsVideo);
  const currentVideo = useMemo(
    () => resolvedCurrentVideo
      ? mergeKnownRestrictions(resolvedCurrentVideo, knownArchiveRestrictions ?? preserved ?? undefined)
      : undefined,
    [resolvedCurrentVideo, knownArchiveRestrictions, preserved],
  );
  const hasLookupContext = searchParams.get('source') || (legacyAuthor && isHex64(legacyAuthor));
  const routeShareUrl = currentVideo && (!archiveEventId || hasLookupContext)
    && (routeTarget.eventId || routeTarget.relayHints?.length)
    ? getVideoShareUrl(currentVideo, routeTarget)
    : undefined;
  const isSameRouteOrArchive = useCallback(
    (video: ParsedVideoData) =>
      isRouteVideo(video) || (fallbackArchiveVideo ? isSameVideoOrAddress(video, fallbackArchiveVideo) : false),
    [fallbackArchiveVideo, isRouteVideo],
  );
  const archivePinScope = useMemo(
    () => fallbackArchiveVideo
      ? JSON.stringify([
          fallbackArchiveVideo.id,
          effectiveNavigationContext?.source ?? null,
          profileContextPubkey ?? null,
          context?.hashtag ?? null,
          context?.query ?? null,
          context?.featuredTabId ?? null,
          context?.sortMode ?? null,
          context?.restorationBatch ?? null,
        ])
      : null,
    [
      fallbackArchiveVideo,
      effectiveNavigationContext?.source,
      profileContextPubkey,
      context?.hashtag,
      context?.query,
      context?.featuredTabId,
      context?.sortMode,
      context?.restorationBatch,
    ],
  );
  const [pinnedArchiveScope, setPinnedArchiveScope] = useState<string | null>(null);
  const prependedFallbackArchive = Boolean(
    fallbackArchiveVideo
    && rawVideos?.length
    && (pinnedArchiveScope === archivePinScope || !rawVideos.some(isRouteVideo)),
  );
  useEffect(() => {
    if (prependedFallbackArchive && archivePinScope && pinnedArchiveScope !== archivePinScope) {
      setPinnedArchiveScope(archivePinScope);
    }
  }, [prependedFallbackArchive, archivePinScope, pinnedArchiveScope]);
  useEffect(() => {
    excludePinnedDuplicateRef.current = prependedFallbackArchive ? isSameRouteOrArchive : null;
  }, [isSameRouteOrArchive, prependedFallbackArchive]);
  const applyArchiveQueue = useCallback((list: ParsedVideoData[] | undefined, pinArchive: boolean) => {
    if (!list?.length) return list;
    const mergedList = knownArchiveRestrictions
      ? list.map((video) => video.id === knownArchiveRestrictions.id
        ? mergeKnownRestrictions(knownArchiveRestrictions, video)
        : mergeKnownRestrictions(video, knownArchiveRestrictions))
      : list;
    if (!pinArchive || !fallbackArchiveVideo) return mergedList;
    // Also merge any moderation flags from a matching copy in the feed onto the pinned item.
    const matchingFeedItem = mergedList.find(isSameRouteOrArchive);
    const pinnedItem = matchingFeedItem
      ? mergeKnownRestrictions(fallbackArchiveVideo, matchingFeedItem)
      : fallbackArchiveVideo;
    return [
      pinnedItem,
      ...mergedList.filter((video) => !isSameRouteOrArchive(video)),
    ];
  }, [fallbackArchiveVideo, isSameRouteOrArchive, knownArchiveRestrictions]);
  const videos = useMemo(
    () => ((isRequestedVideoRemoved || awaitingVideoVerification) ? undefined : applyArchiveQueue(rawVideos, prependedFallbackArchive)),
    [applyArchiveQueue, awaitingVideoVerification, isRequestedVideoRemoved, prependedFallbackArchive, rawVideos],
  );
  const isLoading = awaitingVideoVerification || (!fallbackArchiveVideo && !isRequestedVideoRemoved && (funnelcakeLoading || (!funnelcakeVideo && wsLoading)));

  usePageContentReady(archiveLookupFailed ? 'error' : isLoading ? null : currentVideo ? 'ready' : 'error');

  // Calculate navigation state from available videos
  const findActiveSlot = useCallback((queue: ParsedVideoData[]) => {
    if (resolvedRevision && funnelcakeVideo) {
      // A fetched page can still name the original. A tag alone cannot identify this slot.
      const original = queue.findIndex(row => row.compilationAnchorId === lookupId ||
        (row.id === lookupId && videoAddress(row) === videoAddress(funnelcakeVideo)));
      return original >= 0 ? original : queue.findIndex(row => row.id === funnelcakeVideo.id);
    }
    const exact = queue.findIndex(row => row.id === lookupId);
    return exact >= 0 && !routeAuthor && standardPlayback.directVideo?.id === lookupId
      ? exact : queue.findIndex(isRouteVideo);
  }, [funnelcakeVideo, isRouteVideo, lookupId, resolvedRevision, routeAuthor, standardPlayback.directVideo?.id]);
  const currentIndex = useMemo(() => videos && id ? findActiveSlot(videos) : -1, [videos, id, findActiveSlot]);
  const navigationIndexBase = isUsingFunnelcakeVideos
    ? funnelcakeWindowOffset - (prependedFallbackArchive ? 1 : 0)
    : 0;

  const nextLoadedIndex = videos?.findIndex((video, index) => index > currentIndex && !shouldHideVideo(video)) ?? -1;
  const previousLoadedIndex = videos?.reduce((previous, video, index) =>
    index < currentIndex && !shouldHideVideo(video) ? index : previous, -1) ?? -1;
  const hasNextLoaded = currentIndex >= 0 && nextLoadedIndex >= 0;
  const hasNext = hasNextLoaded || (isUsingFunnelcakeVideos && currentIndex >= 0 && funnelcakeHasNextPage);
  const hasPrevious = previousLoadedIndex >= 0;
  const nextNavigationInFlightRef = useRef(false);

  // Build navigation URL
  const buildNavigationUrl = useCallback((video: ParsedVideoData, index: number) => {
    if (!effectiveNavigationContext) return `/video/${video.id}`;

    return buildVideoNavigationUrl(video.id, effectiveNavigationContext, index);
  }, [effectiveNavigationContext]);

  const goToNext = useCallback(async () => {
    if (!hasNext || !videos || nextNavigationInFlightRef.current) return;
    let nextVideos = videos;

    if (!hasNextLoaded && isUsingFunnelcakeVideos && funnelcakeHasNextPage) {
      // The next video isn't loaded yet. If a scroll-triggered fetch is already
      // loading it, let that finish rather than starting a second fetch. When the
      // next video is already loaded we fall through and navigate immediately,
      // even while a background page fetch is in flight.
      if (isFetchingNextFunnelcakePage) return;
      nextNavigationInFlightRef.current = true;
      try {
        const fetched = await fetchNextFunnelcakePage();
        if (fetched) {
          nextVideos = reconcileNeighbours?.(fetched) ?? applyArchiveQueue(fetched, prependedFallbackArchive) ?? fetched;
        }
      } catch {
        nextVideos = videos;
      } finally {
        nextNavigationInFlightRef.current = false;
      }
    }

    const activeIndexInNext = findActiveSlot(nextVideos);
    const baseIndex = activeIndexInNext >= 0 ? activeIndexInNext : currentIndex;
    const nextIndex = nextVideos.findIndex((video, index) => index > baseIndex && !shouldHideVideo(video));
    const nextVideo = nextVideos[nextIndex];
    if (!nextVideo) {
      toast({
        title: t('videoPage.errorTitle'),
        description: t('videoPage.nextVideoUnavailableDescription'),
        variant: 'destructive',
      });
      return;
    }

    const nextUrl = buildNavigationUrl(nextVideo, getNavigationIndex(nextVideo, Math.max(0, navigationIndexBase + nextIndex)));
    if (isRestorations) navigate(nextUrl, { replace: true, state });
    else navigate(nextUrl);
  }, [
    reconcileNeighbours,
    hasNext,
    isRestorations,
    videos,
    hasNextLoaded,
    isUsingFunnelcakeVideos,
    funnelcakeHasNextPage,
    fetchNextFunnelcakePage,
    isFetchingNextFunnelcakePage,
    applyArchiveQueue,
    prependedFallbackArchive,
    findActiveSlot,
    currentIndex,
    navigate,
    state,
    buildNavigationUrl,
    navigationIndexBase,
    toast,
    t,
    shouldHideVideo,
  ]);

  const goToPrevious = useCallback(() => {
    if (!hasPrevious || !videos) return;
    const prevVideo = videos[previousLoadedIndex];
    const previousUrl = buildNavigationUrl(prevVideo, getNavigationIndex(prevVideo, Math.max(0, navigationIndexBase + previousLoadedIndex)));
    if (isRestorations) navigate(previousUrl, { replace: true, state });
    else navigate(previousUrl);
  }, [hasPrevious, isRestorations, videos, previousLoadedIndex, navigate, buildNavigationUrl, navigationIndexBase, state]);

  // Get author data for profile context
  // Prefer cached author name from video/Funnelcake, then fetched profile, then generated fallback
  const authorData = useAuthor(profileContextPubkey || '', {
    initialName: currentVideo?.authorName,
    initialAvatar: currentVideo?.authorAvatar,
  });
  const authorName = profileContextPubkey
    ? (authorData.data?.metadata?.display_name || authorData.data?.metadata?.name || currentVideo?.authorName || genUserName(profileContextPubkey))
    : null;

  // Progressive rendering: only render a window of videos, expand on scroll
  const INITIAL_RENDER_COUNT = 10;
  const LOAD_MORE_COUNT = 10;
  const [maxRendered, setMaxRendered] = useState(INITIAL_RENDER_COUNT);
  const [restorationStartIndex, setRestorationStartIndex] = useState<number | null>(null);
  const renderStart = isRestorations ? restorationStartIndex ?? Math.max(0, currentIndex - 1) : 0;
  useEffect(() => {
    if (isRestorations && currentIndex >= 0) {
      setRestorationStartIndex(previous => Math.min(previous ?? currentIndex, Math.max(0, currentIndex - 1)));
    }
  }, [isRestorations, currentIndex]);

  // Ensure we always render at least up to the current video + buffer
  useEffect(() => {
    if (currentIndex >= 0) {
      setMaxRendered(prev => Math.max(prev, currentIndex + 5));
    }
  }, [currentIndex]);

  const visibleVideos = useMemo(() => {
    if (!videos) return [];
    return videos.slice(renderStart, maxRendered).filter((video, index) => index + renderStart === currentIndex || !shouldHideVideo(video));
  }, [videos, renderStart, maxRendered, currentIndex, shouldHideVideo]);

  // Like VideoFeed: the app link stays under the first video that played, so
  // later autoplays don't pull it out from above the viewport and shift the page.
  const handleScrollPlaybackStarted = useCallback((videoId: string) => {
    setPrimaryVideoLoaded(true);
    setPlayedVideoId((current) =>
      current && visibleVideos.some((visibleVideo) => visibleVideo.id === current) ? current : videoId
    );
  }, [visibleVideos]);

  const prefetchVideos = useMemo(() => videos?.filter((video, index) =>
    index === currentIndex || !shouldHideVideo(video)) ?? [],
  [videos, currentIndex, shouldHideVideo]);

  const hasMoreToShow = maxRendered < (videos?.length || 0);
  const hiddenRowsInWindow = visibleVideos.length < Math.min(maxRendered, videos?.length || 0);
  const hasMoreFeedVideos = hasMoreToShow || (isUsingFunnelcakeVideos && funnelcakeHasNextPage);
  // InfiniteScroll waits for dataLength to change before calling next again.
  // Each fetched restoration page advances the counter, including empty pages.
  const fetchedProgress = loadedRestorationPages ?? funnelcakeFetchedCount;
  const scrollDataLength = isUsingFunnelcakeVideos
    ? fetchedProgress + Math.min(maxRendered, videos?.length || 0)
    : Math.min(maxRendered, videos?.length || 0);

  const showMoreVideos = useCallback(async () => {
    if (hasMoreToShow) {
      setMaxRendered(prev => Math.min(prev + LOAD_MORE_COUNT, videos?.length || 0));
      return;
    }

    if (isUsingFunnelcakeVideos && funnelcakeHasNextPage && !isFetchingNextFunnelcakePage) {
      try {
        await fetchNextFunnelcakePage();
      } catch {
        toast({
          title: t('videoPage.errorTitle'),
          description: t('videoPage.loadMoreUnavailableDescription'),
          variant: 'destructive',
        });
      }
    }
  }, [
    fetchNextFunnelcakePage,
    funnelcakeHasNextPage,
    hasMoreToShow,
    isFetchingNextFunnelcakePage,
    isUsingFunnelcakeVideos,
    toast,
    t,
    videos?.length,
  ]);

  const fallbackReportKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!id || funnelcakeLoading || resolvedRevision || isRequestedVideoRemoved) return;

    // Play all can fetch relay neighbours after REST supplied the clip.
    // Disabled relay queries may also retain that queue after fullscreen closes.
    if (funnelcakeVideo || (!wsVideo && !wsVideos?.length)) return;

    const reason = funnelcakeError?.message || 'REST returned no matching video';
    const fallbackKey = `VideoPage|${id}|${profileContextPubkey ?? ''}|${context?.hashtag ?? ''}|${reason}`;

    if (fallbackReportKeyRef.current === fallbackKey) {
      return;
    }
    fallbackReportKeyRef.current = fallbackKey;

    reportFunnelcakeFallback({
      source: 'VideoPage',
      reason,
      dedupeKey: fallbackKey,
      context: {
        videoId: id,
        pubkey: profileContextPubkey,
        hashtag: context?.hashtag,
      },
    });
  }, [
    context?.hashtag,
    profileContextPubkey,
    funnelcakeError?.message,
    resolvedRevision,
    isRequestedVideoRemoved,
    funnelcakeLoading,
    funnelcakeVideo,
    id,
    wsVideo,
    wsVideos,
  ]);

  // Batch fetch user interactions only for VISIBLE videos (not all), or for the
  // one video of a direct link, where there is no list
  const videosForInteractions = useMemo(() => {
    const visible = videos?.length ? videos.slice(renderStart, maxRendered) : (currentVideo ? [currentVideo] : []);
    return visible.filter(supportsDivineVideoInteractions).map(v => ({
      id: v.id,
      pubkey: v.pubkey,
      vineId: v.vineId,
    }));
  }, [videos, renderStart, maxRendered, currentVideo]);

  // Social interaction hooks
  const [showCommentsForVideo, setShowCommentsForVideo] = useState<string | null>(null);
  const { user } = useCurrentUser();
  const { openLoginDialog } = useLoginDialog();

  // Batch fetch all user interactions in ONE query instead of per-video
  const { interactions: batchedInteractions } = useBatchedVideoInteractions(
    videosForInteractions,
    user?.pubkey
  );
  const queryClient = useQueryClient();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const { mutateAsync: repostVideo, isPending: isReposting } = useRepostVideo();

  // Keyboard navigation
  const handleKeyDown = useCallback((event: KeyboardEvent) => {
    if (event.target !== document.body && !(event.target as Element)?.classList.contains('video-navigation-target')) {
      return; // Don't interfere with other inputs
    }

    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowLeft':
        event.preventDefault();
        if (hasPrevious) goToPrevious();
        break;
      case 'ArrowDown':
      case 'ArrowRight':
        event.preventDefault();
        if (hasNext) goToNext();
        break;
    }
  }, [hasNext, hasPrevious, goToNext, goToPrevious]);

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  // Dynamic SEO meta tags for social sharing
  // Archive lookups use the original path as canonical. The edges match the
  // /v/ prefix in lowercase only.
  const archiveCanonicalUrl = archiveEventId
    ? `${SITE_ORIGIN}${pathname.replace(/^\/v\//i, '/v/').replace(/\/+$/, '')}`
    : undefined;
  // The archive page itself needs no alternate, however its ID is spelled.
  const originalVineId = currentVideo?.origin?.platform === 'vine' ? currentVideo.origin.externalId : undefined;
  const legacyVineId = archiveEventId ? decodeRouteIdentifier(pathname, legacyRouteId) : undefined;
  const archiveAlternateUrl = originalVineId && originalVineId !== legacyVineId
    ? `${SITE_ORIGIN}/v/${encodeURIComponent(originalVineId)}`
    : undefined;
  const previewImage = currentVideo && !requiresAgeVerification(currentVideo)
    ? (currentVideo.thumbnailUrl || '/og.avif')
    : '/og.avif';
  useSeoMeta({
    title: currentVideo?.title || t('videoPage.seoTitle'),
    description: currentVideo?.content || (authorName ? t('videoPage.seoDescriptionWithAuthor', { name: authorName }) : t('videoPage.seoDescription')),
    ogTitle: currentVideo?.title || t('videoPage.seoTitle'),
    ogDescription: currentVideo?.content || t('videoPage.seoDescription'),
    ogImage: previewImage,
    ogType: 'video.other',
    ...(archiveCanonicalUrl && { ogUrl: archiveCanonicalUrl }),
    twitterCard: 'summary_large_image',
    twitterTitle: currentVideo?.title || t('videoPage.seoTitle'),
    twitterDescription: currentVideo?.content || t('videoPage.seoDescription'),
    twitterImage: previewImage,
  });

  useHead({
    link: [
      ...(archiveCanonicalUrl ? [{ rel: 'canonical', href: archiveCanonicalUrl }] : []),
      ...(archiveAlternateUrl
        ? [{
            rel: 'alternate',
            type: 'text/html',
            href: archiveAlternateUrl,
            title: 'Legacy Vine URL',
          }]
        : []),
    ],
  });

  // Navigation back to source
  const openedFromRestorationGrid = context?.restorationVisitKey !== undefined
    && state?.restorationGridVisit === context.restorationVisitKey;
  const handleGoBack = useCallback(() => {
    // Both featured branches read the *effective* context: once navigation has
    // fallen back off an unavailable tab, `featuredTab` holds whichever tab is
    // eligible now, which is by definition not the one the link came from.
    // Matching on the raw context there would send a link labelled "Trending"
    // to some unrelated featured tab.
    if (isFeaturedTargetOutOfRange && featuredTab?.slug) {
      navigate(`/discovery/${featuredTab.slug}`);
    } else if (effectiveNavigationContext?.source === 'featured' && featuredTab?.slug) {
      navigate(`/discovery/${featuredTab.slug}`);
    } else if (effectiveNavigationContext?.source === 'hashtag' && effectiveNavigationContext.hashtag) {
      navigate(`/hashtag/${effectiveNavigationContext.hashtag}`);
    } else if (effectiveNavigationContext?.source === 'profile' && effectiveNavigationContext.pubkey) {
      navigate(buildProfileLinkPath({
        pubkey: effectiveNavigationContext.pubkey,
        fallbackRoute: 'profile',
      }), { ownerPubkey: effectiveNavigationContext.pubkey });
    } else if (effectiveNavigationContext?.source === 'search') {
      const params = new URLSearchParams();
      if (effectiveNavigationContext.query) params.set('q', effectiveNavigationContext.query);
      params.set('filter', 'videos');
      if (effectiveNavigationContext.sortMode) params.set('sort', effectiveNavigationContext.sortMode);
      const target = params.toString() ? `/search?${params.toString()}` : '/search';
      navigate(target);
    } else if (effectiveNavigationContext?.source === 'people-list' && effectiveNavigationContext.pubkey && effectiveNavigationContext.listId) {
      navigate(buildPeopleListPath(effectiveNavigationContext.pubkey, effectiveNavigationContext.listId));
    } else if (effectiveNavigationContext?.source === 'video-list' && effectiveNavigationContext.pubkey && effectiveNavigationContext.listId) {
      navigate(
        buildListPath(effectiveNavigationContext.pubkey, effectiveNavigationContext.listId),
        { ownerPubkey: effectiveNavigationContext.pubkey },
      );
    } else if (isRestorations && !openedFromRestorationGrid) {
      navigate(RESTORATIONS_PATH, { replace: true });
    } else {
      navigate(-1); // Browser back
    }
  }, [effectiveNavigationContext, featuredTab?.slug, isFeaturedTargetOutOfRange, isRestorations, navigate, openedFromRestorationGrid]);

  // Social interaction handlers (same as VideoFeed)
  const handleRepost = useCallback(async (video: ParsedVideoData) => {
    if (!user) {
      openLoginDialog();
      return;
    }

    if (!video.vineId) {
      toast({
        title: t('videoPage.errorTitle'),
        description: t('videoPage.cannotRepostDescription'),
        variant: 'destructive',
      });
      return;
    }

    if (isReposting) return; // Prevent multiple simultaneous reposts

    debugLog('Repost video:', video.id, 'vineId:', video.vineId);
    try {
      await repostVideo({
        originalPubkey: video.pubkey,
        vineId: video.vineId,
      });

      toast({
        title: t('videoPage.repostedTitle'),
        description: t('videoPage.repostedDescription'),
      });

      // Invalidate queries to refresh UI
      queryClient.invalidateQueries({ queryKey: ['video-user-interactions', video.id] });
      // Invalidate all variants of social metrics for this video
      queryClient.invalidateQueries({
        predicate: (query) =>
          Array.isArray(query.queryKey) &&
          query.queryKey[0] === 'video-social-metrics' &&
          query.queryKey[1] === video.id
      });
    } catch (error) {
      console.error('Failed to repost video:', error);
      toast({
        title: t('videoPage.errorTitle'),
        description: t('videoPage.repostFailedDescription'),
        variant: 'destructive',
      });
    }
  }, [user, t, openLoginDialog, repostVideo, isReposting, toast, queryClient]);

  const handleUnrepost = async (repostEventId: string) => {
    if (!user) return;

    debugLog('Un-repost video, deleting event:', repostEventId);
    try {
      await publishEvent({
        kind: 5, // Delete event (NIP-09)
        content: 'Un-reposted', // Optional reason
        tags: [
          ['e', repostEventId], // Reference to the event being deleted
        ],
      });

      toast({
        title: t('videoPage.unrepostedTitle'),
        description: t('videoPage.unrepostedDescription'),
      });

      // Invalidate queries to refresh UI
      queryClient.invalidateQueries({ queryKey: ['video-user-interactions'] });
      queryClient.invalidateQueries({ queryKey: ['video-social-metrics'] });
    } catch (error) {
      console.error('Failed to un-repost video:', error);
      toast({
        title: t('videoPage.errorTitle'),
        description: t('videoPage.unrepostFailedDescription'),
        variant: 'destructive',
      });
    }
  };

  const handleOpenComments = (video: ParsedVideoData) => {
    setShowCommentsForVideo(video.id);
  };

  const handleCloseComments = () => {
    setShowCommentsForVideo(null);
  };

  const videoCardActions = { handleRepost, handleUnrepost, handleOpenComments, handleCloseComments };

  // Ref for scrolling to the initial video and inline auto-play cards
  const initialVideoRef = useRef<HTMLDivElement>(null);
  const hasScrolledRef = useRef(false);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const cancelAutoScrollRef = useRef<(() => void) | null>(null);
  const pendingAdvanceAfterIdRef = useRef<string | null>(null);
  const autoPlayLoadAttemptRef = useRef<string | null>(null);
  const [autoPlayEnabled, setAutoPlayEnabled] = useState(false);
  // Filled by PlaybackStateMirror; the page itself stays off the context.
  const playbackRef = useRef<VideoPlaybackContextType | null>(null);
  const [autoPlayActiveVideoId, setAutoPlayActiveVideoId] = useState<string | null>(null);
  // Let useCompilationFullscreen release its own queue when removal empties
  // it. Registering an empty queue here would invalidate its close callback.
  const { state: fullscreenState, enterFullscreen, exitFullscreen } = useFullscreenFeed();
  useEffect(() => {
    if (!isRequestedVideoRemoved) return;
    if (
      fullscreenState.isOpen
      && fullscreenState.videos.some(video => video.id === lookupId || video.id === standardPlayback.directRevision?.id)
    ) {
      exitFullscreen(fullscreenState.requestId);
    }
  }, [
    lookupId,
    standardPlayback.directRevision?.id,
    exitFullscreen,
    fullscreenState.isOpen,
    fullscreenState.requestId,
    fullscreenState.videos,
    isRequestedVideoRemoved,
  ]);

  // Tracked only with Auto-play on. Play all reads the live clip when clicked.
  const inlineActiveVideoId = autoPlayEnabled ? autoPlayActiveVideoId : null;
  const toggleAutoPlay = useCallback(() => {
    // Seed the active clip so the first Auto-play render already has it.
    setAutoPlayActiveVideoId(toInlineVideoId(playbackRef.current?.activeVideoId));
    setAutoPlayEnabled(prev => !prev);
  }, []);
  const activeVisibleIndex = useMemo(() => {
    if (inlineActiveVideoId) {
      const idx = visibleVideos.findIndex(video => video.id === inlineActiveVideoId);
      if (idx >= 0) return idx;
    }
    if (currentVideo) {
      const idx = visibleVideos.findIndex(video => video.id === currentVideo.id);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [currentVideo, inlineActiveVideoId, visibleVideos]);

  const showFeedMode = Boolean(context && (videos?.length ?? 0) > 0);
  // Auto-play buffers the card after the active one, except under Save-Data.
  const bufferNextCard = autoPlayEnabled && !isSaveDataEnabled();
  const compilationFetchNextPage = isUsingFunnelcakeVideos ? fetchNextFunnelcakePage : undefined;
  const compilationHasNextPage = isUsingFunnelcakeVideos && funnelcakeHasNextPage;

  useCompilationFullscreen({
    videos: prefetchVideos,
    fetchNextPage: compilationFetchNextPage,
    hasNextPage: compilationHasNextPage,
    isFetchingNextPage: isFetchingNextFunnelcakePage,
    pageProgress: loadedRestorationPages ?? funnelcakeFetchedCount,
    enabled: showFeedMode,
  });

  const requestAutoPlayMore = useCallback(() => {
    if (!hasMoreFeedVideos || (!hasMoreToShow && isFetchingNextFunnelcakePage)) return;
    const key = JSON.stringify([pathname, search, inlineActiveVideoId, scrollDataLength]);
    if (autoPlayLoadAttemptRef.current === key) return;
    autoPlayLoadAttemptRef.current = key;
    void showMoreVideos();
  }, [hasMoreFeedVideos, hasMoreToShow, inlineActiveVideoId, isFetchingNextFunnelcakePage, pathname, scrollDataLength, search, showMoreVideos]);

  const advanceToInlineVideo = useCallback((nextVideo: ParsedVideoData, nextIndex?: number) => {
    const nextCardEl = cardRefs.current.get(nextVideo.id);
    cancelAutoScrollRef.current?.();
    const playback = playbackRef.current;
    playback?.setVisibilitySuspended(Boolean(nextCardEl), 'inline-auto-play');

    if (playback?.handOffPlayback) {
      playback.handOffPlayback(nextVideo.id);
    } else {
      playback?.setActiveVideo(nextVideo.id);
    }

    if (nextIndex !== undefined && typeof window !== 'undefined') {
      const nextHash = formatCompilationAnchor({ index: nextIndex });
      if (nextHash && nextHash !== window.location.hash) {
        window.history.replaceState(
          window.history.state,
          '',
          `${window.location.pathname}${window.location.search}${nextHash}`,
        );
      }
    }

    if (!nextCardEl) return;

    const scrollDocument = nextCardEl.ownerDocument;
    const cancel = () => {
      clearTimeout(fallback);
      scrollDocument.removeEventListener('scrollend', finish);
      cancelAutoScrollRef.current = null;
    };
    const finish = () => {
      cancel();
      playbackRef.current?.setVisibilitySuspended(false, 'inline-auto-play');
    };
    const fallback = setTimeout(finish, 1500);
    cancelAutoScrollRef.current = cancel;
    scrollDocument.addEventListener('scrollend', finish);
    nextCardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const handleInlineAdvance = useCallback((endedVideoId: string) => {
    if (!autoPlayEnabled) {
      return;
    }
    const liveActiveId = playbackRef.current?.getActiveVideoId?.() ?? inlineActiveVideoId;
    if (liveActiveId && liveActiveId !== endedVideoId) {
      return;
    }
    const endedIndex = visibleVideos.findIndex(video => video.id === endedVideoId);
    if (endedIndex < 0) {
      return;
    }

    const nextVideo = visibleVideos[endedIndex + 1];
    if (nextVideo) {
      pendingAdvanceAfterIdRef.current = null;
      const prefetchIndex = prefetchVideos.findIndex(video => video.id === nextVideo.id);
      advanceToInlineVideo(nextVideo, prefetchIndex >= 0 ? prefetchIndex : endedIndex + 1);
      return;
    }

    if (hasMoreFeedVideos) {
      pendingAdvanceAfterIdRef.current = endedVideoId;
      requestAutoPlayMore();
    }
  }, [advanceToInlineVideo, autoPlayEnabled, hasMoreFeedVideos, inlineActiveVideoId, prefetchVideos, requestAutoPlayMore, visibleVideos]);

  useEffect(() => {
    if (!autoPlayEnabled || !showFeedMode) {
      pendingAdvanceAfterIdRef.current = null;
      autoPlayLoadAttemptRef.current = null;
      return;
    }

    if (activeVisibleIndex >= visibleVideos.length - 3) {
      requestAutoPlayMore();
    }
  }, [activeVisibleIndex, autoPlayEnabled, requestAutoPlayMore, showFeedMode, visibleVideos.length]);

  useEffect(() => {
    const waitingAfterId = pendingAdvanceAfterIdRef.current;
    if (!autoPlayEnabled || !waitingAfterId) {
      return;
    }
    if ((playbackRef.current?.getActiveVideoId?.() ?? inlineActiveVideoId) !== waitingAfterId) {
      pendingAdvanceAfterIdRef.current = null;
      return;
    }
    const waitingIndex = visibleVideos.findIndex(video => video.id === waitingAfterId);
    const nextVideo = waitingIndex >= 0 ? visibleVideos[waitingIndex + 1] : undefined;
    if (nextVideo) {
      pendingAdvanceAfterIdRef.current = null;
      const prefetchIndex = prefetchVideos.findIndex(video => video.id === nextVideo.id);
      advanceToInlineVideo(nextVideo, prefetchIndex >= 0 ? prefetchIndex : waitingIndex + 1);
    }
  }, [advanceToInlineVideo, autoPlayEnabled, inlineActiveVideoId, prefetchVideos, visibleVideos]);

  useEffect(() => () => {
    if (!cancelAutoScrollRef.current) return;
    cancelAutoScrollRef.current();
    playbackRef.current?.setVisibilitySuspended(false, 'inline-auto-play');
  }, []);

  const handlePlayAll = useCallback(() => {
    const playback = playbackRef.current;
    const liveActiveId = toInlineVideoId(playback?.getActiveVideoId?.() ?? playback?.activeVideoId);
    const startVideo = visibleVideos.find(video => video.id === liveActiveId)
      ?? visibleVideos[activeVisibleIndex] ?? currentVideo ?? prefetchVideos[0];
    let cleanBasePath: string | null = null;
    if (effectiveNavigationContext?.source === 'profile' && effectiveNavigationContext.pubkey) {
      cleanBasePath = isSubdomainOwner(effectiveNavigationContext.pubkey)
        ? '/'
        : buildProfileLinkPath({
            pubkey: effectiveNavigationContext.pubkey,
            fallbackRoute: 'profile',
          });
    } else if (effectiveNavigationContext?.source === 'hashtag' && effectiveNavigationContext.hashtag) {
      cleanBasePath = `/hashtag/${encodeURIComponent(effectiveNavigationContext.hashtag)}`;
    } else if (effectiveNavigationContext?.source === 'video-list' && effectiveNavigationContext.pubkey && effectiveNavigationContext.listId) {
      cleanBasePath = buildListPath(effectiveNavigationContext.pubkey, effectiveNavigationContext.listId);
    } else if (effectiveNavigationContext?.source === 'featured' && featuredTab?.slug) {
      cleanBasePath = `/discovery/${featuredTab.slug}`;
    } else if (effectiveNavigationContext?.source === 'search') {
      const params = new URLSearchParams();
      if (effectiveNavigationContext.query) params.set('q', effectiveNavigationContext.query);
      params.set('filter', 'videos');
      const query = params.toString();
      cleanBasePath = query ? `/search?${query}` : '/search';
    } else if (effectiveNavigationContext?.source === 'trending') {
      cleanBasePath = '/trending';
    } else if (effectiveNavigationContext?.source === 'classics' || effectiveNavigationContext?.source === 'foryou') {
      cleanBasePath = `/discovery/${effectiveNavigationContext.source}`;
    } else if (effectiveNavigationContext?.source === 'discovery') {
      cleanBasePath = '/discovery';
    } else if (effectiveNavigationContext?.source === 'home') {
      cleanBasePath = '/home';
    }

    // A source page can still have a superseded event, stale media or
    // fewer warnings. Keep checked bare links on the reconciled queue.
    const keepDetailQueue = archiveEventId || resolvedRevision || (
      !isRestorations && !routeAuthor && !routeTarget.eventId && isHex64(lookupId)
      && currentVideo && (standardPlayback.directVideo?.id === currentVideo.id
        || requiresAgeVerification(currentVideo) || currentVideo.contentWarnings?.length)
    );
    if (cleanBasePath && !keepDetailQueue) {
      const compilationUrl = buildCompilationPlaybackUrl(cleanBasePath, {
        videoId: startVideo?.id,
        extraParams: { sort: effectiveNavigationContext?.sortMode },
      });
      const ownerPubkey = profileContextPubkey
        ?? (effectiveNavigationContext?.source === 'video-list' ? effectiveNavigationContext.pubkey : undefined);
      if (ownerPubkey) {
        navigate(compilationUrl, { ownerPubkey });
      } else {
        navigate(compilationUrl);
      }
      return;
    }

    const legacyParams = new URLSearchParams(search);
    legacyParams.set('play', 'compilation');
    if (startVideo?.id) {
      if (keepDetailQueue) {
        legacyParams.set('event', startVideo.compilationAnchorId ?? startVideo.id);
        legacyParams.delete('video');
        legacyParams.delete('eventIndex');
        if (startVideo.navigationIndex !== (effectiveNavigationContext?.currentIndex ?? 0)) {
          setDetailNavigationIndex(legacyParams, pathname, startVideo.navigationIndex);
        }
      } else {
        legacyParams.set('video', startVideo.id);
      }
    }
    legacyParams.delete('start');
    navigate(`${pathname}?${legacyParams.toString()}`);
  }, [
    activeVisibleIndex,
    archiveEventId,
    resolvedRevision,
    isRestorations,
    routeAuthor,
    routeTarget.eventId,
    lookupId,
    standardPlayback.directVideo?.id,
    currentVideo,
    effectiveNavigationContext,
    featuredTab?.slug,
    navigate,
    pathname,
    prefetchVideos,
    profileContextPubkey,
    search,
    visibleVideos,
  ]);

  const handleEnterCardFullscreen = useCallback((videoId: string) => {
    const startIndex = prefetchVideos.findIndex(video => video.id === videoId);
    enterFullscreen(prefetchVideos, Math.max(startIndex, 0));
  }, [enterFullscreen, prefetchVideos]);

  // Track when the primary video has loaded - delay rendering others until then
  const [primaryVideoLoaded, setPrimaryVideoLoaded] = useState(false);

  // Reset primary loaded state when video changes
  useEffect(() => {
    setPrimaryVideoLoaded(false);
    if (isRestorations) hasScrolledRef.current = false;
    // Mark as loaded after a short delay to allow video to start loading
    const timer = setTimeout(() => setPrimaryVideoLoaded(true), 500);
    return () => clearTimeout(timer);
  }, [id, isRestorations]);

  // A single video has no feed to scroll, so the next feed opened from it starts fresh.
  useEffect(() => {
    if (!showFeedMode) hasScrolledRef.current = false;
  }, [showFeedMode]);

  // Scroll to the initial video when feed mode loads
  useEffect(() => {
    if (context && videos && videos.length > 1 && currentIndex >= 0 && !hasScrolledRef.current) {
      // Small delay to ensure DOM is ready
      const timer = setTimeout(() => {
        initialVideoRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
        hasScrolledRef.current = true;
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [context, videos, currentIndex]);

  // Check for missing ID after all hooks
  if (!id) {
    return (
      <div className="container py-6">
        <Card className="border-destructive/50">
          <CardContent className="py-12 text-center">
            <p className="text-destructive">{t('videoPage.noVideoId')}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (archiveLookupFailed || (!archiveEventId && !isLoading && !currentVideo && standardPlayback.retryLookup)) {
    return <ArchiveLookupError pending={standardPlayback.isLookupPending} retry={standardPlayback.retryLookup} />;
  }

  if (isRestorations && !isLoading && !currentVideo) {
    const canRetry = !isRequestedVideoRemoved && restorations.query.isError && !restorations.expired;
    return (
      <div className="container py-6 space-y-4" role="alert">
        <p>{t(restorations.expired ? 'recentRestorations.expired' : canRetry ? 'profilePage.failedToLoadVideos' : 'videoPage.notFoundDescription')}</p>
        {canRetry && <Button variant="outline" onClick={retryRestorations}>{t('profilePage.tryAgain')}</Button>}
        <Button onClick={() => navigate(RESTORATIONS_PATH, { replace: true })}>{t('recentRestorations.latest')}</Button>
      </div>
    );
  }

  // Show error state if video not found
  if (!isLoading && !currentVideo) {
    return (
      <div className="container py-6">
        <Card className="border-dashed">
          <CardContent className="py-12 text-center space-y-4">
            <p className="text-muted-foreground text-lg font-semibold">{t('videoPage.notFoundTitle')}</p>
            <p className="text-sm text-muted-foreground">
              {t('videoPage.notFoundDescription')}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('videoPage.notFoundHint')}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Feed mode: show all videos in a scrollable list when we have context
  // Show feed mode immediately when we have context, even while loading
  const showFeedLoading = context && isLoading && (!videos?.length || (isRestorations && !currentVideo));

  if (showFeedLoading) {
    // Show feed-style loading when we have context but videos haven't loaded yet
    return (
      <div className="container py-6">
        <div className="sticky top-0 z-20 bg-background/95 backdrop-blur-sm border-b pb-3 mb-4 -mx-4 px-4">
          <div className="flex items-center justify-between max-w-xl mx-auto">
            <button
              onClick={handleGoBack}
              className="text-muted-foreground hover:text-foreground transition-colors inline-flex items-center gap-2 text-sm font-medium"
            >
              {effectiveNavigationContext?.source === 'hashtag' && effectiveNavigationContext.hashtag && (
                <>
                  <Hash className="h-4 w-4" />
                  #{effectiveNavigationContext.hashtag}
                </>
              )}
              {effectiveNavigationContext?.source === 'profile' && (
                <>
                  <User className="h-4 w-4" />
                  {t('videoPage.loadingVideos')}
                </>
              )}
              {isRestorations && <span>{t('recentRestorations.title')}</span>}
              {effectiveNavigationContext?.source === 'search' && (
                <span>{effectiveNavigationContext.query ? t('videoPage.searchPrefix', { query: effectiveNavigationContext.query }) : t('videoPage.searchResults')}</span>
              )}
              {effectiveNavigationContext?.source === 'people-list' && (
                <span>People list</span>
              )}
              {effectiveNavigationContext?.source === 'featured' && (
                <span>{featuredTab?.label ?? t('videoPage.featuredVideos')}</span>
              )}
              {effectiveNavigationContext?.source === 'video-list' && (
                <span>{effectiveNavigationContext.listName || t('listDetailPage.videoList')}</span>
              )}
              {(effectiveNavigationContext?.source === 'discovery' || effectiveNavigationContext?.source === 'trending' || effectiveNavigationContext?.source === 'home') && (
                <span className="capitalize">{effectiveNavigationContext.source}</span>
              )}
            </button>
            <Button
              variant="ghost"
              size="icon"
              onClick={handleGoBack}
              className="h-8 w-8"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
        <div className="space-y-6 max-w-xl mx-auto">
          {[1, 2, 3].map((i) => (
            <Card key={i} className="overflow-hidden">
              <div className="flex items-center gap-3 p-4">
                <Skeleton className="h-10 w-10 rounded-2xl" />
                <div className="space-y-2">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-3 w-16" />
                </div>
              </div>
              <Skeleton className="aspect-square w-full" />
              <div className="p-4 space-y-2">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-4/5" />
              </div>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (showFeedMode) {
    return (
      <div className="container py-6">
        <NavigationPrefetcher videos={prefetchVideos} autoPlay={autoPlayEnabled} />
        <PlaybackStateMirror
          playbackRef={playbackRef}
          onInlineActiveChange={autoPlayEnabled ? setAutoPlayActiveVideoId : undefined}
        />
        {/* Header with compilation controls and close button */}
        <div className="sticky top-0 z-20 bg-background/95 backdrop-blur-sm border-b pb-3 mb-4 -mx-4 px-4">
          <div className="flex items-center justify-between gap-2 max-w-xl mx-auto">
            <button
              onClick={handleGoBack}
              className="min-w-0 truncate text-muted-foreground hover:text-foreground transition-colors inline-flex items-center gap-2 text-sm font-medium"
            >
              {effectiveNavigationContext?.source === 'hashtag' && effectiveNavigationContext.hashtag && (
                <>
                  <Hash className="h-4 w-4 shrink-0" />
                  <span className="truncate">#{effectiveNavigationContext.hashtag}</span>
                </>
              )}
              {effectiveNavigationContext?.source === 'profile' && authorName && (
                <>
                  <User className="h-4 w-4 shrink-0" />
                  <span className="truncate">{t('videoPage.authorVideos', { name: authorName })}</span>
                </>
              )}
              {isRestorations && <span className="truncate">{t('recentRestorations.title')}</span>}
              {effectiveNavigationContext?.source === 'search' && (
                <span className="truncate">{effectiveNavigationContext.query ? t('videoPage.searchPrefix', { query: effectiveNavigationContext.query }) : t('videoPage.searchResults')}</span>
              )}
              {effectiveNavigationContext?.source === 'people-list' && (
                <span className="truncate">People list</span>
              )}
              {effectiveNavigationContext?.source === 'featured' && (
                <span className="truncate">{featuredTab?.label ?? t('videoPage.featuredVideos')}</span>
              )}
              {effectiveNavigationContext?.source === 'video-list' && (
                <span className="truncate">{effectiveNavigationContext.listName || t('listDetailPage.videoList')}</span>
              )}
              {(effectiveNavigationContext?.source === 'discovery' || effectiveNavigationContext?.source === 'trending' || effectiveNavigationContext?.source === 'home') && (
                <span className="capitalize truncate">{effectiveNavigationContext.source}</span>
              )}
            </button>
            <div className="flex items-center gap-1.5 shrink-0">
              {prefetchVideos.length > 1 && (
                <>
                  <Button
                    type="button"
                    variant={autoPlayEnabled ? 'default' : 'outline'}
                    size="sm"
                    aria-pressed={autoPlayEnabled}
                    onClick={toggleAutoPlay}
                    className="h-8 gap-1.5 px-2.5 text-xs"
                  >
                    {autoPlayEnabled ? (
                      <Play className="h-3.5 w-3.5" weight="fill" />
                    ) : (
                      <Repeat className="h-3.5 w-3.5" />
                    )}
                    <span>{t('common.autoPlay')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handlePlayAll}
                    className="h-8 gap-1.5 px-2.5 text-xs"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{t('common.playAll')}</span>
                  </Button>
                </>
              )}
              <Button
                variant="ghost"
                size="icon"
                onClick={handleGoBack}
                className="h-8 w-8"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        {isRestorations && restorations.query.isError && (
          <div role="alert" className="mb-4 space-y-3">
            <p>{t(restorations.expired ? 'recentRestorations.expired' : 'profilePage.failedToLoadVideos')}</p>
            <Button variant="outline" onClick={() => {
              if (restorations.expired) navigate(RESTORATIONS_PATH, { replace: true });
              else retryRestorations();
            }}>{t(restorations.expired ? 'recentRestorations.latest' : 'profilePage.tryAgain')}</Button>
          </div>
        )}

        {isFeaturedTabUnavailable && (
          <p className="mb-4 text-center text-sm text-muted-foreground">
            {t('videoPage.featuredTabWrappedDescription')}
          </p>
        )}

        {/* Scrollable video feed - progressive rendering */}
        <InfiniteScroll
          dataLength={scrollDataLength}
          next={showMoreVideos}
          hasMore={hasMoreFeedVideos}
          loader={
            <div className="h-16 flex items-center justify-center">
              <div className="flex items-center gap-3">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
                <span className="text-sm text-muted-foreground">{t('videoPage.loadingMore')}</span>
              </div>
            </div>
          }
          endMessage={
            (videos?.length ?? 0) > 10 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {t('videoPage.allCaughtUp')}
              </p>
            ) : null
          }
          className="space-y-6 max-w-xl mx-auto"
        >
          {visibleVideos.map((video, visibleIndex) => {
            const isCurrentVideo = video.id === videos?.[currentIndex]?.id;
            // Only render current video immediately, others wait until primary is loaded
            const shouldRender = isCurrentVideo || primaryVideoLoaded;
            const shouldPrepareNext = bufferNextCard && visibleIndex === activeVisibleIndex + 1;

            return (
              <div
                key={video.id}
                ref={(node) => {
                  if (node) {
                    cardRefs.current.set(video.id, node);
                  } else {
                    cardRefs.current.delete(video.id);
                  }
                  if (isCurrentVideo) {
                    (initialVideoRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
                  }
                }}
                className="scroll-mt-20"
              >
                {shouldRender ? (
                  <VideoCardWithMetrics
                    video={video}
                    shareUrl={isCurrentVideo ? routeShareUrl : undefined}
                    isPriority={isCurrentVideo}
                    prepareMedia={shouldPrepareNext}
                    loopPlayback={!autoPlayEnabled}
                    onEnterFullscreen={() => handleEnterCardFullscreen(video.id)}
                    onPlaybackStarted={() => handleScrollPlaybackStarted(video.id)}
                    onEnded={autoPlayEnabled ? () => handleInlineAdvance(video.id) : undefined}
                    actions={videoCardActions}
                    showComments={showCommentsForVideo === video.id}
                    navigationContext={effectiveNavigationContext}
                    userInteractions={batchedInteractions.get(video.id)}
                  />
                ) : (
                  // Placeholder skeleton while waiting for primary video to load
                  <Card className="overflow-hidden">
                    <div className="flex items-center gap-3 p-4">
                      <Skeleton className="h-10 w-10 rounded-2xl" />
                      <div className="space-y-2">
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="h-3 w-16" />
                      </div>
                    </div>
                    <Skeleton className="aspect-square w-full" />
                  </Card>
                )}
                {playedVideoId === video.id && <MobileAppLink />}
              </div>
            );
          })}
        </InfiniteScroll>
        {hasMoreFeedVideos && (isRestorations || hiddenRowsInWindow) && (
          <div className="mt-4 flex justify-center">
            <Button type="button" variant="outline" disabled={isFetchingNextFunnelcakePage} onClick={() => void showMoreVideos()}>
              {isFetchingNextFunnelcakePage ? t('videoPage.loadingMore') : t(isRestorations ? 'recentRestorations.more' : 'uiPagination.goToNext')}
            </Button>
          </div>
        )}
      </div>
    );
  }

  // Single video mode: show just the current video with navigation
  return (
    <div className="container py-6">
      <NavigationPrefetcher videos={prefetchVideos} />
      {/* Subtle Navigation Context Info */}
      {context && (
        <div className="mb-4">
          <div className="text-center text-sm">
            {effectiveNavigationContext?.source === 'hashtag' && effectiveNavigationContext.hashtag && (
              <button
                onClick={handleGoBack}
                className="text-muted-foreground hover:text-primary transition-colors inline-flex items-center gap-1 text-xs"
              >
                <Hash className="h-3 w-3" />
                #{effectiveNavigationContext.hashtag}
              </button>
            )}
            {effectiveNavigationContext?.source === 'profile' && authorName && (
              <button
                onClick={handleGoBack}
                className="text-muted-foreground hover:text-primary transition-colors inline-flex items-center gap-1 text-xs"
              >
                <User className="h-3 w-3" />
                {authorName}
              </button>
            )}
            {effectiveNavigationContext?.source === 'search' && (
              <button
                onClick={handleGoBack}
                className="text-muted-foreground hover:text-primary transition-colors text-xs"
              >
                {effectiveNavigationContext.query ? t('videoPage.searchPrefix', { query: effectiveNavigationContext.query }) : t('videoPage.searchResults')}
              </button>
            )}
            {effectiveNavigationContext?.source === 'people-list' && (
              <button
                onClick={handleGoBack}
                className="text-muted-foreground hover:text-primary transition-colors text-xs"
              >
                People list
              </button>
            )}
            {effectiveNavigationContext?.source === 'featured' && (
              <button
                onClick={handleGoBack}
                className="text-muted-foreground hover:text-primary transition-colors text-xs"
              >
                {featuredTab?.label ?? t('videoPage.featuredVideos')}
              </button>
            )}
            {effectiveNavigationContext?.source === 'video-list' && (
              <button
                onClick={handleGoBack}
                className="text-muted-foreground hover:text-primary transition-colors text-xs"
              >
                {effectiveNavigationContext.listName || t('listDetailPage.videoList')}
              </button>
            )}
            {(effectiveNavigationContext?.source === 'discovery' || effectiveNavigationContext?.source === 'trending' || effectiveNavigationContext?.source === 'home') && (
              <button
                onClick={handleGoBack}
                className="text-muted-foreground hover:text-primary transition-colors text-xs"
              >
                {effectiveNavigationContext.source}
              </button>
            )}
          </div>
        </div>
      )}

      {isFeaturedTargetOutOfRange && featuredTab && (
        <div className="mb-4 text-center space-y-3">
          <p className="text-sm text-muted-foreground">
            {t('videoPage.featuredNavigationEndedDescription')}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={handleGoBack}>
            {t('videoPage.backToFeaturedTab', { label: featuredTab.label })}
          </Button>
        </div>
      )}

      {/* Main Content Area with Click Zones */}
      <div className="relative video-navigation-target" tabIndex={0}>
        {/* Left Click Zone - pointer-events-none except for the actual button area */}
        {hasPrevious && (
          <button
            onClick={goToPrevious}
            className="absolute left-0 top-0 w-16 h-full z-10 flex items-center justify-start pl-4 opacity-0 hover:opacity-100 transition-opacity group"
            aria-label={t('videoPage.previousVideoAria')}
          >
            <div className="bg-black/20 text-white px-2 py-1 rounded text-sm opacity-0 group-hover:opacity-100 transition-opacity">
              ←
            </div>
          </button>
        )}

        {/* Right Click Zone - pointer-events-none except for the actual button area */}
        {hasNext && (
          <button
            onClick={goToNext}
            className="absolute right-0 top-0 w-16 h-full z-10 flex items-center justify-end pr-4 opacity-0 hover:opacity-100 transition-opacity group"
            aria-label={t('videoPage.nextVideoAria')}
          >
            <div className="bg-black/20 text-white px-2 py-1 rounded text-sm opacity-0 group-hover:opacity-100 transition-opacity">
              →
            </div>
          </button>
        )}

        {/* Loading State */}
        {isLoading && (
          <div className="max-w-xl mx-auto">
            <Card className="overflow-hidden">
              <div className="flex items-center gap-3 p-4">
                <Skeleton className="h-10 w-10 rounded-2xl" />
                <div className="space-y-2">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-3 w-16" />
                </div>
              </div>
              <Skeleton className="aspect-square w-full" />
              <div className="p-4 space-y-2">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-4/5" />
              </div>
            </Card>
          </div>
        )}

        {/* Video Card */}
        {currentVideo && (
          <VideoCardWithMetrics
            video={currentVideo}
            shareUrl={routeShareUrl}
            isPriority
            maxPlaybackDuration={isRecapPermalink(currentVideo) ? YEAR_IN_REVIEW_MAX_PLAYBACK_SECONDS : undefined}
            onPlaybackStarted={() => handleScrollPlaybackStarted(currentVideo.id)}
            actions={videoCardActions}
            showComments={showCommentsForVideo === currentVideo.id}
            navigationContext={effectiveNavigationContext}
            userInteractions={batchedInteractions.get(currentVideo.id)}
          />
        )}
        {currentVideo && playedVideoId === currentVideo.id && <MobileAppLink />}
      </div>

      {/* A single video has no feed around it, so offer the creator's other loops. */}
      {currentVideo && <MoreFromCreator video={currentVideo} shouldHideVideo={shouldHideVideo} />}

      {/* Navigation Hint */}
      {(hasNext || hasPrevious) && (
        <div className="text-center mt-4">
          <div className="text-xs text-muted-foreground inline-flex items-center gap-3">
            {hasPrevious && (
              <button onClick={goToPrevious} className="hover:underline">
                {t('videoPage.previousArrow')}
              </button>
            )}
            {hasNext && (
              <button onClick={goToNext} className="hover:underline">
                {t('videoPage.nextArrow')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default VideoPage;
