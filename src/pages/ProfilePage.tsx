// ABOUTME: Enhanced profile page with header, stats, video grid, and follow functionality
// ABOUTME: Displays user profile with comprehensive social features and responsive video grid

import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useState, useMemo, useEffect } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { nip19 } from 'nostr-tools';
import type { NostrMetadata } from '@nostrify/nostrify';
import { useHead, useSeoMeta } from '@unhead/react';
import { feedUrls } from '@/lib/feedUrls';
import { dedupeVideos } from '@/lib/funnelcakeTransform';
import { SquaresFour as Grid, List, CircleNotch as Loader2, Play } from '@phosphor-icons/react';
import { PROFILE_SORT_MODES } from '@/lib/constants/sortModes';
import InfiniteScroll from 'react-infinite-scroll-component';
import { ProfileHeader } from '@/components/ProfileHeader';
import { VideoGrid } from '@/components/VideoGrid';
import { VideoFeed } from '@/components/VideoFeed';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EditProfileDialog } from '@/components/EditProfileDialog';
import { FollowListSafetyDialog } from '@/components/FollowListSafetyDialog';
import { useAuthor } from '@/hooks/useAuthor';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { getSubdomainUser } from '@/hooks/useSubdomainUser';
import { useResolveSubdomainPubkey } from '@/hooks/useResolveSubdomainPubkey';
import { useNip05Pubkey } from '@/hooks/useNip05Pubkey';
import { useVideoProvider } from '@/hooks/useVideoProvider';
import { useAgeRestrictedPreference } from '@/hooks/useAgeRestrictedPreference';
import { useContentModeration } from '@/hooks/useModeration';
import { useCompilationFullscreen } from '@/hooks/useCompilationFullscreen';
import { useSubdomainNavigate } from '@/hooks/useSubdomainNavigate';
import { useFunnelcakeProfile } from '@/hooks/useFunnelcakeProfile';
import { useProfileJoinedDate } from '@/hooks/useProfileJoinedDate';
import { useClassicVineArchiveStats } from '@/hooks/useClassicVineArchiveStats';
import {
  useFollowRelationship,
  useFollowUser,
  useUnfollowUser,
  FollowRaceError,
  ContactListUnavailableError,
} from '@/hooks/useFollowRelationship';
import { useFollowListSafetyCheck } from '@/hooks/useFollowListSafetyCheck';
import { PinnedVideosSection } from '@/components/PinnedVideosSection';
import { ProfileListsSection } from '@/components/ProfileListsSection';
import { useLoginDialog } from '@/contexts/LoginDialogContext';
import { toast } from '@/hooks/useToast';
import { debugLog } from '@/lib/debug';
import { useNip05Validation } from '@/hooks/useNip05Validation';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { parseLegacySocials } from '@/lib/legacySocials';
import { buildProfileStats } from '@/lib/profileStats';
import { buildProfileLinkPath } from '@/lib/profileLinks';
import { buildCompilationPlaybackUrl, isCompilationPlayPath } from '@/lib/compilationPlayback';
import type { SortMode } from '@/types/nostr';

export function ProfilePage({ pubkeyOverride, initialMetadata }: { pubkeyOverride?: string; initialMetadata?: NostrMetadata } = {}) {
  const { t } = useTranslation();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const navigate = useSubdomainNavigate();
  const { npub, nip19: nip19Param } = useParams<{ npub?: string; nip19?: string }>();
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortMode, setSortMode] = useState<SortMode | undefined>(
    () => (searchParams.get('sort') === 'top' ? 'top' : undefined),
  );
  const { shouldHideVideo } = useAgeRestrictedPreference();
  const { checkContent } = useContentModeration();
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [safetyDialogOpen, setSafetyDialogOpen] = useState(false);
  const [pendingFollowAction, setPendingFollowAction] = useState<boolean | null>(null);
  const { user: currentUser } = useCurrentUser();

  // Get the identifier from route params, or from subdomain user if rendered at /
  const subdomainUser = getSubdomainUser();
  const resolved = useResolveSubdomainPubkey();
  // Use override from UniversalUserPage if provided (e.g., /u/jacky -> resolved pubkey)
  const identifier = pubkeyOverride
    || npub
    || nip19Param
    || (resolved.isResolved ? resolved.npub : subdomainUser?.npub);

  // Decode npub to get pubkey. Accepts npub1..., 64-char hex, or a NIP-05 (name@domain).
  let pubkey: string | null = null;
  let error: string | null = null;
  const isNip05 = !!identifier && identifier.includes('@');
  const nip05Query = useNip05Pubkey(isNip05 ? identifier : undefined);

  if (identifier) {
    try {
      if (identifier.startsWith('npub1')) {
        const decoded = nip19.decode(identifier);
        if (decoded.type === 'npub') {
          pubkey = decoded.data;
        } else {
          error = t('profilePage.invalidNpub');
        }
      } else if (/^[0-9a-fA-F]{64}$/.test(identifier)) {
        // Valid 64-char hex pubkey
        pubkey = identifier;
      } else if (isNip05) {
        if (nip05Query.data) {
          pubkey = nip05Query.data;
        } else if (nip05Query.isFetched && !nip05Query.data) {
          error = t('profilePage.couldNotResolveNip05', { identifier });
        }
      } else {
        error = t('profilePage.invalidIdentifier');
      }
    } catch {
      error = t('profilePage.invalidNpub');
    }
  } else {
    error = t('profilePage.noIdentifier');
  }

  // Fetch profile data from Funnelcake REST API (fast) - includes profile metadata AND stats
  const { data: funnelcakeProfile, isLoading: funnelcakeLoading } = useFunnelcakeProfile(pubkey || '', !!pubkey);

  // Fetch profile data from Nostr relays (slower, but more authoritative)
  const { data: authorData, isLoading: authorLoading } = useAuthor(pubkey || '', { initialMetadata });

  // Fetch videos for profile using Funnelcake (fast, includes cached author data)
  const {
    data: videosData,
    isLoading: videosLoading,
    isFetchingNextPage,
    error: videosError,
    fetchNextPage,
    hasNextPage,
    fetchedCount,
  } = useVideoProvider({
    feedType: 'profile',
    sortMode,
    pubkey: pubkey || '',
    enabled: !!pubkey,
  });
  // Deduplicate videos by pubkey:kind:d-tag (addressable event key)
  // The API may return duplicate rows for the same video
  const videos = useMemo(() => {
    const all = videosData?.pages?.flatMap(p => p.videos) ?? [];
    return dedupeVideos(all, video => `${video.pubkey}:${video.kind}:${video.vineId || video.id}`);
  }, [videosData]);

  // The grid shows every clip, but Play all skips what the viewer muted, as
  // VideoFeed's compilation does in the list view.
  const compilationVideos = useMemo(
    () => videos.filter(video => !shouldHideVideo(video) && !checkContent({
      pubkey: video.pubkey,
      eventId: video.id,
      hashtags: video.hashtags,
      text: video.content,
    }).shouldFilter),
    [checkContent, shouldHideVideo, videos],
  );
  const currentSurface = `${location.pathname}${location.search}`;
  const compilationUrl = compilationVideos.length > 0
    ? buildCompilationPlaybackUrl(currentSurface, {
        start: 0,
        extraParams: {
          sort: sortMode,
        },
      })
    : null;

  useCompilationFullscreen({
    videos: compilationVideos,
    fetchNextPage,
    hasNextPage: hasNextPage ?? false,
    isFetchingNextPage,
    pageProgress: videosData?.pages.length,
    enabled: viewMode === 'grid' && !!pubkey,
  });

  // Data source priority:
  // 1. Funnelcake (fast REST API) - use if available
  // 2. Nostr relays (WebSocket) - fallback for users not in Funnelcake
  const nostrMeta = authorData?.metadata;
  const fcMeta = funnelcakeProfile;
  const isOwnProfile = currentUser?.pubkey === pubkey;
  const pickMetadataField = <T,>(nostrValue: T | undefined, funnelcakeValue: T | undefined): T | undefined => (
    isOwnProfile
      ? (nostrValue || funnelcakeValue)
      : (funnelcakeValue || nostrValue)
  );

  // Check if we have a real name from either source
  const hasNameFromFunnelcake = !!(fcMeta?.display_name || fcMeta?.name);
  const hasNameFromNostr = !!(nostrMeta?.display_name || nostrMeta?.name);

  // Still loading name if: no name from either source AND either query is still in progress
  const stillLoadingName = !hasNameFromFunnelcake && !hasNameFromNostr && (funnelcakeLoading || authorLoading);

  // Build metadata object:
  // - own profile: prefer Nostr immediately so edits show up without REST lag
  // - other profiles: prefer Funnelcake first for fast cached reads
  const metadata = {
    display_name: pickMetadataField(nostrMeta?.display_name, fcMeta?.display_name),
    name: pickMetadataField(nostrMeta?.name, fcMeta?.name),
    picture: pickMetadataField(nostrMeta?.picture, fcMeta?.picture) || '/user-avatar.png',
    about: pickMetadataField(nostrMeta?.about, fcMeta?.about),
    banner: pickMetadataField(nostrMeta?.banner, fcMeta?.banner),
    nip05: pickMetadataField(nostrMeta?.nip05, fcMeta?.nip05),
    website: pickMetadataField(nostrMeta?.website, fcMeta?.website),
    lud16: pickMetadataField(nostrMeta?.lud16, fcMeta?.lud16),
    lud06: pickMetadataField(nostrMeta?.lud06, fcMeta?.lud06),
    // Flag to indicate name is still loading (used by ProfileHeader)
    _stillLoadingName: stillLoadingName,
  };

  // Rewrite the URL to the vanity /u/:username form when the user has a
  // verified divine.video NIP-05 and we're already on the apex domain.
  const nip05 = metadata.nip05;
  const nip05Validation = useNip05Validation(
    !subdomainUser ? nip05 : undefined,
    pubkey || '',
  );
  useEffect(() => {
    if (import.meta.env.DEV) return;
    if (subdomainUser) return;
    if (!nip05) return;
    if (!nip05Validation.isValid) return;

    const friendlyPath = buildProfileLinkPath({ pubkey: pubkey || '', nip05, fallbackRoute: 'profile' });
    if (!friendlyPath.startsWith('/u/')) return;

    const { pathname, search, hash } = window.location;
    const playSuffix = isCompilationPlayPath(pathname) ? '/play' : '';
    const nextPath = `${friendlyPath}${playSuffix}`;
    if (pathname === nextPath) return;
    if (pathname.startsWith('/u/')) return;
    if (!pathname.startsWith('/profile/')) return;

    debugLog('[ProfilePage] Rewriting URL to vanity form:', nextPath);
    // Keep the already-loaded profile mounted; a router navigation would remount
    // through UniversalUserPage and repeat the same lookup.
    window.history.replaceState(null, '', `${nextPath}${search}${hash}`);
  }, [nip05, subdomainUser, nip05Validation.isValid, pubkey]);

  // Use actual loaded video count once all pages are loaded (API video_count may be inflated by dups)
  const allLoaded = !hasNextPage && videos.length > 0;
  const totalVideoCount = funnelcakeProfile?.video_count ?? videos.length;
  const hasLoadedClassicVideo = videos.some((video) => video.isVineMigrated);
  const profileRulesOutClassicArchive =
    funnelcakeProfile != null
    && funnelcakeProfile.archived_loops === 0
    && !hasLoadedClassicVideo;
  const joinedDateQuery = useProfileJoinedDate(pubkey || '', {
    videos,
    totalVideoCount,
    allVideosLoaded: allLoaded,
    firstActivity: funnelcakeProfile?.first_activity,
    hasNoClassicArchive: profileRulesOutClassicArchive,
    enabled: !!pubkey && !funnelcakeLoading,
  });
  const hasServerArchivedLoops =
    typeof funnelcakeProfile?.archived_loops === 'number'
    && Number.isFinite(funnelcakeProfile.archived_loops)
    && funnelcakeProfile.archived_loops > 0;
  const archiveStatsQuery = useClassicVineArchiveStats(
    pubkey || '',
    !!pubkey
    && !funnelcakeLoading
    && !profileRulesOutClassicArchive
    && (videos.length > 0 || (funnelcakeProfile?.video_count ?? 0) > 0),
    // When GET /api/users/{pubkey} already supplies the uncapped archived_loops
    // total, we only need classicVineCount from the scan and can safely drop
    // raw event tags via view=compact.
    { compact: hasServerArchivedLoops }
  );
  const stats = useMemo(() => buildProfileStats({
    funnelcakeProfile,
    loadedVideos: videos,
    archiveStats: archiveStatsQuery.data,
    joinedDate: joinedDateQuery.data ?? null,
    joinedDateLoading: funnelcakeLoading || joinedDateQuery.isLoading,
    hasNextPage,
  }), [
    archiveStatsQuery.data,
    funnelcakeLoading,
    funnelcakeProfile,
    hasNextPage,
    joinedDateQuery.data,
    joinedDateQuery.isLoading,
    videos,
  ]);
  const statsLoading = funnelcakeLoading;
  const legacySocials = useMemo(() => (
    stats.isClassicViner
      ? parseLegacySocials({
          displayName: metadata.display_name,
          name: metadata.name,
          about: metadata.about,
          website: metadata.website,
        })
      : []
  ), [
    metadata.about,
    metadata.display_name,
    metadata.name,
    metadata.website,
    stats.isClassicViner,
  ]);

  // Follow relationship data
  const { data: followData, isLoading: followLoading } = useFollowRelationship(pubkey || '');
  const { mutateAsync: followUser, isPending: isFollowing } = useFollowUser();
  const { mutateAsync: unfollowUser, isPending: isUnfollowing } = useUnfollowUser();
  const { openLoginDialog } = useLoginDialog();

  // Safety check for follow list
  const { data: safetyCheck } = useFollowListSafetyCheck(
    currentUser?.pubkey,
    !!currentUser?.pubkey // Only check if user is logged in
  );

  const displayName = pubkey
    ? resolveDisplayName(metadata, pubkey)
    : t('profilePage.defaultUser');

  // RSS auto-discovery link for feed readers
  const profileNpub = pubkey ? nip19.npubEncode(pubkey) : '';
  useHead({
    link: profileNpub ? [
      {
        rel: 'alternate',
        type: 'application/rss+xml',
        title: t('profilePage.rssFeedTitle', { name: displayName }),
        href: feedUrls.userVideos(profileNpub),
      },
    ] : [],
  });

  // Dynamic SEO meta tags for social sharing
  useSeoMeta({
    title: t('profilePage.seoTitle', { name: displayName }),
    description: metadata?.about || t('profilePage.seoDescription', { name: displayName }),
    ogTitle: t('profilePage.seoOgTitle', { name: displayName }),
    ogDescription: metadata?.about || t('profilePage.seoDescription', { name: displayName }),
    ogImage: metadata?.picture || '/app_icon.avif',
    ogType: 'profile',
    twitterCard: 'summary',
    twitterTitle: t('profilePage.seoTitle', { name: displayName }),
    twitterDescription: metadata?.about || t('profilePage.seoDescription', { name: displayName }),
    twitterImage: metadata?.picture || '/app_icon.avif',
  });

  usePageContentReady(
    (isNip05 && nip05Query.isLoading) || resolved.isSearching || (!fcMeta && (authorLoading || funnelcakeLoading)) || videosLoading
      ? null : error || videosError || !pubkey ? 'error' : 'ready'
  );

  // Show spinner while resolving a NIP-05 identifier in the URL
  if (isNip05 && nip05Query.isLoading) {
    return (
      <div className="container mx-auto px-4 py-6">
        <div className="max-w-4xl mx-auto flex items-center justify-center py-12">
          <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  // Show spinner while resolving stale subdomain mapping
  if (resolved.isSearching && subdomainUser?.nip05Stale) {
    return (
      <div className="container mx-auto px-4 py-6">
        <div className="max-w-4xl mx-auto flex items-center justify-center py-12">
          <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  if (error || !pubkey) {
    return (
      <div className="container mx-auto px-4 py-6">
        <div className="max-w-4xl mx-auto">
          <Card>
            <CardContent className="py-12 text-center">
              <h2 className="text-xl font-semibold mb-4">{t('profilePage.invalidProfileTitle')}</h2>
              <p className="text-muted-foreground">
                {error || t('profilePage.unableToLoad')}
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // Handle follow/unfollow
  const handleFollowToggle = async (shouldFollow: boolean) => {
    if (!currentUser) {
      openLoginDialog();
      return;
    }

    debugLog('[ProfilePage] ========================================');
    debugLog('[ProfilePage] Follow toggle clicked');
    debugLog('[ProfilePage] Should follow?', shouldFollow);
    debugLog('[ProfilePage] Safety check data:', safetyCheck);
    debugLog('[ProfilePage] ========================================');

    // Check if we need to show safety warning
    if (shouldFollow && safetyCheck?.needsWarning) {
      debugLog('[ProfilePage] ⚠️  Safety check triggered - showing warning dialog');
      setPendingFollowAction(true);
      setSafetyDialogOpen(true);
      return;
    }

    debugLog('[ProfilePage] ✅ No safety warning needed, proceeding with follow');

    // Proceed with follow/unfollow action
    await executeFollowAction(shouldFollow);
  };

  // Execute the actual follow/unfollow action
  const executeFollowAction = async (shouldFollow: boolean) => {
    try {
      if (shouldFollow) {
        await followUser({
          targetPubkey: pubkey,
          currentContactList: followData?.contactListEvent || null,
          targetDisplayName: displayName,
        });
      } else {
        await unfollowUser({
          targetPubkey: pubkey,
          currentContactList: followData?.contactListEvent || null,
        });
      }
    } catch (error) {
      if (error instanceof FollowRaceError || error instanceof ContactListUnavailableError) {
        debugLog('[ProfilePage] Handled follow status guard error:', error);
      } else {
        console.error('Failed to update follow status:', error);
      }
      if (!(error instanceof FollowRaceError)) {
        // Suppress the stale-UI follow race because the user is already in the desired state.
        const message = error instanceof Error && !(error instanceof ContactListUnavailableError)
          ? error.message
          : '';
        toast({
          title: t('profilePage.followErrorTitle'),
          description: message || t('profilePage.followErrorDescription'),
          variant: "destructive",
        });
      }
    }
  };

  // Handle safety dialog confirmation
  const handleSafetyConfirm = async () => {
    setSafetyDialogOpen(false);
    if (pendingFollowAction !== null) {
      await executeFollowAction(pendingFollowAction);
      setPendingFollowAction(null);
    }
  };

  // Handle safety dialog cancellation
  const handleSafetyCancel = () => {
    setSafetyDialogOpen(false);
    setPendingFollowAction(null);
  };

  return (
    <div className="container mx-auto px-4 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Profile Header */}
        <ProfileHeader
          pubkey={pubkey}
          metadata={metadata}
          stats={stats}
          legacySocials={legacySocials}
          isOwnProfile={isOwnProfile}
          isFollowing={followData?.isFollowing || false}
          onFollowToggle={handleFollowToggle}
          onEditProfile={() => setEditProfileOpen(true)}
          isLoading={statsLoading || followLoading || isFollowing || isUnfollowing}
        />

        {/* Edit Profile Dialog */}
        {isOwnProfile && (
          <EditProfileDialog
            open={editProfileOpen}
            onOpenChange={setEditProfileOpen}
          />
        )}

        {/* Follow List Safety Dialog */}
        <FollowListSafetyDialog
          open={safetyDialogOpen}
          onConfirm={handleSafetyConfirm}
          onCancel={handleSafetyCancel}
          targetUserName={displayName}
        />

        {/* Pinned Videos */}
        <PinnedVideosSection pubkey={pubkey} isOwnProfile={isOwnProfile} />

        {/* Public Lists */}
        <ProfileListsSection pubkey={pubkey} />

        {/* Content Section */}
        <div className="space-y-4">
          {/* View Mode Toggle + Sort */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold">{t('profilePage.videosHeading')}</h2>
              <p className="text-muted-foreground text-sm">
                {videosLoading
                  ? t('profilePage.loadingFrom', { name: displayName })
                  : t('profilePage.videosCountFrom', { count: stats.videosCount, name: displayName })}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {viewMode === 'grid' && compilationUrl && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => navigate(compilationUrl, { ownerPubkey: pubkey })}
                  className="gap-1.5"
                >
                  <Play className="h-4 w-4" weight="fill" />
                  {t('common.playAll')}
                </Button>
              )}
              {/* Sort Mode */}
              <div className="flex items-center gap-1">
                {PROFILE_SORT_MODES.map(mode => {
                  const ModeIcon = mode.icon;
                  const isSelected = sortMode === mode.value;
                  return (
                    <button
                      key={mode.label}
                      onClick={() => setSortMode(mode.value as SortMode)}
                      className={`
                        flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-all
                        ${isSelected
                          ? 'bg-primary text-primary-foreground shadow-sm'
                          : 'bg-brand-light-green dark:bg-brand-dark-green hover:bg-muted text-muted-foreground hover:text-foreground'
                        }
                      `}
                      data-testid={`sort-${mode.label.toLowerCase().replace(' ', '-')}`}
                    >
                      <ModeIcon className="h-3.5 w-3.5" />
                      <span>{mode.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* View Mode */}
              <div className="flex items-center gap-1 border-l pl-3">
                <Button
                  variant={viewMode === 'grid' ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setViewMode('grid')}
                  aria-label="Grid view"
                  data-testid="grid-view-button"
                >
                  <Grid className="w-4 h-4" />
                </Button>
                <Button
                  variant={viewMode === 'list' ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setViewMode('list')}
                  aria-label="List view"
                  data-testid="list-view-button"
                >
                  <List className="w-4 h-4" />
                </Button>
              </div>
            </div>
          </div>

          {/* Videos Display */}
          {videosLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
            </div>
          ) : videosError ? (
            <Card className="border-destructive">
              <CardContent className="py-12 text-center">
                <p className="text-destructive mb-4">{t('profilePage.failedToLoadVideos')}</p>
                <Button variant="outline" onClick={() => window.location.reload()}>
                  {t('profilePage.tryAgain')}
                </Button>
              </CardContent>
            </Card>
          ) : viewMode === 'grid' ? (
            <InfiniteScroll
              // Fetched rows, not rendered ones: a page that dedupes away or is
              // entirely blocked authors leaves the rendered length unchanged,
              // and the scroll trigger only re-arms when this value moves.
              dataLength={fetchedCount}
              next={fetchNextPage}
              hasMore={hasNextPage ?? false}
              loader={
                <div className="h-16 flex items-center justify-center col-span-full">
                  <div className="flex items-center gap-3">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                    <span className="text-sm text-muted-foreground">{t('profilePage.loadingMore')}</span>
                  </div>
                </div>
              }
              endMessage={
                videos.length > 10 ? (
                  <div className="py-8 text-center text-sm text-muted-foreground col-span-full">
                    <p>{t('profilePage.allSeen', { count: stats.videosCount })}</p>
                  </div>
                ) : null
              }
            >
              <VideoGrid
                prioritizeFirstThumbnail
                videos={videos || []}
                onLoadMore={hasNextPage ? () => void fetchNextPage() : undefined}
                isLoadingMore={isFetchingNextPage}
                loading={videosLoading}
                className="min-h-[200px]"
                navigationContext={{
                  source: 'profile',
                  pubkey: pubkey || undefined,
                }}
              />
            </InfiniteScroll>
          ) : (
            <VideoFeed
              feedType="profile"
              sortMode={sortMode}
              pubkey={pubkey}
              data-testid="video-feed-profile"
              data-profile-testid={`feed-profile-${identifier}`}
              className="space-y-6"
            />
          )}
        </div>
      </div>
    </div>
  );
}

export default ProfilePage;
