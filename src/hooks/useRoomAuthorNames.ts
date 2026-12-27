import { useCallback, useDeferredValue, useEffect, useMemo } from 'react';
import { NSchema, type NostrMetadata } from '@nostrify/nostrify';
import { useQueries, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools';
import type { CommunityRelay } from '@/lib/chat/communityRelay';
import type { Rumor } from '@/lib/chat/protocol';
import { CACHE_TTL, eventCache } from '@/lib/eventCache';
import { compareNostrEventsByNewest } from '@/lib/nostrEvents';
import { hasDisplayName, resolveDisplayName } from '@/lib/resolveDisplayName';

const PROFILE_BATCH_SIZE = 8;
const PROFILE_RETRY_MS = 30_000;
const NO_AUTHORS: string[] = [];
const metadataSchema = NSchema.json().pipe(NSchema.metadata());
type ProfileVersion = Pick<NostrEvent, 'created_at' | 'id'> & { metadata?: NostrMetadata };
type CachedProfile = {
  profile?: ProfileVersion;
  refreshAt: number;
  generation?: number;
  complete?: boolean;
  relaySet?: string;
};
type RoomProfiles = ReadonlyMap<string, CachedProfile>;
/** What the app keeps per author. Profiles loaded over REST have no event, so their age is unknown. */
type AppProfile = { event?: NostrEvent; metadata?: NostrMetadata };

function isNewerProfile(candidate: ProfileVersion, previous: ProfileVersion) {
  return compareNostrEventsByNewest(candidate, previous) < 0;
}

function localProfileMetadata(
  app: AppProfile | undefined,
  saved: AppProfile | undefined,
  room: ProfileVersion | undefined,
): NostrMetadata | undefined {
  // REST supplies a name without a signed version, so it cannot be ordered.
  if (!app?.event && hasDisplayName(app?.metadata)) return app?.metadata;

  // Both local caches can hold different versions, including a removed name.
  const local = app?.event && app.metadata && (!saved?.event || !isNewerProfile(saved.event, app.event))
    ? app
    : saved;
  if (room && local?.event && isNewerProfile(room, local.event)) return undefined;
  return local?.metadata;
}

/**
 * Finds the newest profile this browser has saved for an author, and keeps it until the tab closes.
 * Built outside the hook, or each lookup would also keep the room's messages and signer in memory.
 */
function savedProfileQuery(queryClient: QueryClient, author: string, enabled: boolean) {
  const queryKey = ['saved-room-author-profile', author];
  return {
    queryKey,
    enabled,
    // The read is local, so look again each time the room opens.
    staleTime: 0,
    gcTime: Infinity,
    retry: false,
    queryFn: async (): Promise<AppProfile | null> => {
      // The persistent cache only skips expired entries, so pick the newest
      // verified profile that can be read.
      const events = await eventCache.query([{ kinds: [0], authors: [author] }]);
      const saved = events.filter(event => event.kind === 0 && event.pubkey === author && verifyEvent(event));
      // That cache drops old copies, so the profile found last time still counts.
      const earlier = queryClient.getQueryData<AppProfile>(queryKey)?.event;
      const readable = (earlier ? [earlier, ...saved] : saved).flatMap(event => {
        const parsed = metadataSchema.safeParse(event.content);
        return parsed.success ? [{ event, metadata: parsed.data }] : [];
      });
      return readable.sort((a, b) => compareNostrEventsByNewest(a.event, b.event))[0] ?? null;
    },
  };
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
  const deferred = useDeferredValue(current);
  const authors = deferred.account === account && deferred.room === room ? deferred.authors : NO_AUTHORS;
  const cache = useMemo(() => account && room ? new Map<string, Map<string, CachedProfile>>() : undefined, [account, room]);
  const relaySet = relays?.map(relay => relay.url).sort().join(',');
  const refreshAtFor = useCallback((record?: CachedProfile) =>
    record && record.relaySet === relaySet && ((record.profile && record.complete) || record.generation === generation)
      ? record.refreshAt : 0, [generation, relaySet]);
  const queries = useQueries({
    queries: (relays ?? []).map(relay => {
      const queryKey = ['room-author-profiles', account, room, generation, relay.url, relaySet] as const;
      return {
        queryKey,
        enabled: Boolean(cache && authors.length),
        gcTime: 0,
        staleTime: CACHE_TTL.PROFILE,
        retry: false,
        refetchOnWindowFocus: (): 'always' | false =>
          authors.some(author => refreshAtFor(cache?.get(relay.url)?.get(author)) <= Date.now()) ? 'always' : false,
        refetchInterval: (query: { state: { fetchStatus: string } }) => {
          const profiles = cache?.get(relay.url);
          if (!profiles || !authors.length || query.state.fetchStatus !== 'idle') return false;
          const next = authors.reduce((at, author) => Math.min(at, refreshAtFor(profiles.get(author))), Infinity);
          // A hidden tab skips the refresh but keeps the timer, so an overdue name must not make it spin.
          return next === 0 ? PROFILE_RETRY_MS : Math.max(1_000, next - Date.now());
        },
        queryFn: async ({ signal }: { signal: AbortSignal }): Promise<RoomProfiles> => {
          if (!cache) return new Map();
          const profiles = cache.get(relay.url) ?? new Map<string, CachedProfile>();
          cache.set(relay.url, profiles);
          const now = Date.now();
          const unresolved = authors.filter(author => refreshAtFor(profiles.get(author)) <= now);
          for (let offset = 0; offset < unresolved.length; offset += PROFILE_BATCH_SIZE) {
            signal.throwIfAborted();
            const batch = unresolved.slice(offset, offset + PROFILE_BATCH_SIZE);
            // A shared limit can hide one author behind another's profile versions.
            const filters = batch.map(author => ({ kinds: [0], authors: [author], limit: 1 }));
            const latest = new Map<string, ProfileVersion>();
            const unreadable = new Set<string>();
            const recordProfile = (event: NostrEvent) => {
              if (signal.aborted) return;
              const earlier = latest.get(event.pubkey);
              if (earlier && !isNewerProfile(event, earlier)) return;
              // A profile that cannot be read is no answer, so it must not hide another relay's.
              const parsed = metadataSchema.safeParse(event.content);
              if (!parsed.success) {
                unreadable.add(event.pubkey);
                return;
              }
              // A readable profile without a name is an answer: the author cleared it.
              const profile = { id: event.id, created_at: event.created_at, metadata: parsed.data };
              latest.set(event.pubkey, profile);
              const previous = profiles.get(event.pubkey)?.profile;
              if (!previous || isNewerProfile(event, previous)) {
                profiles.set(event.pubkey, { profile, refreshAt: 0 });
                queryClient.setQueryData(queryKey, new Map(profiles));
              }
            };
            const events = await relay.query(filters, signal, recordProfile).catch(() => undefined);
            signal.throwIfAborted();
            events?.forEach(recordProfile);
            const refreshAt = Date.now() + (events ? CACHE_TTL.PROFILE : PROFILE_RETRY_MS);
            let changed = false;
            for (const author of batch) {
              const previous = profiles.get(author)?.profile;
              // An unreadable answer keeps the profile this relay gave before; an empty answer drops it.
              const profile = events ? latest.get(author) ?? (unreadable.has(author) ? previous : undefined) : previous;
              changed ||= profile?.id !== previous?.id;
              profiles.set(author, {
                profile,
                refreshAt,
                generation,
                complete: events !== undefined,
                relaySet,
              });
            }
            if (changed) queryClient.setQueryData(queryKey, new Map(profiles));
          }
          return new Map(profiles);
        },
      };
    }),
  });
  // Each relay can start the next batch as soon as its own active read settles.
  useEffect(() => {
    if (!cache) return;
    if (relays?.length) {
      const activeUrls = new Set(relays.map(relay => relay.url));
      for (const url of cache.keys()) {
        if (!activeUrls.has(url)) cache.delete(url);
      }
    }
    relays?.forEach((relay, index) => {
      const query = queries[index];
      const records = cache.get(relay.url);
      if (query && !query.isFetching && authors.some(author => refreshAtFor(records?.get(author)) === 0)) {
        void query.refetch({ cancelRefetch: false });
      }
    });
  }, [authors, cache, queries, relays, refreshAtFor]);

  const activeSnapshots = (relays ?? []).map((relay, index) => queries[index]?.data ?? cache?.get(relay.url));
  const snapshots = relays?.length ? activeSnapshots : [...(cache?.values() ?? [])];
  // Observe app metadata already available locally without starting any requests.
  // Both local lookups use the undeferred list, so a name already in memory shows from the first frame.
  const appProfiles = useQueries({
    queries: current.authors.map(author => ({ queryKey: ['author', author], enabled: false })),
    combine: results => new Map(current.authors.map((author, index) => [
      author, results[index]?.data as AppProfile | undefined,
    ])),
  });
  const savedProfiles = useQueries({
    queries: current.authors.map(author => {
      const app = appProfiles.get(author);
      return savedProfileQuery(queryClient, author, Boolean(account && room && (app?.event || !hasDisplayName(app?.metadata))));
    }),
    combine: results => new Map(current.authors.map((author, index) => [author, results[index]?.data ?? undefined])),
  });
  return (pubkey: string) => {
    let profile: ProfileVersion | undefined;
    for (const records of snapshots) {
      const candidate = records?.get(pubkey)?.profile;
      if (candidate && (!profile || isNewerProfile(candidate, profile))) profile = candidate;
    }
    if (hasDisplayName(profile?.metadata)) return resolveDisplayName(profile?.metadata, pubkey);
    const metadata = localProfileMetadata(appProfiles.get(pubkey), savedProfiles.get(pubkey), profile);
    return resolveDisplayName(metadata, pubkey);
  };
}
