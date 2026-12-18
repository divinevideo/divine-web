// ABOUTME: Mutation hooks for relay-confirmed series creation, appending episodes, adding published videos, and saving episode order

import { useNostr } from '@nostrify/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { seriesListQueryKey } from '@/hooks/useSeriesLookup';
import type { CachedNostrQueryOptions } from '@/lib/cachedNostr';
import { compareNostrEventsByNewest } from '@/lib/nostrEvents';
import {
  deduplicateVideoLists,
  parseVideoListFromEvent,
  type VideoList,
  type VideoListMember,
} from '@/lib/parseVideoListFromEvent';
import {
  buildSeriesCoordinate,
  extractSeriesCoordinateFromTags,
  parseSeriesCoordinate,
  SERIES_LIST_KIND,
} from '@/lib/series';
import {
  buildNewSeriesTags,
  buildRepublishedEpisodeTags,
  buildSeriesRevisionTags,
  generateSeriesId,
  reconcileSeriesEpisodeOrder,
} from '@/lib/seriesMutations';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';

interface NostrQuerier {
  query: (filters: NostrFilter[], options: CachedNostrQueryOptions) => Promise<NostrEvent[]>;
}

// Track the newest locally published revision per series coordinate so read-after-write lag
// on relays never causes immediate follow-up appends, adds, or reorders to fail or drop items.
const recentPublishedSeries = new Map<string, VideoList>();

export function resetSeriesMutationCacheForTests(): void {
  recentPublishedSeries.clear();
}

function recordPublishedSeries(list: VideoList | null | undefined): void {
  if (!list) return;
  const coord = buildSeriesCoordinate(list.pubkey, list.id);
  const existing = recentPublishedSeries.get(coord);
  if (!existing || list.createdAt >= existing.createdAt) {
    recentPublishedSeries.set(coord, list);
  }
}

function selectNewestSeriesRevision(
  relayRevision: VideoList | undefined,
  knownRevision: VideoList | undefined,
  recentLocalRevision: VideoList | undefined,
): VideoList | null {
  // Prefer local/recent revision on equal createdAt because Nostr timestamps are whole seconds
  // and a relay may still serve the prior revision from the same second.
  let best: VideoList | null = null;
  for (const candidate of [relayRevision, knownRevision, recentLocalRevision]) {
    if (!candidate) continue;
    if (!best || candidate.createdAt >= best.createdAt) {
      best = candidate;
    }
  }
  return best;
}

async function fetchLatestSeries(
  nostr: NostrQuerier,
  ownerPubkey: string,
  listId: string,
  signal: AbortSignal,
  knownRevision?: VideoList,
): Promise<VideoList> {
  const coord = buildSeriesCoordinate(ownerPubkey, listId);
  const recentLocal = recentPublishedSeries.get(coord);
  const events = await nostr.query(
    [{
      kinds: [SERIES_LIST_KIND],
      authors: [ownerPubkey],
      '#d': [listId],
      limit: 10,
    }],
    { signal, requireComplete: true },
  );
  const relayLatest = deduplicateVideoLists(events)[0];
  const latest = selectNewestSeriesRevision(relayLatest, knownRevision, recentLocal);
  if (!latest) {
    throw new Error('Series not found on relays');
  }
  return latest;
}

async function fetchNewestVideoRevision(
  nostr: NostrQuerier,
  authorPubkey: string,
  dTag: string,
  signal: AbortSignal,
): Promise<NostrEvent> {
  const events = await nostr.query(
    [{
      kinds: [SHORT_VIDEO_KIND],
      authors: [authorPubkey],
      '#d': [dTag],
      limit: 10,
    }],
    { signal, requireComplete: true },
  );
  const matching = events
    .filter((event) => (
      event.kind === SHORT_VIDEO_KIND
      && event.pubkey.toLowerCase() === authorPubkey.toLowerCase()
      && event.tags.some((tag) => tag[0] === 'd' && tag[1] === dTag)
    ))
    .sort(compareNostrEventsByNewest);
  if (matching.length === 0) {
    throw new Error('Video event not found on relays');
  }
  return matching[0];
}

export function useCreateSeries() {
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async ({ name, description }: { name: string; description?: string }) => {
      if (!user) throw new Error('Must be logged in to create a series');
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error('Series name is required');

      const id = generateSeriesId();
      const tags = buildNewSeriesTags({ id, name: trimmedName, description });

      // useNostrPublish routes kind 30005 through publishListToPrimary and rejects
      // if the primary relay does not accept the event.
      const published = await publishEvent({
        kind: SERIES_LIST_KIND,
        content: '',
        tags,
      });

      const parsed = parseVideoListFromEvent(published);
      if (!parsed) {
        throw new Error('Failed to parse created series');
      }
      recordPublishedSeries(parsed);
      return parsed;
    },
    onSuccess: async (created) => {
      const coord = buildSeriesCoordinate(created.pubkey, created.id);
      queryClient.setQueryData<VideoList[]>(['video-lists', created.pubkey], (previous) => (
        previous ? [created, ...previous.filter((item) => item.id !== created.id)] : [created]
      ));
      queryClient.setQueryData<VideoList | null>(seriesListQueryKey(coord), created);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['video-lists'] }),
        queryClient.invalidateQueries({ queryKey: seriesListQueryKey(coord) }),
        queryClient.invalidateQueries({ queryKey: ['series-discovery'] }),
      ]);
    },
  });
}

export function useAppendEpisodesToSeries() {
  const { nostr } = useNostr();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async ({
      ownerPubkey,
      listId,
      episodeCoordinates,
      knownSeries,
    }: {
      ownerPubkey: string;
      listId: string;
      episodeCoordinates: string[];
      knownSeries?: VideoList;
    }) => {
      if (!user) throw new Error('Must be logged in to update a series');
      if (user.pubkey.toLowerCase() !== ownerPubkey.toLowerCase()) {
        throw new Error('Only the series creator can add episodes');
      }

      const signal = AbortSignal.timeout(8000);
      const latest = await fetchLatestSeries(
        nostr as NostrQuerier,
        ownerPubkey,
        listId,
        signal,
        knownSeries,
      );
      const existingCoords = new Set(
        latest.members.filter((m) => m.type === 'a').map((m) => m.value),
      );
      const additions: VideoListMember[] = [];
      for (const coord of episodeCoordinates) {
        if (!existingCoords.has(coord)) {
          existingCoords.add(coord);
          additions.push({ type: 'a', value: coord });
        }
      }

      const nextMembers = [...latest.members, ...additions];
      const tags = buildSeriesRevisionTags(latest, nextMembers);
      const published = await publishEvent({
        kind: SERIES_LIST_KIND,
        content: '',
        tags,
      });

      const updated = parseVideoListFromEvent(published);
      recordPublishedSeries(updated);
      return updated;
    },
    onSuccess: async (updated, variables) => {
      const coord = buildSeriesCoordinate(variables.ownerPubkey, variables.listId);
      if (updated) {
        queryClient.setQueryData<VideoList | null>(seriesListQueryKey(coord), updated);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['video-lists'] }),
        queryClient.invalidateQueries({ queryKey: ['list-detail', variables.ownerPubkey, variables.listId] }),
        queryClient.invalidateQueries({ queryKey: ['list-videos', variables.ownerPubkey, variables.listId] }),
        queryClient.invalidateQueries({ queryKey: seriesListQueryKey(coord) }),
        queryClient.invalidateQueries({ queryKey: ['series-discovery'] }),
      ]);
    },
  });
}

export interface AddPublishedVideosOutcome {
  succeeded: string[];
  failed: Array<{ coordinate: string; error: string }>;
  cleanupFailed: string[];
  updatedSeries: VideoList | null;
}

export function useAddPublishedVideosToSeries() {
  const { nostr } = useNostr();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async ({
      targetSeries,
      videos,
    }: {
      targetSeries: VideoList;
      videos: Array<Pick<ParsedVideoData, 'id' | 'pubkey' | 'vineId' | 'seriesCoordinate'>>;
    }): Promise<AddPublishedVideosOutcome> => {
      if (!user) throw new Error('Must be logged in to add episodes');
      const owner = user.pubkey.toLowerCase();
      if (targetSeries.pubkey.toLowerCase() !== owner) {
        throw new Error('Only the series creator can add episodes');
      }

      const targetCoordinate = buildSeriesCoordinate(owner, targetSeries.id);
      const succeeded: string[] = [];
      const failed: Array<{ coordinate: string; error: string }> = [];
      const cleanupFailed: string[] = [];
      const movedFromSeries = new Map<string, Set<string>>();

      for (const video of videos) {
        if (!video.vineId || video.pubkey.toLowerCase() !== owner) continue;
        const episodeCoord = `${SHORT_VIDEO_KIND}:${owner}:${video.vineId}`;
        try {
          const signal = AbortSignal.timeout(8000);
          const newestEvent = await fetchNewestVideoRevision(
            nostr as NostrQuerier,
            owner,
            video.vineId,
            signal,
          );
          // Read prior series membership from the freshest video revision rather than stale picker cache.
          const freshSeriesCoord = extractSeriesCoordinateFromTags(newestEvent.tags, owner) ?? video.seriesCoordinate;
          const updatedTags = buildRepublishedEpisodeTags(newestEvent, targetCoordinate);
          await publishEvent({
            kind: SHORT_VIDEO_KIND,
            content: newestEvent.content,
            tags: updatedTags,
          });
          succeeded.push(episodeCoord);

          const priorCoord = parseSeriesCoordinate(freshSeriesCoord, owner)?.coordinate;
          if (priorCoord && priorCoord !== targetCoordinate) {
            const set = movedFromSeries.get(priorCoord) ?? new Set<string>();
            set.add(episodeCoord);
            movedFromSeries.set(priorCoord, set);
          }
        } catch (error) {
          failed.push({
            coordinate: episodeCoord,
            error: error instanceof Error ? error.message : 'Failed to update video',
          });
        }
      }

      let updatedSeries: VideoList | null = null;
      if (succeeded.length > 0) {
        const signal = AbortSignal.timeout(8000);
        const latestTarget = await fetchLatestSeries(
          nostr as NostrQuerier,
          owner,
          targetSeries.id,
          signal,
          targetSeries,
        );
        const existingCoords = new Set(
          latestTarget.members.filter((m) => m.type === 'a').map((m) => m.value),
        );
        const additions: VideoListMember[] = [];
        for (const coord of succeeded) {
          if (!existingCoords.has(coord)) {
            existingCoords.add(coord);
            additions.push({ type: 'a', value: coord });
          }
        }
        const tags = buildSeriesRevisionTags(latestTarget, [...latestTarget.members, ...additions]);
        const publishedTarget = await publishEvent({
          kind: SERIES_LIST_KIND,
          content: '',
          tags,
        });
        updatedSeries = parseVideoListFromEvent(publishedTarget);
        recordPublishedSeries(updatedSeries);

        // Remove moved episodes from their previous series (one revision per previous series).
        for (const [priorCoord, movedCoords] of movedFromSeries) {
          const parsedPrior = parseSeriesCoordinate(priorCoord, owner);
          if (!parsedPrior) continue;
          try {
            const priorSignal = AbortSignal.timeout(8000);
            const latestPrior = await fetchLatestSeries(
              nostr as NostrQuerier,
              owner,
              parsedPrior.dTag,
              priorSignal,
            );
            const nextPriorMembers = latestPrior.members.filter(
              (member) => !(member.type === 'a' && movedCoords.has(member.value)),
            );
            const priorTags = buildSeriesRevisionTags(latestPrior, nextPriorMembers);
            const publishedPrior = await publishEvent({
              kind: SERIES_LIST_KIND,
              content: '',
              tags: priorTags,
            });
            recordPublishedSeries(parseVideoListFromEvent(publishedPrior));
          } catch {
            cleanupFailed.push(priorCoord);
          }
        }
      }

      return { succeeded, failed, cleanupFailed, updatedSeries };
    },
    onSuccess: async (outcome, variables) => {
      const targetCoord = buildSeriesCoordinate(variables.targetSeries.pubkey, variables.targetSeries.id);
      if (outcome.updatedSeries) {
        queryClient.setQueryData<VideoList | null>(seriesListQueryKey(targetCoord), outcome.updatedSeries);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['video-lists'] }),
        queryClient.invalidateQueries({ queryKey: ['list-detail'] }),
        queryClient.invalidateQueries({ queryKey: ['list-videos'] }),
        queryClient.invalidateQueries({ queryKey: seriesListQueryKey(targetCoord) }),
        queryClient.invalidateQueries({ queryKey: ['series-discovery'] }),
      ]);
    },
  });
}

export function useSaveSeriesEpisodeOrder() {
  const { nostr } = useNostr();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async ({
      ownerPubkey,
      listId,
      orderedEpisodeCoordinates,
      removedCoordinates,
      reordered,
      knownSeries,
      initialSeriesEpisodeCoordinates,
    }: {
      ownerPubkey: string;
      listId: string;
      orderedEpisodeCoordinates: string[];
      removedCoordinates: string[];
      reordered: boolean;
      knownSeries?: VideoList;
      initialSeriesEpisodeCoordinates?: string[];
    }) => {
      if (!user) throw new Error('Must be logged in to reorder a series');
      if (user.pubkey.toLowerCase() !== ownerPubkey.toLowerCase()) {
        throw new Error('Only the series creator can manage episodes');
      }

      const signal = AbortSignal.timeout(8000);
      const latest = await fetchLatestSeries(
        nostr as NostrQuerier,
        ownerPubkey,
        listId,
        signal,
        knownSeries,
      );
      const nextMembers = reconcileSeriesEpisodeOrder({
        latestMembers: latest.members,
        ownerPubkey,
        orderedEpisodeCoordinates,
        removedCoordinates: new Set(removedCoordinates),
        reordered,
        initialSeriesEpisodeCoordinates,
      });

      const tags = buildSeriesRevisionTags(latest, nextMembers);
      const published = await publishEvent({
        kind: SERIES_LIST_KIND,
        content: '',
        tags,
      });

      const updated = parseVideoListFromEvent(published);
      recordPublishedSeries(updated);
      return updated;
    },
    onSuccess: async (updated, variables) => {
      const coord = buildSeriesCoordinate(variables.ownerPubkey, variables.listId);
      if (updated) {
        queryClient.setQueryData<VideoList | null>(seriesListQueryKey(coord), updated);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['video-lists'] }),
        queryClient.invalidateQueries({ queryKey: ['list-detail', variables.ownerPubkey, variables.listId] }),
        queryClient.invalidateQueries({ queryKey: ['list-videos', variables.ownerPubkey, variables.listId] }),
        queryClient.invalidateQueries({ queryKey: seriesListQueryKey(coord) }),
        queryClient.invalidateQueries({ queryKey: ['series-discovery'] }),
      ]);
    },
  });
}
