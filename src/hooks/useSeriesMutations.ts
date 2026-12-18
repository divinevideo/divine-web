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

async function fetchLatestSeries(
  nostr: NostrQuerier,
  ownerPubkey: string,
  listId: string,
  signal: AbortSignal,
): Promise<VideoList> {
  const events = await nostr.query(
    [{
      kinds: [SERIES_LIST_KIND],
      authors: [ownerPubkey],
      '#d': [listId],
      limit: 10,
    }],
    { signal, requireComplete: true },
  );
  const latest = deduplicateVideoLists(events)[0];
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
    }: {
      ownerPubkey: string;
      listId: string;
      episodeCoordinates: string[];
    }) => {
      if (!user) throw new Error('Must be logged in to update a series');
      if (user.pubkey.toLowerCase() !== ownerPubkey.toLowerCase()) {
        throw new Error('Only the series creator can add episodes');
      }

      const signal = AbortSignal.timeout(8000);
      const latest = await fetchLatestSeries(nostr as NostrQuerier, ownerPubkey, listId, signal);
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

      return parseVideoListFromEvent(published);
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
          const updatedTags = buildRepublishedEpisodeTags(newestEvent, targetCoordinate);
          await publishEvent({
            kind: SHORT_VIDEO_KIND,
            content: newestEvent.content,
            tags: updatedTags,
          });
          succeeded.push(episodeCoord);

          const priorCoord = parseSeriesCoordinate(video.seriesCoordinate, owner)?.coordinate;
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

      if (succeeded.length > 0) {
        const signal = AbortSignal.timeout(8000);
        const latestTarget = await fetchLatestSeries(nostr as NostrQuerier, owner, targetSeries.id, signal);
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
        await publishEvent({
          kind: SERIES_LIST_KIND,
          content: '',
          tags,
        });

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
            await publishEvent({
              kind: SERIES_LIST_KIND,
              content: '',
              tags: priorTags,
            });
          } catch {
            // Keep target series append intact even if old series cleanup fails.
          }
        }
      }

      return { succeeded, failed };
    },
    onSuccess: async (_, variables) => {
      const targetCoord = buildSeriesCoordinate(variables.targetSeries.pubkey, variables.targetSeries.id);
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
    }: {
      ownerPubkey: string;
      listId: string;
      orderedEpisodeCoordinates: string[];
      removedCoordinates: string[];
      reordered: boolean;
    }) => {
      if (!user) throw new Error('Must be logged in to reorder a series');
      if (user.pubkey.toLowerCase() !== ownerPubkey.toLowerCase()) {
        throw new Error('Only the series creator can manage episodes');
      }

      const signal = AbortSignal.timeout(8000);
      const latest = await fetchLatestSeries(nostr as NostrQuerier, ownerPubkey, listId, signal);
      const nextMembers = reconcileSeriesEpisodeOrder({
        latestMembers: latest.members,
        ownerPubkey,
        orderedEpisodeCoordinates,
        removedCoordinates: new Set(removedCoordinates),
        reordered,
      });

      const tags = buildSeriesRevisionTags(latest, nextMembers);
      const published = await publishEvent({
        kind: SERIES_LIST_KIND,
        content: '',
        tags,
      });

      return parseVideoListFromEvent(published);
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
