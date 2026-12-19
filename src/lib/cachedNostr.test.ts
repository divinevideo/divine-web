import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { NPool, type NostrFilter, type NostrRelayEVENT, type NostrRelayEOSE } from '@nostrify/nostrify';
import { matchFilters } from 'nostr-tools';
import { buildEventRouter, buildReqRouter, type RoutingContext } from '@/lib/relayRouting';
import { getRelayUrls, PROFILE_RELAYS } from '@/config/relays';
import { publishListToPrimary } from '@/lib/publishListToPrimary';

const { mockEventCache } = vi.hoisted(() => ({
  mockEventCache: {
    query: vi.fn(),
    event: vi.fn(),
  },
}));

vi.mock('./eventCache', () => ({
  eventCache: mockEventCache,
}));

vi.mock('./debug', () => ({
  debugLog: vi.fn(),
}));

import { createCachedNostr } from './cachedNostr';
import {
  getLocalSeriesDeletedAt,
  isSeriesEventDeleted,
  resetDeletedSeriesForTests,
} from './seriesDiscoveryCache';

const contactEvent: NostrEvent = {
  id: 'a'.repeat(64),
  pubkey: 'b'.repeat(64),
  created_at: 1000,
  kind: 3,
  tags: [['p', 'c'.repeat(64)]],
  content: '',
  sig: 'd'.repeat(128),
};

const listEvent: NostrEvent = {
  ...contactEvent,
  id: '1'.repeat(64),
  kind: 30005,
  created_at: 100,
  tags: [['d', 'saved-list'], ['title', 'Saved list']],
};

function deletionEvent(tags: string[][], overrides: Partial<NostrEvent> = {}): NostrEvent {
  return { ...listEvent, id: '2'.repeat(64), kind: 5, created_at: 200, tags, ...overrides };
}

function listClient(deletions: NostrEvent[]) {
  const base = {
    query: vi.fn().mockResolvedValueOnce([listEvent]).mockResolvedValueOnce(deletions),
    event: vi.fn(),
  };
  return { base, nostr: createCachedNostr(base) };
}

function relayPool(
  context: RoutingContext,
  accepts: (url: string, event: NostrEvent) => boolean,
  stalled = new Set<string>(),
  listDelays = new Map<string, number>(),
) {
  const stores = new Map<string, NostrEvent[]>();
  const requests = vi.fn();
  const pool = new NPool({
    reqRouter: buildReqRouter(context),
    eventRouter: buildEventRouter(context),
    open: (url) => {
      const events: NostrEvent[] = [];
      stores.set(url, events);
      const query = async (filters: NostrFilter[]) => events.filter(event => (
        matchFilters(filters, event) && !(event.kind === 30005 && events.some(event => event.kind === 5))
      ));
      return {
        query,
        event: async (event: NostrEvent) => {
          if (!accepts(url, event)) throw new Error('Relay rejected event');
          events.push(event);
        },
        async *req(filters: NostrFilter[], opts?: { signal?: AbortSignal }): AsyncIterable<NostrRelayEVENT | NostrRelayEOSE> {
          requests(url, filters);
          const delay = filters.some(filter => filter.kinds?.includes(30005)) ? listDelays.get(url) : undefined;
          if (delay) {
            await new Promise<void>(resolve => {
              const finish = () => {
                clearTimeout(timer);
                opts?.signal?.removeEventListener('abort', finish);
                resolve();
              };
              const timer = setTimeout(finish, delay);
              if (opts?.signal?.aborted) finish();
              else opts?.signal?.addEventListener('abort', finish, { once: true });
            });
            if (opts?.signal?.aborted) return;
          }
          for (const event of await query(filters)) yield ['EVENT', 'test', event];
          if (stalled.has(url)) {
            await new Promise<void>(resolve => {
              if (opts?.signal?.aborted) resolve();
              else opts?.signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            return;
          }
          yield ['EOSE', 'test'];
        },
        close: async () => {},
      };
    },
  });
  return { stores, requests, nostr: createCachedNostr(pool, { getReadRoutes: buildReqRouter(context) }) };
}

const routingContext: RoutingContext = {
  relayUrl: 'wss://relay.divine.video',
  relayUrls: ['wss://relay.divine.video'],
};

describe('createCachedNostr', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDeletedSeriesForTests();
    mockEventCache.query.mockResolvedValue([]);
    mockEventCache.event.mockResolvedValue(undefined);
  });

  it.each([
    { owned: false, delay: 2500 },
    { owned: true, delay: 2500 },
    { owned: true, delay: 4200 },
  ])('retains the primary answer without duplicate requests (owner scoped: $owned, delay: $delay)', async ({ owned, delay }) => {
    vi.useFakeTimers();
    try {
      const backup = getRelayUrls(PROFILE_RELAYS).find(url => url !== routingContext.relayUrl)!;
      const { nostr, stores, requests } = relayPool(
        routingContext,
        url => url === routingContext.relayUrl,
        new Set([backup]),
        new Map([[routingContext.relayUrl, delay]]),
      );
      const events = [3, 4, 5].map(value => ({
        ...listEvent, id: String(value).repeat(64), created_at: 100 + value,
        tags: [['d', `slow-primary-${value}`]],
      }));
      for (const event of events) await nostr.event(event);
      stores.get(backup)!.push(events[0]);
      const controller = new AbortController();
      const filter = { kinds: [30005], limit: 100, ...(owned ? { authors: [listEvent.pubkey] } : {}) };
      let result: NostrEvent[] | undefined;
      const pending = nostr.query([filter], { signal: controller.signal }).then(events => { result = events; });
      setTimeout(() => controller.abort(), 5000);

      await vi.advanceTimersByTimeAsync(5000);

      expect(result?.map(event => event.id).sort()).toEqual(events.map(event => event.id).sort());
      expect(requests.mock.calls.filter(([url, filters]) => url === routingContext.relayUrl &&
        filters.some((filter: NostrFilter) => filter.kinds?.includes(30005)))).toHaveLength(1);
      await pending;
      await nostr.close();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('preserves the caller deadline for author-less reads from a configured custom relay', async () => {
    vi.useFakeTimers();
    try {
      const custom = 'wss://configured.example';
      const context = { ...routingContext, relayUrl: custom, relayUrls: [custom] };
      const { nostr } = relayPool(context, url => url === custom, new Set(), new Map([[custom, 2500]]));
      await nostr.event(listEvent);
      const controller = new AbortController();
      let result: NostrEvent[] | undefined;
      const pending = nostr.query([{ kinds: [30005], limit: 100 }], { signal: controller.signal })
        .then(events => { result = events; });
      setTimeout(() => controller.abort(), 5000);

      await vi.advanceTimersByTimeAsync(4000);

      expect(result).toEqual([listEvent]);
      await pending;
      await nostr.close();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('deduplicates addressable versions when merging relay answers', async () => {
    const backup = getRelayUrls(PROFILE_RELAYS).find(url => url !== routingContext.relayUrl)!;
    const { nostr, stores } = relayPool(routingContext, url => url === routingContext.relayUrl);
    await nostr.event(listEvent);
    const newer = { ...listEvent, id: '6'.repeat(64), created_at: 200 };
    stores.get(backup)!.push(newer);

    expect(await nostr.query([{ kinds: [30005], authors: [listEvent.pubkey] }])).toEqual([newer]);
    await nostr.close();
  });

  it('does not query the primary when an explicit relay selection excludes it', async () => {
    const backup = getRelayUrls(PROFILE_RELAYS).find(url => url !== routingContext.relayUrl)!;
    const { nostr, requests } = relayPool(routingContext, url => url === routingContext.relayUrl);
    await nostr.event(listEvent);

    expect(await nostr.query([{ kinds: [30005] }], { relays: [backup] })).toEqual([]);
    expect(requests.mock.calls.map(([url]) => url)).toEqual([backup]);
    await nostr.close();
  });

  it('does not add network-wide deletion discovery to a recent-list read', async () => {
    const { nostr, base } = listClient([]);
    const filters = [{ kinds: [30005], limit: 100 }];

    await nostr.query(filters);

    expect(base.query.mock.calls[0][0]).toEqual(filters);
  });

  it('keeps primary acknowledgement successful if the local event cache cannot write', async () => {
    const base = { query: vi.fn(), event: vi.fn().mockResolvedValue(undefined) };
    mockEventCache.event.mockRejectedValue(new Error('Storage unavailable'));

    await expect(createCachedNostr(base).event(listEvent)).resolves.toBeUndefined();
  });

  it('does not delay relay acknowledgement on a stalled local cache write', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    mockEventCache.event.mockReturnValue(new Promise<void>(resolve => { release = resolve; }));
    const base = { query: vi.fn(), event: vi.fn().mockResolvedValue(undefined) };
    let acknowledged = false;
    const pending = createCachedNostr(base).event(listEvent).then(() => { acknowledged = true; });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(acknowledged).toBe(true);
    } finally {
      release();
      await pending;
      vi.useRealTimers();
    }
  });

  it('preserves awaited cache writes for non-list publications', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    mockEventCache.event.mockReturnValue(new Promise<void>(resolve => { release = resolve; }));
    const base = { query: vi.fn(), event: vi.fn().mockResolvedValue(undefined) };
    let completed = false;
    const pending = createCachedNostr(base).event(contactEvent).then(() => { completed = true; });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(completed).toBe(false);
    } finally {
      release();
      await pending;
      vi.useRealTimers();
    }
  });

  it.each([false, true])('bounds optional local deletion reads (caller aborted: %s)', async (abort) => {
    vi.useFakeTimers();
    try {
      mockEventCache.query.mockReturnValue(new Promise(() => {}));
      const { nostr } = listClient([]);
      const controller = new AbortController();
      let result: NostrEvent[] | undefined;
      const pending = nostr.query([{ kinds: [30005] }], { signal: controller.signal })
        .then(events => { result = events; });
      if (abort) setTimeout(() => controller.abort(), 50);

      await vi.advanceTimersByTimeAsync(abort ? 51 : 1500);

      expect(result).toEqual([listEvent]);
      await pending;
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('rejects a strict read aborted while optional storage is blocked', async () => {
    vi.useFakeTimers();
    try {
      mockEventCache.query.mockReturnValue(new Promise(() => {}));
      const { nostr } = listClient([]);
      const controller = new AbortController();
      const opts = { signal: controller.signal, requireComplete: true };
      let failure: unknown;
      const pending = nostr.query([{ kinds: [30005] }], opts).catch(error => { failure = error; });
      setTimeout(() => controller.abort(), 50);

      await vi.advanceTimersByTimeAsync(51);

      expect(failure).toEqual(expect.objectContaining({ name: 'AbortError' }));
      await pending;
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('forwards directed event destinations and timeout signals to the underlying pool', async () => {
    const base = { query: vi.fn(), event: vi.fn().mockResolvedValue(undefined) };
    const opts = { relays: ['wss://relay.divine.video'], signal: new AbortController().signal };

    await createCachedNostr(base).event(listEvent, opts);

    expect(base.event).toHaveBeenCalledWith(listEvent, opts);
  });

  it.each(['none', 'primary', 'backup'])('preserves partial results with a stalled backup (deletion: %s)', async (source) => {
    vi.useFakeTimers();
    try {
      const backup = getRelayUrls(PROFILE_RELAYS).find(url => url !== routingContext.relayUrl)!;
      const deletionRelay = source === 'backup'
        ? getRelayUrls(PROFILE_RELAYS).find(url => url !== routingContext.relayUrl && url !== backup)!
        : routingContext.relayUrl;
      const { nostr, stores } = relayPool(routingContext, (url, event) => (
        event.kind !== 5 || url === deletionRelay
      ), new Set([backup]));
      await nostr.event(listEvent);
      if (source !== 'none') {
        stores.get(deletionRelay)!.push(deletionEvent([['a', `30005:${listEvent.pubkey}:saved-list`]]));
      }
      const controller = new AbortController();
      const query = nostr.query([{ kinds: [30005], authors: [listEvent.pubkey] }], { signal: controller.signal });
      const assertion = expect(query).resolves.toEqual(source === 'none' ? [listEvent] : []);
      setTimeout(() => controller.abort(), 5000);

      await vi.advanceTimersByTimeAsync(3000);
      await assertion;
      await nostr.close();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('starts the remote deletion lookup without waiting for the local cache', async () => {
    const { base, nostr } = listClient([]);
    let releaseLocal!: (events: NostrEvent[]) => void;
    mockEventCache.query.mockReturnValue(new Promise<NostrEvent[]>(resolve => { releaseLocal = resolve; }));

    const query = nostr.query([{ kinds: [30005], authors: [listEvent.pubkey] }]);
    await vi.waitFor(() => expect(mockEventCache.query).toHaveBeenCalled());
    await vi.waitFor(() => expect(base.query).toHaveBeenCalledTimes(2));

    releaseLocal([]);
    await expect(query).resolves.toEqual([listEvent]);
  });

  it('preserves remote lists when the optional local deletion cache is unavailable', async () => {
    const { nostr } = listClient([]);
    mockEventCache.query.mockRejectedValue(new Error('Storage unavailable'));

    await expect(nostr.query([{ kinds: [30005] }])).resolves.toEqual([listEvent]);
  });

  it('reads a newly created list accepted only by a backup through the actual NPool', async () => {
    const backup = getRelayUrls(PROFILE_RELAYS).find(url => url !== routingContext.relayUrl)!;
    const { nostr } = relayPool(routingContext, url => url === backup);

    await nostr.event(listEvent);

    expect(await nostr.query([{ kinds: [30005], authors: [listEvent.pubkey] }])).toEqual([listEvent]);
    await nostr.close();
  });

  it.each([
    ['a', `30005:${listEvent.pubkey}:saved-list`],
    ['e', listEvent.id],
  ])('keeps a list deleted after NPool accepts its %s deletion only at the primary', async (tagName, target) => {
    const { nostr, stores } = relayPool(routingContext, (url, event) => (
      event.kind !== 5 || url === routingContext.relayUrl
    ));
    await nostr.event(listEvent);
    expect(await nostr.query([{ kinds: [30005] }])).toEqual([listEvent]);

    await nostr.event(deletionEvent([[tagName, target], ['k', '30005']]));

    expect([...stores.entries()].some(([url, events]) => (
      url !== routingContext.relayUrl && events.some(event => event.id === listEvent.id)
    ))).toBe(true);
    expect(await nostr.query([{ kinds: [30005] }])).toEqual([]);
    expect(await nostr.query([{ kinds: [30005] }])).toEqual([]);
    await nostr.close();
  });

  it('does not report a successful list save when only the disabled primary would accept it', async () => {
    const { nostr, stores } = relayPool({
      ...routingContext, disabledPresetUrls: [routingContext.relayUrl],
    }, url => url === routingContext.relayUrl);

    await expect(nostr.event(listEvent)).rejects.toThrow();
    expect(stores.has(routingContext.relayUrl)).toBe(false);
    await nostr.close();
  });

  it.each([
    ['a', `30005:${listEvent.pubkey}:saved-list`],
    ['e', listEvent.id],
  ])('hides a stale list targeted by an owner-authored %s deletion', async (tagName, target) => {
    const { nostr, base } = listClient([deletionEvent([[tagName, target]])]);

    expect(await nostr.query([{ kinds: [30005], authors: [listEvent.pubkey] }])).toEqual([]);
    expect(base.query).toHaveBeenLastCalledWith(expect.arrayContaining([
      expect.objectContaining({ kinds: [5], authors: [listEvent.pubkey], '#a': [`30005:${listEvent.pubkey}:saved-list`] }),
      expect.objectContaining({ kinds: [5], authors: [listEvent.pubkey], '#e': [listEvent.id] }),
    ]), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('rejects incomplete mutation reads instead of returning a partial owner snapshot', async () => {
    vi.useFakeTimers();
    try {
      const stalled = getRelayUrls(PROFILE_RELAYS).find(url => url !== routingContext.relayUrl)!;
      const { nostr } = relayPool(routingContext, () => true, new Set([stalled]));
      await nostr.event(listEvent);
      const opts = { signal: new AbortController().signal, requireComplete: true };
      const outcome = nostr.query([{ kinds: [30005], authors: [listEvent.pubkey] }], opts)
        .then(() => undefined, error => error);

      await vi.advanceTimersByTimeAsync(1500);

      expect(await outcome).toEqual(expect.objectContaining({ name: 'AbortError' }));
      await nostr.close();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('requires actual NPool primary acknowledgement despite healthy backup relays', async () => {
    vi.useFakeTimers();
    try {
      const { nostr } = relayPool(routingContext, url => url !== routingContext.relayUrl);
      const outcome = publishListToPrimary(nostr, listEvent).then(() => undefined, error => error);

      await vi.advanceTimersByTimeAsync(3000);

      expect(await outcome).toEqual(expect.objectContaining({ name: 'AggregateError' }));
      expect(mockEventCache.event).not.toHaveBeenCalled();
      await nostr.close();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('does not allow a different author to delete a list', async () => {
    const { nostr } = listClient([deletionEvent([
      ['a', `30005:${listEvent.pubkey}:saved-list`], ['e', listEvent.id],
    ], { pubkey: 'f'.repeat(64) })]);

    expect(await nostr.query([{ kinds: [30005] }])).toEqual([listEvent]);
  });

  it('keeps a list recreated after its address was deleted', async () => {
    const { nostr } = listClient([deletionEvent([
      ['a', `30005:${listEvent.pubkey}:saved-list`],
    ], { created_at: 99 })]);

    expect(await nostr.query([{ kinds: [30005] }])).toEqual([listEvent]);
  });

  it('strips a lagging predecessor series revision after a newer revision was deleted by event ID while allowing a newer recreation', async () => {
    const owner = listEvent.pubkey;
    const revB: NostrEvent = {
      ...listEvent,
      id: 'b'.repeat(64),
      created_at: 200,
      tags: [['d', 'lagging-del'], ['title', 'Old B'], ['series', 'true']],
    };
    const revC: NostrEvent = {
      ...listEvent,
      id: 'c'.repeat(64),
      created_at: 300,
      tags: [['d', 'lagging-del'], ['title', 'Deleted C'], ['series', 'true']],
    };
    const revD: NostrEvent = {
      ...listEvent,
      id: 'd'.repeat(64),
      created_at: 400,
      tags: [['d', 'lagging-del'], ['title', 'Recreated D'], ['series', 'true']],
    };
    const deleteC = deletionEvent([['e', revC.id]], { created_at: 350 });

    let relayListEvents: NostrEvent[] = [revC];
    let relayDeletionEvents: NostrEvent[] = [deleteC];
    const nostr = createCachedNostr({
      query: async (filters) => {
        if (filters.some((f) => f.kinds?.includes(30005))) return relayListEvents;
        if (filters.some((f) => f.kinds?.includes(5))) return relayDeletionEvents;
        return [];
      },
      event: async () => {},
    });

    // Read 1: observes C@300 and its owner #e deletion.
    expect(await nostr.query([{ kinds: [30005], authors: [owner], '#d': ['lagging-del'] }])).toEqual([]);

    // Read 2: lagging relay returns predecessor B@200 with no deletion event -> stripped!
    relayListEvents = [revB];
    relayDeletionEvents = [];
    expect(await nostr.query([{ kinds: [30005], authors: [owner], '#d': ['lagging-del'] }])).toEqual([]);

    // Read 3: genuine newer recreation D@400 -> survives!
    relayListEvents = [revD];
    expect(await nostr.query([{ kinds: [30005], authors: [owner], '#d': ['lagging-del'] }])).toEqual([revD]);
  });

  it('includes previously observed revision IDs in #e deletion lookups so a lagging predecessor discovers a winner deletion', async () => {
    const owner = listEvent.pubkey;
    const revB: NostrEvent = {
      ...listEvent,
      id: 'b'.repeat(64),
      created_at: 200,
      tags: [['d', 'lagging-e-lookup'], ['title', 'Old B'], ['series', 'true']],
    };
    const revC: NostrEvent = {
      ...listEvent,
      id: 'c'.repeat(64),
      created_at: 300,
      tags: [['d', 'lagging-e-lookup'], ['title', 'Winner C'], ['series', 'true']],
    };
    const deleteC = deletionEvent([['e', revC.id]], { created_at: 350 });

    let relayListEvents: NostrEvent[] = [revC];
    let relayDeletionEvents: NostrEvent[] = [];
    const nostr = createCachedNostr({
      query: async (filters) => {
        if (filters.some((f) => f.kinds?.includes(30005))) return relayListEvents;
        if (filters.some((f) => f.kinds?.includes(5))) {
          const eIds = filters.flatMap((f) => f['#e'] ?? []);
          return relayDeletionEvents.filter((del) => del.tags.some((t) => t[0] === 'e' && eIds.includes(t[1])));
        }
        return [];
      },
      event: async () => {},
    });

    // Read 1: observes live C@300 (no deletion yet).
    expect(await nostr.query([{ kinds: [30005], authors: [owner], '#d': ['lagging-e-lookup'] }])).toEqual([revC]);

    // Read 2: lagging relay serves B@200 while owner's #e deletion of C is available on relays ->
    // #e lookup includes previously observed C, discovers deletion, and strips B!
    relayListEvents = [revB];
    relayDeletionEvents = [deleteC];
    expect(await nostr.query([{ kinds: [30005], authors: [owner], '#d': ['lagging-e-lookup'] }])).toEqual([]);
  });

  it('rejects requireComplete reads when a relay closes before EOSE on either list or deletion phase while preserving partial display reads', async () => {
    const primary = 'wss://relay.divine.video';
    const backup = 'wss://relay.backup.example';
    const backupSeries: NostrEvent = {
      ...listEvent,
      id: 'b'.repeat(64),
      created_at: 200,
      tags: [['d', 'closed-test'], ['title', 'Backup Series'], ['series', 'true']],
    };

    const makePoolWithClose = (closePhase: 'list' | 'deletion') => {
      const pool = new NPool({
        open(url: string) {
          return {
            query: async (filters: NostrFilter[]) => (
              filters.some((f) => f.kinds?.includes(5)) ? [] : [backupSeries]
            ),
            event: async () => {},
            async *req(filters: NostrFilter[]) {
              const isDeletion = filters.some((f) => f.kinds?.includes(5));
              if (url === primary) {
                if ((closePhase === 'list' && !isDeletion) || (closePhase === 'deletion' && isDeletion)) {
                  yield ['CLOSED', 'sub', 'error: overloaded'] as unknown as NostrRelayEOSE;
                  return;
                }
                if (!isDeletion) {
                  yield ['EVENT', 'sub', backupSeries] as NostrRelayEVENT;
                }
                yield ['EOSE', 'sub'] as NostrRelayEOSE;
                return;
              }
              if (!isDeletion) {
                yield ['EVENT', 'sub', backupSeries] as NostrRelayEVENT;
              }
              yield ['EOSE', 'sub'] as NostrRelayEOSE;
            },
            close: async () => {},
          };
        },
        reqRouter: (filters) => new Map([[primary, filters], [backup, filters]]),
        eventRouter: () => [primary],
      });
      return createCachedNostr(pool, {
        getReadRoutes: (filters) => new Map([[primary, filters], [backup, filters]]),
      });
    };

    const strictOpts = { relays: [primary, backup], requireComplete: true };

    // Case 1: primary closes before EOSE during list phase -> requireComplete rejects, display read gets backup!
    const nostrCloseList = makePoolWithClose('list');
    await expect(
      nostrCloseList.query([{ kinds: [30005], authors: [listEvent.pubkey], '#d': ['closed-test'] }], strictOpts),
    ).rejects.toThrow('Relay ended the read before sending all stored events');

    const partialDisplay = await nostrCloseList.query(
      [{ kinds: [30005], authors: [listEvent.pubkey], '#d': ['closed-test'] }],
      { relays: [primary, backup] },
    );
    expect(partialDisplay).toEqual([backupSeries]);

    // Case 2: primary closes before EOSE during deletion phase -> requireComplete rejects!
    const nostrCloseDeletion = makePoolWithClose('deletion');
    await expect(
      nostrCloseDeletion.query([{ kinds: [30005], authors: [listEvent.pubkey], '#d': ['closed-test'] }], strictOpts),
    ).rejects.toThrow('Relay ended the read before sending all stored events');
  });

  it('queries deletions for previously observed revisions even when an owner-scoped kind-30005 read returns empty', async () => {
    const owner = listEvent.pubkey;
    const rev300: NostrEvent = {
      ...listEvent,
      id: '3'.repeat(64),
      created_at: 300,
      tags: [['d', 'removed-by-relay'], ['title', 'Edit 300']],
    };
    const delete300 = deletionEvent([['e', rev300.id], ['a', `30005:${owner}:removed-by-relay`]], { created_at: 400 });

    let relayLists: NostrEvent[] = [rev300];
    let relayDeletions: NostrEvent[] = [];
    const nostr = createCachedNostr({
      query: async (filters) => {
        if (filters.some((f) => f.kinds?.includes(30005))) return relayLists;
        if (filters.some((f) => f.kinds?.includes(5))) return relayDeletions;
        return [];
      },
      event: async () => {},
    });

    // Read 1 observes rev300.
    expect(await nostr.query([{ kinds: [30005], authors: [owner], '#d': ['removed-by-relay'] }])).toEqual([rev300]);

    // Read 2: relay already removed rev300 (returns []), but holds its kind-5 deletion ->
    // cachedNostr still runs the targeted deletion read and records both event & coordinate deletions!
    relayLists = [];
    relayDeletions = [delete300];
    expect(await nostr.query([{ kinds: [30005], authors: [owner], '#d': ['removed-by-relay'] }])).toEqual([]);
    expect(isSeriesEventDeleted(owner, rev300.id)).toBe(true);
    expect(getLocalSeriesDeletedAt(`30005:${owner}:removed-by-relay`)).toBe(400);
  });

  it('merges previously observed owner coordinates into #a deletion filters when a participant read returns only a collaborator list', async () => {
    const owner = listEvent.pubkey;
    const collab = 'c'.repeat(64);
    const ownerRev: NostrEvent = {
      ...listEvent,
      id: '3'.repeat(64),
      pubkey: owner,
      created_at: 100,
      tags: [
        ['d', 'partial-collab'],
        ['title', 'Owner Collab'],
        ['collaborative', 'true'],
        ['collaborator', collab],
      ],
    };
    const collabRev: NostrEvent = {
      ...listEvent,
      id: '4'.repeat(64),
      pubkey: collab,
      created_at: 200,
      tags: [['d', 'partial-collab'], ['title', 'Collab Copy']],
    };
    // Address-only owner deletion (matching useDeleteVideoList output)
    const ownerAddressDeletion = deletionEvent([['a', `30005:${owner}:partial-collab`]], {
      pubkey: owner,
      created_at: 300,
    });

    const seenDeletionFilters: NostrFilter[][] = [];
    let readStep = 0;
    const nostr = createCachedNostr({
      query: async (filters) => {
        if (filters.some((f) => f.kinds?.includes(5))) {
          seenDeletionFilters.push(filters);
          if (readStep < 2) return [];
          const aTargets = filters.flatMap((f) => f['#a'] ?? []);
          const authors = filters.flatMap((f) => f.authors ?? []);
          if (
            authors.includes(owner)
            && aTargets.includes(`30005:${owner}:partial-collab`)
          ) {
            return [ownerAddressDeletion];
          }
          return [];
        }
        readStep += 1;
        if (readStep === 1) return [ownerRev];
        // Second (participant) read returns ONLY the collaborator list; owner was removed by relay.
        return [collabRev];
      },
      event: async () => {},
    });

    expect(await nostr.query([{ kinds: [30005], authors: [owner], '#d': ['partial-collab'] }])).toEqual([ownerRev]);
    expect(await nostr.query([{ kinds: [30005], authors: [owner, collab], '#d': ['partial-collab'] }])).toEqual([collabRev]);

    const lastDeletionFilters = seenDeletionFilters[seenDeletionFilters.length - 1] ?? [];
    const aFilter = lastDeletionFilters.find((f) => Array.isArray(f['#a']));
    expect(aFilter?.authors).toEqual(expect.arrayContaining([owner, collab]));
    expect(aFilter?.['#a']).toEqual(expect.arrayContaining([
      `30005:${owner}:partial-collab`,
      `30005:${collab}:partial-collab`,
    ]));
    expect(getLocalSeriesDeletedAt(`30005:${owner}:partial-collab`)).toBe(300);
  });

  it('applies the 1.5s backup cap to mixed owner-scoped kind-30005 and kind-5 queries', async () => {
    vi.useFakeTimers();
    try {
      const backup = getRelayUrls(PROFILE_RELAYS).find((url) => url !== routingContext.relayUrl)!;
      const slowBackupDelays = new Map<string, number>([[backup, 1700]]);
      const { nostr } = relayPool(
        routingContext,
        () => true,
        new Set<string>(),
        slowBackupDelays,
      );
      await nostr.event(listEvent);

      const opts = { signal: new AbortController().signal, requireComplete: true };
      const outcome = nostr.query(
        [
          { kinds: [30005], authors: [listEvent.pubkey], '#d': ['saved-list'], limit: 5 },
          { kinds: [5], authors: [listEvent.pubkey], '#a': [`30005:${listEvent.pubkey}:saved-list`], limit: 20 },
        ],
        opts,
      ).then(() => undefined, (err) => err);

      await vi.advanceTimersByTimeAsync(1550);
      expect(await outcome).toEqual(expect.objectContaining({ name: 'AbortError' }));
      await nostr.close();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('uses known local deletions when the remote deletion lookup returns partial results', async () => {
    const controller = new AbortController();
    const { nostr, base } = listClient([]);
    base.query.mockReset()
      .mockResolvedValueOnce([listEvent])
      .mockImplementationOnce(async () => {
        controller.abort();
        return [];
      });
    mockEventCache.query.mockResolvedValue([deletionEvent([
      ['a', `30005:${listEvent.pubkey}:saved-list`],
    ])]);

    await expect(nostr.query([{ kinds: [30005] }], { signal: controller.signal })).resolves.toEqual([]);
  });

  it('rejects a routed list read when every routed relay rejects', async () => {
    const base = {
      query: vi.fn().mockRejectedValue(new Error('relay down')),
      event: vi.fn(),
    };
    const nostr = createCachedNostr(base, {
      getReadRoutes: (filters) => new Map([[routingContext.relayUrl, filters]]),
    });

    await expect(
      nostr.query([{ kinds: [30005], authors: [listEvent.pubkey] }]),
    ).rejects.toThrow('relay down');
  });

  it('leaves req uncached for authoritative relay reads', async () => {
    const base = {
      query: vi.fn(),
      event: vi.fn(),
      async *req() {
        yield ['EVENT', 'subscription', contactEvent] as const;
        yield ['EOSE', 'subscription'] as const;
      },
    };
    const nostr = createCachedNostr(base);
    const messages: Array<readonly unknown[]> = [];

    for await (const message of nostr.req()) {
      messages.push(message);
    }

    expect(messages).toEqual([
      ['EVENT', 'subscription', contactEvent],
      ['EOSE', 'subscription'],
    ]);
    expect(mockEventCache.query).not.toHaveBeenCalled();
  });
});
