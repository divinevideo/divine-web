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
import { archiveMediaHash, checkArchiveMedia, divineMediaHash, readMediaUrl } from '@/lib/archiveMedia';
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
  isNewerSeriesRevision,
  isSeriesEventDeleted,
  isSupersededByObservedConversion,
  markSeriesDeleted,
  markSeriesEventDeleted,
  recordObservedSeriesRevision,
} from '@/lib/seriesDiscoveryCache';
import { shouldMaskSeriesEpisodeThumbnail } from '@/lib/seriesEpisodeSlots';
import { parseVideoEvents } from '@/lib/videoParser';
import { normalizeSha256 } from '@/lib/videoVerification';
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
  /** Timestamp (unix seconds) of the latest surviving relay revision observed for this series, even when REST is ahead of it. */
  latestSurvivingCreatedAt?: number;
  /** Latest confirmed deletion timestamp (unix seconds) observed on relays, if any. */
  deletedAt?: number;
}

interface SeriesDiscoveryPage {
  series: DiscoveredSeriesItem[];
  nextCursor?: string;
}

type PreviewModerationOutcome = 'public' | 'age' | 'blocked' | 'unverified';

function extractImetaFieldValues(tag: string[], key: string): string[] {
  if (tag[1]?.includes(' ')) {
    return tag
      .filter((field) => field.startsWith(`${key} `))
      .map((field) => field.slice(key.length + 1).trim())
      .filter(Boolean);
  }
  const values: string[] = [];
  for (let i = 1; i + 1 < tag.length; i += 2) {
    if (tag[i] === key && tag[i + 1]) values.push(tag[i + 1].trim());
  }
  return values;
}

/**
 * Resolve the exact moderation SHA-256 hash(es) bound to the selected video rendition and
 * rendered thumbnail. Uses `archiveMediaHash` so metadata merged from an alternate `imeta`
 * rendition by `videoParser` can never verify an unchecked primary rendition or thumbnail.
 * Returns `null` (fail closed) whenever the selected media or thumbnail cannot be bound
 * unambiguously.
 */
function resolvePreviewModerationHashes(
  rawEvent: NostrEvent | undefined,
  video: ParsedVideoData,
  restThumbnailUrl?: string,
): string[] | null {
  if (!rawEvent) return null;
  const mediaHash = archiveMediaHash({ event: rawEvent }, video.videoUrl);
  if (!mediaHash) return null;

  const selectedSource = video.videoUrl ? readMediaUrl(video.videoUrl) : null;
  if (!selectedSource) return null;

  const requiredHashes = new Set<string>([mediaHash]);
  const renditions = rawEvent.tags.filter((tag) => tag[0] === 'imeta');
  const renderedThumbnail = video.thumbnailUrl || restThumbnailUrl;

  if (renderedThumbnail) {
    const thumbParsed = readMediaUrl(renderedThumbnail);
    if (!thumbParsed) {
      return null;
    }
    const thumbHash = divineMediaHash(renderedThumbnail);
    if (thumbHash) {
      requiredHashes.add(thumbHash);
    } else {
      // Unhashed thumbnails (including top-level image/thumb tags or REST fallbacks) must be
      // unambiguously associated with the selected `imeta` rendition.
      if (renditions.length === 0) {
        return null;
      }
      const boundImages = new Set<string>();
      for (const tag of renditions) {
        const urls = extractImetaFieldValues(tag, 'url');
        if (urls.length === 1 && readMediaUrl(urls[0])?.parsed.href === selectedSource.parsed.href) {
          for (const img of extractImetaFieldValues(tag, 'image')) {
            const parsedImg = readMediaUrl(img);
            if (parsedImg) boundImages.add(parsedImg.parsed.href);
          }
        }
      }
      if (!boundImages.has(thumbParsed.parsed.href)) {
        return null;
      }
    }
  }

  return Array.from(requiredHashes);
}

/**
 * Strictly validate a moderation-service `/check-result/{sha256}` payload via the shared
 * `checkArchiveMedia` validator (exact 64-hex hash match without trimming, explicit allowed
 * decisions, and removal/malformed rejection). Fails closed so discovery never unmasks
 * unverified, removed, or age-restricted media.
 */
async function checkPreviewMediaModeration(
  sha256: string,
  signal: AbortSignal,
): Promise<PreviewModerationOutcome> {
  const normalized = normalizeSha256(sha256);
  if (!normalized) return 'unverified';

  const overrideBaseUrl = API_CONFIG.moderationService.baseUrl;
  try {
    return await checkArchiveMedia(normalized, (defaultUrl) => {
      const targetUrl = overrideBaseUrl
        ? `${overrideBaseUrl}${API_CONFIG.moderationService.endpoints.checkResult.replace('{sha256}', normalized)}`
        : defaultUrl;
      return fetch(targetUrl, { signal });
    });
  } catch {
    return 'unverified';
  }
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
  survivingCreatedAt: number | undefined,
): boolean {
  if (deletedAt === undefined) return false;
  if (survivingCreatedAt !== undefined && survivingCreatedAt > deletedAt) {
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
  latestSurvivingCreatedAt?: number,
): DiscoveredSeriesItem | null {
  const owner = card.pubkey.toLowerCase();
  const coordinate = buildSeriesCoordinate(owner, card.d_tag);
  const localDeletedAt = getLocalSeriesDeletedAt(coordinate);
  const effectiveDeletedAt = relayDeletedAt !== undefined && localDeletedAt !== undefined
    ? Math.max(relayDeletedAt, localDeletedAt)
    : (relayDeletedAt ?? localDeletedAt);
  const effectiveSurvivingCreatedAt = latestSurvivingCreatedAt ?? hydratedList?.createdAt;

  if (isDeletedWithoutNewerRevision(effectiveDeletedAt, effectiveSurvivingCreatedAt)) {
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

  const candidateUpdatedAt = hydratedList?.createdAt ?? parseUpdatedAt(card.updated_at);
  if (isSupersededByObservedConversion(coordinate, owner, candidateUpdatedAt, displayedEventId)) {
    return null;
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
    latestSurvivingCreatedAt: effectiveSurvivingCreatedAt,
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
          const rawVideoEventsById = new Map<string, NostrEvent>();
          for (const event of videosResult.value) {
            rawVideoEventsById.set(event.id, event);
          }
          const restThumbnailByVideoId = new Map<string, string>();
          for (const card of validCards) {
            for (const preview of card.previews ?? []) {
              if (preview.id && preview.thumbnail && !restThumbnailByVideoId.has(preview.id)) {
                restThumbnailByVideoId.set(preview.id, preview.thumbnail);
              }
            }
          }
          const parsedVideos = parseVideoEvents(videosResult.value);
          const hashesByVideoId = new Map<string, string[] | null>();
          const uniqueHashesSet = new Set<string>();
          for (const video of parsedVideos) {
            if (video.ageRestricted === true) continue;
            const requiredHashes = resolvePreviewModerationHashes(
              rawVideoEventsById.get(video.id),
              video,
              restThumbnailByVideoId.get(video.id),
            );
            hashesByVideoId.set(video.id, requiredHashes);
            if (requiredHashes) {
              for (const hash of requiredHashes) {
                uniqueHashesSet.add(hash);
              }
            }
          }
          const uniqueHashes = Array.from(uniqueHashesSet);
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
            const requiredHashes = hashesByVideoId.get(video.id);
            if (!requiredHashes || requiredHashes.length === 0) {
              // Fail closed: keep thumbnail masked when the selected rendition or thumbnail
              // cannot be unambiguously bound to a verified media hash.
              previewVideosById.set(video.id, video);
              moderationVerifiedByVideoId.set(video.id, false);
              continue;
            }
            const outcomes = requiredHashes.map((hash) => moderationOutcomeByHash.get(hash) ?? 'unverified');
            if (outcomes.includes('age')) {
              previewVideosById.set(video.id, { ...video, ageRestricted: true });
              moderationVerifiedByVideoId.set(video.id, false);
            } else if (outcomes.every((outcome) => outcome === 'public')) {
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
          recordObservedSeriesRevision(coord, owner, card.event_id, restUpdatedAt, true);
        }
        if (hydratedList && hydratedEventId) {
          recordObservedSeriesRevision(
            coord,
            owner,
            hydratedEventId,
            hydratedList.createdAt,
            isSeriesList(hydratedList),
          );
        }
        // When REST is strictly newer than a lagging relay revision, retain REST's summary
        // and omit unverified counts/autoplay targets until relay membership catches up,
        // while preserving post-deletion proof from the surviving relay revision.
        const isRestAheadOfRelay = Boolean(
          hydratedList
          && hydratedEventId
          && card.event_id
          && hydratedEventId !== card.event_id
          && restUpdatedAt > 0
          && isNewerSeriesRevision(
            { eventId: card.event_id, createdAt: restUpdatedAt },
            { eventId: hydratedEventId, createdAt: hydratedList.createdAt },
          ),
        );
        const eventDeleted = Boolean(card.event_id && deletedEventKeySet.has(`${owner}:${card.event_id}`));
        const item = buildDiscoveredSeriesItem(
          card,
          isRestAheadOfRelay ? undefined : hydratedList,
          previewVideosById,
          deletedAtByCoord.get(coord),
          eventDeleted,
          isRestAheadOfRelay ? undefined : hydratedEventId,
          moderationVerifiedByVideoId,
          hydratedList?.createdAt,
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
        if (isDeletedWithoutNewerRevision(localDeletedAt, item.hydratedList?.createdAt ?? item.latestSurvivingCreatedAt)) {
          continue;
        }
        if (item.eventId && isSeriesEventDeleted(item.pubkey, item.eventId)) continue;
        if (isSupersededByObservedConversion(item.coordinate, item.pubkey, item.updatedAt, item.eventId)) {
          continue;
        }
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
