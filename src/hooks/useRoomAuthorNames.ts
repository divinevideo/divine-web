import { useDeferredValue, useEffect, useMemo } from 'react';
import { NSchema, type NostrMetadata } from '@nostrify/nostrify';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Event as NostrEvent } from 'nostr-tools';
import type { CommunityRelay } from '@/lib/chat/communityRelay';
import type { Rumor } from '@/lib/chat/protocol';
import { CACHE_TTL } from '@/lib/eventCache';
import { resolveDisplayName } from '@/lib/resolveDisplayName';

const PROFILE_BATCH_SIZE = 8;
const PROFILE_RETRY_MS = 30_000;
const metadataSchema = NSchema.json().pipe(NSchema.metadata());
type ProfileVersion = Pick<NostrEvent, 'created_at' | 'id'>;
type CachedProfile = {
  profile?: ProfileVersion & { metadata?: NostrMetadata };
  refreshAt: number;
  relayScope?: string;
};
type RoomProfiles = ReadonlyMap<string, CachedProfile>;

function isNewerProfile(candidate: ProfileVersion, previous: ProfileVersion) {
  return candidate.created_at > previous.created_at ||
    (candidate.created_at === previous.created_at && candidate.id < previous.id);
}

export function useRoomAuthorNames(
  account: string,
  room: string,
  messages: Rumor[] | undefined,
  relays: CommunityRelay[] | undefined,
  generation?: number,
) {
  const queryClient = useQueryClient();
  const current = useMemo(() => ({
    account,
    room,
    authors: [...new Set(messages?.map(message => message.pubkey))].sort(),
  }), [account, room, messages]);
  // History can arrive in several frames. Defer profile work behind rendering
  // the messages, and keep earlier names visible while a new author resolves.
  const deferred = useDeferredValue(current);
  const authors = deferred.account === account && deferred.room === room ? deferred.authors : [];
  const cache = useMemo(() => account && room ? new Map<string, CachedProfile>() : undefined, [account, room]);
  const relayScope = relays?.map(relay => relay.url).sort().join(',');
  const queryKey = ['room-author-profiles', account, room, generation, relayScope] as const;
  const enabled = Boolean(cache && authors.length && relays?.length);
  const refreshAt = (author: string) => {
    const record = cache?.get(author);
    return record?.relayScope === relayScope ? record?.refreshAt ?? 0 : 0;
  };
  const roomProfiles = useQuery<RoomProfiles>({
    queryKey,
    enabled,
    placeholderData: (previous, query) => query?.queryKey[1] === account &&
      query.queryKey[2] === room ? previous : undefined,
    // A room's authenticated metadata should not outlive its active observers.
    gcTime: 0,
    staleTime: CACHE_TTL.PROFILE,
    refetchInterval: query => {
      if (query.state.fetchStatus !== 'idle' || !authors.length) return false;
      const next = authors.reduce((soonest, author) => Math.min(soonest, refreshAt(author)), Infinity);
      const due = next === 0 ? query.state.dataUpdatedAt + PROFILE_RETRY_MS : next;
      return Math.max(1, due - Date.now());
    },
    retry: false,
    queryFn: async ({ signal }) => {
      if (!cache || !relays?.length) return new Map();
      const now = Date.now();
      // Keep resolved names while the same room replays history in batches.
      const unresolved = authors.filter(author => refreshAt(author) <= now);
      const seen = new Set<string>();
      const answers = new Map<string, number>();
      await Promise.all(relays.map(async relay => {
        for (let offset = 0; offset < unresolved.length; offset += PROFILE_BATCH_SIZE) {
          signal.throwIfAborted();
          const batch = unresolved.slice(offset, offset + PROFILE_BATCH_SIZE);
          // A shared limit can hide one author behind another's profile versions.
          const filters = batch.map(author => ({ kinds: [0], authors: [author], limit: 1 }));
          const events = await relay.query(filters, signal).catch(() => undefined);
          signal.throwIfAborted();
          if (!events) continue;
          for (const author of batch) answers.set(author, (answers.get(author) ?? 0) + 1);
          for (const event of events) {
            seen.add(event.pubkey);
            const previous = cache.get(event.pubkey)?.profile;
            if (!previous || isNewerProfile(event, previous)) {
              const result = metadataSchema.safeParse(event.content);
              const metadata = result.success && (result.data.display_name?.trim() || result.data.name?.trim())
                ? result.data : undefined;
              cache.set(event.pubkey, { profile: { id: event.id, created_at: event.created_at,
                metadata }, refreshAt: 0 });
            }
          }
          // A slow relay should not hold up names already returned by others.
          if (events.length) queryClient.setQueryData(queryKey, new Map(cache));
        }
      }));
      const settledAt = Date.now();
      for (const author of unresolved) {
        const complete = answers.get(author) === relays.length;
        cache.set(author, {
          profile: complete && !seen.has(author) ? undefined : cache.get(author)?.profile,
          refreshAt: complete ? settledAt + CACHE_TTL.PROFILE : 0,
          relayScope,
        });
      }
      return new Map(cache);
    },
  });
  const { data: roomProfileData, isFetching, refetch } = roomProfiles;
  const hasUnrequestedAuthors = authors.some(author => !cache?.has(author));
  useEffect(() => {
    // Finish the active batch before starting reads for authors who arrived during it.
    if (enabled && hasUnrequestedAuthors && !isFetching) void refetch({ cancelRefetch: false });
  }, [enabled, hasUnrequestedAuthors, isFetching, refetch]);

  return (pubkey: string) => {
    // Room viewing should never send author keys to a general profile service.
    const cachedProfile = queryClient.getQueryData<{ metadata?: NostrMetadata }>(['author', pubkey]);
    return resolveDisplayName(
      roomProfileData?.get(pubkey)?.profile?.metadata ?? cachedProfile?.metadata,
      pubkey,
    );
  };
}
