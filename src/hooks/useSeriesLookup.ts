// ABOUTME: Exact-coordinate lookup for a video's parent series list with negative-membership revalidation

import { useEffect, useMemo, useRef } from 'react';
import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CachedNostrQueryOptions } from '@/lib/cachedNostr';
import { latestEvent } from '@/lib/nostrEvents';
import { parseVideoListFromEvent, type VideoList } from '@/lib/parseVideoListFromEvent';
import { getLocalSeriesDeletedAt, isSeriesEventDeleted } from '@/lib/seriesDiscoveryCache';
import {
  getSeriesEpisodeNumber,
  isSeriesList,
  parseSeriesCoordinate,
  SERIES_LIST_KIND,
} from '@/lib/series';
import { SHORT_VIDEO_KIND, type ParsedVideoData } from '@/types/video';

export interface ResolvedVideoSeries {
  series: VideoList;
  episodeNumber: number;
  totalEpisodes: number;
  listIndex: number;
}

// Episode misses already revalidated this session. Shared across chips: one cached
// series list backs many episode cards, and a per-card record let every card mount
// (and every remount) refetch the same list again.
const revalidatedSeriesMisses = new Set<string>();

export function seriesListQueryKey(coordinate: string) {
  return ['series-list', coordinate] as const;
}

export function useSeriesLookup(
  video: (Pick<ParsedVideoData, 'pubkey' | 'vineId' | 'seriesCoordinate'> & Partial<Pick<ParsedVideoData, 'kind'>>) | null | undefined,
  options: { enabled?: boolean } = {},
) {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const enabled = options.enabled ?? true;
  const isShortVideo = video?.kind === undefined || video.kind === SHORT_VIDEO_KIND;
  const parsed = useMemo(
    () => (enabled && isShortVideo && video?.vineId ? parseSeriesCoordinate(video.seriesCoordinate, video.pubkey) : null),
    [enabled, isShortVideo, video?.pubkey, video?.seriesCoordinate, video?.vineId],
  );

  const query = useQuery<VideoList | null>({
    queryKey: parsed ? seriesListQueryKey(parsed.coordinate) : ['series-list', 'none'],
    queryFn: async (context) => {
      if (!parsed) return null;
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(5000),
      ]);
      // Display-only: take what the relays answered in time rather than failing the
      // whole read (and hiding the chip) because one routed relay was slow.
      const queryOptions = { signal } satisfies CachedNostrQueryOptions;
      const events = await nostr.query(
        [{
          kinds: [SERIES_LIST_KIND],
          authors: [parsed.pubkey],
          '#d': [parsed.dTag],
          limit: 10,
        }],
        queryOptions,
      );
      const event = latestEvent(events.filter((candidate) => (
        candidate.kind === SERIES_LIST_KIND
        && candidate.pubkey === parsed.pubkey
        && candidate.tags.find(([name]) => name === 'd')?.[1] === parsed.dTag
      )));
      const latest = event && parseVideoListFromEvent(event);
      const deletedAt = getLocalSeriesDeletedAt(parsed.coordinate);
      if (!latest || !isSeriesList(latest) || (deletedAt !== undefined && latest.createdAt <= deletedAt)
        || (latest.eventId && isSeriesEventDeleted(parsed.pubkey, latest.eventId))) {
        return null;
      }
      // Keep any warm list-detail cache in step with this fresher revision so navigating
      // from a newly resolved chip does not open a stale cached episode list.
      queryClient.setQueriesData<VideoList | null>(
        { queryKey: ['list-detail', parsed.pubkey, parsed.dTag] },
        (previous) => (!previous || latest.createdAt >= previous.createdAt ? latest : previous),
      );
      return latest;
    },
    enabled: Boolean(parsed),
    staleTime: 60_000,
    gcTime: 300_000,
  });

  const resolved = useMemo<ResolvedVideoSeries | null>(() => {
    if (!parsed || !video || !query.data) return null;
    const deletedAt = getLocalSeriesDeletedAt(parsed.coordinate);
    if ((deletedAt !== undefined && query.data.createdAt <= deletedAt)
      || (query.data.eventId && isSeriesEventDeleted(parsed.pubkey, query.data.eventId))) return null;
    const position = getSeriesEpisodeNumber(query.data, video);
    if (!position) return null;
    return {
      series: query.data,
      ...position,
    };
  }, [parsed, query.data, video]);

  // Never suppress series UI on a stale negative membership cache: refetch once
  // from relays when a previously cached list does not contain this episode yet.
  const missKey = parsed && video?.vineId ? `${parsed.coordinate}:${video.vineId}` : null;
  const cachedUpdatedAtOnMountRef = useRef<{ key: string | null; updatedAt: number }>({
    key: null,
    updatedAt: 0,
  });
  if (cachedUpdatedAtOnMountRef.current.key !== missKey) {
    cachedUpdatedAtOnMountRef.current = {
      key: missKey,
      updatedAt: parsed
        ? (queryClient.getQueryState(seriesListQueryKey(parsed.coordinate))?.dataUpdatedAt ?? 0)
        : 0,
    };
  }
  const hadCachedEntryOnMount = cachedUpdatedAtOnMountRef.current.updatedAt > 0;

  useEffect(() => {
    if (!parsed || !missKey || !query.isFetched || query.isFetching || resolved) {
      return;
    }
    if (!hadCachedEntryOnMount || revalidatedSeriesMisses.has(missKey)) {
      return;
    }
    revalidatedSeriesMisses.add(missKey);
    const queryKey = seriesListQueryKey(parsed.coordinate);
    const live = queryClient.getQueryState(queryKey);
    // Another chip of the same series already refreshed the list since this one
    // mounted, or is refreshing it now: that read covers this miss too.
    if (live?.fetchStatus === 'fetching' || live?.dataUpdatedAt !== cachedUpdatedAtOnMountRef.current.updatedAt) {
      return;
    }
    void queryClient.invalidateQueries({ queryKey, refetchType: 'active' });
  }, [hadCachedEntryOnMount, missKey, parsed, query.isFetched, query.isFetching, queryClient, resolved]);

  return {
    data: resolved,
    isLoading: Boolean(parsed) && (query.isLoading || query.isFetching),
  };
}
