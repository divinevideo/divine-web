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

export function useRoomAuthorNames(account: string, messages: Rumor[] | undefined, relays: CommunityRelay[] | undefined) {
  const queryClient = useQueryClient();
  const currentAuthors = useMemo(() => [...new Set(messages?.map(message => message.pubkey))].sort(), [messages]);
  // History can arrive in several frames. Defer profile work behind rendering
  // the messages, and keep earlier names visible while a new author resolves.
  const authors = useDeferredValue(currentAuthors);
  const cache = useMemo(() => account && relays?.length ? new Map<string, CachedProfile>() : undefined, [account, relays]);
  const relayScope = relays?.map(relay => relay.url).join(',');
  const roomProfiles = useQuery<ReadonlyMap<string, NostrMetadata>>({
    queryKey: ['room-author-profiles', account, relayScope, authors],
    enabled: Boolean(cache && authors.length),
    placeholderData: (previous, query) => query?.queryKey[1] === account &&
      query.queryKey[2] === relayScope ? previous : undefined,
    // A room's authenticated metadata should not outlive its active observers.
    gcTime: 0,
    staleTime: CACHE_TTL.PROFILE,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!cache) return new Map();
      const relevant = new Set(authors);
      const now = Date.now();
      for (const [author, record] of cache) {
        if (!relevant.has(author) || record.expiresAt <= now) cache.delete(author);
      }
      const unresolved = authors.filter(author => !cache.has(author));
      for (let offset = 0; offset < unresolved.length; offset += PROFILE_BATCH_SIZE) {
        signal.throwIfAborted();
        const batch = unresolved.slice(offset, offset + PROFILE_BATCH_SIZE);
        const results = await Promise.allSettled((relays ?? []).map(relay =>
          relay.query([{ kinds: [0], authors: batch, limit: batch.length }], signal)));
        signal.throwIfAborted();
        if (results.every(result => result.status === 'rejected')) {
          throw new Error('Could not load room author profiles');
        }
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
      return new Map(Array.from(cache).flatMap(([author, record]) =>
        record.metadata ? [[author, record.metadata] as const] : []));
    },
  });
  const missingAuthors = roomProfiles.isFetched || !relays?.length
    ? authors.filter(author => !roomProfiles.data?.has(author))
    : [];
  const appProfiles = useBatchedAuthors(missingAuthors);

  return (pubkey: string) => {
    const cachedProfile = queryClient.getQueryData<{ metadata?: NostrMetadata }>(['author', pubkey]);
    return resolveDisplayName(
      roomProfiles.data?.get(pubkey) ?? appProfiles.data?.[pubkey]?.metadata ?? cachedProfile?.metadata,
      pubkey,
    );
  };
}
