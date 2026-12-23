import { useDeferredValue, useMemo } from 'react';
import { NSchema, type NostrMetadata } from '@nostrify/nostrify';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Event as NostrEvent } from 'nostr-tools';
import type { CommunityRelay } from '@/lib/chat/communityRelay';
import type { Rumor } from '@/lib/chat/protocol';
import { CACHE_TTL } from '@/lib/eventCache';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { useBatchedAuthors } from './useBatchedAuthors';

const PROFILE_BATCH_SIZE = 64;
const metadataSchema = NSchema.json().pipe(NSchema.metadata());
type CachedProfile = { metadata?: NostrMetadata; expiresAt: number };
type RoomProfiles = ReadonlyMap<string, CachedProfile>;

export function useRoomAuthorNames(
  account: string,
  room: string,
  messages: Rumor[] | undefined,
  relays: CommunityRelay[] | undefined,
  generation?: number,
) {
  const queryClient = useQueryClient();
  const currentAuthors = useMemo(() => [...new Set(messages?.map(message => message.pubkey))].sort(), [messages]);
  // History can arrive in several frames. Defer profile work behind rendering
  // the messages, and keep earlier names visible while a new author resolves.
  const authors = useDeferredValue(currentAuthors);
  const cache = useMemo(() => account && room ? new Map<string, CachedProfile>() : undefined, [account, room]);
  const roomProfiles = useQuery<RoomProfiles>({
    queryKey: ['room-author-profiles', account, room, authors, generation],
    enabled: Boolean(cache && authors.length && relays?.length),
    placeholderData: (previous, query) => query?.queryKey[1] === account &&
      query.queryKey[2] === room ? previous : undefined,
    // A room's authenticated metadata should not outlive its active observers.
    gcTime: 0,
    staleTime: CACHE_TTL.PROFILE,
    refetchInterval: CACHE_TTL.PROFILE,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!cache || !relays?.length) return new Map();
      const relevant = new Set(authors);
      const now = Date.now();
      for (const author of cache.keys()) {
        if (!relevant.has(author)) cache.delete(author);
      }
      const unresolved = authors.filter(author => (cache.get(author)?.expiresAt ?? 0) <= now);
      for (let offset = 0; offset < unresolved.length; offset += PROFILE_BATCH_SIZE) {
        signal.throwIfAborted();
        const batch = unresolved.slice(offset, offset + PROFILE_BATCH_SIZE);
        const results = await Promise.allSettled(relays.map(relay =>
          relay.query([{ kinds: [0], authors: batch, limit: batch.length }], signal)));
        signal.throwIfAborted();
        const newest = new Map<string, NostrEvent>();
        for (const result of results) {
          if (result.status === 'rejected') continue;
          for (const profile of result.value) {
            const previous = newest.get(profile.pubkey);
            if (!previous || profile.created_at > previous.created_at ||
              (profile.created_at === previous.created_at && profile.id < previous.id)) {
              newest.set(profile.pubkey, profile);
            }
          }
        }
        const allAnswered = results.every(result => result.status === 'fulfilled');
        for (const author of batch) {
          const event = newest.get(author);
          const result = event ? metadataSchema.safeParse(event.content) : undefined;
          const metadata = result?.success && (result.data.display_name?.trim() || result.data.name?.trim())
            ? result.data : undefined;
          if (metadata || allAnswered) cache.set(author, { metadata, expiresAt: Date.now() + CACHE_TTL.PROFILE });
        }
      }
      return new Map(cache);
    },
  });
  const missingAuthors = relays?.length
    ? authors.filter(author => roomProfiles.data?.has(author) && !roomProfiles.data.get(author)?.metadata)
    : [];
  const appProfiles = useBatchedAuthors(missingAuthors);

  return (pubkey: string) => {
    const cachedProfile = queryClient.getQueryData<{ metadata?: NostrMetadata }>(['author', pubkey]);
    return resolveDisplayName(
      roomProfiles.data?.get(pubkey)?.metadata ?? appProfiles.data?.[pubkey]?.metadata ?? cachedProfile?.metadata,
      pubkey,
    );
  };
}
