// ABOUTME: Hook for fetching following list from Funnelcake REST API
// ABOUTME: Pages complete following lists and server-filtered searches

import { useInfiniteQuery } from '@tanstack/react-query';
import { API_CONFIG } from '@/config/api';
import { canAttemptFunnelcake, isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { funnelcakeRequest } from '@/lib/funnelcakeClient';
import { looksLikeSecretKey } from '@/lib/searchUtils';

interface FollowingResponse {
  pubkeys: string[];
  total?: number;
  limit?: number;
  has_more: boolean;
  query?: string;
}

/** The list arrives as `pubkeys`, as `following`, or as a bare array. */
type FollowListPayload = Partial<Omit<FollowingResponse, 'has_more'>> & { following?: string[] };

/**
 * Fetch following list for a user
 */
/**
 * The endpoint clamps `limit` to 100 per page. Without paging, a list longer
 * than that is silently truncated — the dialog just loses people, with nothing
 * on screen to say so.
 */
const FOLLOWING_PAGE_SIZE = 100;
// A page can take several seconds, and a timeout counts against the shared
// circuit breaker, so wait longer than the default 5 seconds
const FOLLOW_LIST_TIMEOUT_MS = 15_000;

async function fetchFollowingPage(
  apiUrl: string,
  pubkey: string,
  offset: number,
  query: string,
  signal?: AbortSignal
): Promise<FollowingResponse> {
  const payload = await funnelcakeRequest<string[] | FollowListPayload>(apiUrl, `/api/users/${pubkey}/following`, {
    limit: FOLLOWING_PAGE_SIZE,
    offset,
    q: query || undefined,
  }, signal, FOLLOW_LIST_TIMEOUT_MS);

  // Handle different response formats
  const data: FollowListPayload = Array.isArray(payload) ? { pubkeys: payload } : payload;
  const pubkeys = data.pubkeys || data.following || [];
  if (query && data.query !== query) {
    throw new Error('Follow-list search unavailable');
  }

  const total = typeof data.total === 'number' ? data.total : pubkeys.length;

  return {
    pubkeys,
    total,
    limit: typeof data.limit === 'number' ? data.limit : undefined,
    has_more: pubkeys.length >= (typeof data.limit === 'number' ? data.limit : FOLLOWING_PAGE_SIZE)
      && offset + pubkeys.length < total,
    query: data.query,
  };
}

/**
 * Hook for fetching following list
 */
export function useFollowing(pubkey: string, query = '') {
  const apiUrl = API_CONFIG.funnelcake.baseUrl;
  // Secret-key-looking input is never searched; the dialog shows a warning instead
  const isSecretKeyQuery = looksLikeSecretKey(query);

  return useInfiniteQuery({
    queryKey: ['following', pubkey, query],
    queryFn: async ({ pageParam = 0, signal }) => {
      if (isSecretKeyQuery) {
        return { pubkeys: [], has_more: false };
      }

      if (!isFunnelcakeAvailable(apiUrl, 'users')) {
        throw new Error('Funnelcake unavailable');
      }

      return fetchFollowingPage(apiUrl, pubkey, pageParam, query, signal);
    },
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage.has_more) return undefined;
      return allPages.reduce((sum, page) => sum + page.pubkeys.length, 0);
    },
    initialPageParam: 0,
    enabled: !!pubkey && !isSecretKeyQuery && canAttemptFunnelcake(apiUrl, 'users'),
    staleTime: 60000, // 1 minute
    gcTime: 300000, // 5 minutes
  });
}

export function getAllFollowingPubkeys(data: ReturnType<typeof useFollowing>['data']): string[] {
  if (!data?.pages) return [];
  return data.pages.flatMap((page) => page.pubkeys);
}
