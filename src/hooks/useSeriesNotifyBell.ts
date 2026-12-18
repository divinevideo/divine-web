// ABOUTME: Safe hook for subscribing/unsubscribing a series on the viewer's kind 30000 d=notify list

import { useCallback, useEffect, useState } from 'react';
import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { NostrEvent } from '@nostrify/nostrify';
import { PRIMARY_RELAY } from '@/config/relays';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { readUntilEose, type RelaySource } from '@/lib/cashu/relayRead';
import {
  buildNotifyListTags,
  NOTIFY_LIST_DTAG,
  NOTIFY_LIST_KIND,
  parseNotifyListSeries,
  selectLatestNotifyEvent,
} from '@/lib/seriesNotifyList';
import { parseSeriesCoordinate } from '@/lib/series';

export type SeriesNotifyBellStatus = 'unauthenticated' | 'loading' | 'ready' | 'unavailable';

// Serialize read-modify-write mutations per owner so concurrent toggles cannot clobber each other.
const ownerMutationQueues = new Map<string, Promise<unknown>>();
// Retain the newest known revision per owner (whether read from the relay or published locally)
// so an empty/stale background refresh or read-after-write lag never drops existing subscriptions.
const lastKnownNotifyEvents = new Map<string, NostrEvent>();

export function resetNotifyBellCacheForTests(): void {
  lastKnownNotifyEvents.clear();
  ownerMutationQueues.clear();
}

function recordKnownNotifyEvent(ownerPubkey: string, event: NostrEvent | null): NostrEvent | null {
  if (!event) return null;
  const key = ownerPubkey.toLowerCase();
  const existing = lastKnownNotifyEvents.get(key);
  const newest = selectLatestNotifyEvent(existing ? [existing, event] : [event], ownerPubkey);
  if (newest) {
    lastKnownNotifyEvents.set(key, newest);
  }
  return newest;
}

function enqueueOwnerMutation<T>(ownerPubkey: string, task: () => Promise<T>): Promise<T> {
  const key = ownerPubkey.toLowerCase();
  const previous = ownerMutationQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  ownerMutationQueues.set(key, next);
  const cleanup = () => {
    if (ownerMutationQueues.get(key) === next) {
      ownerMutationQueues.delete(key);
    }
  };
  void next.then(cleanup, cleanup);
  return next;
}

export function notifyListQueryKey(ownerPubkey: string) {
  return ['notify-list', ownerPubkey.toLowerCase()] as const;
}

function isRelaySource(client: unknown): client is RelaySource {
  return typeof client === 'object' && client !== null && typeof (client as RelaySource).relay === 'function';
}

function isPrimaryRelayDisabled(disabledPresetUrls: readonly string[] | undefined): boolean {
  if (!disabledPresetUrls || disabledPresetUrls.length === 0) return false;
  try {
    const primaryHref = new URL(PRIMARY_RELAY.url).href;
    return disabledPresetUrls.some((url) => {
      try {
        return new URL(url).href === primaryHref;
      } catch {
        return url === PRIMARY_RELAY.url;
      }
    });
  } catch {
    return disabledPresetUrls.includes(PRIMARY_RELAY.url);
  }
}

async function readCompleteNotifyList(
  nostr: unknown,
  ownerPubkey: string,
  signal: AbortSignal,
): Promise<NostrEvent[]> {
  if (!isRelaySource(nostr)) {
    throw new Error('Relay EOSE read source is unavailable');
  }
  return readUntilEose(
    nostr,
    PRIMARY_RELAY.url,
    [{
      kinds: [NOTIFY_LIST_KIND],
      authors: [ownerPubkey],
      '#d': [NOTIFY_LIST_DTAG],
      limit: 10,
    }],
    signal,
  );
}

function mergeLatestNotifyEvent(
  relayEvents: readonly NostrEvent[],
  ownerPubkey: string,
  cachedEvent?: NostrEvent | null,
): NostrEvent | null {
  const candidates: NostrEvent[] = [...relayEvents];
  const lastKnown = lastKnownNotifyEvents.get(ownerPubkey.toLowerCase());
  if (lastKnown) {
    candidates.push(lastKnown);
  }
  if (cachedEvent) {
    candidates.push(cachedEvent);
  }
  return recordKnownNotifyEvent(ownerPubkey, selectLatestNotifyEvent(candidates, ownerPubkey));
}

export function useSeriesNotifyBell(seriesCoordinate: string | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();

  const parsedSeries = parseSeriesCoordinate(seriesCoordinate);
  const ownerPubkey = user?.pubkey;
  const primaryDisabled = isPrimaryRelayDisabled(config.disabledPresetUrls);
  const enabled = Boolean(ownerPubkey && parsedSeries && !primaryDisabled);

  const query = useQuery<NostrEvent | null>({
    queryKey: ownerPubkey ? notifyListQueryKey(ownerPubkey) : ['notify-list', 'none'],
    queryFn: async (context) => {
      if (!ownerPubkey || primaryDisabled) return null;
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(5000),
      ]);
      const events = await readCompleteNotifyList(nostr, ownerPubkey, signal);
      const cachedQueryEvent = queryClient.getQueryData<NostrEvent | null>(
        notifyListQueryKey(ownerPubkey),
      );
      return mergeLatestNotifyEvent(events, ownerPubkey, cachedQueryEvent);
    },
    enabled,
    staleTime: 60_000,
    gcTime: 300_000,
    retry: false,
  });

  const serverSubscribed = parsedSeries
    ? parseNotifyListSeries(query.data ?? null).has(parsedSeries.coordinate)
    : false;
  const [optimisticSubscribed, setOptimisticSubscribed] = useState<boolean | null>(null);
  const [isPending, setIsPending] = useState(false);

  useEffect(() => {
    setOptimisticSubscribed(null);
  }, [ownerPubkey, parsedSeries?.coordinate]);

  const status: SeriesNotifyBellStatus = !ownerPubkey
    ? 'unauthenticated'
    : primaryDisabled || query.isError
      ? 'unavailable'
      : query.isSuccess
        ? 'ready'
        : 'loading';

  const isSubscribed = optimisticSubscribed ?? serverSubscribed;

  const toggle = useCallback(async (): Promise<boolean> => {
    if (!ownerPubkey || !parsedSeries || primaryDisabled || status !== 'ready' || isPending) {
      return false;
    }

    const nextSubscribed = !isSubscribed;
    setOptimisticSubscribed(nextSubscribed);
    setIsPending(true);

    try {
      const published = await enqueueOwnerMutation(ownerPubkey, async () => {
        const signal = AbortSignal.timeout(5000);
        const freshEvents = await readCompleteNotifyList(nostr, ownerPubkey, signal);
        const cachedQueryEvent = queryClient.getQueryData<NostrEvent | null>(
          notifyListQueryKey(ownerPubkey),
        );
        const latestEvent = mergeLatestNotifyEvent(freshEvents, ownerPubkey, cachedQueryEvent);
        const tags = buildNotifyListTags(latestEvent, parsedSeries.coordinate, nextSubscribed);
        const created = await publishEvent({
          kind: NOTIFY_LIST_KIND,
          expectedPubkey: ownerPubkey,
          content: latestEvent?.content ?? '',
          tags,
          // Replaceable revisions that share a second resolve by lowest id, so date this
          // one after the revision it replaces (as the app does) or a quick on-then-off
          // can keep the older state.
          created_at: Math.max(Math.floor(Date.now() / 1000), (latestEvent?.created_at ?? 0) + 1),
        });
        recordKnownNotifyEvent(ownerPubkey, created);
        return created;
      });

      queryClient.setQueryData<NostrEvent | null>(notifyListQueryKey(ownerPubkey), published);
      setOptimisticSubscribed(null);
      return true;
    } catch {
      setOptimisticSubscribed(null);
      return false;
    } finally {
      setIsPending(false);
    }
  }, [isPending, isSubscribed, nostr, ownerPubkey, parsedSeries, primaryDisabled, publishEvent, queryClient, status]);

  return {
    status,
    isSubscribed,
    isPending,
    toggle,
  };
}
