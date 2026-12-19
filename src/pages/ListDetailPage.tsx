// ABOUTME: Page component for viewing individual video lists
// ABOUTME: Shows list details, videos in the list, and allows editing for list owners

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAuthor } from '@/hooks/useAuthor';
import { useCompilationFullscreen } from '@/hooks/useCompilationFullscreen';
import { useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import { useSubdomainNavigate } from '@/hooks/useSubdomainNavigate';
import { useRemoveVideoFromList, useDeleteVideoList } from '@/hooks/useVideoLists';
import { getRecentPublishedSeries } from '@/hooks/useSeriesMutations';
import { latestEvent } from '@/lib/nostrEvents';
import { parseVideoListFromEvent, videoListMemberKey, type PlayOrder, type VideoList } from '@/lib/parseVideoListFromEvent';
import {
  buildSeriesCoordinate,
  filterSeriesEpisodes,
  getSeriesEpisodeCoordinates,
  isSeriesList,
} from '@/lib/series';
import {
  getLatestObservedSeriesRevision,
  getLocalSeriesDeletedAt,
  isNewerSeriesRevision,
  isObservedSeriesSnapshotDeleted,
  isSeriesEventDeleted,
  recordObservedSeriesRevision,
} from '@/lib/seriesDiscoveryCache';
import { EditListDialog } from '@/components/EditListDialog';
import { DeleteListDialog } from '@/components/DeleteListDialog';
import { ManageSeriesEpisodesDialog } from '@/components/series/ManageSeriesEpisodesDialog';
import { VideoGrid } from '@/components/VideoGrid';
import { AgeRestrictedPreferenceCard } from '@/components/AgeRestrictedPreferenceCard';
import { useAgeRestrictedPreference } from '@/hooks/useAgeRestrictedPreference';
import { useContentModeration } from '@/hooks/useModeration';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ArrowLeft, FilmStrip, List, VideoCamera as Video, Clock, PencilSimple as Edit, ShareNetwork as Share2, Users, Shuffle, ArrowsDownUp as ArrowUpDown, DotsThreeVertical as MoreVertical, Trash as Trash2, Play } from '@phosphor-icons/react';
import { genUserName } from '@/lib/genUserName';
import { formatDistanceToNow } from '@/lib/dateFormat';
import { useToast } from '@/hooks/useToast';
import { useShare } from '@/hooks/useShare';
import { useAppContext } from '@/hooks/useAppContext';
import { getListShareData } from '@/lib/shareUtils';
import { getSafeProfileImage } from '@/lib/imageUtils';
import { buildProfileLinkPath } from '@/lib/profileLinks';
import { getEventLookupRelayUrls } from '@/config/relays';
import { fetchListVideos } from '@/lib/listVideos';
import { resolveListPermissions } from '@/lib/listPermissions';
import { buildCompilationPlaybackUrl, parseCompilationPlaybackParams } from '@/lib/compilationPlayback';

const PlayOrderIcon = ({ order }: { order?: PlayOrder }) => {
  switch (order) {
    case 'shuffle':
      return <Shuffle className="h-4 w-4" />;
    case 'reverse':
      return <ArrowUpDown className="h-4 w-4" />;
    case 'manual':
      return <List className="h-4 w-4" />;
    default:
      return <Clock className="h-4 w-4" />;
  }
};

const PlayOrderLabel = ({ order }: { order?: PlayOrder }) => {
  const { t } = useTranslation();
  switch (order) {
    case 'shuffle':
      return t('listDetailPage.playOrderShuffle');
    case 'reverse':
      return t('listDetailPage.playOrderReverse');
    case 'manual':
      return t('listDetailPage.playOrderManual');
    default:
      return t('listDetailPage.playOrderChronological');
  }
};

function getReadableAuthorName(profileName: string | undefined, pubkey: string): string {
  const trimmedName = profileName?.trim();
  if (trimmedName && !/^[0-9a-f]{64}$/i.test(trimmedName)) {
    return trimmedName;
  }

  return genUserName(pubkey);
}

function isNewerListSnapshot(candidate: VideoList, existing: VideoList): boolean {
  if (candidate.createdAt !== existing.createdAt) {
    return candidate.createdAt > existing.createdAt;
  }
  if (candidate.eventId && existing.eventId) {
    return candidate.eventId < existing.eventId;
  }
  return false;
}

function isSameListSnapshot(a: VideoList, b: VideoList): boolean {
  if (
    a.id !== b.id
    || a.pubkey !== b.pubkey
    || a.createdAt !== b.createdAt
    || isSeriesList(a) !== isSeriesList(b)
    || a.members.length !== b.members.length
  ) {
    return false;
  }
  for (let i = 0; i < a.members.length; i += 1) {
    if (a.members[i].type !== b.members[i].type || a.members[i].value !== b.members[i].value) {
      return false;
    }
  }
  return true;
}

export default function ListDetailPage() {
  const { shouldHideVideo } = useAgeRestrictedPreference();
  const { checkContent } = useContentModeration();
  const { t } = useTranslation();
  const { pubkey, listId } = useParams<{ pubkey: string; listId: string }>();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const navigate = useSubdomainNavigate();
  const { enterFullscreen } = useFullscreenFeed();
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const { config } = useAppContext();
  const listLookupRelays = getEventLookupRelayUrls({
    configuredRelayUrls: [
      ...(config.relayUrls || [config.relayUrl]),
      ...(config.customRelayUrls ?? []),
    ],
    disabledRelayUrls: config.disabledPresetUrls,
  });
  const listLookupRelayKey = listLookupRelays.join(',');
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const { share } = useShare();
  const removeVideo = useRemoveVideoFromList();
  const deleteList = useDeleteVideoList();
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showManageEpisodesDialog, setShowManageEpisodesDialog] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const listOwnerPubkey = pubkey || undefined;
  const deletedAt = pubkey && listId ? getLocalSeriesDeletedAt(buildSeriesCoordinate(pubkey, listId)) : undefined;
  const routeInitialList = (location.state as { initialList?: VideoList } | null)?.initialList;
  const matchingInitialList = (
    routeInitialList
    && pubkey
    && listId
    && routeInitialList.pubkey.toLowerCase() === pubkey.toLowerCase()
    && routeInitialList.id === listId
    && (deletedAt === undefined || routeInitialList.createdAt > deletedAt)
    && (!routeInitialList.eventId || !isSeriesEventDeleted(pubkey, routeInitialList.eventId))
  )
    ? routeInitialList
    : undefined;

  const handleDeleteList = async () => {
    if (!list || !listOwnerPubkey) return;
    setIsDeleting(true);
    try {
      await deleteList.mutateAsync({ listId: list.id, ownerPubkey: listOwnerPubkey, isSeries: isSeriesList(list) });
      toast({
        title: t('listDetailPage.listDeletedTitle'),
        description: t('listDetailPage.listDeletedDescription', { name: list.name }),
      });
      setShowDeleteDialog(false);
      navigate('/lists');
    } catch (error) {
      toast({
        title: t('listDetailPage.errorTitle'),
        description: error instanceof Error ? error.message : t('listDetailPage.deleteFailedDescription'),
        variant: 'destructive',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const routeKey = pubkey && listId ? `${pubkey}:${listId}` : null;
  // Carry the authoritative owner revision observed by the display read separately from
  // collaborator content so owner conversions are never lost when a collaborator wins display.
  const [displayOwnerSnapshot, setDisplayOwnerSnapshot] = useState<{ key: string; list: VideoList } | null>(null);

  // Fetch list details
  const {
    data: rawList,
    isLoading: listLoading,
    isFetching: listFetching,
    isError: listError,
    isFetchedAfterMount: listFetchedAfterMount,
    dataUpdatedAt: listDataUpdatedAt,
    errorUpdatedAt: listErrorUpdatedAt,
    refetch: refetchList,
  } = useQuery({
    queryKey: ['list-detail', pubkey, listId, listLookupRelayKey],
    queryFn: async (context) => {
      if (!pubkey || !listId) throw new Error(t('listDetailPage.invalidParamsError'));

      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(5000)
      ]);

      const ownerEvents = await nostr.query([{
        kinds: [30005],
        authors: [pubkey],
        '#d': [listId],
        limit: 1
      }], {
        signal,
        relays: listLookupRelays,
      });

      const coord = buildSeriesCoordinate(pubkey, listId);
      const localDeletedAt = getLocalSeriesDeletedAt(coord);
      const survivingOwnerEvents = ownerEvents.filter((event) => {
        const markedSeries = event.tags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
        recordObservedSeriesRevision(coord, event.pubkey, event.id, event.created_at, markedSeries);
        if (isSeriesEventDeleted(event.pubkey, event.id)) return false;
        return localDeletedAt === undefined || event.created_at > localDeletedAt;
      });
      const recentCandidate = getRecentPublishedSeries(pubkey, listId);
      const recentLocal = recentCandidate
        && (localDeletedAt === undefined || recentCandidate.createdAt > localDeletedAt)
        && (!recentCandidate.eventId || !isSeriesEventDeleted(pubkey, recentCandidate.eventId))
        ? recentCandidate
        : undefined;

      if (survivingOwnerEvents.length === 0) {
        const fallbackList = recentLocal
          && (!matchingInitialList || recentLocal.createdAt >= matchingInitialList.createdAt)
          ? recentLocal
          : matchingInitialList;
        if (fallbackList) {
          return fallbackList;
        }
        if (routeKey) {
          setDisplayOwnerSnapshot((prev) => (prev?.key === routeKey ? null : prev));
        }
        throw new Error(t('listDetailPage.notFoundError'));
      }

      const ownerEvent = latestEvent(survivingOwnerEvents);
      const ownerList = ownerEvent && parseVideoListFromEvent(ownerEvent);
      if (!ownerList || (deletedAt !== undefined && ownerList.createdAt <= deletedAt)
        || (ownerList.eventId && isSeriesEventDeleted(pubkey, ownerList.eventId))) {
        throw new Error(t('listDetailPage.notFoundError'));
      }
      // Retain owner evidence immediately before participant lookup so a failed participant read
      // never loses a newer owner conversion or revision.
      if (routeKey) {
        setDisplayOwnerSnapshot({ key: routeKey, list: ownerList });
      }

      if (
        isSeriesList(ownerList) ||
        !ownerList.isCollaborative ||
        !ownerList.allowedCollaborators ||
        ownerList.allowedCollaborators.length === 0
      ) {
        if (isSeriesList(ownerList) && recentLocal && recentLocal.createdAt > ownerList.createdAt) {
          return recentLocal;
        }
        return ownerList;
      }

      let reconciliationComplete = true;
      const queryParticipantsStrictWithDisplayFallback = async (authors: string[]) => {
        const filter = [{
          kinds: [30005],
          authors,
          '#d': [listId],
          limit: 50,
        }];
        try {
          return await nostr.query(filter, {
            signal,
            relays: listLookupRelays,
            requireComplete: true,
          } as Parameters<typeof nostr.query>[1]);
        } catch {
          reconciliationComplete = false;
          if (context.signal.aborted) {
            return [];
          }
          try {
            const fallbackSignal = signal.aborted
              ? AbortSignal.any([context.signal, AbortSignal.timeout(1500)])
              : signal;
            return await nostr.query(filter, {
              signal: fallbackSignal,
              relays: listLookupRelays,
            });
          } catch {
            return [];
          }
        }
      };

      const participantPubkeys = Array.from(new Set([pubkey, ...ownerList.allowedCollaborators]));
      const participantEvents = await queryParticipantsStrictWithDisplayFallback(participantPubkeys);

      const reconcileOwnerEvents = (extraEvents: typeof participantEvents) => {
        const latestLocalDeletedAt = getLocalSeriesDeletedAt(coord);
        const rawOwnerEvents = [
          ...survivingOwnerEvents,
          ...extraEvents.filter((event) => (
            event.kind === 30005
            && event.pubkey.toLowerCase() === pubkey.toLowerCase()
            && event.tags.find((tag) => tag[0] === 'd')?.[1] === listId
          )),
        ];
        for (const event of rawOwnerEvents) {
          const markedSeries = event.tags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
          recordObservedSeriesRevision(coord, event.pubkey, event.id, event.created_at, markedSeries);
        }
        const surviving = rawOwnerEvents.filter((event) => (
          !isSeriesEventDeleted(event.pubkey, event.id)
          && !isObservedSeriesSnapshotDeleted(coord, event.pubkey, event.created_at, event.id)
          && (latestLocalDeletedAt === undefined || event.created_at > latestLocalDeletedAt)
        ));
        const winningEvent = latestEvent(surviving);
        return winningEvent && parseVideoListFromEvent(winningEvent);
      };

      // Re-resolve the owner's winning revision across owner and participant reads so a
      // participant revision can never displace a newer owner-authored marked series, revoked
      // collaboration, or owner deletion, and keep querying newly authorized collaborators
      // discovered in follow-up owner revisions within the existing deadline.
      const MAX_COLLABORATOR_EXPANSION_ROUNDS = 5;
      const queriedParticipantSet = new Set(participantPubkeys.map((pk) => pk.toLowerCase()));
      let allParticipantEvents = participantEvents;
      let authoritativeOwnerList = reconcileOwnerEvents(allParticipantEvents);
      let expansionRounds = 0;

      while (true) {
        if (!authoritativeOwnerList) {
          if (routeKey) {
            setDisplayOwnerSnapshot((prev) => (prev?.key === routeKey ? null : prev));
          }
          throw new Error(t('listDetailPage.notFoundError'));
        }
        if (routeKey) {
          setDisplayOwnerSnapshot({ key: routeKey, list: authoritativeOwnerList });
        }
        if (
          isSeriesList(authoritativeOwnerList)
          || !authoritativeOwnerList.isCollaborative
          || !authoritativeOwnerList.allowedCollaborators
          || authoritativeOwnerList.allowedCollaborators.length === 0
        ) {
          return {
            ...authoritativeOwnerList,
            compilationReconciled: reconciliationComplete,
          } as VideoList & { authorizingOwner?: VideoList; compilationReconciled?: boolean };
        }

        const missingCollaborators = authoritativeOwnerList.allowedCollaborators.filter(
          (pk) => !queriedParticipantSet.has(pk.toLowerCase()),
        );
        if (missingCollaborators.length === 0) {
          break;
        }
        if (expansionRounds >= MAX_COLLABORATOR_EXPANSION_ROUNDS) {
          reconciliationComplete = false;
          break;
        }
        expansionRounds += 1;
        for (const pk of missingCollaborators) {
          queriedParticipantSet.add(pk.toLowerCase());
        }
        const extraEvents = await queryParticipantsStrictWithDisplayFallback(
          Array.from(new Set([pubkey, ...missingCollaborators])),
        );
        allParticipantEvents = [...allParticipantEvents, ...extraEvents];
        authoritativeOwnerList = reconcileOwnerEvents(allParticipantEvents);
        if (!reconciliationComplete) {
          break;
        }
      }

      if (!authoritativeOwnerList) {
        if (routeKey) {
          setDisplayOwnerSnapshot((prev) => (prev?.key === routeKey ? null : prev));
        }
        throw new Error(t('listDetailPage.notFoundError'));
      }

      const allowedCollaborators = new Set(
        (authoritativeOwnerList.allowedCollaborators ?? []).map((pk) => pk.toLowerCase()),
      );
      const ownerLower = pubkey.toLowerCase();
      const collaboratorCandidates = allParticipantEvents
        .map(parseVideoListFromEvent)
        .filter((candidate): candidate is VideoList => (
          candidate !== null
          && candidate.pubkey.toLowerCase() !== ownerLower
          && allowedCollaborators.has(candidate.pubkey.toLowerCase())
          && !isSeriesList(candidate)
          && !isObservedSeriesSnapshotDeleted(
            buildSeriesCoordinate(candidate.pubkey, listId),
            candidate.pubkey,
            candidate.createdAt,
            candidate.eventId,
          )
        ));
      const latestList = [authoritativeOwnerList, ...collaboratorCandidates]
        .reduce((winner, candidate) => (isNewerListSnapshot(candidate, winner) ? candidate : winner));

      if (latestList !== authoritativeOwnerList) {
        return {
          ...latestList,
          isCollaborative: authoritativeOwnerList.isCollaborative,
          allowedCollaborators: authoritativeOwnerList.allowedCollaborators,
          authorizingOwner: authoritativeOwnerList,
          compilationReconciled: reconciliationComplete,
        } as VideoList & { authorizingOwner?: VideoList; compilationReconciled?: boolean };
      }
      return {
        ...authoritativeOwnerList,
        compilationReconciled: reconciliationComplete,
      } as VideoList & { authorizingOwner?: VideoList; compilationReconciled?: boolean };
    },
    initialData: matchingInitialList,
    initialDataUpdatedAt: 0,
    enabled: !!pubkey && !!listId
  });

  // Support deep-linking directly to a 0-based list member index (`?play=2`)
  // or exact episode coordinate (`?episode=34236:<owner>:<dTag>`). Preserve
  // exact d-tag whitespace and stay on the grid if unavailable or unverified.
  const rawPlayIndex = searchParams.get('play');
  const rawEpisodeParam = searchParams.get('episode');
  const urlEpisodeCoordinate = rawEpisodeParam && rawEpisodeParam.length > 0 ? rawEpisodeParam : undefined;
  const preferredEpisodeCoordinate = urlEpisodeCoordinate
    ?? (location.state as { seriesEpisodeCoordinate?: string } | null)?.seriesEpisodeCoordinate;

  // Coordinate-driven autoplay requires a complete post-mount owner + deletion relay read
  // so a stalled primary + stale backup can never autoplay a removed/converted episode,
  // while the page's main list query stays permissive so the grid still renders.
  const {
    data: verifiedCoordinateList,
    isFetching: coordinateVerifyFetching,
    isError: coordinateVerifyError,
    isPaused: coordinateVerifyPaused,
    isFetchedAfterMount: coordinateVerifyFetchedAfterMount,
    dataUpdatedAt: coordinateVerifyDataUpdatedAt,
    errorUpdatedAt: coordinateVerifyErrorUpdatedAt,
  } = useQuery({
    queryKey: ['list-detail-coordinate-verify', pubkey, listId, listLookupRelayKey, preferredEpisodeCoordinate],
    queryFn: async (context) => {
      if (!pubkey || !listId) return null;
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(5000),
      ]);
      const ownerEvents = await nostr.query([{
        kinds: [30005],
        authors: [pubkey],
        '#d': [listId],
        limit: 1,
      }], {
        signal,
        relays: listLookupRelays,
        requireComplete: true,
      } as Parameters<typeof nostr.query>[1]);
      const coord = buildSeriesCoordinate(pubkey, listId);
      const localDeletedAt = getLocalSeriesDeletedAt(coord);
      const survivingOwnerEvents = ownerEvents.filter((event) => {
        const markedSeries = event.tags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
        recordObservedSeriesRevision(coord, event.pubkey, event.id, event.created_at, markedSeries);
        if (isSeriesEventDeleted(event.pubkey, event.id)) return false;
        return localDeletedAt === undefined || event.created_at > localDeletedAt;
      });
      if (survivingOwnerEvents.length === 0) return null;
      const ownerEvent = latestEvent(survivingOwnerEvents);
      if (!ownerEvent) return null;
      // Reject a lagging relay revision older than the latest surviving revision already observed
      // in this session (e.g. an older revision before an episode was removed) so it cannot
      // displace the displayed revision or autoplay a removed episode.
      const latestObserved = getLatestObservedSeriesRevision(coord);
      if (
        latestObserved
        && !isSeriesEventDeleted(pubkey, latestObserved.eventId)
        && (localDeletedAt === undefined || latestObserved.createdAt > localDeletedAt)
        && isNewerSeriesRevision(latestObserved, { eventId: ownerEvent.id, createdAt: ownerEvent.created_at })
      ) {
        return null;
      }
      const verifiedOwnerList = parseVideoListFromEvent(ownerEvent);
      if (verifiedOwnerList && !isSeriesList(verifiedOwnerList) && verifiedOwnerList.isCollaborative) {
        void queryClient.invalidateQueries({ queryKey: ['list-detail', pubkey, listId, listLookupRelayKey] });
      }
      return verifiedOwnerList;
    },
    enabled: Boolean(pubkey && listId && preferredEpisodeCoordinate),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  // Never render or autoplay a warm cached snapshot that is invalidated by session deletion evidence
  // (including an owner deletion that invalidates a cached collaborator copy); revalidate once from
  // relays in case a genuine newer recreation exists.
  const rawListWithOwner = rawList as (VideoList & {
    authorizingOwner?: VideoList;
    compilationReconciled?: boolean;
  }) | undefined;
  const isCompilationReconciled = rawListWithOwner?.compilationReconciled !== false;
  const hasHexRoutePubkey = Boolean(pubkey && /^[0-9a-f]{64}$/i.test(pubkey));
  const isCollaboratorRawList = Boolean(
    rawListWithOwner
    && pubkey
    && rawListWithOwner.pubkey.toLowerCase() !== pubkey.toLowerCase()
    && (rawListWithOwner.isCollaborative || hasHexRoutePubkey),
  );
  const isWarmListSessionDeleted = Boolean(
    rawListWithOwner
    && pubkey
    && listId
    && (() => {
      const ownerCoord = buildSeriesCoordinate(pubkey, listId);
      if (!isCollaboratorRawList) {
        return isObservedSeriesSnapshotDeleted(
          ownerCoord,
          pubkey,
          rawListWithOwner.createdAt,
          rawListWithOwner.eventId,
        );
      }
      // Collaborator snapshot: invalidated if the collaborator's own snapshot is deleted, if its
      // authorizing owner snapshot is deleted, or if no authorizing owner identity is attached.
      if (
        isObservedSeriesSnapshotDeleted(
          buildSeriesCoordinate(rawListWithOwner.pubkey, listId),
          rawListWithOwner.pubkey,
          rawListWithOwner.createdAt,
          rawListWithOwner.eventId,
        )
      ) {
        return true;
      }
      const authOwner = rawListWithOwner.authorizingOwner;
      if (!authOwner || authOwner.pubkey.toLowerCase() !== pubkey.toLowerCase()) {
        return true;
      }
      return isObservedSeriesSnapshotDeleted(
        ownerCoord,
        pubkey,
        authOwner.createdAt,
        authOwner.eventId,
      );
    })(),
  );
  const retriedDeletedWarmListRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isWarmListSessionDeleted || !pubkey || !listId || listFetching || listFetchedAfterMount) {
      return;
    }
    const key = `${pubkey}:${listId}:${rawListWithOwner?.createdAt ?? ''}:${rawListWithOwner?.eventId ?? ''}:${rawListWithOwner?.authorizingOwner?.eventId ?? ''}`;
    if (retriedDeletedWarmListRef.current === key) return;
    retriedDeletedWarmListRef.current = key;
    if (typeof refetchList === 'function') {
      void refetchList();
    }
  }, [
    isWarmListSessionDeleted,
    listFetchedAfterMount,
    listFetching,
    listId,
    pubkey,
    rawListWithOwner?.authorizingOwner?.eventId,
    rawListWithOwner?.createdAt,
    rawListWithOwner?.eventId,
    refetchList,
  ]);

  // Retain the latest verified owner snapshot for this route across fullscreen close
  // (when clearing ?play=&episode= disables the verification query) so the grid never
  // reverts to an older display snapshot or stale collaborator revision.
  const [retainedOwnerSnapshot, setRetainedOwnerSnapshot] = useState<{ key: string; list: VideoList } | null>(null);
  useEffect(() => {
    if (!routeKey || !verifiedCoordinateList) return;
    setRetainedOwnerSnapshot((prev) => {
      if (prev && prev.key === routeKey && isNewerListSnapshot(prev.list, verifiedCoordinateList)) {
        return prev;
      }
      return { key: routeKey, list: verifiedCoordinateList };
    });
  }, [routeKey, verifiedCoordinateList]);

  const activeVerifiedOwnerList = useMemo(() => {
    const retained = retainedOwnerSnapshot?.key === routeKey ? retainedOwnerSnapshot.list : undefined;
    if (verifiedCoordinateList && retained) {
      return isNewerListSnapshot(retained, verifiedCoordinateList) ? retained : verifiedCoordinateList;
    }
    return verifiedCoordinateList ?? retained;
  }, [retainedOwnerSnapshot, routeKey, verifiedCoordinateList]);

  // Re-evaluate owner/collaborator deletion survival whenever either read settles (even if a
  // failing read leaves rawList and displayOwnerSnapshot unchanged while recording deletions).
  const readSettlementKey = `${listFetching}:${listDataUpdatedAt}:${listErrorUpdatedAt}:${coordinateVerifyFetching}:${coordinateVerifyDataUpdatedAt}:${coordinateVerifyErrorUpdatedAt}`;

  // Compare owner revisions first (display owner snapshot vs verified owner snapshot), then
  // apply collaborator eligibility strictly against the winning owner revision. Require a
  // surviving authorizing owner before rendering or playing any collaborator copy.
  const list = useMemo(() => {
    void readSettlementKey;
    const liveRaw = isWarmListSessionDeleted ? undefined : rawListWithOwner;
    const coord = pubkey && listId ? buildSeriesCoordinate(pubkey, listId) : undefined;
    const isSurvivingOwnerSnapshot = (candidate: VideoList | undefined): candidate is VideoList => Boolean(
      candidate
      && typeof candidate === 'object'
      && !Array.isArray(candidate)
      && typeof candidate.pubkey === 'string'
      && coord
      && pubkey
      && (candidate.pubkey.toLowerCase() === pubkey.toLowerCase() || (!hasHexRoutePubkey && !candidate.isCollaborative))
      && !isObservedSeriesSnapshotDeleted(
        coord,
        pubkey,
        candidate.createdAt,
        candidate.eventId,
      ),
    );

    const ownerCandidates: VideoList[] = [];
    if (isSurvivingOwnerSnapshot(activeVerifiedOwnerList)) {
      ownerCandidates.push(activeVerifiedOwnerList);
    }
    if (displayOwnerSnapshot?.key === routeKey && isSurvivingOwnerSnapshot(displayOwnerSnapshot.list)) {
      ownerCandidates.push(displayOwnerSnapshot.list);
    }
    if (isSurvivingOwnerSnapshot(liveRaw)) {
      ownerCandidates.push(liveRaw);
    }
    if (isSurvivingOwnerSnapshot(rawListWithOwner?.authorizingOwner)) {
      ownerCandidates.push(rawListWithOwner.authorizingOwner);
    }

    const winningOwner = ownerCandidates.length > 0
      ? ownerCandidates.reduce((winner, candidate) => (isNewerListSnapshot(candidate, winner) ? candidate : winner))
      : undefined;

    if (!winningOwner) {
      return undefined;
    }
    if (!liveRaw) {
      return winningOwner;
    }

    if (isSeriesList(winningOwner) || !winningOwner.isCollaborative) {
      return winningOwner;
    }
    const ownerLower = pubkey?.toLowerCase();
    if (ownerLower && liveRaw.pubkey.toLowerCase() === ownerLower) {
      return winningOwner;
    }
    const allowedCollaborators = new Set(
      (winningOwner.allowedCollaborators ?? []).map((pk) => pk.toLowerCase()),
    );
    if (
      !allowedCollaborators.has(liveRaw.pubkey.toLowerCase())
      || isSeriesList(liveRaw)
      || !isNewerListSnapshot(liveRaw, winningOwner)
      || (
        listId
        && isObservedSeriesSnapshotDeleted(
          buildSeriesCoordinate(liveRaw.pubkey, listId),
          liveRaw.pubkey,
          liveRaw.createdAt,
          liveRaw.eventId,
        )
      )
    ) {
      return winningOwner;
    }
    return {
      ...liveRaw,
      isCollaborative: winningOwner.isCollaborative,
      allowedCollaborators: winningOwner.allowedCollaborators,
      authorizingOwner: winningOwner,
    } as VideoList & { authorizingOwner?: VideoList };
  }, [activeVerifiedOwnerList, displayOwnerSnapshot, hasHexRoutePubkey, isWarmListSessionDeleted, listId, pubkey, rawListWithOwner, readSettlementKey, routeKey]);
  const isSeries = Boolean(list && isSeriesList(list));

  // Keep provisional or unreconciled snapshots read-only so metadata edits or removals cannot
  // overwrite a collaborator's changes before strict participant reconciliation completes.
  const isReconciledForEditing = Boolean(list && !listFetching && !listError && isCompilationReconciled);
  const permissions = resolveListPermissions({
    ownerPubkey: listOwnerPubkey,
    isCollaborative: !isSeries && list?.isCollaborative,
    allowedCollaborators: list?.allowedCollaborators,
  }, user?.pubkey);

  // Fetch videos in the list
  const { data: videos, isLoading: videosLoading } = useQuery({
    queryKey: ['list-videos', pubkey, listId, list?.members, isSeries],
    queryFn: async (context) => {
      if (!list) return [];

      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(10000)
      ]);

      if (isSeries) {
        const coordinates = new Set(getSeriesEpisodeCoordinates(list));
        const members = list.members.filter(member => member.type === 'a' && coordinates.has(member.value));
        return fetchListVideos(nostr, members, signal);
      }
      return fetchListVideos(nostr, list.members, signal);
    },
    enabled: !!list
  });

  const seriesEpisodes = useMemo(
    () => (isSeries && list && videos ? filterSeriesEpisodes(list, videos) : []),
    [isSeries, list, videos],
  );
  const displayVideos = useMemo(
    () => (isSeries ? seriesEpisodes.map((entry) => entry.video) : (videos ?? [])),
    [isSeries, seriesEpisodes, videos],
  );
  // The series' own size, as the chip ("Ep 2 of 5") and the drawer count it, not just
  // the episodes that loaded: the grid numbers its tiles across the gaps.
  const seriesEpisodeCount = isSeries && list ? getSeriesEpisodeCoordinates(list).length : 0;
  const episodeNumbers = useMemo(
    () => (isSeries ? new Map(seriesEpisodes.map((entry) => [entry.video.id, entry.episodeNumber])) : undefined),
    [isSeries, seriesEpisodes],
  );

  const visibleVideos = useMemo(
    () => displayVideos.filter(video => !shouldHideVideo(video)),
    [displayVideos, shouldHideVideo],
  );
  // The grid shows every member, but Play all skips what the viewer muted, as
  // VideoFeed's compilation does.
  const compilationVideos = useMemo(
    () => visibleVideos.filter(video => !checkContent({
      pubkey: video.pubkey,
      eventId: video.id,
      hashtags: video.hashtags,
      text: [video.title, video.content].filter(Boolean).join('\n'),
    }).shouldFilter),
    [checkContent, visibleVideos],
  );
  const seriesContext = useMemo(
    () => (isSeries && list
      ? {
          series: list,
          seriesCoordinate: buildSeriesCoordinate(listOwnerPubkey || list.pubkey, list.id),
        }
      : undefined),
    [isSeries, list, listOwnerPubkey],
  );
  const compilationUrl = compilationVideos.length > 0
    ? buildCompilationPlaybackUrl(`${location.pathname}${location.search}`, { start: 0 })
    : null;
  const isCompilationPlayRoute = useMemo(
    () => parseCompilationPlaybackParams(searchParams, {
      pathname: location.pathname,
      hash: location.hash,
    }).play,
    [location.hash, location.pathname, searchParams],
  );
  // If the viewer enters a compilation play route (fresh mount with warm cache OR same-mount
  // history navigation such as Back -> Forward) while the cached snapshot has incomplete
  // collaborator reconciliation, retry strict reconciliation once per entry and reset on exit.
  const retriedPlayEntryRef = useRef(false);
  const wasOnCompilationPlayRouteRef = useRef(isCompilationPlayRoute);
  useEffect(() => {
    const enteredPlayRoute = isCompilationPlayRoute && !wasOnCompilationPlayRouteRef.current;
    wasOnCompilationPlayRouteRef.current = isCompilationPlayRoute;

    if (!isCompilationPlayRoute || preferredEpisodeCoordinate) {
      retriedPlayEntryRef.current = false;
      return;
    }
    if (isCompilationReconciled || listFetching || !pubkey || !listId) {
      return;
    }
    if ((enteredPlayRoute || !listFetchedAfterMount) && !retriedPlayEntryRef.current) {
      retriedPlayEntryRef.current = true;
      if (typeof refetchList === 'function') {
        void refetchList();
      }
    }
  }, [
    isCompilationPlayRoute,
    isCompilationReconciled,
    listFetchedAfterMount,
    listFetching,
    listId,
    preferredEpisodeCoordinate,
    pubkey,
    refetchList,
  ]);

  const [settledCompilationRouteKey, setSettledCompilationRouteKey] = useState<string | null>(null);
  useEffect(() => {
    if (!routeKey || !list || listError || !isCompilationReconciled) {
      setSettledCompilationRouteKey((prev) => (prev === routeKey ? null : prev));
      return;
    }
    if (!listFetching) {
      setSettledCompilationRouteKey(routeKey);
    }
  }, [isCompilationReconciled, list, listError, listFetching, routeKey]);

  useCompilationFullscreen({
    videos: compilationVideos,
    // Defer initial compilation playback until the list query (including multi-round
    // EOSE-verified collaborator and deletion reconciliation) has succeeded without error
    // so a provisional owner snapshot cannot autoplay an obsolete, deleted, or unreconciled
    // clip. Once settled on this route, keep fullscreen enabled across background refetches
    // unless the list disappears, errors, or fails reconciliation. Coordinate deep links take
    // sole control of autoplay so compilation handlers on /play or legacy ?play=compilation
    // cannot bypass failed verification.
    enabled: Boolean(list)
      && !listError
      && isCompilationReconciled
      && !preferredEpisodeCoordinate
      && (!listFetching || settledCompilationRouteKey === routeKey),
    seriesContext,
  });

  const openedPlayParamRef = useRef<string | null>(null);
  const retriedStalePlayRef = useRef<string | null>(null);
  useEffect(() => {
    const hasValidPlayIndex = Boolean(rawPlayIndex && /^\d+$/.test(rawPlayIndex));
    if (!hasValidPlayIndex && !preferredEpisodeCoordinate) {
      openedPlayParamRef.current = null;
      retriedStalePlayRef.current = null;
      return;
    }
    const playRequestKey = JSON.stringify([location.key, pubkey, listId, rawPlayIndex, preferredEpisodeCoordinate ?? null]);
    // Wait for concurrent display and verification reads to settle before deciding autoplay
    // so a pending owner conversion or newer revision is reconciled before fullscreen opens.
    const waitingForList = listFetching
      || (preferredEpisodeCoordinate ? (coordinateVerifyFetching || !coordinateVerifyFetchedAfterMount) : false);
    if (
      !list
      || (!preferredEpisodeCoordinate && (listError || !isCompilationReconciled))
      || waitingForList
      || videosLoading
      || videos === undefined
      || openedPlayParamRef.current === playRequestKey
    ) {
      return;
    }
    // Always confirm a coordinate-driven deep link against a complete post-mount owner + deletion
    // relay read before autoplaying, and require the displayed revision to match the strictly
    // verified owner snapshot (never autoplaying an unverified display-only revision or a revision
    // superseded by a newer observed owner conversion/deletion).
    if (preferredEpisodeCoordinate) {
      const coord = pubkey && listId ? buildSeriesCoordinate(pubkey, listId) : undefined;
      const latestObserved = coord ? getLatestObservedSeriesRevision(coord) : undefined;
      const verifiedDeleted = Boolean(
        coord
        && pubkey
        && verifiedCoordinateList
        && isObservedSeriesSnapshotDeleted(
          coord,
          pubkey,
          verifiedCoordinateList.createdAt,
          verifiedCoordinateList.eventId,
        ),
      );
      const verifiedSupersededByObserved = Boolean(
        verifiedCoordinateList
        && latestObserved
        && (
          latestObserved.createdAt > verifiedCoordinateList.createdAt
          || (
            latestObserved.createdAt === verifiedCoordinateList.createdAt
            && verifiedCoordinateList.eventId
            && latestObserved.eventId < verifiedCoordinateList.eventId
          )
        ),
      );
      if (
        coordinateVerifyError
        || coordinateVerifyPaused
        || !verifiedCoordinateList
        || !isSeriesList(verifiedCoordinateList)
        || !isSeriesList(list)
        || !isSameListSnapshot(list, verifiedCoordinateList)
        || verifiedDeleted
        || verifiedSupersededByObserved
      ) {
        openedPlayParamRef.current = playRequestKey;
        return;
      }
    }
    let resolvedIndex = -1;
    if (preferredEpisodeCoordinate) {
      // When a caller specifies the exact episode coordinate (e.g. Discovery row),
      // resolve strictly against the current owner's playable series episodes.
      // Never fall back to a positional index if the series was converted or the episode was removed.
      if (isSeries) {
        const matchedEpisode = seriesEpisodes.find(entry => entry.coordinate === preferredEpisodeCoordinate);
        if (matchedEpisode) {
          resolvedIndex = compilationVideos.findIndex(video => video.id === matchedEpisode.video.id);
        }
      }
    } else {
      const requestedIndex = Number(rawPlayIndex);
      const targetMember = Number.isSafeInteger(requestedIndex) ? list.members[requestedIndex] : undefined;
      if (targetMember && isSeries && targetMember.type === 'a') {
        const matchedEpisode = seriesEpisodes.find(entry => entry.coordinate === targetMember.value);
        if (matchedEpisode) {
          resolvedIndex = compilationVideos.findIndex(video => video.id === matchedEpisode.video.id);
        }
      } else if (targetMember && !isSeries) {
        const targetMemberKey = videoListMemberKey(targetMember);
        resolvedIndex = compilationVideos.findIndex(video => videoListMemberKey(video.listMember) === targetMemberKey);
      }
    }
    if (resolvedIndex < 0 && !listFetchedAfterMount && retriedStalePlayRef.current !== playRequestKey) {
      retriedStalePlayRef.current = playRequestKey;
      void refetchList();
      return;
    }
    openedPlayParamRef.current = playRequestKey;
    if (resolvedIndex >= 0) {
      enterFullscreen([...compilationVideos], resolvedIndex, seriesContext);
    }
  }, [
    compilationVideos,
    coordinateVerifyError,
    coordinateVerifyFetchedAfterMount,
    coordinateVerifyFetching,
    coordinateVerifyPaused,
    enterFullscreen,
    isCompilationReconciled,
    isSeries,
    list,
    listError,
    listFetchedAfterMount,
    listFetching,
    listId,
    location.key,
    preferredEpisodeCoordinate,
    pubkey,
    rawPlayIndex,
    refetchList,
    seriesContext,
    seriesEpisodes,
    verifiedCoordinateList,
    videos,
    videosLoading,
  ]);

  const navigationIndices = new Map(displayVideos.map((video, index) => [video.id, index]));

  // Fetch author info
  const author = useAuthor(pubkey || '');
  const authorMetadata = author.data?.metadata;
  const authorName = getReadableAuthorName(
    authorMetadata?.display_name || authorMetadata?.name,
    pubkey || '',
  );
  // Undefined for a list that never got a title tag, so the translated
  // placeholder below stays out of the shareable video URL.
  const listTitle = list && list.name !== list.id ? list.name : undefined;
  const displayListName = listTitle ?? t('listDetailPage.untitledVideoList');
  const creatorProfilePath = buildProfileLinkPath({
    pubkey: pubkey || '',
    fallbackRoute: 'profile',
  });

  const handleShare = () => {
    if (!pubkey || !listId) return;
    share(getListShareData(pubkey, listId));
  };

  if (!list && listLoading) {
    return (
      <div className="container max-w-6xl mx-auto px-4 py-8">
        <div className="space-y-6">
          <Skeleton className="h-8 w-48" />
          <Card>
            <CardHeader>
              <Skeleton className="h-6 w-64" />
              <Skeleton className="h-4 w-full mt-2" />
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <Skeleton className="h-10 w-32" />
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                  {[...Array(8)].map((_, i) => (
                    <Skeleton key={i} className="aspect-square rounded" />
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  if (!list) {
    return (
      <div className="container max-w-6xl mx-auto px-4 py-8">
        <Card className="border-dashed">
          <CardContent className="py-12 text-center">
            <List className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
            <p className="text-lg font-medium mb-2">{t('listDetailPage.notFoundTitle')}</p>
            <p className="text-muted-foreground mb-4">
              {t('listDetailPage.notFoundDescription')}
            </p>
            <Button onClick={() => navigate('/lists')}>
              <ArrowLeft className="h-4 w-4 mr-2" />
              {t('listDetailPage.browseLists')}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-6xl px-4 py-8">
      <div className="space-y-8">
        <Link
          to={isSeries ? `/series/${pubkey || list.pubkey}` : `${creatorProfilePath}/lists`}
          className="inline-flex items-center gap-2 text-sm font-semibold text-foreground hover:text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" />
          {isSeries
            ? t('series.backToCreatorSeries', { name: authorName, defaultValue: 'Back to {{name}}\'s series' })
            : t('listDetailPage.backToCreatorLists', { name: authorName })}
        </Link>

        <Card variant="brand" accent={isSeries ? 'orange' : 'violet'} className="overflow-hidden">
          <div className="grid gap-6 p-6 sm:p-8 lg:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0">
              <div className="mb-3 flex items-center gap-2 text-sm font-bold text-primary">
                {isSeries ? (
                  <>
                    <FilmStrip className="h-5 w-5" aria-hidden="true" />
                    <span>{t('series.label', { defaultValue: 'Series' })}</span>
                  </>
                ) : (
                  <>
                    <List className="h-5 w-5" aria-hidden="true" />
                    <span>{t('listDetailPage.videoList')}</span>
                  </>
                )}
              </div>
              <h1 className="font-display text-3xl font-extrabold tracking-tight text-brand-dark-green dark:text-brand-off-white sm:text-4xl">
                {displayListName}
              </h1>
              {list.description && (
                <p className="mt-3 max-w-2xl text-base text-muted-foreground sm:text-lg">
                  {list.description}
                </p>
              )}

              <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
                <Link
                  to={creatorProfilePath}
                  aria-label={t('listDetailPage.byCreator', { name: authorName })}
                  className="inline-flex items-center gap-2 rounded-2xl font-semibold text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Avatar size="sm">
                    <AvatarImage src={getSafeProfileImage(authorMetadata?.picture)} />
                    <AvatarFallback>{authorName[0]?.toUpperCase()}</AvatarFallback>
                  </Avatar>
                  <span>{t('listDetailPage.byCreator', { name: authorName })}</span>
                </Link>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="h-4 w-4" aria-hidden="true" />
                    {formatDistanceToNow(list.createdAt * 1000, { addSuffix: true })}
                  </span>
                  {list.playOrder && (
                    <span className="inline-flex items-center gap-1.5">
                      <PlayOrderIcon order={list.playOrder} />
                      <PlayOrderLabel order={list.playOrder} />
                    </span>
                  )}
                  {!isSeries && list.isCollaborative && (
                    <span className="inline-flex items-center gap-1.5 text-primary">
                      <Users className="h-4 w-4" aria-hidden="true" />
                      {t('listDetailPage.collaborative')}
                    </span>
                  )}
                </div>
              </div>

              {list.tags && list.tags.length > 0 && (
                <div className="mt-5 flex flex-wrap gap-2">
                  {list.tags.map(tag => (
                    <Badge key={tag} variant="secondary">#{tag}</Badge>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-start gap-3 lg:flex-col lg:items-end">
              {list.image && (
                <img
                  src={list.image}
                  alt=""
                  className="h-24 w-24 rounded-[22px] border-2 border-brand-dark-green object-cover sm:h-32 sm:w-32"
                />
              )}
              <div className="flex flex-wrap justify-end gap-2">
                {compilationUrl && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (!isCompilationReconciled && typeof refetchList === 'function') {
                        void refetchList();
                      }
                      navigate(compilationUrl, { ownerPubkey: listOwnerPubkey || list.pubkey });
                    }}
                  >
                    <Play className="mr-2 h-4 w-4" weight="fill" />
                    {t('common.playAll')}
                  </Button>
                )}
                {permissions.canEditMetadata && (
                  <>
                    {isSeries && (
                      <Button variant="outline" size="sm" onClick={() => setShowManageEpisodesDialog(true)}>
                        <List className="mr-2 h-4 w-4" />
                        {t('series.manageEpisodesButton', { defaultValue: 'Manage episodes' })}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!isReconciledForEditing}
                      onClick={() => {
                        if (isReconciledForEditing) {
                          setShowEditDialog(true);
                        }
                      }}
                    >
                      <Edit className="mr-2 h-4 w-4" />
                      {t('listDetailPage.editList')}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setShowDeleteDialog(true)}>
                      <Trash2 className="mr-2 h-4 w-4" />
                      {t('listDetailPage.delete')}
                    </Button>
                  </>
                )}
                <Button variant="sticker" size="sm" onClick={handleShare}>
                  <Share2 className="mr-2 h-4 w-4" />
                  {t('listDetailPage.share')}
                </Button>
              </div>
            </div>
          </div>
        </Card>

        {/* Videos Grid */}
        {videosLoading ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {[...Array(8)].map((_, i) => (
              <Skeleton key={i} className="aspect-square rounded" />
            ))}
          </div>
        ) : displayVideos.length > 0 ? (
          <section aria-labelledby="list-videos-heading" className="space-y-4">
            <div>
              <h2 id="list-videos-heading" className="font-display text-2xl font-extrabold text-brand-dark-green dark:text-brand-off-white">
                {isSeries
                  ? t('series.episodeCount', { count: seriesEpisodeCount, defaultValue: '{{count}} episodes' })
                  : t('listDetailPage.videoCount', { count: visibleVideos.length })}
              </h2>
              <p className="text-sm text-muted-foreground">
                {isSeries
                  ? t('series.episodesInSeries', { defaultValue: 'Episodes in order' })
                  : t('listDetailPage.videosInList')}
              </p>
            </div>

            {visibleVideos.length === 0 ? <AgeRestrictedPreferenceCard /> : permissions.canEditContent && isReconciledForEditing && !isSeries ? (
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                {visibleVideos.map((video) => {
                  return (
                    <div key={video.id} className="relative group">
                      <VideoGrid
                        videos={[video]}
                        navigationIndices={navigationIndices}
                        episodeNumbers={episodeNumbers}
                        navigationContext={{
                          source: 'video-list',
                          pubkey: listOwnerPubkey || list.pubkey,
                          listId: list.id,
                          listName: listTitle,
                        }}
                      />
                      <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="secondary"
                              size="icon"
                              className="h-8 w-8 bg-background/80 backdrop-blur-sm hover:bg-background"
                            >
                              <MoreVertical className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onClick={async () => {
                                try {
                                  const authorizingOwner = (list as VideoList & { authorizingOwner?: VideoList }).authorizingOwner;
                                  await removeVideo.mutateAsync({
                                    listId: list.id,
                                    ownerPubkey: listOwnerPubkey || list.pubkey,
                                    videoMember: video.listMember,
                                    relays: listLookupRelays,
                                    editBase: {
                                      ownerCreatedAt: authorizingOwner?.createdAt ?? list.createdAt,
                                      ownerEventId: authorizingOwner?.eventId ?? list.eventId,
                                      contentCreatedAt: list.createdAt,
                                      contentEventId: list.eventId,
                                      contentPubkey: list.pubkey,
                                      isCollaborative: Boolean(list.isCollaborative),
                                      allowedCollaborators: list.allowedCollaborators,
                                    },
                                  });
                                  toast({
                                    title: t('listDetailPage.videoRemovedTitle'),
                                    description: t('listDetailPage.videoRemovedDescription'),
                                  });
                                } catch {
                                  toast({
                                    title: t('listDetailPage.errorTitle'),
                                    description: t('listDetailPage.removeVideoFailedDescription'),
                                    variant: 'destructive',
                                  });
                                }
                              }}
                              className="text-destructive focus:text-destructive"
                            >
                              <Trash2 className="h-4 w-4 mr-2" />
                              {t('listDetailPage.removeFromList')}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <VideoGrid
                videos={displayVideos}
                episodeNumbers={episodeNumbers}
                navigationContext={{
                  source: 'video-list',
                  pubkey: listOwnerPubkey || list.pubkey,
                  listId: list.id,
                  listName: listTitle,
                }}
              />
            )}
          </section>
        ) : (
          <Card className="border-dashed">
            <CardContent className="py-12 text-center">
              <Video className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
              <p className="text-muted-foreground">
                {t('listDetailPage.emptyList')}
              </p>
              {permissions.canEditContent && (
                isSeries && permissions.canEditMetadata ? (
                  <Button
                    type="button"
                    variant="sticker"
                    className="mt-4"
                    onClick={() => setShowManageEpisodesDialog(true)}
                  >
                    {t('series.manageEpisodesButton', { defaultValue: 'Manage episodes' })}
                  </Button>
                ) : (
                  <p className="text-sm text-muted-foreground mt-2">
                    {t('listDetailPage.emptyListOwnerHint')}
                  </p>
                )
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Edit List Dialog */}
      {list && showEditDialog && isReconciledForEditing && (
        <EditListDialog
          open={showEditDialog}
          onClose={() => setShowEditDialog(false)}
          list={list}
          lookupRelays={listLookupRelays}
        />
      )}

      {/* Delete List Dialog */}
      {list && showDeleteDialog && (
        <DeleteListDialog
          open={showDeleteDialog}
          onClose={() => setShowDeleteDialog(false)}
          onConfirm={handleDeleteList}
          listName={list.name}
          isDeleting={isDeleting}
        />
      )}

      {/* Manage Series Episodes Dialog */}
      {list && isSeries && showManageEpisodesDialog && (
        <ManageSeriesEpisodesDialog
          open={showManageEpisodesDialog}
          onClose={() => setShowManageEpisodesDialog(false)}
          series={list}
          episodes={seriesEpisodes}
        />
      )}
    </div>
  );
}
