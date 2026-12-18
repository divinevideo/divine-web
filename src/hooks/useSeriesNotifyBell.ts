// ABOUTME: Safe hook for subscribing/unsubscribing a series on the viewer's kind 30000 d=notify list

import { useCallback, useEffect, useState } from 'react';
import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { NostrEvent } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import type { CachedNostrQueryOptions } from '@/lib/cachedNostr';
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

export function useSeriesNotifyBell(seriesCoordinate: string | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();

  const parsedSeries = parseSeriesCoordinate(seriesCoordinate);
  const ownerPubkey = user?.pubkey;
  const enabled = Boolean(ownerPubkey && parsedSeries);

  const query = useQuery<NostrEvent | null>({
    queryKey: ownerPubkey ? notifyListQueryKey(ownerPubkey) : ['notify-list', 'none'],
    queryFn: async (context) => {
      if (!ownerPubkey) return null;
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(5000),
      ]);
      const options = { signal, requireComplete: true } satisfies CachedNostrQueryOptions;
      const events = await nostr.query(
        [{
          kinds: [NOTIFY_LIST_KIND],
          authors: [ownerPubkey],
          '#d': [NOTIFY_LIST_DTAG],
          limit: 10,
        }],
        options,
      );
      return selectLatestNotifyEvent(events, ownerPubkey);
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
    : query.isError
      ? 'unavailable'
      : query.isSuccess
        ? 'ready'
        : 'loading';

  const isSubscribed = optimisticSubscribed ?? serverSubscribed;

  const toggle = useCallback(async (): Promise<boolean> => {
    if (!ownerPubkey || !parsedSeries || status !== 'ready' || isPending) {
      return false;
    }

    const nextSubscribed = !isSubscribed;
    setOptimisticSubscribed(nextSubscribed);
    setIsPending(true);

    try {
      const published = await enqueueOwnerMutation(ownerPubkey, async () => {
        const signal = AbortSignal.timeout(5000);
        const options = { signal, requireComplete: true } satisfies CachedNostrQueryOptions;
        const freshEvents = await nostr.query(
          [{
            kinds: [NOTIFY_LIST_KIND],
            authors: [ownerPubkey],
            '#d': [NOTIFY_LIST_DTAG],
            limit: 10,
          }],
          options,
        );
        const latestEvent = selectLatestNotifyEvent(freshEvents, ownerPubkey);
        const tags = buildNotifyListTags(latestEvent, parsedSeries.coordinate, nextSubscribed);
        return publishEvent({
          kind: NOTIFY_LIST_KIND,
          content: latestEvent?.content ?? '',
          tags,
        });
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
  }, [isPending, isSubscribed, nostr, ownerPubkey, parsedSeries, publishEvent, queryClient, status]);

  return {
    status,
    isSubscribed,
    isPending,
    toggle,
  };
}
