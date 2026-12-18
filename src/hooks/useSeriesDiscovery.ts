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
  getKnownHydratedSeriesEventIds,
  getLocalSeriesDeletedAt,
  isSeriesEventDeleted,
  markSeriesDeleted,
  markSeriesEventDeleted,
  recordObservedSeriesRevision,
} from '@/lib/seriesDiscoveryCache';
import { shouldMaskSeriesEpisodeThumbnail } from '@/lib/seriesEpisodeSlots';
import { parseVideoEvents } from '@/lib/videoParser';
import {
  normalizeSha256,
  resolveModerationStatusSha256,
} from '@/lib/videoVerification';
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
  /** Whether media-level moderation confirmed the preview thumbnail is safe to unmask. */
  moderationVerified?: boolean;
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
  /** Authoritative creator episode count once relay membership is verified (omitted when unverified). */
  episodeCount?: number;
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

type PreviewModerationOutcome = 'public' | 'age' | 'blocked' | 'unverified';

/**
 * Strictly validate a moderation-service `/check-result/{sha256}` payload against the requested hash
 * and explicit allowed decisions (matching `src/lib/archiveMedia.ts`). Malformed or empty HTTP 200
 * responses and removal actions (`DELETE`, `PERMANENT_BAN`, `QUARANTINE`) fail closed so discovery
 * never unmasks unverified or removed media.
 */
async function checkPreviewMediaModeration(
  sha256: string,
  signal: AbortSignal,
): Promise<PreviewModerationOutcome> {
  const normalized = normalizeSha256(sha256);
  if (!normalized) return 'unverified';

  const baseUrl = API_CONFIG.moderationService.baseUrl || 'https://moderation-api.divine.video';
  const url = `${baseUrl}${API_CONFIG.moderationService.endpoints.checkResult.replace('{sha256}', normalized)}`;

  let payload: Record<string, unknown>;
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return 'unverified';
    const parsed = await response.json();
    if (!parsed || typeof parsed !== 'object') return 'unverified';
    payload = parsed as Record<string, unknown>;
  } catch {
    return 'unverified';
  }

  const action = typeof payload.action === 'string' ? payload.action.toUpperCase() : undefined;
  // Preserve explicit age_restricted / removal signals even if other optional fields vary.
  if (
    payload.blocked === true
    || payload.quarantined === true
    || action === 'QUARANTINE'
    || action === 'PERMANENT_BAN'
    || action === 'DELETE'
  ) {
    return 'blocked';
  }
  if (payload.age_restricted === true || action === 'AGE_RESTRICTED') {
    return 'age';
  }

  if (
    normalizeSha256(typeof payload.sha256 === 'string' ? payload.sha256 : undefined) !== normalized
    || typeof payload.blocked !== 'boolean'
    || typeof payload.age_restricted !== 'boolean'
    || typeof payload.moderated !== 'boolean'
    || (payload.quarantined !== undefined && typeof payload.quarantined !== 'boolean')
    || (payload.needs_review !== undefined && typeof payload.needs_review !== 'boolean')
  ) {
    return 'unverified';
  }

  // Valid unscanned blob: explicit `moderated: false`, `status: 'unknown'`, no action/flags.
  if (!payload.moderated) {
    if (
      payload.status === 'unknown'
      && payload.action == null
      && (payload.quarantined === undefined || payload.quarantined === false)
      && (payload.needs_review === undefined || payload.needs_review === false)
    ) {
      return 'public';
    }
    return 'unverified';
  }

  // Valid scanned allowed blob: explicit `SAFE` or `REVIEW` with consistent status and flags.
  if (
    (action === 'SAFE' || action === 'REVIEW')
    && payload.status === action.toLowerCase()
    && payload.quarantined === false
    && payload.needs_review === (action === 'REVIEW')
  ) {
    return 'public';
  }

  return 'unverified';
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
): {
  deletedAtByCoord: Map<string, number>;
  deletedEvents: Array<{ owner: string; eventId: string }>;
} {
  const deletedAtByCoord = new Map<string, number>();
  const deletedEventKeys = new Set<string>();
  const deletedEvents: Array<{ owner: string; eventId: string }> = [];

  for (const event of events) {
    if (event.kind !== 5 || !event.pubkey) continue;
    const author = event.pubkey.toLowerCase();

    for (const tag of event.tags) {
      if (tag[0] === 'a' && tag[1]) {
        const firstColon = tag[1].indexOf(':');
        const secondColon = firstColon > 0 ? tag[1].indexOf(':', firstColon + 1) : -1;
        if (secondColon <= firstColon + 1) continue;
        const kindPart = tag[1].slice(0, firstColon);
        const targetOwner = tag[1].slice(firstColon + 1, secondColon).toLowerCase();
        const dTag = tag[1].slice(secondColon + 1);
        // Only the series owner can delete their own kind-30005 coordinate.
        if (kindPart !== String(SERIES_LIST_KIND) || targetOwner !== author || !dTag) continue;
        const normalizedCoord = `${kindPart}:${targetOwner}:${dTag}`;

        const existing = deletedAtByCoord.get(normalizedCoord);
        if (existing === undefined || event.created_at > existing) {
          deletedAtByCoord.set(normalizedCoord, event.created_at);
        }
      } else if (tag[0] === 'e' && tag[1]) {
        // Scoped to `author`: can only suppress events authored by the same pubkey,
        // including hydrated revisions loaded on earlier pages.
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
  moderationVerifiedByVideoId: ReadonlyMap<string, boolean> = new Map(),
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
        moderationVerified: moderationVerifiedByVideoId.get(preview.id) === true,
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
        moderationVerified: moderationVerifiedByVideoId.get(preview.id) === true,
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
    episodeCount: episodeEntries ? episodeEntries.length : undefined,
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
      for (const card of response.data) {
        if (card.kind !== SERIES_LIST_KIND || card.is_series !== true || !card.pubkey || !card.d_tag) {
          continue;
        }
        const owner = card.pubkey.toLowerCase();
        const coord = buildSeriesCoordinate(owner, card.d_tag);
        if (seenCoords.has(coord)) continue;
        seenCoords.add(coord);
        validCards.push(card);
      }

      // Hydrate the page's series lists, deletion events, and preview video events from relays so
      // episode numbers, deletions, recreations, and ?play= targets match authoritative relay state.
      const hydratedByCoord = new Map<string, VideoList>();
      const hydratedEventIdByCoord = new Map<string, string>();
      const previewVideosById = new Map<string, ParsedVideoData>();
      const moderationVerifiedByVideoId = new Map<string, boolean>();
      let deletedAtByCoord = new Map<string, number>();
      const deletedEventKeySet = new Set<string>();

      if (validCards.length > 0) {
        const authors = Array.from(new Set(validCards.map((c) => c.pubkey.toLowerCase())));
        const dTags = Array.from(new Set(validCards.map((c) => c.d_tag)));
        const allCoords = Array.from(seenCoords);
        const allEventIds = Array.from(
          new Set([
            ...validCards.map((card) => card.event_id).filter((id): id is string => Boolean(id)),
            ...allCoords.flatMap((coord) => getKnownHydratedSeriesEventIds(coord)),
          ]),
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
          const evidence = collectDeletionEvidence(deletionsResult.value);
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
          const parsedVideos = parseVideoEvents(videosResult.value);
          const uniqueHashes = Array.from(
            new Set(
              parsedVideos
                .filter((video) => video.ageRestricted !== true)
                .map((video) => resolveModerationStatusSha256(video))
                .filter((hash): hash is string => Boolean(hash)),
            ),
          );
          const moderationOutcomeByHash = new Map<string, PreviewModerationOutcome>();
          if (uniqueHashes.length > 0) {
            const moderationSignal = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
            const moderationResults = await Promise.all(
              uniqueHashes.map(async (hash) => {
                const outcome = await checkPreviewMediaModeration(hash, moderationSignal);
                return [hash, outcome] as const;
              }),
            );
            for (const [hash, outcome] of moderationResults) {
              moderationOutcomeByHash.set(hash, outcome);
            }
          }

          for (const video of parsedVideos) {
            if (video.ageRestricted === true) {
              previewVideosById.set(video.id, video);
              moderationVerifiedByVideoId.set(video.id, false);
              continue;
            }
            const hash = resolveModerationStatusSha256(video);
            const outcome = hash ? (moderationOutcomeByHash.get(hash) ?? 'unverified') : 'unverified';
            if (outcome === 'age') {
              previewVideosById.set(video.id, { ...video, ageRestricted: true });
              moderationVerifiedByVideoId.set(video.id, false);
            } else if (outcome === 'public') {
              previewVideosById.set(video.id, video);
              moderationVerifiedByVideoId.set(video.id, true);
            } else {
              // Fail closed: keep thumbnail masked when moderation status is blocked, removed,
              // malformed, or cannot be confirmed.
              previewVideosById.set(video.id, video);
              moderationVerifiedByVideoId.set(video.id, false);
            }
          }
        }
      }

      const series: DiscoveredSeriesItem[] = [];
      for (const card of validCards) {
        const owner = card.pubkey.toLowerCase();
        const coord = buildSeriesCoordinate(owner, card.d_tag);
        const hydratedList = hydratedByCoord.get(coord);
        const hydratedEventId = hydratedEventIdByCoord.get(coord);
        const restUpdatedAt = parseUpdatedAt(card.updated_at);
        if (card.event_id) {
          recordObservedSeriesRevision(coord, owner, card.event_id, restUpdatedAt);
        }
        if (hydratedList && hydratedEventId) {
          recordObservedSeriesRevision(coord, owner, hydratedEventId, hydratedList.createdAt);
        }
        const eventDeleted = Boolean(card.event_id && deletedEventKeySet.has(`${owner}:${card.event_id}`));
        const item = buildDiscoveredSeriesItem(
          card,
          hydratedList,
          previewVideosById,
          deletedAtByCoord.get(coord),
          eventDeleted,
          hydratedEventId,
          moderationVerifiedByVideoId,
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
          // Mask thumbnails when metadata or media moderation safety cannot be established,
          // or when the episode is age-restricted, content-warned, or runtime-discovered as gated
          // (independently of the viewer's hideAgeRestricted preference).
          const maskThumbnail = !preview.video
            || preview.moderationVerified !== true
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
