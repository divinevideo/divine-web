// ABOUTME: Hook for managing video lists and discovering videos through lists
// ABOUTME: Handles NIP-51 lists (kind 30005 for video sets) for organizing and sharing vine collections

import { useNostr } from '@nostrify/react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import {
  deduplicateVideoLists,
  isVideoCoordinate,
  memberMatchesCoordinate,
  memberMatchesVideoId,
  parseVideoListFromEvent,
  videoListMemberKey,
  videoListMemberToTag,
  type PlayOrder,
  type VideoList,
  type VideoListMember,
} from '@/lib/parseVideoListFromEvent';
import { resolveListPermissions } from '@/lib/listPermissions';
import { buildSeriesCoordinate, isSeriesList } from '@/lib/series';
import {
  getLatestObservedSeriesRevision,
  getLocalSeriesDeletedAt,
  isLatestObservedRevisionLiveSeries,
  isNewerSeriesRevision,
  isObservedSeriesSnapshotDeleted,
  isSeriesEventDeleted,
  markSeriesDeleted,
  markSeriesEventDeleted,
  recordObservedSeriesRevision,
} from '@/lib/seriesDiscoveryCache';
import { debugLog } from '@/lib/debug';
import type { CachedNostrQueryOptions } from '@/lib/cachedNostr';

export type { PlayOrder, VideoList };

function memberFromCoordinate(videoCoordinate: string): VideoListMember {
  return { type: 'a', value: videoCoordinate };
}

function getPreferredSourceTagName(sourceTags: string[][] | undefined, supportedNames: string[], fallback: string): string {
  return sourceTags?.find(tag => supportedNames.includes(tag[0]))?.[0] ?? fallback;
}

function buildListTags(
  list: Pick<VideoList, 'id' | 'name' | 'description' | 'image' | 'tags' | 'isCollaborative' | 'allowedCollaborators' | 'thumbnailEventId' | 'playOrder'> & Partial<Pick<VideoList, 'sourceTags'>>,
  members: VideoListMember[],
): string[][] {
  const ownedTags = new Set([
    'd',
    'title',
    'description',
    'image',
    't',
    'collaborative',
    'collaborator',
    'thumbnail',
    'thumbnail-event',
    'playorder',
    'play-order',
    'e',
    'a',
  ]);

  const tags: string[][] = [
    ['d', list.id],
    ['title', list.name],
  ];

  if (list.description) {
    tags.push(['description', list.description]);
  }

  if (list.image) {
    tags.push(['image', list.image]);
  }

  if (list.tags && list.tags.length > 0) {
    list.tags.forEach((tag) => {
      tags.push(['t', tag]);
    });
  }

  if (list.isCollaborative) {
    tags.push(['collaborative', 'true']);
    if (list.allowedCollaborators && list.allowedCollaborators.length > 0) {
      list.allowedCollaborators.forEach((pubkey) => {
        tags.push(['collaborator', pubkey]);
      });
    }
  }

  if (list.thumbnailEventId) {
    tags.push([
      getPreferredSourceTagName(list.sourceTags, ['thumbnail', 'thumbnail-event'], 'thumbnail'),
      list.thumbnailEventId,
    ]);
  }

  if (list.playOrder && list.playOrder !== 'chronological') {
    tags.push([
      getPreferredSourceTagName(list.sourceTags, ['playorder', 'play-order'], 'playorder'),
      list.playOrder,
    ]);
  }

  const preservedSourceTags = (list.sourceTags ?? [])
    .filter((tag) => tag[0] && !ownedTags.has(tag[0]))
    .map(tag => [...tag]);

  tags.push(...preservedSourceTags);
  tags.push(...members.map(videoListMemberToTag));

  return tags;
}

function toVideoListSnapshot(
  list: Pick<VideoList, 'id' | 'name' | 'description' | 'image' | 'pubkey' | 'tags' | 'isCollaborative' | 'allowedCollaborators' | 'thumbnailEventId' | 'playOrder'> & {
    eventId?: string;
    createdAt?: number;
  },
  members: VideoListMember[],
  sourceTags: string[][],
): VideoList {
  return {
    id: list.id,
    eventId: list.eventId,
    name: list.name,
    description: list.description,
    image: list.image,
    pubkey: list.pubkey,
    createdAt: list.createdAt ?? Math.floor(Date.now() / 1000),
    members,
    memberCount: members.length,
    videoCoordinates: members
      .filter((member): member is Extract<VideoListMember, { type: 'a' }> => member.type === 'a')
      .map(member => member.value),
    public: true,
    tags: list.tags,
    isCollaborative: list.isCollaborative,
    allowedCollaborators: list.allowedCollaborators,
    thumbnailEventId: list.thumbnailEventId,
    playOrder: list.playOrder || 'chronological',
    sourceTags,
  };
}

interface ResolvedOwnerListResult {
  list: VideoList;
  ownerList: VideoList;
  collaboratorCandidates: VideoList[];
  ownerCreatedAt: number;
  ownerEventId?: string;
}

function selectSurvivingCollaborativeContent(
  ownerList: VideoList,
  collaboratorCandidates: readonly VideoList[],
  listId: string,
  signerList?: VideoList | null,
): VideoList {
  // Never promote a collaborator's own same-identifier marked series as content of an ordinary list.
  const candidates: VideoList[] = [
    ownerList,
    ...collaboratorCandidates.filter((candidate) => !isSeriesList(candidate)),
  ];
  if (signerList && !isSeriesList(signerList)) {
    candidates.push(signerList);
  }
  const surviving = candidates.filter((candidate) => (
    !isObservedSeriesSnapshotDeleted(
      buildSeriesCoordinate(candidate.pubkey, listId),
      candidate.pubkey,
      candidate.createdAt,
      candidate.eventId,
    )
  ));
  if (surviving.length === 0) {
    throw new Error('List not found');
  }
  const winner = surviving.sort((a, b) => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    if (a.eventId && b.eventId) return a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0;
    return 0;
  })[0];
  if (winner !== ownerList) {
    return {
      ...winner,
      isCollaborative: ownerList.isCollaborative,
      allowedCollaborators: ownerList.allowedCollaborators,
    };
  }
  return ownerList;
}

export interface ListEditBase {
  ownerCreatedAt: number;
  ownerEventId?: string;
  contentCreatedAt: number;
  contentEventId?: string;
  contentPubkey: string;
  isCollaborative?: boolean;
  allowedCollaborators?: string[];
}

function assertNoUnexplainedRegression(
  ownerPubkey: string,
  listId: string,
  reconciled: ResolvedOwnerListResult,
  selectedContent: VideoList,
  editBase?: ListEditBase,
): void {
  const ownerCoord = buildSeriesCoordinate(ownerPubkey, listId);
  const latestObserved = getLatestObservedSeriesRevision(ownerCoord);
  if (
    latestObserved
    && !isObservedSeriesSnapshotDeleted(ownerCoord, ownerPubkey, latestObserved.createdAt, latestObserved.eventId)
    && (
      reconciled.ownerCreatedAt < latestObserved.createdAt
      || (
        reconciled.ownerCreatedAt === latestObserved.createdAt
        && reconciled.ownerEventId
        && reconciled.ownerEventId > latestObserved.eventId
      )
    )
  ) {
    throw new Error('Could not reconcile list to the latest owner revision');
  }

  // Also ensure selected content has not regressed behind the latest observed live ordinary
  // revision of any still-authorized collaborator (even when the caller's editBase only named
  // the owner, as in AddToListDialog).
  if (reconciled.ownerList.isCollaborative && reconciled.ownerList.allowedCollaborators) {
    const ownerLower = ownerPubkey.toLowerCase();
    for (const collabPubkey of reconciled.ownerList.allowedCollaborators) {
      const collabLower = collabPubkey.toLowerCase();
      if (collabLower === ownerLower) continue;
      const collabCoord = buildSeriesCoordinate(collabLower, listId);
      const latestCollab = getLatestObservedSeriesRevision(collabCoord);
      if (
        latestCollab
        && !latestCollab.isSeries
        && !isObservedSeriesSnapshotDeleted(collabCoord, collabLower, latestCollab.createdAt, latestCollab.eventId)
        && (
          selectedContent.createdAt < latestCollab.createdAt
          || (
            selectedContent.createdAt === latestCollab.createdAt
            && selectedContent.eventId
            && selectedContent.eventId > latestCollab.eventId
          )
        )
      ) {
        throw new Error('Could not reconcile list to the latest collaborator revision');
      }
    }
  }
  if (!editBase) return;

  const baseOwnerDeleted = isObservedSeriesSnapshotDeleted(
    ownerCoord,
    ownerPubkey,
    editBase.ownerCreatedAt,
    editBase.ownerEventId,
  );
  if (
    !baseOwnerDeleted
    && (
      reconciled.ownerCreatedAt < editBase.ownerCreatedAt
      || (
        reconciled.ownerCreatedAt === editBase.ownerCreatedAt
        && editBase.ownerEventId
        && reconciled.ownerEventId
        && reconciled.ownerEventId > editBase.ownerEventId
      )
    )
  ) {
    throw new Error('Could not reconcile list to the latest owner revision');
  }

  const baseContentPubkey = editBase.contentPubkey.toLowerCase();
  const allowedAfter = new Set(
    (reconciled.ownerList.allowedCollaborators ?? []).map((pk) => pk.toLowerCase()),
  );
  const baseContentStillEligible = baseContentPubkey !== ownerPubkey.toLowerCase()
    && Boolean(reconciled.ownerList.isCollaborative)
    && allowedAfter.has(baseContentPubkey)
    && !isObservedSeriesSnapshotDeleted(
      buildSeriesCoordinate(baseContentPubkey, listId),
      baseContentPubkey,
      editBase.contentCreatedAt,
      editBase.contentEventId,
    );
  if (
    baseContentStillEligible
    && (
      selectedContent.createdAt < editBase.contentCreatedAt
      || (
        selectedContent.createdAt === editBase.contentCreatedAt
        && editBase.contentEventId
        && selectedContent.eventId
        && selectedContent.eventId > editBase.contentEventId
      )
    )
  ) {
    throw new Error('Could not reconcile list to the latest collaborator revision');
  }
}

async function fetchListByOwner(
  nostr: { query: (filters: NostrFilter[], options: CachedNostrQueryOptions) => Promise<NostrEvent[]> },
  ownerPubkey: string,
  listId: string,
  signal: AbortSignal,
  relays?: string[],
  seedOwnerEvents?: NostrEvent[],
): Promise<ResolvedOwnerListResult> {
  const options = {
    signal,
    requireComplete: true,
    ...(relays && relays.length > 0 ? { relays } : {}),
  } satisfies CachedNostrQueryOptions;
  const ownerEvents = await nostr.query([{
    kinds: [30005],
    authors: [ownerPubkey],
    '#d': [listId],
    limit: 1,
  }], options);
  signal.throwIfAborted();

  const combinedInitialOwnerEvents = [...(seedOwnerEvents ?? []), ...ownerEvents];
  if (combinedInitialOwnerEvents.length === 0) {
    throw new Error('List not found');
  }

  const coord = buildSeriesCoordinate(ownerPubkey, listId);
  const matchingOwnerEvents = combinedInitialOwnerEvents.filter((event) => {
    if (event.kind !== 30005 || event.pubkey.toLowerCase() !== ownerPubkey.toLowerCase()) return false;
    const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1];
    return dTag === listId;
  });
  for (const event of matchingOwnerEvents) {
    const markedSeries = event.tags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
    recordObservedSeriesRevision(coord, ownerPubkey, event.id, event.created_at, markedSeries);
  }
  const survivingInitialOwnerEvents = (matchingOwnerEvents.length > 0 ? matchingOwnerEvents : combinedInitialOwnerEvents)
    .filter((event) => !isObservedSeriesSnapshotDeleted(coord, ownerPubkey, event.created_at, event.id));
  if (survivingInitialOwnerEvents.length === 0) {
    throw new Error('List not found');
  }
  const ownerCandidates = survivingInitialOwnerEvents;
  let ownerEvent = ownerCandidates[0];
  for (let i = 1; i < ownerCandidates.length; i += 1) {
    const candidate = ownerCandidates[i];
    if (
      isNewerSeriesRevision(
        { eventId: candidate.id, createdAt: candidate.created_at },
        { eventId: ownerEvent.id, createdAt: ownerEvent.created_at },
      )
    ) {
      ownerEvent = candidate;
    }
  }

  const ownerList = parseVideoListFromEvent(ownerEvent);
  if (!ownerList) {
    throw new Error('Invalid list format');
  }

  // Series are always owner-curated; never allow a newer collaborative participant revision
  // to shadow the owner's series marker.
  if (isSeriesList(ownerList)) {
    return {
      list: ownerList,
      ownerList,
      collaboratorCandidates: [],
      ownerCreatedAt: ownerEvent.created_at,
      ownerEventId: ownerEvent.id,
    };
  }

  // Reject a lagging ordinary revision when this session already observed a newer live series
  // at the owner's coordinate (while allowing a genuinely newer ordinary conversion).
  const latestObservedOwner = getLatestObservedSeriesRevision(coord);
  if (
    latestObservedOwner
    && isLatestObservedRevisionLiveSeries(coord, ownerPubkey)
    && isNewerSeriesRevision(latestObservedOwner, { eventId: ownerEvent.id, createdAt: ownerEvent.created_at })
  ) {
    throw new Error('Cannot modify a series through generic lists');
  }

  if (!ownerList.isCollaborative || !ownerList.allowedCollaborators || ownerList.allowedCollaborators.length === 0) {
    return {
      list: ownerList,
      ownerList,
      collaboratorCandidates: [],
      ownerCreatedAt: ownerEvent.created_at,
      ownerEventId: ownerEvent.id,
    };
  }

  const participantPubkeys = Array.from(new Set([ownerPubkey, ...ownerList.allowedCollaborators]));
  const participantEvents = await nostr.query([{
    kinds: [30005],
    authors: participantPubkeys,
    '#d': [listId],
    limit: 50,
  }], options);
  signal.throwIfAborted();

  const resolveAuthoritativeOwner = (extraEvents: NostrEvent[]) => {
    const combinedOwnerEvents = [
      ...matchingOwnerEvents,
      ...extraEvents.filter((event) => (
        event.kind === 30005
        && event.pubkey.toLowerCase() === ownerPubkey.toLowerCase()
        && event.tags.find((tag) => tag[0] === 'd')?.[1] === listId
      )),
    ];
    for (const event of combinedOwnerEvents) {
      const markedSeries = event.tags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
      recordObservedSeriesRevision(coord, ownerPubkey, event.id, event.created_at, markedSeries);
    }
    const survivingOwnerEvents = combinedOwnerEvents.filter(
      (event) => !isObservedSeriesSnapshotDeleted(coord, ownerPubkey, event.created_at, event.id),
    );
    if (survivingOwnerEvents.length === 0) {
      throw new Error('List not found');
    }
    let winningOwnerEvent = survivingOwnerEvents[0];
    for (let i = 1; i < survivingOwnerEvents.length; i += 1) {
      const candidate = survivingOwnerEvents[i];
      if (
        isNewerSeriesRevision(
          { eventId: candidate.id, createdAt: candidate.created_at },
          { eventId: winningOwnerEvent.id, createdAt: winningOwnerEvent.created_at },
        )
      ) {
        winningOwnerEvent = candidate;
      }
    }
    const winningOwnerList = parseVideoListFromEvent(winningOwnerEvent);
    if (!winningOwnerList) {
      throw new Error('Invalid list format');
    }
    return { winningOwnerEvent, winningOwnerList };
  };

  // Re-resolve the owner's authoritative revision across owner and participant reads
  // before selecting participant content, filtering out any owner event invalidated by
  // deletion evidence learned during any follow-up read, and iterating if newer owner
  // revisions authorize additional unread collaborators.
  const MAX_COLLABORATOR_EXPANSION_ROUNDS = 5;
  const queriedParticipantSet = new Set(participantPubkeys.map((pk) => pk.toLowerCase()));
  let allParticipantEvents = participantEvents;
  let {
    winningOwnerEvent: authoritativeOwnerEvent,
    winningOwnerList: authoritativeOwnerList,
  } = resolveAuthoritativeOwner(allParticipantEvents);
  let expansionRounds = 0;

  while (true) {
    if (isSeriesList(authoritativeOwnerList)) {
      return {
        list: authoritativeOwnerList,
        ownerList: authoritativeOwnerList,
        collaboratorCandidates: [],
        ownerCreatedAt: authoritativeOwnerEvent.created_at,
        ownerEventId: authoritativeOwnerEvent.id,
      };
    }
    const latestObservedAfterParticipants = getLatestObservedSeriesRevision(coord);
    if (
      latestObservedAfterParticipants
      && isLatestObservedRevisionLiveSeries(coord, ownerPubkey)
      && isNewerSeriesRevision(
        latestObservedAfterParticipants,
        { eventId: authoritativeOwnerEvent.id, createdAt: authoritativeOwnerEvent.created_at },
      )
    ) {
      throw new Error('Cannot modify a series through generic lists');
    }
    if (
      !authoritativeOwnerList.isCollaborative
      || !authoritativeOwnerList.allowedCollaborators
      || authoritativeOwnerList.allowedCollaborators.length === 0
    ) {
      return {
        list: authoritativeOwnerList,
        ownerList: authoritativeOwnerList,
        collaboratorCandidates: [],
        ownerCreatedAt: authoritativeOwnerEvent.created_at,
        ownerEventId: authoritativeOwnerEvent.id,
      };
    }

    const missingCollaborators = authoritativeOwnerList.allowedCollaborators.filter(
      (pk) => !queriedParticipantSet.has(pk.toLowerCase()),
    );
    if (missingCollaborators.length === 0) {
      break;
    }
    if (expansionRounds >= MAX_COLLABORATOR_EXPANSION_ROUNDS) {
      throw new Error('Could not reconcile list collaborators');
    }
    expansionRounds += 1;
    for (const pk of missingCollaborators) {
      queriedParticipantSet.add(pk.toLowerCase());
    }
    const extraEvents = await nostr.query([{
      kinds: [30005],
      authors: Array.from(new Set([ownerPubkey, ...missingCollaborators])),
      '#d': [listId],
      limit: 50,
    }], options);
    signal.throwIfAborted();
    allParticipantEvents = [...allParticipantEvents, ...extraEvents];
    ({
      winningOwnerEvent: authoritativeOwnerEvent,
      winningOwnerList: authoritativeOwnerList,
    } = resolveAuthoritativeOwner(allParticipantEvents));
  }

  const allowedCollaborators = new Set(
    authoritativeOwnerList.allowedCollaborators.map((pk) => pk.toLowerCase()),
  );
  const ownerLower = ownerPubkey.toLowerCase();
  for (const event of allParticipantEvents) {
    if (event.kind !== 30005) continue;
    const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1];
    if (dTag !== listId) continue;
    const markedSeries = event.tags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
    recordObservedSeriesRevision(
      buildSeriesCoordinate(event.pubkey, listId),
      event.pubkey,
      event.id,
      event.created_at,
      markedSeries,
    );
  }
  // Discard older owner copies from the lagging second read and compete allowed collaborator
  // revisions against the winning owner revision while preserving the owner's collaboration settings.
  const collaboratorCandidates = allParticipantEvents
    .map(parseVideoListFromEvent)
    .filter((list): list is VideoList => (
      list !== null
      && !isSeriesList(list)
      && list.pubkey.toLowerCase() !== ownerLower
      && allowedCollaborators.has(list.pubkey.toLowerCase())
    ));
  const resolvedList = selectSurvivingCollaborativeContent(
    authoritativeOwnerList,
    collaboratorCandidates,
    listId,
  );
  return {
    list: resolvedList,
    ownerList: authoritativeOwnerList,
    collaboratorCandidates,
    ownerCreatedAt: authoritativeOwnerEvent.created_at,
    ownerEventId: authoritativeOwnerEvent.id,
  };
}

/**
 * Hook to fetch video lists
 */
export function useVideoLists(pubkey?: string) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const targetPubkey = pubkey || user?.pubkey;

  return useQuery({
    queryKey: ['video-lists', targetPubkey],
    queryFn: async (context) => {
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(5000)
      ]);

      const filter: NostrFilter = {
        kinds: [30005], // Video sets
        limit: 100
      };

      if (targetPubkey) {
        filter.authors = [targetPubkey];
      }

      debugLog('[useVideoLists] Querying for lists with filter:', filter);

      const events = await nostr.query([filter], { signal });

      debugLog('[useVideoLists] Found', events.length, 'list events');

      const lists = deduplicateVideoLists(events);

      debugLog('[useVideoLists] Parsed', lists.length, 'valid lists');

      return lists;
    },
    enabled: !!targetPubkey || !pubkey, // Enable for all lists if no specific pubkey
    staleTime: 60000, // 1 minute
    gcTime: 300000, // 5 minutes
  });
}

/**
 * Hook to fetch videos that are in lists
 */
export function useVideosInLists(videoId?: string, videoEventId?: string) {
  const { nostr } = useNostr();

  return useQuery({
    queryKey: ['videos-in-lists'],
    queryFn: async (context) => {
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(5000)
      ]);

      // Relay tag filters require exact addressable coordinates, but this call
      // only has the video's d tag. Query recent public lists and match locally.
      const events = await nostr.query([{
        kinds: [30005], // Video sets
        limit: 100
      }], { signal });

      return deduplicateVideoLists(events);
    },
    select: lists => videoId
      ? lists.filter(list => !isSeriesList(list) && list.members.some(member => memberMatchesVideoId(member, videoId, videoEventId)))
      : [],
    enabled: !!videoId,
    staleTime: 60000,
    gcTime: 300000,
  });
}

interface SignerCoordinateCheckResult {
  list: VideoList | null;
  ownerEvent: NostrEvent | null;
  hasLiveCachedOrObservedList: boolean;
}

async function checkSignerCoordinateState(
  nostr: {
    query: (filters: NostrFilter[], options?: CachedNostrQueryOptions) => Promise<NostrEvent[]>;
  },
  queryClient: ReturnType<typeof useQueryClient>,
  signerPubkey: string,
  listId: string,
  signal: AbortSignal,
  relays?: string[],
): Promise<SignerCoordinateCheckResult> {
  const coord = buildSeriesCoordinate(signerPubkey, listId);
  const cachedLists = queryClient.getQueryData<VideoList[]>(['video-lists', signerPubkey]) ?? [];
  const cachedMatchingList = cachedLists.find((list) => list.id === listId);
  const cachedMatchingListIsLive = Boolean(
    cachedMatchingList
    && !isObservedSeriesSnapshotDeleted(
      coord,
      signerPubkey,
      cachedMatchingList.createdAt,
      cachedMatchingList.eventId,
    ),
  );
  const cachedSeries = cachedMatchingList && isSeriesList(cachedMatchingList) ? cachedMatchingList : undefined;
  const cachedSeriesIsLive = Boolean(cachedSeries && cachedMatchingListIsLive);
  if (typeof nostr?.query !== 'function') {
    throw new Error('Unable to verify existing series state');
  }
  const options = {
    signal,
    requireComplete: true,
    ...(relays && relays.length > 0 ? { relays } : {}),
  } satisfies CachedNostrQueryOptions;
  const existingEvents = await nostr.query([{
    kinds: [30005],
    authors: [signerPubkey],
    '#d': [listId],
    limit: 5,
  }], options);
  signal.throwIfAborted();
  const matchingEvents = (existingEvents ?? []).filter((event) => {
    if (event.kind !== 30005 || event.pubkey.toLowerCase() !== signerPubkey.toLowerCase()) return false;
    const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1];
    return dTag === listId;
  });
  for (const event of matchingEvents) {
    const markedSeries = event.tags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
    recordObservedSeriesRevision(coord, signerPubkey, event.id, event.created_at, markedSeries);
  }
  const latestObserved = getLatestObservedSeriesRevision(coord);
  const observedLiveSeries = isLatestObservedRevisionLiveSeries(coord, signerPubkey);
  const observedLiveAnyList = Boolean(
    latestObserved
    && !isObservedSeriesSnapshotDeleted(coord, signerPubkey, latestObserved.createdAt, latestObserved.eventId),
  );
  const hasLiveCachedOrObservedList = cachedMatchingListIsLive || observedLiveAnyList;

  if (matchingEvents.length === 0) {
    if (observedLiveSeries || cachedSeriesIsLive) {
      throw new Error('A series with this identifier already exists');
    }
    const existingList = deduplicateVideoLists(existingEvents ?? []).find((list) => list.id === listId);
    if (existingList && isSeriesList(existingList)) {
      throw new Error('A series with this identifier already exists');
    }
    return {
      list: existingList ?? null,
      ownerEvent: null,
      hasLiveCachedOrObservedList,
    };
  }

  let winningEvent = matchingEvents[0];
  for (let i = 1; i < matchingEvents.length; i += 1) {
    const candidate = matchingEvents[i];
    if (
      isNewerSeriesRevision(
        { eventId: candidate.id, createdAt: candidate.created_at },
        { eventId: winningEvent.id, createdAt: winningEvent.created_at },
      )
    ) {
      winningEvent = candidate;
    }
  }
  const existingList = deduplicateVideoLists([winningEvent]).find((list) => list.id === listId);
  if (existingList && isSeriesList(existingList)) {
    throw new Error('A series with this identifier already exists');
  }
  if (
    observedLiveSeries
    && latestObserved
    && isNewerSeriesRevision(latestObserved, { eventId: winningEvent.id, createdAt: winningEvent.created_at })
  ) {
    throw new Error('A series with this identifier already exists');
  }
  // Treat a warm cached series as comparison evidence: reject an older ordinary revision
  // while allowing a genuinely newer ordinary conversion.
  if (
    cachedSeriesIsLive
    && cachedSeries
    && (
      cachedSeries.createdAt > winningEvent.created_at
      || (
        cachedSeries.createdAt === winningEvent.created_at
        && (!cachedSeries.eventId || cachedSeries.eventId <= winningEvent.id)
      )
    )
  ) {
    throw new Error('A series with this identifier already exists');
  }
  return {
    list: existingList ?? null,
    ownerEvent: winningEvent,
    hasLiveCachedOrObservedList,
  };
}

async function assertSignerCoordinateIsNotSeries(
  nostr: {
    query: (filters: NostrFilter[], options?: CachedNostrQueryOptions) => Promise<NostrEvent[]>;
  },
  queryClient: ReturnType<typeof useQueryClient>,
  signerPubkey: string,
  listId: string,
  signal: AbortSignal,
  relays?: string[],
): Promise<VideoList | null> {
  const state = await checkSignerCoordinateState(nostr, queryClient, signerPubkey, listId, signal, relays);
  return state.list;
}

async function fetchAuthoritativeEditableSeries(
  nostr: {
    query: (filters: NostrFilter[], options?: CachedNostrQueryOptions) => Promise<NostrEvent[]>;
  },
  ownerPubkey: string,
  listId: string,
  signal: AbortSignal,
  relays?: string[],
): Promise<VideoList | null> {
  if (typeof nostr?.query !== 'function') {
    throw new Error('Unable to verify existing series state');
  }
  const options = {
    signal,
    requireComplete: true,
    ...(relays && relays.length > 0 ? { relays } : {}),
  } satisfies CachedNostrQueryOptions;
  const coordinate = buildSeriesCoordinate(ownerPubkey, listId);
  const existingEvents = await nostr.query([
    {
      kinds: [30005],
      authors: [ownerPubkey],
      '#d': [listId],
      limit: 5,
    },
    {
      kinds: [5],
      authors: [ownerPubkey],
      '#a': [coordinate],
      limit: 10,
    },
  ], options);
  signal.throwIfAborted();

  const owner = ownerPubkey.toLowerCase();
  const listEvents = (existingEvents ?? []).filter(
    (event) => event.kind === 30005 && event.pubkey.toLowerCase() === owner,
  );
  let latestCoordDeletion: number | undefined;
  const deletedEventIds = new Set<string>();
  for (const event of existingEvents ?? []) {
    if (event.kind !== 5 || event.pubkey.toLowerCase() !== owner) continue;
    for (const tag of event.tags) {
      if (tag[0] === 'a' && tag[1]) {
        const firstColon = tag[1].indexOf(':');
        const secondColon = firstColon > 0 ? tag[1].indexOf(':', firstColon + 1) : -1;
        if (secondColon > firstColon + 1) {
          const normalized = `${tag[1].slice(0, firstColon)}:${tag[1].slice(firstColon + 1, secondColon).toLowerCase()}:${tag[1].slice(secondColon + 1)}`;
          if (normalized === coordinate && (latestCoordDeletion === undefined || event.created_at > latestCoordDeletion)) {
            latestCoordDeletion = event.created_at;
          }
        }
      } else if (tag[0] === 'e' && tag[1]) {
        deletedEventIds.add(tag[1]);
      }
    }
  }

  const localCoordDeletion = getLocalSeriesDeletedAt(coordinate);
  const effectiveCoordDeletion =
    latestCoordDeletion !== undefined && localCoordDeletion !== undefined
      ? Math.max(latestCoordDeletion, localCoordDeletion)
      : (latestCoordDeletion ?? localCoordDeletion);

  for (const event of listEvents) {
    if (event.kind === 30005 && event.pubkey.toLowerCase() === owner && event.id) {
      const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1];
      if (dTag === listId) {
        const markedSeries = event.tags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
        recordObservedSeriesRevision(coordinate, owner, event.id, event.created_at, markedSeries);
      }
    }
  }
  for (const deletedId of deletedEventIds) {
    markSeriesEventDeleted(owner, deletedId);
  }

  // Exclude events covered by either relay deletion evidence or session-cached Discovery deletions
  // (including predecessors superseded by a known deleted winner).
  const survivingEvents = listEvents.filter(
    (event) => (
      !deletedEventIds.has(event.id)
      && !isSeriesEventDeleted(owner, event.id)
      && (effectiveCoordDeletion === undefined || event.created_at > effectiveCoordDeletion)
    ),
  );
  if (survivingEvents.length === 0) {
    return null;
  }

  // Pick the newest surviving owner event deterministically (highest created_at, lowest id tie-break)
  // and reject lagging responses older than the latest revision already observed in this session
  // (e.g., an older revision missing episodes or predating a conversion to an ordinary list).
  let winningEvent = survivingEvents[0];
  for (let i = 1; i < survivingEvents.length; i += 1) {
    const candidate = survivingEvents[i];
    if (
      isNewerSeriesRevision(
        { eventId: candidate.id, createdAt: candidate.created_at },
        { eventId: winningEvent.id, createdAt: winningEvent.created_at },
      )
    ) {
      winningEvent = candidate;
    }
  }
  const latestObserved = getLatestObservedSeriesRevision(coordinate);
  if (
    latestObserved
    && isNewerSeriesRevision(latestObserved, { eventId: winningEvent.id, createdAt: winningEvent.created_at })
  ) {
    return null;
  }

  const existingSeries = deduplicateVideoLists([winningEvent]).find((list) => list.id === listId);
  if (!existingSeries || !isSeriesList(existingSeries)) {
    return null;
  }
  return existingSeries;
}

/**
 * Hook to create or update a video list
 */
export function useCreateVideoList() {
  const { nostr } = useNostr();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async ({
      id,
      name,
      description,
      image,
      videoCoordinates,
      tags: listTags,
      isCollaborative,
      allowedCollaborators,
      thumbnailEventId,
      playOrder,
      members,
      sourceTags,
      mode,
      relays,
      editBase,
    }: {
      id: string;
      name: string;
      description?: string;
      image?: string;
      videoCoordinates: string[];
      members?: VideoListMember[];
      sourceTags?: string[][];
      tags?: string[];
      isCollaborative?: boolean;
      allowedCollaborators?: string[];
      thumbnailEventId?: string;
      playOrder?: PlayOrder;
      mode?: 'create' | 'edit';
      relays?: string[];
      editBase?: ListEditBase;
    }) => {
      if (!user) throw new Error('Must be logged in to create lists');

      const incomingMarksSeries = Boolean(
        sourceTags?.some((tag) => tag[0] === 'series' && tag[1] === 'true'),
      );
      const isCreateRequest = mode === 'create'
        || (mode !== 'edit' && !incomingMarksSeries && members === undefined && sourceTags === undefined && videoCoordinates.length > 0);
      let effectiveMembers = members ?? videoCoordinates
        .filter(isVideoCoordinate)
        .map(memberFromCoordinate);
      let effectiveSourceTags = sourceTags;
      let effectiveIsCollaborative = isCollaborative;
      let effectiveAllowedCollaborators = allowedCollaborators;
      const signal = AbortSignal.timeout(5000);

      if (!incomingMarksSeries) {
        const signerState = await checkSignerCoordinateState(
          nostr,
          queryClient,
          user.pubkey,
          id,
          signal,
          relays,
        );
        const existingList = signerState.list;
        if (isCreateRequest && (existingList || signerState.hasLiveCachedOrObservedList)) {
          throw new Error('A list with this identifier already exists');
        }
        if (mode === 'edit' && !existingList) {
          throw new Error('List not found');
        }
        // When saving metadata on an existing list, strictly reconcile the winning owner and
        // collaborative membership across the same lookup relays through EOSE (seeding with the
        // first read's owner event so a lagging second read can never discard a newer owner
        // revision or replacement collaborator).
        const needsCollaborativeReconciliation = Boolean(
          !isCreateRequest
          && existingList
          && (
            mode === 'edit'
            || editBase
            || (existingList.isCollaborative && existingList.allowedCollaborators && existingList.allowedCollaborators.length > 0)
          ),
        );
        if (needsCollaborativeReconciliation) {
          const reconciled = await fetchListByOwner(
            nostr,
            user.pubkey,
            id,
            signal,
            relays,
            signerState.ownerEvent ? [signerState.ownerEvent] : undefined,
          );
          if (isSeriesList(reconciled.list)) {
            throw new Error('A series with this identifier already exists');
          }
          const ownerCoord = buildSeriesCoordinate(user.pubkey, id);
          if (
            isObservedSeriesSnapshotDeleted(
              ownerCoord,
              user.pubkey,
              reconciled.ownerCreatedAt,
              reconciled.ownerEventId,
            )
          ) {
            throw new Error('List not found');
          }
          assertNoUnexplainedRegression(user.pubkey, id, reconciled, reconciled.list, editBase);

          effectiveMembers = reconciled.list.members;
          effectiveSourceTags = reconciled.list.sourceTags;

          const normalizePubkeySet = (list?: string[]) =>
            Array.from(new Set((list ?? []).map((pk) => pk.toLowerCase()))).sort().join(',');
          const collaboratorsChangedRemotely = Boolean(
            editBase
            && normalizePubkeySet(reconciled.ownerList.allowedCollaborators)
              !== normalizePubkeySet(editBase.allowedCollaborators),
          );
          const collaborationToggleChangedRemotely = Boolean(
            editBase
            && Boolean(reconciled.ownerList.isCollaborative) !== Boolean(editBase.isCollaborative),
          );

          if (allowedCollaborators === undefined) {
            effectiveAllowedCollaborators = reconciled.ownerList.allowedCollaborators;
          } else if (
            editBase
            && normalizePubkeySet(allowedCollaborators) === normalizePubkeySet(editBase.allowedCollaborators)
          ) {
            effectiveAllowedCollaborators = reconciled.ownerList.allowedCollaborators;
          } else if (collaboratorsChangedRemotely) {
            throw new Error('Collaborators changed while editing; reload and try again');
          }

          if (isCollaborative === undefined) {
            effectiveIsCollaborative = reconciled.ownerList.isCollaborative;
          } else if (editBase && Boolean(isCollaborative) === Boolean(editBase.isCollaborative)) {
            effectiveIsCollaborative = reconciled.ownerList.isCollaborative;
          } else if (
            collaborationToggleChangedRemotely
            || (!isCollaborative && collaboratorsChangedRemotely)
          ) {
            throw new Error('Collaboration settings changed while editing; reload and try again');
          }
        }
      } else {
        // Metadata edit on an existing series: require a current, owner-authored, marked series
        // revision from relays so stale edits can never recreate deleted series or undo conversions.
        const existingSeries = await fetchAuthoritativeEditableSeries(
          nostr,
          user.pubkey,
          id,
          signal,
          relays,
        );
        if (!existingSeries) {
          queryClient.invalidateQueries({ queryKey: ['video-lists'] });
          queryClient.invalidateQueries({ queryKey: ['list-detail', user.pubkey, id] });
          throw new Error('Series no longer exists or is no longer a series');
        }
        effectiveMembers = existingSeries.members;
        effectiveSourceTags = existingSeries.sourceTags;
      }

      const listMembers = effectiveMembers;
      const tags = buildListTags({
        id,
        name,
        description,
        image,
        tags: listTags,
        isCollaborative: effectiveIsCollaborative,
        allowedCollaborators: effectiveAllowedCollaborators,
        thumbnailEventId,
        playOrder,
        sourceTags: effectiveSourceTags,
      }, listMembers);

      const publishedEvent = await publishEvent({
        kind: 30005,
        content: '', // Empty for public lists
        tags,
        expectedPubkey: user.pubkey,
      });

      if (publishedEvent?.id && publishedEvent?.created_at) {
        recordObservedSeriesRevision(
          buildSeriesCoordinate(user.pubkey, id),
          user.pubkey,
          publishedEvent.id,
          publishedEvent.created_at,
          incomingMarksSeries,
        );
      }

      // Return the created list data for optimistic update using the signed event's timestamp and ID
      // so subsequent edits/removals compare against the exact published revision rather than post-ack wall time.
      return toVideoListSnapshot({
        id,
        eventId: publishedEvent?.id,
        createdAt: publishedEvent?.created_at,
        name,
        description,
        image,
        pubkey: user.pubkey,
        tags: listTags,
        isCollaborative: effectiveIsCollaborative,
        allowedCollaborators: effectiveAllowedCollaborators,
        thumbnailEventId,
        playOrder,
      }, listMembers, tags);
    },
    onSuccess: async (newList) => {
      // Optimistically add the new list to the cache immediately
      // This ensures the UI updates even if the gateway cache is stale
      if (newList && user) {
        const detailQuery = { queryKey: ['list-detail', newList.pubkey, newList.id] };
        await queryClient.cancelQueries(detailQuery);
        queryClient.setQueriesData<VideoList>(detailQuery, newList);
        queryClient.setQueryData<VideoList[]>(
          ['video-lists', user.pubkey],
          (oldLists) => {
            if (!oldLists) return [newList];
            // Add new list at the beginning (most recent first)
            return [newList, ...oldLists.filter(l => l.id !== newList.id)];
          }
        );
      }
      // Also invalidate to eventually get fresh data from server
      queryClient.invalidateQueries({ queryKey: ['video-lists'] });
      queryClient.invalidateQueries({ queryKey: ['series-discovery'] });
    }
  });
}

/**
 * Hook to add a video to a list
 */
export function useAddVideoToList() {
  const { nostr } = useNostr();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async ({
      listId,
      ownerPubkey,
      videoCoordinate,
      videoEventId,
      relays,
      editBase,
    }: {
      listId: string;
      ownerPubkey: string;
      videoCoordinate: string;
      videoEventId?: string;
      relays?: string[];
      editBase?: ListEditBase;
    }) => {
      if (!user) throw new Error('Must be logged in to modify lists');

      const signal = AbortSignal.timeout(5000);
      const ownerResult = await fetchListByOwner(nostr, ownerPubkey, listId, signal, relays);
      let currentList = ownerResult.list;
      if (isSeriesList(currentList)) {
        throw new Error('Cannot add videos to a series through generic lists');
      }
      const permissions = resolveListPermissions({
        ownerPubkey,
        isCollaborative: currentList.isCollaborative,
        allowedCollaborators: currentList.allowedCollaborators,
      }, user.pubkey);
      if (!permissions.canEditContent) {
        throw new Error('You do not have permission to edit this list');
      }
      let signerList: VideoList | null = null;
      if (user.pubkey.toLowerCase() !== ownerPubkey.toLowerCase()) {
        // Collaborative edits are signed by the collaborator at their own `30005:<signer>:<listId>`
        // address; verify the signer does not own a series at that coordinate and reconcile if the
        // signer read returned a newer collaborative revision (or learned a deletion of an earlier edit).
        signerList = await assertSignerCoordinateIsNotSeries(
          nostr,
          queryClient,
          user.pubkey,
          listId,
          signal,
          relays,
        );
      }
      const ownerCoord = buildSeriesCoordinate(ownerPubkey, listId);
      if (
        isObservedSeriesSnapshotDeleted(ownerCoord, ownerPubkey, ownerResult.ownerCreatedAt, ownerResult.ownerEventId)
      ) {
        throw new Error('List not found');
      }
      if (
        isLatestObservedRevisionLiveSeries(ownerCoord, ownerPubkey)
        || isLatestObservedRevisionLiveSeries(buildSeriesCoordinate(user.pubkey, listId), user.pubkey)
      ) {
        throw new Error('Cannot add videos to a series through generic lists');
      }
      // Recompute the winning content from all surviving candidates after the final signer read
      // so a collaborator revision deleted during that read is never republished.
      currentList = selectSurvivingCollaborativeContent(
        ownerResult.ownerList,
        ownerResult.collaboratorCandidates,
        listId,
        signerList,
      );
      if (isSeriesList(currentList)) {
        throw new Error('Cannot add videos to a series through generic lists');
      }
      assertNoUnexplainedRegression(ownerPubkey, listId, ownerResult, currentList, editBase);

      const incomingMember = memberFromCoordinate(videoCoordinate);
      const incomingVideoId = videoCoordinate.split(':').at(-1) ?? '';

      if (currentList.members.some((member) => (
        memberMatchesCoordinate(member, videoCoordinate) || memberMatchesVideoId(member, incomingVideoId, videoEventId)
      ))) {
        return; // Already in list
      }

      const tags = buildListTags(currentList, [...currentList.members, incomingMember]);

      const publishedEvent = await publishEvent({
        kind: 30005,
        content: '',
        tags,
        expectedPubkey: user.pubkey,
      });

      if (publishedEvent?.id && publishedEvent?.created_at) {
        recordObservedSeriesRevision(
          buildSeriesCoordinate(user.pubkey, listId),
          user.pubkey,
          publishedEvent.id,
          publishedEvent.created_at,
          false,
        );
      }
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['video-lists'] });
      queryClient.invalidateQueries({ queryKey: ['videos-in-lists'] });
      queryClient.invalidateQueries({ queryKey: ['list-videos'] });
      queryClient.invalidateQueries({ queryKey: ['list-detail', variables.ownerPubkey, variables.listId] });
      queryClient.invalidateQueries({ queryKey: ['series-discovery'] });
    }
  });
}

/**
 * Hook to remove a video from a list
 */
export function useRemoveVideoFromList() {
  const { nostr } = useNostr();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async ({
      listId,
      ownerPubkey,
      videoMember,
      relays,
      editBase,
    }: {
      listId: string;
      ownerPubkey: string;
      videoMember: VideoListMember;
      relays?: string[];
      editBase?: ListEditBase;
    }) => {
      if (!user) throw new Error('Must be logged in to modify lists');

      const signal = AbortSignal.timeout(5000);
      const ownerResult = await fetchListByOwner(nostr, ownerPubkey, listId, signal, relays);
      let currentList = ownerResult.list;
      if (isSeriesList(currentList)) {
        throw new Error('Cannot remove videos from a series through generic lists');
      }
      const permissions = resolveListPermissions({
        ownerPubkey,
        isCollaborative: currentList.isCollaborative,
        allowedCollaborators: currentList.allowedCollaborators,
      }, user.pubkey);
      if (!permissions.canEditContent) {
        throw new Error('You do not have permission to edit this list');
      }
      let signerList: VideoList | null = null;
      if (user.pubkey.toLowerCase() !== ownerPubkey.toLowerCase()) {
        // Collaborative edits are signed by the collaborator at their own `30005:<signer>:<listId>`
        // address; verify the signer does not own a series at that coordinate and reconcile if the
        // signer read returned a newer collaborative revision (or learned a deletion of an earlier edit).
        signerList = await assertSignerCoordinateIsNotSeries(
          nostr,
          queryClient,
          user.pubkey,
          listId,
          signal,
          relays,
        );
      }
      const ownerCoord = buildSeriesCoordinate(ownerPubkey, listId);
      if (
        isObservedSeriesSnapshotDeleted(ownerCoord, ownerPubkey, ownerResult.ownerCreatedAt, ownerResult.ownerEventId)
      ) {
        throw new Error('List not found');
      }
      if (
        isLatestObservedRevisionLiveSeries(ownerCoord, ownerPubkey)
        || isLatestObservedRevisionLiveSeries(buildSeriesCoordinate(user.pubkey, listId), user.pubkey)
      ) {
        throw new Error('Cannot remove videos from a series through generic lists');
      }
      // Recompute the winning content from all surviving candidates after the final signer read
      // so a collaborator revision deleted during that read is never republished.
      currentList = selectSurvivingCollaborativeContent(
        ownerResult.ownerList,
        ownerResult.collaboratorCandidates,
        listId,
        signerList,
      );
      if (isSeriesList(currentList)) {
        throw new Error('Cannot remove videos from a series through generic lists');
      }
      assertNoUnexplainedRegression(ownerPubkey, listId, ownerResult, currentList, editBase);

      const updatedMembers = currentList.members
        .filter(member => videoListMemberKey(member) !== videoListMemberKey(videoMember));

      const tags = buildListTags(currentList, updatedMembers);

      const publishedEvent = await publishEvent({
        kind: 30005,
        content: '',
        tags,
        expectedPubkey: user.pubkey,
      });

      if (publishedEvent?.id && publishedEvent?.created_at) {
        recordObservedSeriesRevision(
          buildSeriesCoordinate(user.pubkey, listId),
          user.pubkey,
          publishedEvent.id,
          publishedEvent.created_at,
          false,
        );
      }
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['video-lists'] });
      queryClient.invalidateQueries({ queryKey: ['videos-in-lists'] });
      queryClient.invalidateQueries({ queryKey: ['list-videos'] });
      queryClient.invalidateQueries({ queryKey: ['list-detail', variables.ownerPubkey, variables.listId] });
      queryClient.invalidateQueries({ queryKey: ['series-discovery'] });
    }
  });
}

/**
 * Hook to fetch popular/trending lists
 */
export function useTrendingVideoLists() {
  const { nostr } = useNostr();

  return useQuery({
    queryKey: ['trending-video-lists'],
    queryFn: async (context) => {
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(5000)
      ]);

      // Get recent video lists
      const since = Math.floor(Date.now() / 1000) - (7 * 24 * 60 * 60); // Last week
      const events = await nostr.query([{
        kinds: [30005],
        since,
        limit: 50
      }], { signal });

      const lists = deduplicateVideoLists(events)
        .filter((list) => list.memberCount > 0 && !isSeriesList(list))
        .sort((a, b) => {
          // Sort by number of videos and recency
          const scoreA = a.memberCount * 10 + (a.createdAt / 1000);
          const scoreB = b.memberCount * 10 + (b.createdAt / 1000);
          return scoreB - scoreA;
        })
        .slice(0, 20); // Top 20 lists

      return lists;
    },
    staleTime: 300000, // 5 minutes
    gcTime: 600000, // 10 minutes
  });
}

/**
 * Hook to delete a video list (publishes deletion event)
 */
export function useDeleteVideoList() {
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async ({ listId, ownerPubkey }: { listId: string; ownerPubkey: string }) => {
      if (!user) throw new Error('Must be logged in to delete lists');
      if (user.pubkey !== ownerPubkey) {
        throw new Error('Only the list owner can delete this list');
      }

      // Publish a kind 5 deletion event targeting the list.
      // The 'a' tag references the addressable event, and 'k' names its kind.
      const deletionEvent = await publishEvent({
        kind: 5, // NIP-09 deletion event
        content: 'List deleted by owner',
        tags: [
          ['a', `30005:${ownerPubkey}:${listId}`],
          ['k', '30005'],
        ],
        expectedPubkey: ownerPubkey,
      });

      return {
        listId,
        ownerPubkey,
        deletedAt: deletionEvent?.created_at ?? Math.floor(Date.now() / 1000),
      };
    },
    onSuccess: ({ listId, ownerPubkey, deletedAt }) => {
      // Remove from cache immediately
      if (user && user.pubkey === ownerPubkey) {
        queryClient.setQueryData<VideoList[]>(
          ['video-lists', ownerPubkey],
          (oldLists) => oldLists?.filter(l => l.id !== listId) || []
        );
      }
      markSeriesDeleted(buildSeriesCoordinate(ownerPubkey, listId), deletedAt);
      queryClient.invalidateQueries({ queryKey: ['video-lists'] });
      queryClient.invalidateQueries({ queryKey: ['list-detail', ownerPubkey, listId] });
      queryClient.invalidateQueries({ queryKey: ['trending-video-lists'] });
      queryClient.invalidateQueries({ queryKey: ['followed-users-lists'] });
      queryClient.invalidateQueries({ queryKey: ['series-discovery'] });
    }
  });
}

/**
 * Hook to fetch lists from users the current user follows
 */
export function useFollowedUsersLists(followedPubkeys: string[] | undefined) {
  const { nostr } = useNostr();

  return useQuery({
    queryKey: ['followed-users-lists', followedPubkeys?.slice(0, 50)],
    queryFn: async (context) => {
      if (!followedPubkeys || followedPubkeys.length === 0) return [];

      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(8000)
      ]);

      // Query lists from followed users (limit to first 50 to avoid huge queries)
      const pubkeysToQuery = followedPubkeys.slice(0, 50);

      const events = await nostr.query([{
        kinds: [30005],
        authors: pubkeysToQuery,
        limit: 100
      }], { signal });

      const lists = deduplicateVideoLists(events)
        .filter((list) => list.memberCount > 0 && !isSeriesList(list))
        .sort((a, b) => b.createdAt - a.createdAt);

      return lists;
    },
    enabled: !!followedPubkeys && followedPubkeys.length > 0,
    staleTime: 300000, // 5 minutes
    gcTime: 600000, // 10 minutes
  });
}
