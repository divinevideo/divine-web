// ABOUTME: Infinite discovery hook for public video series backed by Funnelcake /api/v2/lists/discover?kind=30005&series=only

import { useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { API_CONFIG } from '@/config/api';
import { useContentModeration } from '@/hooks/useModeration';
import { useFunnelcakeSupport } from '@/hooks/useVideoProvider';
import { discoverPublicLists } from '@/lib/funnelcakeClient';
import { deduplicateVideoLists, type VideoList } from '@/lib/parseVideoListFromEvent';
import {
  buildSeriesCoordinate,
  getSeriesEpisodeCoordinates,
  isSeriesList,
  SERIES_LIST_KIND,
} from '@/lib/series';
import type { FunnelcakeListCard } from '@/types/funnelcake';
import { SHORT_VIDEO_KIND } from '@/types/video';

const SERIES_DISCOVERY_PAGE_SIZE = 20;

export interface DiscoveredSeriesEpisodePreview {
  number: number;
  videoId: string;
  title: string;
  thumbnailUrl?: string;
  listIndex: number;
  episodeCoordinate?: string;
}

export interface DiscoveredSeriesItem {
  coordinate: string;
  pubkey: string;
  listId: string;
  title: string;
  description?: string;
  image?: string;
  episodeCount: number;
  updatedAt: number;
  previews: DiscoveredSeriesEpisodePreview[];
  hydratedList?: VideoList;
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

function buildDiscoveredSeriesItem(
  card: FunnelcakeListCard,
  hydratedList?: VideoList,
): DiscoveredSeriesItem | null {
  const owner = card.pubkey.toLowerCase();
  if (hydratedList) {
    if (!isSeriesList(hydratedList) || getSeriesEpisodeCoordinates(hydratedList).length === 0) {
      return null;
    }
  }

  const episodeEntries = hydratedList ? getEpisodeMemberIndices(hydratedList) : null;
  const ownerPreviews = (card.previews ?? []).filter(
    (preview) => preview.pubkey?.toLowerCase() === owner,
  );

  const previews: DiscoveredSeriesEpisodePreview[] = ownerPreviews.map((preview, idx) => ({
    number: idx + 1,
    videoId: preview.id,
    title: preview.title?.trim() ?? '',
    thumbnailUrl: preview.thumbnail || undefined,
    listIndex: episodeEntries?.[idx]?.listIndex ?? idx,
    episodeCoordinate: episodeEntries?.[idx]?.coordinate,
  }));

  return {
    coordinate: buildSeriesCoordinate(owner, card.d_tag),
    pubkey: owner,
    listId: card.d_tag,
    title: hydratedList?.name || card.title?.trim() || card.d_tag,
    description: hydratedList?.description || card.description?.trim() || undefined,
    image: hydratedList?.image || card.image || undefined,
    episodeCount: episodeEntries ? episodeEntries.length : Math.max(card.item_count, previews.length),
    updatedAt: hydratedList?.createdAt ?? parseUpdatedAt(card.updated_at),
    previews,
    hydratedList,
  };
}

export function useSeriesDiscovery() {
  const { nostr } = useNostr();
  const { apiUrl } = useFunnelcakeSupport();
  const { checkContent } = useContentModeration();
  const effectiveApiUrl = apiUrl || API_CONFIG.funnelcake.baseUrl;

  const query = useInfiniteQuery<SeriesDiscoveryPage>({
    queryKey: ['series-discovery', effectiveApiUrl],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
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
        const coord = buildSeriesCoordinate(card.pubkey, card.d_tag);
        if (seenCoords.has(coord)) continue;
        seenCoords.add(coord);
        validCards.push(card);
      }

      // Hydrate the page's series from relays in one batched query to get exact
      // episode counts, authoritative member indices, and drop emptied/unmarked revisions.
      const hydratedByCoord = new Map<string, VideoList>();
      if (validCards.length > 0) {
        try {
          const authors = Array.from(new Set(validCards.map((c) => c.pubkey.toLowerCase())));
          const dTags = Array.from(new Set(validCards.map((c) => c.d_tag)));
          const relaySignal = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
          const events = await nostr.query(
            [{
              kinds: [SERIES_LIST_KIND],
              authors,
              '#d': dTags,
              limit: Math.max(validCards.length * 2, 40),
            }],
            { signal: relaySignal },
          );
          for (const list of deduplicateVideoLists(events)) {
            hydratedByCoord.set(buildSeriesCoordinate(list.pubkey, list.id), list);
          }
        } catch {
          // Relay hydration failure keeps the server summary cards intact.
        }
      }

      const series: DiscoveredSeriesItem[] = [];
      for (const card of validCards) {
        const coord = buildSeriesCoordinate(card.pubkey, card.d_tag);
        const item = buildDiscoveredSeriesItem(card, hydratedByCoord.get(coord));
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
        if (checkContent({ pubkey: item.pubkey, text: `${item.title} ${item.description ?? ''}` }).shouldFilter) {
          continue;
        }
        seen.add(item.coordinate);
        items.push(item);
      }
    }
    return items;
  }, [checkContent, query.data?.pages]);

  return {
    ...query,
    series,
  };
}
