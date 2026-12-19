// ABOUTME: Resolves a series' chosen cover episode into the thumbnail to draw, or none when it is covered

import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { getFunnelcakeUrl } from '@/config/relays';
import { useDiscoveredAgeRestrictedIds } from '@/hooks/useAgeRestrictedPreference';
import { useAppContext } from '@/hooks/useAppContext';
import { fetchSeriesCoverEpisode, getSeriesCoverImageUrl } from '@/lib/seriesCover';

export function seriesCoverQueryKey(coordinate: string) {
  return ['series-cover', coordinate] as const;
}

/**
 * The thumbnail of the episode at `coordinate`, the series' chosen cover.
 * Undefined while it loads, when the episode cannot be found, and when the
 * episode's warnings or age restriction keep its thumbnail covered.
 */
export function useSeriesCoverImage(coordinate: string): string | undefined {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const apiUrl = getFunnelcakeUrl(config.relayUrl) || getFunnelcakeBaseUrl();
  const discoveredAgeRestrictedIds = useDiscoveredAgeRestrictedIds();

  const { data: episode } = useQuery({
    queryKey: seriesCoverQueryKey(coordinate),
    queryFn: ({ signal }) => fetchSeriesCoverEpisode(
      apiUrl,
      nostr,
      coordinate,
      AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    ),
    staleTime: 60000,
    gcTime: 300000,
  });

  return getSeriesCoverImageUrl(episode, discoveredAgeRestrictedIds);
}
