// ABOUTME: Resolves a series' cover episode into the thumbnail to draw, or none when it is covered

import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { getFunnelcakeUrl } from '@/config/relays';
import { useDiscoveredAgeRestrictedIds } from '@/hooks/useAgeRestrictedPreference';
import { useAppContext } from '@/hooks/useAppContext';
import { fetchSeriesCoverEpisode, getSeriesCoverImageUrl } from '@/lib/seriesCover';

function seriesCoverQueryKey(apiUrl: string, coordinate: string) {
  return ['series-cover', apiUrl, coordinate] as const;
}

/**
 * The image a series' cover draws: the series' own `listImage` if it has one,
 * else the thumbnail of the episode at `coordinate`. Undefined while that
 * episode loads, when it cannot be found, and when its warnings or age
 * restriction keep it covered.
 */
export function useSeriesCoverImage(coordinate: string, listImage?: string): string | undefined {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const apiUrl = getFunnelcakeUrl(config.relayUrl) || getFunnelcakeBaseUrl();
  const discoveredAgeRestrictedIds = useDiscoveredAgeRestrictedIds();

  const { data: episode } = useQuery({
    queryKey: seriesCoverQueryKey(apiUrl, coordinate),
    queryFn: ({ signal }) => fetchSeriesCoverEpisode(apiUrl, nostr, coordinate, signal),
    staleTime: 60000,
    gcTime: 300000,
  });

  return getSeriesCoverImageUrl(episode, discoveredAgeRestrictedIds, listImage);
}
