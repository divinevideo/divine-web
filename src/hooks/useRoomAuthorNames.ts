import { useDeferredValue, useMemo } from 'react';
import { NSchema, type NostrMetadata } from '@nostrify/nostrify';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { Event as NostrEvent } from 'nostr-tools';
import type { CommunityRelay } from '@/lib/chat/communityRelay';
import type { Rumor } from '@/lib/chat/protocol';
import { CACHE_TTL } from '@/lib/eventCache';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { useBatchedAuthors } from './useBatchedAuthors';

const PROFILE_BATCH_SIZE = 64;
const metadataSchema = NSchema.json().pipe(NSchema.metadata());

export function useRoomAuthorNames(messages: Rumor[] | undefined, relays: CommunityRelay[] | undefined) {
  const currentAuthors = useMemo(() => [...new Set(messages?.map(message => message.pubkey))].sort(), [messages]);
  // History can arrive in several frames. Defer profile work behind rendering
  // the messages, and keep earlier names visible while a new author resolves.
  const authors = useDeferredValue(currentAuthors);
  const roomProfiles = useQuery({
    queryKey: ['room-author-profiles', relays?.map(relay => relay.url), authors],
    enabled: Boolean(relays?.length && authors.length),
    placeholderData: keepPreviousData,
    staleTime: CACHE_TTL.PROFILE,
    retry: false,
    queryFn: async ({ signal }) => {
      const newest = new Map<string, NostrEvent>();
      for (let offset = 0; offset < authors.length; offset += PROFILE_BATCH_SIZE) {
        signal.throwIfAborted();
        const batch = authors.slice(offset, offset + PROFILE_BATCH_SIZE);
        const results = await Promise.allSettled((relays ?? []).map(relay =>
          relay.query([{ kinds: [0], authors: batch, limit: batch.length }])));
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
      }

      const profiles = new Map<string, NostrMetadata>();
      for (const event of newest.values()) {
        const result = metadataSchema.safeParse(event.content);
        if (result.success && (result.data.display_name?.trim() || result.data.name?.trim())) {
          profiles.set(event.pubkey, result.data);
        }
      }
      return profiles;
    },
  });
  const missingAuthors = roomProfiles.isFetched || !relays?.length
    ? authors.filter(author => !roomProfiles.data?.has(author))
    : [];
  const appProfiles = useBatchedAuthors(missingAuthors);

  return (pubkey: string) => resolveDisplayName(
    roomProfiles.data?.get(pubkey) ?? appProfiles.data?.[pubkey]?.metadata,
    pubkey,
  );
}
