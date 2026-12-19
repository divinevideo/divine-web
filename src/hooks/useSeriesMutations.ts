// ABOUTME: Mutation hooks for relay-confirmed series creation, appending episodes, adding published videos, and saving episode order

import { useNostr } from '@nostrify/react';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { PRIMARY_RELAY } from '@/config/relays';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { seriesListQueryKey } from '@/hooks/useSeriesLookup';
import type { CachedNostrQueryOptions } from '@/lib/cachedNostr';
import { readUntilEose, type RelaySource } from '@/lib/cashu/relayRead';
import { compareNostrEventsByNewest } from '@/lib/nostrEvents';
import { getLocalSeriesDeletedAt, isSeriesEventDeleted, markSeriesDeleted, markSeriesEventDeleted } from '@/lib/seriesDiscoveryCache';
import { excludeDeletedListEvents } from '@/lib/listEventDeletions';
import {
  parseVideoListFromEvent,
  type VideoList,
  type VideoListMember,
} from '@/lib/parseVideoListFromEvent';
import {
  buildSeriesCoordinate,
  extractSeriesCoordinateFromTags,
  isSeriesList,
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

// Track the newest revision THIS session itself published per series coordinate so
// read-after-write lag on relays never causes immediate follow-up appends, adds, or reorders
// to fail or drop items. Never populated from unverified caller snapshots.
const recentPublishedSeries = new Map<string, NostrEvent>();

export function resetSeriesMutationCacheForTests(): void {
  recentPublishedSeries.clear();
}

export function getRecentPublishedSeries(ownerPubkey: string, listId: string): VideoList | undefined {
  if (!ownerPubkey || !listId) return undefined;
  const coord = buildSeriesCoordinate(ownerPubkey, listId);
  const event = recentPublishedSeries.get(coord);
  if (!event || isSeriesEventDeleted(ownerPubkey, event.id)
    || event.created_at <= (getLocalSeriesDeletedAt(coord) ?? -Infinity)) return undefined;
  return parseVideoListFromEvent(event) ?? undefined;
}

export function recordPublishedSeries(event: NostrEvent): void {
  const list = parseVideoListFromEvent(event);
  if (!list || !isSeriesList(list)) return;
  const coord = buildSeriesCoordinate(list.pubkey, list.id);
  const existing = recentPublishedSeries.get(coord);
  if (!existing || compareNostrEventsByNewest(event, existing) < 0) {
    recentPublishedSeries.set(coord, event);
  }
}

function isRelaySource(client: unknown): client is RelaySource {
  return typeof client === 'object' && client !== null && typeof (client as RelaySource).relay === 'function';
}

export function nextMonotonicTimestamp(previousCreatedAt: number | undefined): number {
  const nowSec = Math.floor(Date.now() / 1000);
  return previousCreatedAt !== undefined ? Math.max(nowSec, previousCreatedAt + 1) : nowSec;
}

function getLatestDeletionTimestamp(
  events: readonly NostrEvent[],
  ownerPubkey: string,
  seriesCoordinate: string,
): number | undefined {
  const owner = ownerPubkey.toLowerCase();
  let maxDeletedAt: number | undefined;
  for (const event of events) {
    if (event.kind !== 5 || event.pubkey.toLowerCase() !== owner) continue;
    const targetsSeries = event.tags.some((tag) => {
      if (tag[0] !== 'a' || !tag[1]) return false;
      const first = tag[1].indexOf(':');
      const second = first > 0 ? tag[1].indexOf(':', first + 1) : -1;
      if (second <= first + 1) return false;
      const normalized = `${tag[1].slice(0, first)}:${tag[1].slice(first + 1, second).toLowerCase()}:${tag[1].slice(second + 1)}`;
      return normalized === seriesCoordinate;
    });
    if (targetsSeries && (maxDeletedAt === undefined || event.created_at > maxDeletedAt)) {
      maxDeletedAt = event.created_at;
    }
  }
  return maxDeletedAt;
}

export class SeriesNotFoundError extends Error {
  constructor(message = 'Series not found on relays') {
    super(message);
    this.name = 'SeriesNotFoundError';
  }
}

export function seedSeriesCaches(queryClient: QueryClient, updated: VideoList): void {
  const coord = buildSeriesCoordinate(updated.pubkey, updated.id);
  queryClient.setQueryData<VideoList | null>(seriesListQueryKey(coord), updated);
  queryClient.setQueriesData<VideoList | null>(
    { queryKey: ['list-detail', updated.pubkey, updated.id] },
    updated,
  );
  // Only update `video-lists` when already populated so seeding never creates an incomplete
  // single-item cache that hides the creator's other lists for the 60s staleTime window.
  queryClient.setQueryData<VideoList[] | undefined>(['video-lists', updated.pubkey], (previous) => (
    previous ? [updated, ...previous.filter((item) => item.id !== updated.id)] : previous
  ));
}

/**
 * Fetch the authoritative latest series revision from the primary relay (requiring EOSE
 * when a RelaySource is available). Only falls back to `recentPublishedSeries` (revisions
 * published by this session), and never resurrects a series confirmed deleted by kind 5.
 */
async function findLatestSeries(
  nostr: unknown,
  ownerPubkey: string,
  listId: string,
  signal: AbortSignal,
): Promise<VideoList | null> {
  const coord = buildSeriesCoordinate(ownerPubkey, listId);
  const recentLocal = recentPublishedSeries.get(coord);
  const filters: NostrFilter[] = [
    {
      kinds: [SERIES_LIST_KIND],
      authors: [ownerPubkey],
      '#d': [listId],
      limit: 10,
    },
    {
      kinds: [5],
      authors: [ownerPubkey],
      '#a': [coord],
      limit: 10,
    },
  ];

  if (recentLocal) {
    filters.push({ kinds: [5], authors: [ownerPubkey], '#e': [recentLocal.id] });
  }
  const events = isRelaySource(nostr)
    ? await readUntilEose(nostr, PRIMARY_RELAY.url, filters, signal)
    : await (nostr as NostrQuerier).query(filters, { signal, requireComplete: true });
  signal.throwIfAborted();

  const relayDeletedAt = getLatestDeletionTimestamp(events, ownerPubkey, coord);
  if (relayDeletedAt !== undefined) markSeriesDeleted(coord, relayDeletedAt);
  for (const event of events) {
    if (event.kind !== 5 || event.pubkey.toLowerCase() !== ownerPubkey.toLowerCase()) continue;
    for (const [name, target] of event.tags) {
      if (name === 'e' && target) markSeriesEventDeleted(ownerPubkey, target);
    }
  }
  const deletedAt = Math.max(
    relayDeletedAt ?? -Infinity,
    getLocalSeriesDeletedAt(coord) ?? -Infinity,
  );
  const candidates = events.filter((event) => event.kind === SERIES_LIST_KIND
    && event.pubkey.toLowerCase() === ownerPubkey.toLowerCase()
    && event.tags.some((tag) => tag[0] === 'd' && tag[1] === listId));
  if (recentLocal) candidates.push(recentLocal);
  const latestEvent = excludeDeletedListEvents(candidates, events)
    .filter((event) => event.created_at > deletedAt && !isSeriesEventDeleted(event.pubkey, event.id))
    .sort(compareNostrEventsByNewest)[0];
  const latest = latestEvent ? parseVideoListFromEvent(latestEvent) : null;

  return latest && isSeriesList(latest) ? latest : null;
}

export async function fetchLatestSeries(
  nostr: unknown,
  ownerPubkey: string,
  listId: string,
  signal: AbortSignal,
): Promise<VideoList> {
  const latest = await findLatestSeries(nostr, ownerPubkey, listId, signal);
  if (!latest) throw new SeriesNotFoundError();
  return latest;
}

async function findNewestVideoRevision(
  nostr: unknown,
  authorPubkey: string,
  dTag: string,
  signal: AbortSignal,
): Promise<NostrEvent | null> {
  const filters: NostrFilter[] = [{
    kinds: [SHORT_VIDEO_KIND],
    authors: [authorPubkey],
    '#d': [dTag],
    limit: 10,
  }];
  const events = isRelaySource(nostr)
    ? await readUntilEose(nostr, PRIMARY_RELAY.url, filters, signal)
    : await (nostr as NostrQuerier).query(filters, { signal, requireComplete: true });
  signal.throwIfAborted();
  const matching = events
    .filter((event) => (
      event.kind === SHORT_VIDEO_KIND
      && event.pubkey.toLowerCase() === authorPubkey.toLowerCase()
      && event.tags.some((tag) => tag[0] === 'd' && tag[1] === dTag)
    ))
    .sort(compareNostrEventsByNewest);
  return matching[0] ?? null;
}

async function fetchNewestVideoRevision(
  nostr: unknown,
  authorPubkey: string,
  dTag: string,
  signal: AbortSignal,
): Promise<NostrEvent> {
  const current = await findNewestVideoRevision(nostr, authorPubkey, dTag, signal);
  if (!current) throw new Error('Video event not found on relays');
  return current;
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

      // useNostrPublish routes kind 30005 through publishToPrimary and rejects
      // if the primary relay does not accept the event.
      const published = await publishEvent({
        expectedPubkey: user.pubkey,
        kind: SERIES_LIST_KIND,
        content: '',
        tags,
      });

      const parsed = parseVideoListFromEvent(published);
      if (!parsed) {
        throw new Error('Failed to parse created series');
      }
      recordPublishedSeries(published);
      return parsed;
    },
    onSuccess: async (created) => {
      seedSeriesCaches(queryClient, created);
      await queryClient.invalidateQueries({ queryKey: ['series-discovery'] });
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
      const latest = await fetchLatestSeries(nostr, ownerPubkey, listId, signal);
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
        expectedPubkey: user.pubkey,
        kind: SERIES_LIST_KIND,
        content: '',
        tags,
        created_at: nextMonotonicTimestamp(latest.createdAt),
      });

      const updated = parseVideoListFromEvent(published);
      recordPublishedSeries(published);
      return updated;
    },
    onSuccess: async (updated, variables) => {
      if (updated) {
        seedSeriesCaches(queryClient, updated);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['list-videos', variables.ownerPubkey, variables.listId] }),
        queryClient.invalidateQueries({ queryKey: ['series-discovery'] }),
        queryClient.invalidateQueries({ queryKey: ['series-add-candidates'] }),
      ]);
    },
  });
}

export interface PendingSeriesListUpdates {
  succeeded: string[];
  movedFromSeries: Record<string, string[]>;
  targetNeedsAppend: boolean;
  confirmedVideoRevisions?: Record<string, Pick<NostrEvent, 'id' | 'created_at'>>;
}

export interface AddPublishedVideosOutcome {
  succeeded: string[];
  failed: Array<{ coordinate: string; error: string }>;
  targetAppendFailed: boolean;
  cleanupFailed: string[];
  pendingListUpdates: PendingSeriesListUpdates | null;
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
      retryListUpdates,
    }: {
      targetSeries: VideoList;
      videos: Array<Pick<ParsedVideoData, 'id' | 'pubkey' | 'vineId' | 'seriesCoordinate'>>;
      retryListUpdates?: PendingSeriesListUpdates;
    }): Promise<AddPublishedVideosOutcome> => {
      if (!user) throw new Error('Must be logged in to add episodes');
      const owner = user.pubkey.toLowerCase();
      if (targetSeries.pubkey.toLowerCase() !== owner) {
        throw new Error('Only the series creator can add episodes');
      }

      const targetCoordinate = buildSeriesCoordinate(owner, targetSeries.id);
      const succeeded: string[] = [];
      const confirmedVideoRevisions = { ...retryListUpdates?.confirmedVideoRevisions };
      const failed: Array<{ coordinate: string; error: string }> = [];
      const movedFromSeries = new Map<string, Set<string>>();

      // Confirm the target still exists before changing any published video or resuming a repair.
      await fetchLatestSeries(nostr, owner, targetSeries.id, AbortSignal.timeout(8000));
      if (retryListUpdates) {
        const episodePrefix = `${SHORT_VIDEO_KIND}:${owner}:`;
        for (const coord of retryListUpdates.succeeded) {
          if (!coord.startsWith(episodePrefix) || coord.length === episodePrefix.length) continue;
          const current = await findNewestVideoRevision(nostr, owner, coord.slice(episodePrefix.length), AbortSignal.timeout(8000));
          if (!current) continue;
          const confirmed = confirmedVideoRevisions[coord];
          const readLagging = confirmed && (current.created_at < confirmed.created_at
            || (current.created_at === confirmed.created_at && current.id > confirmed.id));
          if (readLagging || extractSeriesCoordinateFromTags(current.tags, owner) === targetCoordinate) {
            succeeded.push(coord);
          }
        }
        const stillMoving = new Set(succeeded);
        for (const [priorCoord, coords] of Object.entries(retryListUpdates.movedFromSeries)) {
          const remaining = coords.filter((coord) => stillMoving.has(coord));
          if (remaining.length > 0) movedFromSeries.set(priorCoord, new Set(remaining));
        }
      } else {
        for (const video of videos) {
          if (!video.vineId || video.pubkey.toLowerCase() !== owner) continue;
          const episodeCoord = `${SHORT_VIDEO_KIND}:${owner}:${video.vineId}`;
          try {
            const signal = AbortSignal.timeout(8000);
            const newestEvent = await fetchNewestVideoRevision(
              nostr,
              owner,
              video.vineId,
              signal,
            );
            // Determine prior series BEFORE republishing so a later list-write failure cannot lose it.
            const priorCoord = extractSeriesCoordinateFromTags(newestEvent.tags, owner);
            const confirmedPrior = parseSeriesCoordinate(video.seriesCoordinate, owner)?.coordinate;
            if (priorCoord && priorCoord !== targetCoordinate && priorCoord !== confirmedPrior) {
              throw new Error('Video changed series since selection');
            }

            const updatedTags = buildRepublishedEpisodeTags(newestEvent, targetCoordinate);
            const publishedVideo = await publishEvent({
              expectedPubkey: user.pubkey,
              kind: SHORT_VIDEO_KIND,
              content: newestEvent.content,
              tags: updatedTags,
              created_at: nextMonotonicTimestamp(newestEvent.created_at),
            });
            succeeded.push(episodeCoord);
            confirmedVideoRevisions[episodeCoord] = { id: publishedVideo.id, created_at: publishedVideo.created_at };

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
      }

      let updatedSeries: VideoList | null = null;
      let targetAppendFailed = false;
      const cleanupFailed: string[] = [];
      const remainingMoved = new Map<string, Set<string>>();

      if (succeeded.length > 0) {
        const shouldAppendTarget = retryListUpdates ? retryListUpdates.targetNeedsAppend : true;
        if (shouldAppendTarget) {
          try {
            const signal = AbortSignal.timeout(8000);
            const latestTarget = await fetchLatestSeries(nostr, owner, targetSeries.id, signal);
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
              expectedPubkey: user.pubkey,
              kind: SERIES_LIST_KIND,
              content: '',
              tags,
              created_at: nextMonotonicTimestamp(latestTarget.createdAt),
            });
            updatedSeries = parseVideoListFromEvent(publishedTarget);
            recordPublishedSeries(publishedTarget);
          } catch {
            targetAppendFailed = true;
          }
        }

        if (targetAppendFailed) {
          // Preserve every old-series cleanup entry for retry once the target append succeeds.
          for (const [priorCoord, coords] of movedFromSeries) {
            cleanupFailed.push(priorCoord);
            remainingMoved.set(priorCoord, new Set(coords));
          }
        } else {
          // Remove moved episodes from their previous series (one revision per previous series).
          for (const [priorCoord, movedCoords] of movedFromSeries) {
            const parsedPrior = parseSeriesCoordinate(priorCoord, owner);
            if (!parsedPrior) continue;
            try {
              const priorSignal = AbortSignal.timeout(8000);
              const latestPrior = await findLatestSeries(nostr, owner, parsedPrior.dTag, priorSignal);
              // A complete read confirming the prior series is gone leaves nothing to clean up.
              if (!latestPrior) continue;
              const nextPriorMembers = latestPrior.members.filter(
                (member) => !(member.type === 'a' && movedCoords.has(member.value)),
              );
              if (nextPriorMembers.length === latestPrior.members.length) continue;
              const priorTags = buildSeriesRevisionTags(latestPrior, nextPriorMembers);
              const publishedPrior = await publishEvent({
                expectedPubkey: user.pubkey,
                kind: SERIES_LIST_KIND,
                content: '',
                tags: priorTags,
                created_at: nextMonotonicTimestamp(latestPrior.createdAt),
              });
              const updatedPrior = parseVideoListFromEvent(publishedPrior);
              recordPublishedSeries(publishedPrior);
              if (updatedPrior) {
                seedSeriesCaches(queryClient, updatedPrior);
              }
            } catch (error) {
              if (error instanceof SeriesNotFoundError) {
                // Old series is confirmed deleted or absent on the primary relay: nothing left to clean up.
                continue;
              }
              cleanupFailed.push(priorCoord);
              remainingMoved.set(priorCoord, new Set(movedCoords));
            }
          }
        }
      }

      const pendingListUpdates: PendingSeriesListUpdates | null =
        targetAppendFailed || remainingMoved.size > 0
          ? {
              succeeded,
              movedFromSeries: Object.fromEntries(
                Array.from(remainingMoved.entries()).map(([k, v]) => [k, Array.from(v)]),
              ),
              targetNeedsAppend: targetAppendFailed,
              confirmedVideoRevisions,
            }
          : null;

      return {
        succeeded,
        failed,
        targetAppendFailed,
        cleanupFailed,
        pendingListUpdates,
        updatedSeries,
      };
    },
    onSuccess: async (outcome, variables) => {
      if (outcome.updatedSeries) {
        seedSeriesCaches(queryClient, outcome.updatedSeries);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['list-videos', variables.targetSeries.pubkey, variables.targetSeries.id] }),
        queryClient.invalidateQueries({ queryKey: ['series-discovery'] }),
        queryClient.invalidateQueries({ queryKey: ['series-add-candidates'] }),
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
      initialSeriesEpisodeCoordinates,
    }: {
      ownerPubkey: string;
      listId: string;
      orderedEpisodeCoordinates: string[];
      removedCoordinates: string[];
      reordered: boolean;
      initialSeriesEpisodeCoordinates?: string[];
    }) => {
      if (!user) throw new Error('Must be logged in to reorder a series');
      if (user.pubkey.toLowerCase() !== ownerPubkey.toLowerCase()) {
        throw new Error('Only the series creator can manage episodes');
      }

      const signal = AbortSignal.timeout(8000);
      const latest = await fetchLatestSeries(nostr, ownerPubkey, listId, signal);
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
        expectedPubkey: user.pubkey,
        kind: SERIES_LIST_KIND,
        content: '',
        tags,
        created_at: nextMonotonicTimestamp(latest.createdAt),
      });

      const updated = parseVideoListFromEvent(published);
      recordPublishedSeries(published);
      return updated;
    },
    onSuccess: async (updated, variables) => {
      if (updated) {
        seedSeriesCaches(queryClient, updated);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['list-videos', variables.ownerPubkey, variables.listId] }),
        queryClient.invalidateQueries({ queryKey: ['series-discovery'] }),
        queryClient.invalidateQueries({ queryKey: ['series-add-candidates'] }),
      ]);
    },
  });
}
