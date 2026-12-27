// ABOUTME: Hook for fetching paginated followers list from Funnelcake REST API
// ABOUTME: Uses useInfiniteQuery for infinite scroll pagination

import { useInfiniteQuery } from '@tanstack/react-query';
import { API_CONFIG } from '@/config/api';
import { canAttemptFunnelcake, isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { funnelcakeRequest } from '@/lib/funnelcakeClient';
import { looksLikeSecretKey } from '@/lib/searchUtils';

const PAGE_SIZE = 50;
// A page can take several seconds, and a timeout counts against the shared
// circuit breaker, so wait longer than the default 5 seconds
const FOLLOW_LIST_TIMEOUT_MS = 15_000;

interface FollowersResponse {
  pubkeys: string[];
  total?: number;
  limit?: number;
  has_more: boolean;
  query?: string;
}

/** The list arrives as `pubkeys`, as `followers`, or as a bare array. */
type FollowListPayload = Partial<Omit<FollowersResponse, 'has_more'>> & { followers?: string[] };

/**
 * Fetch followers for a user with pagination
 */
async function fetchUserFollowers(
  apiUrl: string,
  pubkey: string,
  options: { limit?: number; offset?: number; query?: string },
  signal?: AbortSignal
): Promise<FollowersResponse> {
  const payload = await funnelcakeRequest<string[] | FollowListPayload>(apiUrl, `/api/users/${pubkey}/followers`, {
    limit: options.limit || undefined,
    offset: options.offset || undefined,
    q: options.query || undefined,
  }, signal, FOLLOW_LIST_TIMEOUT_MS);

  // Handle different response formats
  const data: FollowListPayload = Array.isArray(payload) ? { pubkeys: payload } : payload;
  const pubkeys = data.pubkeys || data.followers || [];

  if (options.query && data.query !== options.query) {
    throw new Error('Follow-list search unavailable');
  }

  return {
    pubkeys,
    total: data.total,
    limit: typeof data.limit === 'number' ? data.limit : undefined,
    has_more: typeof data.total === 'number'
      ? pubkeys.length >= (typeof data.limit === 'number' ? data.limit : (options.limit || PAGE_SIZE))
        && (options.offset ?? 0) + pubkeys.length < data.total
      : pubkeys.length >= (options.limit || PAGE_SIZE),
    query: data.query,
  };
}

/**
 * Hook for fetching paginated followers with infinite scroll
 */
export function useFollowers(pubkey: string, query = '') {
  const apiUrl = API_CONFIG.funnelcake.baseUrl;
  // Secret-key-looking input is never searched; the dialog shows a warning instead
  const isSecretKeyQuery = looksLikeSecretKey(query);

  return useInfiniteQuery({
    queryKey: ['followers', pubkey, query],
    queryFn: async ({ pageParam = 0, signal }) => {
      if (isSecretKeyQuery) {
        return { pubkeys: [], has_more: false };
      }

      if (!isFunnelcakeAvailable(apiUrl, 'users')) {
        throw new Error('Funnelcake unavailable');
      }

      return fetchUserFollowers(apiUrl, pubkey, {
        limit: PAGE_SIZE,
        offset: pageParam,
        query: query || undefined,
      }, signal);
    },
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage.has_more) return undefined;
      const totalFetched = allPages.reduce((sum, p) => sum + p.pubkeys.length, 0);
      return totalFetched;
    },
    initialPageParam: 0,
    enabled: !!pubkey && !isSecretKeyQuery && canAttemptFunnelcake(apiUrl, 'users'),
    staleTime: 60000, // 1 minute
    gcTime: 300000, // 5 minutes
  });
}

/**
 * Get all follower pubkeys from paginated results
 */
export function getAllFollowerPubkeys(data: ReturnType<typeof useFollowers>['data']): string[] {
  if (!data?.pages) return [];
  return data.pages.flatMap(page => page.pubkeys);
}
