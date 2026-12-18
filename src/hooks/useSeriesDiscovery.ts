// ABOUTME: Infinite discovery hook for public video series backed by Funnelcake /api/v2/lists/discover?kind=30005&series=only

import { useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { NostrEvent } from '@nostrify/nostrify';
import { API_CONFIG } from '@/config/api';
import {
  useAgeRestrictedPreference,
  useDiscoveredAgeRestrictedIds,
} from '@/hooks/useAgeRestrictedPreference';
import { useFeedBlocklist } from '@/hooks/useFeedBlocklist';
import { useContentModeration } from '@/hooks/useModeration';
import { useFunnelcakeSupport } from '@/hooks/useVideoProvider';
import { discoverPublicLists } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { deduplicateVideoLists, type VideoList } from '@/lib/parseVideoListFromEvent';
import {
  buildSeriesCoordinate,
  getSeriesEpisodeCoordinates,
  isSeriesList,
  SERIES_LIST_KIND,
} from '@/lib/series';
import {
  getLocalSeriesDeletedAt,
  isSeriesEventDeleted,
  markSeriesDeleted,
  markSeriesEventDeleted,
} from '@/lib/seriesDiscoveryCache';
import { shouldMaskSeriesEpisodeThumbnail } from '@/lib/seriesEpisodeSlots';
import { parseVideoEvents } from '@/lib/videoParser';
import type { FunnelcakeListCard } from '@/types/funnelcake';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';

const SERIES_DISCOVERY_PAGE_SIZE = 20;

export interface DiscoveredSeriesEpisodePreview {
  /** Authoritative 1-based episode number from hydrated series membership (omitted when unverified). */
  number?: number;
  videoId: string;
  title: string;
  thumbnailUrl?: string;
  /** Authoritative 0-based index in `list.members` for `?play=` deep links (omitted when unverified). */
  listIndex?: number;
  episodeCoordinate?: string;
  video?: ParsedVideoData;
  /** Whether the preview's raw thumbnail must be replaced by a neutral placeholder. */
  maskThumbnail?: boolean;
}

export interface DiscoveredSeriesItem {
  coordinate: string;
  eventId?: string;
  pubkey: string;
  listId: string;
  title: string;
  description?: string;
  image?: string;
  episodeCount: number;
  updatedAt: number;
  previews: DiscoveredSeriesEpisodePreview[];
  hydratedList?: VideoList;
  /** Latest confirmed deletion timestamp (unix seconds) observed on relays, if any. */
  deletedAt?: number;
}

interface SeriesDiscoveryPage {
  series: DiscoveredSeriesItem[];
  nextCursor?: string;
}

function parseUpdatedAt(value: string | number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return 0;
}

function getEpisodeMemberIndices(list: VideoList): Array<{ coordinate: string; listIndex: number }> {
  const prefix = `${SHORT_VIDEO_KIND}:${list.pubkey.toLowerCase()}:`;
  const result: Array<{ coordinate: string; listIndex: number }> = [];
  for (let index = 0; index < list.members.length; index += 1) {
    const member = list.members[index];
    if (member.type !== 'a') continue;
    if (member.value.length > prefix.length && member.value.startsWith(prefix)) {
      result.push({ coordinate: member.value, listIndex: index });
    }
  }
  return result;
}

function collectDeletionEvidence(
  events: readonly NostrEvent[],
  validCoordsByOwner: ReadonlyMap<string, Set<string>>,
  validEventIdsByOwner: ReadonlyMap<string, Set<string>>,
): {
  deletedAtByCoord: Map<string, number>;
  deletedEvents: Array<{ owner: string; eventId: string }>;
} {
  const deletedAtByCoord = new Map<string, number>();
  const deletedEventKeys = new Set<string>();
  const deletedEvents: Array<{ owner: string; eventId: string }> = [];

  for (const event of events) {
    if (event.kind !== 5) continue;
    const author = event.pubkey.toLowerCase();
    const ownedCoords = validCoordsByOwner.get(author);
    const ownedEventIds = validEventIdsByOwner.get(author);
    if (!ownedCoords && !ownedEventIds) continue;

    for (const tag of event.tags) {
      if (tag[0] === 'a' && tag[1] && ownedCoords) {
        const firstColon = tag[1].indexOf(':');
        const secondColon = firstColon > 0 ? tag[1].indexOf(':', firstColon + 1) : -1;
        if (secondColon <= firstColon + 1) continue;
        const normalizedCoord = `${tag[1].slice(0, firstColon)}:${tag[1].slice(firstColon + 1, secondColon).toLowerCase()}:${tag[1].slice(secondColon + 1)}`;
        if (!ownedCoords.has(normalizedCoord)) continue;

        const existing = deletedAtByCoord.get(normalizedCoord);
        if (existing === undefined || event.created_at > existing) {
          deletedAtByCoord.set(normalizedCoord, event.created_at);
        }
      } else if (tag[0] === 'e' && tag[1] && ownedEventIds?.has(tag[1])) {
        const key = `${author}:${tag[1]}`;
        if (!deletedEventKeys.has(key)) {
          deletedEventKeys.add(key);
          deletedEvents.push({ owner: author, eventId: tag[1] });
        }
      }
    }
  }
  return { deletedAtByCoord, deletedEvents };
}

function isDeletedWithoutNewerRevision(
  deletedAt: number | undefined,
  hydratedList: VideoList | undefined,
): boolean {
  if (deletedAt === undefined) return false;
  if (hydratedList && hydratedList.createdAt > deletedAt) {
    return false;
  }
  return true;
}

export function buildDiscoveredSeriesItem(
  card: FunnelcakeListCard,
  hydratedList?: VideoList,
  previewVideosById: ReadonlyMap<string, ParsedVideoData> = new Map(),
  relayDeletedAt?: number,
  eventDeleted = false,
  hydratedEventId?: string,
): DiscoveredSeriesItem | null {
  const owner = card.pubkey.toLowerCase();
  const coordinate = buildSeriesCoordinate(owner, card.d_tag);
  const localDeletedAt = getLocalSeriesDeletedAt(coordinate);
  const effectiveDeletedAt = relayDeletedAt !== undefined && localDeletedAt !== undefined
    ? Math.max(relayDeletedAt, localDeletedAt)
    : (relayDeletedAt ?? localDeletedAt);

  if (isDeletedWithoutNewerRevision(effectiveDeletedAt, hydratedList)) {
    return null;
  }

  // If the displayed event ID was deleted by the owner and no surviving recreation
  // exists on relays, never fall back to constructing a stale REST-only card.
  const displayedEventId = hydratedEventId || card.event_id || undefined;
  if (displayedEventId && (eventDeleted || isSeriesEventDeleted(owner, displayedEventId)) && !hydratedList) {
    return null;
  }
  if (hydratedEventId && isSeriesEventDeleted(owner, hydratedEventId)) {
    return null;
  }

  if (hydratedList) {
    if (!isSeriesList(hydratedList) || getSeriesEpisodeCoordinates(hydratedList).length === 0) {
      return null;
    }
  }

  const ownerPreviews = (card.previews ?? []).filter(
    (preview) => preview.pubkey?.toLowerCase() === owner,
  );

  let previews: DiscoveredSeriesEpisodePreview[];
  const episodeEntries = hydratedList ? getEpisodeMemberIndices(hydratedList) : null;

  if (episodeEntries) {
    const positionByCoord = new Map<string, { number: number; listIndex: number }>();
    for (let index = 0; index < episodeEntries.length; index += 1) {
      const entry = episodeEntries[index];
      if (!positionByCoord.has(entry.coordinate)) {
        positionByCoord.set(entry.coordinate, {
          number: index + 1,
          listIndex: entry.listIndex,
        });
      }
    }

    const resolved: DiscoveredSeriesEpisodePreview[] = [];
    const seenCoordinates = new Set<string>();

    for (const preview of ownerPreviews) {
      const video = previewVideosById.get(preview.id);
      if (!video || video.pubkey.toLowerCase() !== owner || !video.vineId) {
        continue;
      }
      const episodeCoordinate = `${SHORT_VIDEO_KIND}:${owner}:${video.vineId}`;
      const position = positionByCoord.get(episodeCoordinate);
      if (!position || seenCoordinates.has(episodeCoordinate)) {
        continue;
      }
      seenCoordinates.add(episodeCoordinate);
      resolved.push({
        number: position.number,
        videoId: preview.id,
        title: video.title?.trim() || preview.title?.trim() || '',
        thumbnailUrl: video.thumbnailUrl || preview.thumbnail || undefined,
        listIndex: position.listIndex,
        episodeCoordinate,
        video,
      });
    }

    resolved.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    previews = resolved;
  } else {
    // Without hydrated membership, never manufacture episode numbers or ?play= indices.
    previews = ownerPreviews.map((preview) => {
      const video = previewVideosById.get(preview.id);
      return {
        videoId: preview.id,
        title: video?.title?.trim() || preview.title?.trim() || '',
        thumbnailUrl: video?.thumbnailUrl || preview.thumbnail || undefined,
        video,
      };
    });
  }

  return {
    coordinate,
    eventId: displayedEventId,
    pubkey: owner,
    listId: card.d_tag,
    title: hydratedList ? (hydratedList.name || card.d_tag) : (card.title?.trim() || card.d_tag),
    description: hydratedList ? (hydratedList.description || undefined) : (card.description?.trim() || undefined),
    image: hydratedList ? (hydratedList.image || undefined) : (card.image || undefined),
    episodeCount: episodeEntries ? episodeEntries.length : Math.max(card.item_count, previews.length),
    updatedAt: hydratedList?.createdAt ?? parseUpdatedAt(card.updated_at),
    previews,
    hydratedList,
    deletedAt: effectiveDeletedAt,
  };
}

export function useSeriesDiscovery() {
  const { nostr } = useNostr();
  const { apiUrl } = useFunnelcakeSupport();
  const feedBlocklist = useFeedBlocklist();
  const { checkContent } = useContentModeration();
  const { shouldHideVideo } = useAgeRestrictedPreference();
  const discoveredAgeRestrictedIds = useDiscoveredAgeRestrictedIds();
  const effectiveApiUrl = apiUrl || API_CONFIG.funnelcake.baseUrl;

  const query = useInfiniteQuery<SeriesDiscoveryPage>({
    queryKey: ['series-discovery', effectiveApiUrl],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      if (!isFunnelcakeAvailable(effectiveApiUrl)) {
        throw new Error('Funnelcake series discovery is temporarily unavailable');
      }

      const response = await discoverPublicLists(
        effectiveApiUrl,
        {
          kind: SERIES_LIST_KIND,
          series: 'only',
          limit: SERIES_DISCOVERY_PAGE_SIZE,
          cursor: typeof pageParam === 'string' ? pageParam : undefined,
        },
        signal,
      );

      const validCards: FunnelcakeListCard[] = [];
      const seenCoords = new Set<string>();
      const validCoordsByOwner = new Map<string, Set<string>>();
      const validEventIdsByOwner = new Map<string, Set<string>>();
      for (const card of response.data) {
        if (card.kind !== SERIES_LIST_KIND || card.is_series !== true || !card.pubkey || !card.d_tag) {
          continue;
        }
        const owner = card.pubkey.toLowerCase();
        const coord = buildSeriesCoordinate(owner, card.d_tag);
        if (seenCoords.has(coord)) continue;
        seenCoords.add(coord);
        const ownerSet = validCoordsByOwner.get(owner) ?? new Set<string>();
        ownerSet.add(coord);
        validCoordsByOwner.set(owner, ownerSet);
        if (card.event_id) {
          const eventSet = validEventIdsByOwner.get(owner) ?? new Set<string>();
          eventSet.add(card.event_id);
          validEventIdsByOwner.set(owner, eventSet);
        }
        validCards.push(card);
      }

      // Hydrate the page's series lists, deletion events, and preview video events from relays so
      // episode numbers, deletions, recreations, and ?play= targets match authoritative relay state.
      const hydratedByCoord = new Map<string, VideoList>();
      const hydratedEventIdByCoord = new Map<string, string>();
      const previewVideosById = new Map<string, ParsedVideoData>();
      let deletedAtByCoord = new Map<string, number>();
      const deletedEventKeySet = new Set<string>();

      if (validCards.length > 0) {
        const authors = Array.from(new Set(validCards.map((c) => c.pubkey.toLowerCase())));
        const dTags = Array.from(new Set(validCards.map((c) => c.d_tag)));
        const allCoords = Array.from(seenCoords);
        const allEventIds = Array.from(
          new Set(validCards.map((card) => card.event_id).filter((id): id is string => Boolean(id))),
        );
        const previewIds = Array.from(
          new Set(
            validCards.flatMap((card) => {
              const owner = card.pubkey.toLowerCase();
              return (card.previews ?? [])
                .filter((preview) => preview.id && preview.pubkey?.toLowerCase() === owner)
                .map((preview) => preview.id);
            }),
          ),
        );

        const deletionFilters = [
          {
            kinds: [5],
            authors,
            '#a': allCoords,
            limit: Math.max(allCoords.length * 4, 40),
          },
          ...(allEventIds.length > 0
            ? [{
                kinds: [5],
                authors,
                '#e': allEventIds,
                limit: Math.max(allEventIds.length * 4, 40),
              }]
            : []),
        ];

        const relaySignal = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
        const [listsResult, videosResult, deletionsResult] = await Promise.allSettled([
          nostr.query(
            [{
              kinds: [SERIES_LIST_KIND],
              authors,
              '#d': dTags,
              limit: Math.max(validCards.length * 2, 40),
            }],
            { signal: relaySignal },
          ),
          previewIds.length > 0
            ? nostr.query(
                [{
                  kinds: [SHORT_VIDEO_KIND],
                  ids: previewIds,
                  limit: Math.max(previewIds.length, 40),
                }],
                { signal: relaySignal },
              )
            : Promise.resolve([]),
          nostr.query(deletionFilters, { signal: relaySignal }),
        ]);

        if (deletionsResult.status === 'fulfilled') {
          const evidence = collectDeletionEvidence(
            deletionsResult.value,
            validCoordsByOwner,
            validEventIdsByOwner,
          );
          deletedAtByCoord = evidence.deletedAtByCoord;
          for (const [coord, deletedAt] of deletedAtByCoord) {
            markSeriesDeleted(coord, deletedAt);
          }
          for (const { owner, eventId } of evidence.deletedEvents) {
            deletedEventKeySet.add(`${owner}:${eventId}`);
            markSeriesEventDeleted(owner, eventId);
          }
        }
        if (listsResult.status === 'fulfilled') {
          // Exclude any list event whose exact event ID was deleted by its owner before deduplicating
          // so only surviving recreations can hydrate a series card.
          const survivingListEvents = listsResult.value.filter(
            (event) => (
              !deletedEventKeySet.has(`${event.pubkey.toLowerCase()}:${event.id}`)
              && !isSeriesEventDeleted(event.pubkey, event.id)
            ),
          );
          const winningEventByCoord = new Map<string, NostrEvent>();
          for (const event of survivingListEvents) {
            const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1];
            if (!dTag) continue;
            const coord = buildSeriesCoordinate(event.pubkey, dTag);
            const existing = winningEventByCoord.get(coord);
            if (
              !existing
              || event.created_at > existing.created_at
              || (event.created_at === existing.created_at && event.id < existing.id)
            ) {
              winningEventByCoord.set(coord, event);
            }
          }
          for (const list of deduplicateVideoLists(survivingListEvents)) {
            const coord = buildSeriesCoordinate(list.pubkey, list.id);
            hydratedByCoord.set(coord, list);
            const winningEvent = winningEventByCoord.get(coord);
            if (winningEvent) {
              hydratedEventIdByCoord.set(coord, winningEvent.id);
            }
          }
        }
        if (videosResult.status === 'fulfilled') {
          for (const video of parseVideoEvents(videosResult.value)) {
            previewVideosById.set(video.id, video);
          }
        }
      }

      const series: DiscoveredSeriesItem[] = [];
      for (const card of validCards) {
        const owner = card.pubkey.toLowerCase();
        const coord = buildSeriesCoordinate(owner, card.d_tag);
        const eventDeleted = Boolean(card.event_id && deletedEventKeySet.has(`${owner}:${card.event_id}`));
        const item = buildDiscoveredSeriesItem(
          card,
          hydratedByCoord.get(coord),
          previewVideosById,
          deletedAtByCoord.get(coord),
          eventDeleted,
          hydratedEventIdByCoord.get(coord),
        );
        if (item) {
          series.push(item);
        }
      }

      const nextCursor = response.pagination?.has_more && response.pagination?.next_cursor
        ? response.pagination.next_cursor
        : undefined;

      return { series, nextCursor };
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    staleTime: 60_000,
    gcTime: 300_000,
  });

  const series = useMemo(() => {
    const seen = new Set<string>();
    const items: DiscoveredSeriesItem[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.series) {
        if (seen.has(item.coordinate)) continue;
        const localDeletedAt = getLocalSeriesDeletedAt(item.coordinate);
        if (isDeletedWithoutNewerRevision(localDeletedAt, item.hydratedList)) continue;
        if (item.eventId && isSeriesEventDeleted(item.pubkey, item.eventId)) continue;
        if (feedBlocklist.has(item.pubkey.toLowerCase())) continue;
        if (checkContent({ pubkey: item.pubkey, text: `${item.title} ${item.description ?? ''}` }).shouldFilter) {
          continue;
        }
        const filteredPreviews: DiscoveredSeriesEpisodePreview[] = [];
        for (const preview of item.previews) {
          // Always apply age-hide preference even when hydration failed (known event ID check).
          if (shouldHideVideo(preview.video ?? { id: preview.videoId })) {
            continue;
          }
          const combinedText = `${preview.title} ${preview.video?.content ?? ''}`.trim();
          if (
            checkContent({
              pubkey: item.pubkey,
              eventId: preview.videoId,
              hashtags: preview.video?.hashtags,
              text: combinedText,
            }).shouldFilter
          ) {
            continue;
          }
          // Mask thumbnails when metadata safety cannot be established (unhydrated REST preview),
          // or when the episode is age-restricted, content-warned, or runtime-discovered as gated
          // (independently of the viewer's hideAgeRestricted preference).
          const maskThumbnail = !preview.video
            || discoveredAgeRestrictedIds.has(preview.videoId)
            || shouldMaskSeriesEpisodeThumbnail(preview.video, discoveredAgeRestrictedIds);
          filteredPreviews.push({
            ...preview,
            maskThumbnail,
          });
        }
        seen.add(item.coordinate);
        items.push({
          ...item,
          previews: filteredPreviews,
        });
      }
    }
    return items;
  }, [checkContent, discoveredAgeRestrictedIds, feedBlocklist, query.data?.pages, shouldHideVideo]);

  return {
    ...query,
    series,
  };
}
