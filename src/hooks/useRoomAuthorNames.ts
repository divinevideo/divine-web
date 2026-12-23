import { useDeferredValue, useEffect, useMemo, useReducer } from 'react';
import { NSchema, type NostrMetadata } from '@nostrify/nostrify';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Event as NostrEvent } from 'nostr-tools';
import type { CommunityRelay } from '@/lib/chat/communityRelay';
import type { Rumor } from '@/lib/chat/protocol';
import { CACHE_TTL } from '@/lib/eventCache';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { useBatchedAuthors } from './useBatchedAuthors';

const PROFILE_BATCH_SIZE = 8;
const PROFILE_RETRY_MS = 30_000;
const metadataSchema = NSchema.json().pipe(NSchema.metadata());
type ProfileVersion = Pick<NostrEvent, 'created_at' | 'id'>;
type CachedProfile = {
  profile?: ProfileVersion & { metadata?: NostrMetadata };
  expiresAt: number;
  missGeneration?: number;
  retry?: { generation?: number; at: number };
};
type RoomProfiles = ReadonlyMap<string, CachedProfile>;
type AppFallback = { generation?: number; confirmedUntil: number; metadata?: NostrMetadata };

function isNewerProfile(candidate: ProfileVersion, previous: ProfileVersion) {
  return candidate.created_at > previous.created_at ||
    (candidate.created_at === previous.created_at && candidate.id < previous.id);
}

function cacheFreshUntil(record: CachedProfile | undefined, generation: number | undefined) {
  // A room miss is confirmed only for the connection that supplied it.
  return record && (record.profile || record.missGeneration === generation) ? record.expiresAt : 0;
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
  const fallbackProfiles = useMemo(() => account && room ? new Map<string, AppFallback>() : undefined, [account, room]);
  const queryKey = ['room-author-profiles', account, room, authors, generation] as const;
  const refreshableAt = (author: string) => {
    const record = cache?.get(author);
    const retryAt = record?.retry?.generation === generation ? record?.retry?.at ?? 0 : 0;
    return Math.max(cacheFreshUntil(record, generation), retryAt);
  };
  const roomProfiles = useQuery<RoomProfiles>({
    queryKey,
    enabled: Boolean(cache && authors.length && relays?.length),
    placeholderData: (previous, query) => query?.queryKey[1] === account &&
      query.queryKey[2] === room ? previous : undefined,
    // A room's authenticated metadata should not outlive its active observers.
    gcTime: 0,
    staleTime: CACHE_TTL.PROFILE,
    refetchInterval: query => {
      if (query.state.fetchStatus !== 'idle' || !authors.length) return false;
      const next = authors.reduce((soonest, author) => Math.min(soonest, refreshableAt(author)), Infinity);
      return Math.max(1, next - Date.now());
    },
    retry: false,
    queryFn: async ({ signal }) => {
      if (!cache || !relays?.length) return new Map();
      const now = Date.now();
      // Keep resolved names while the same room replays history in batches.
      const unresolved = authors.filter(author => refreshableAt(author) <= now);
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
            const expiresAt = Date.now() + CACHE_TTL.PROFILE;
            const previous = cache.get(event.pubkey)?.profile;
            if (!previous || isNewerProfile(event, previous)) {
              const result = metadataSchema.safeParse(event.content);
              const metadata = result.success && (result.data.display_name?.trim() || result.data.name?.trim())
                ? result.data : undefined;
              cache.set(event.pubkey, { profile: { id: event.id, created_at: event.created_at,
                metadata }, expiresAt });
            } else if (event.id === previous.id) {
              cache.set(event.pubkey, { profile: previous, expiresAt });
            }
          }
          // A slow relay should not hold up names already returned by others.
          if (events.length) queryClient.setQueryData(queryKey, new Map(cache));
        }
      }));
      const settledAt = Date.now();
      for (const author of unresolved) {
        const record = cache.get(author);
        if (cacheFreshUntil(record, generation) > settledAt) continue;
        cache.set(author, answers.get(author) === relays.length && !seen.has(author)
          ? { expiresAt: settledAt + CACHE_TTL.PROFILE, missGeneration: generation }
          : { ...record, expiresAt: record?.expiresAt ?? 0, retry: { generation, at: settledAt + PROFILE_RETRY_MS } });
      }
      return new Map(cache);
    },
  });
  const missingAuthors: string[] = [];
  let expiresAt = Infinity;
  if (relays?.length) {
    const now = Date.now();
    for (const author of current.authors) {
      const entry = roomProfiles.data?.get(author);
      if (!entry || entry.profile || cacheFreshUntil(entry, generation) <= now) continue;
      const fallback = fallbackProfiles?.get(author);
      if (fallback && fallback.generation === generation && fallback.confirmedUntil === entry.expiresAt) continue;
      missingAuthors.push(author);
      expiresAt = Math.min(expiresAt, entry.expiresAt);
    }
  }
  const [, refreshFallbackEligibility] = useReducer((revision: number) => revision + 1, 0);
  useEffect(() => {
    if (!Number.isFinite(expiresAt)) return;
    const timer = setTimeout(refreshFallbackEligibility, Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const { data: appProfiles } = useBatchedAuthors(
    missingAuthors,
    missingAuthors.length > 0 ? { account, room, expiresAt } : undefined,
  );
  const appAuthorsKey = missingAuthors.join(',');
  useEffect(() => {
    if (!appProfiles || !fallbackProfiles || !appAuthorsKey || expiresAt <= Date.now()) return;
    for (const author of appAuthorsKey.split(',')) {
      const confirmation = roomProfiles.data?.get(author);
      if (!confirmation) continue;
      fallbackProfiles.set(author, {
        generation,
        confirmedUntil: confirmation.expiresAt,
        metadata: appProfiles[author]?.metadata ?? fallbackProfiles.get(author)?.metadata,
      });
    }
  }, [appAuthorsKey, appProfiles, expiresAt, fallbackProfiles, generation, roomProfiles.data]);

  return (pubkey: string) => {
    const cachedProfile = queryClient.getQueryData<{ metadata?: NostrMetadata }>(['author', pubkey]);
    return resolveDisplayName(
      roomProfiles.data?.get(pubkey)?.profile?.metadata ?? appProfiles?.[pubkey]?.metadata ??
        fallbackProfiles?.get(pubkey)?.metadata ?? cachedProfile?.metadata,
      pubkey,
    );
  };
}
