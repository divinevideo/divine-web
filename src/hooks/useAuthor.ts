import { useMemo } from 'react';
import { type NostrEvent, type NostrMetadata, NSchema as n } from '@nostrify/nostrify';
import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import { eventCache, CACHE_TTL } from '@/lib/eventCache';
import { API_CONFIG } from '@/config/api';
import { fetchUserProfile } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import { debugLog } from '@/lib/debug';
import { isAbortError, reportFunnelcakeFallback } from '@/lib/funnelcakeFallbackReporting';
import { getInFlightBatchedAuthor } from '@/lib/batchedAuthorRegistry';

/**
 * Parse profile event content into metadata
 */
function parseProfileMetadata(event: NostrEvent): { event: NostrEvent; metadata?: NostrMetadata } {
  try {
    const metadata = n.json().pipe(n.metadata()).parse(event.content);
    return { metadata, event };
  } catch {
    return { event };
  }
}

export interface UseAuthorOptions {
  initialMetadata?: NostrMetadata;
  /** Pre-cached name from Funnelcake video response — shown instantly while full profile loads */
  initialName?: string;
  /** Pre-cached avatar from Funnelcake video response */
  initialAvatar?: string;
}

export function useAuthor(pubkey: string | undefined, options?: UseAuthorOptions) {
  const { nostr } = useNostr();
  const apiUrl = API_CONFIG.funnelcake.baseUrl;

  // Build placeholder from Funnelcake-embedded data so we never show "Loading..."
  const placeholderData = useMemo(() => {
    if (options?.initialMetadata && Object.keys(options.initialMetadata).length > 0) {
      return { metadata: options.initialMetadata };
    }
    if (!options?.initialName && !options?.initialAvatar) return undefined;
    return {
      metadata: {
        name: options.initialName,
        picture: options.initialAvatar,
      } as NostrMetadata,
    };
  }, [options?.initialMetadata, options?.initialName, options?.initialAvatar]);

  return useQuery<{ event?: NostrEvent; metadata?: NostrMetadata }>({
    queryKey: ['author', pubkey ?? ''],

    queryFn: async ({ signal }) => {
      if (!pubkey) {
        return {};
      }

      // If VideoFeed's useBatchedAuthors already has a POST /api/users/bulk
      // request in flight for this pubkey, await it (respecting cancellation)
      // instead of firing a duplicate individual GET /api/users/{pubkey}.
      const inFlightBatch = getInFlightBatchedAuthor(pubkey);
      if (inFlightBatch) {
        if (signal.aborted) {
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
        let onAbort: (() => void) | undefined;
        const abortPromise = new Promise<never>((_, reject) => {
          onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
          signal.addEventListener('abort', onAbort, { once: true });
        });
        let batched: Awaited<typeof inFlightBatch>;
        try {
          batched = await Promise.race([inFlightBatch, abortPromise]);
        } finally {
          if (onAbort) signal.removeEventListener('abort', onAbort);
        }
        if (batched?.metadata || batched?.event) {
          return batched;
        }
      }

      const reportFallback = (reason: string, error?: unknown) => {
        reportFunnelcakeFallback({
          source: 'useAuthor',
          apiUrl,
          reason,
          error,
          dedupeKey: `useAuthor:${pubkey}:${reason}`,
          context: { pubkey },
        });
      };

      // Try Funnelcake REST API first (fast, ~50ms)
      if (isFunnelcakeAvailable(apiUrl, 'users')) {
        try {
          debugLog(`[useAuthor] REST fetch for ${pubkey}`);
          const profile = await fetchUserProfile(apiUrl, pubkey, signal);

          if (profile) {
            const metadata: NostrMetadata = {
              name: profile.name,
              display_name: profile.display_name,
              picture: profile.picture,
              banner: profile.banner,
              about: profile.about,
              nip05: profile.nip05,
              lud16: profile.lud16,
              lud06: profile.lud06 || undefined,
              website: profile.website,
            };
            debugLog(`[useAuthor] REST got profile for ${pubkey}`);
            return { metadata };
          }

          // HTTP 404. Funnelcake itself answers 200 with `profile: null` for a
          // pubkey it has no profile for, so that case returned above.
          // Check WebSocket without reporting a Sentry warning (#823).
          debugLog(`[useAuthor] REST returned 404 (no profile) for ${pubkey}, checking WebSocket`);
        } catch (err) {
          // Cancelled queries are not failures — surface the abort to
          // React Query without reporting or falling back (#459)
          if (isAbortError(err)) {
            throw err;
          }
          debugLog(`[useAuthor] REST failed for ${pubkey}, falling back to WebSocket:`, err);
          reportFallback(err instanceof Error ? err.message : String(err), err);
        }
      } else {
        reportFallback('Funnelcake unavailable or circuit breaker open');
      }

      // WebSocket fallback (slow, can take seconds)
      debugLog(`[useAuthor] WebSocket fetch for ${pubkey}`);

      const events = await nostr.query(
        [{ kinds: [0], authors: [pubkey!], limit: 5 }],
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) },
      );

      if (events.length === 0) {
        debugLog(`[useAuthor] No profile found for ${pubkey}`);
        return {};
      }

      // Take the most recent event (kind 0 is replaceable)
      const event = events.sort((a, b) => b.created_at - a.created_at)[0];

      debugLog(`[useAuthor] WebSocket got profile for ${pubkey}`);

      // Also add to event cache for future synchronous access
      eventCache.event(event).catch(() => {
        // Silently ignore cache errors
      });

      return parseProfileMetadata(event);
    },

    // Show Funnelcake-cached name/avatar immediately while full profile loads in background
    placeholderData,

    retry: 2,
    retryDelay: 1000,
    staleTime: CACHE_TTL.PROFILE,
    gcTime: CACHE_TTL.PROFILE * 6,
    refetchOnWindowFocus: true,
  });
}
