// ABOUTME: Cache-aware Nostr client wrapper that checks cache before querying relays
// ABOUTME: Provides local caching for profile and contact queries

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { NSet } from '@nostrify/nostrify';
import { PRIMARY_RELAY } from '@/config/relays';
import { eventCache } from './eventCache';
import { debugLog } from './debug';
import { requiresPrimaryPublication } from '@/lib/publishToPrimary';
import {
  LIST_KINDS,
  buildListDeletionFilters,
  excludeDeletedListEvents,
} from '@/lib/listEventDeletions';
import { readUntilEose, type RelaySource } from '@/lib/cashu/relayRead';
import {
  getKnownHydratedSeriesEventIds,
  getLocalSeriesDeletedAt,
  isSeriesEventDeleted,
  markSeriesDeleted,
  markSeriesEventDeleted,
  recordObservedSeriesRevision,
} from '@/lib/seriesDiscoveryCache';

export interface CachedNostrQueryOptions {
  signal?: AbortSignal;
  relays?: string[];
  requireComplete?: boolean;
}

interface CachedNostrOptions {
  getReadRoutes?: (filters: NostrFilter[]) => ReadonlyMap<string, NostrFilter[]>;
}

interface NostrClient {
  query: (filters: NostrFilter[], opts?: CachedNostrQueryOptions) => Promise<NostrEvent[]>;
  event: (event: NostrEvent, opts?: { signal?: AbortSignal; relays?: string[] }) => Promise<void>;
}

function isRelaySource(client: NostrClient): client is NostrClient & RelaySource {
  return typeof (client as Partial<RelaySource>).relay === 'function';
}

async function queryListPhase(client: NostrClient, filters: NostrFilter[], opts?: CachedNostrQueryOptions): Promise<NostrEvent[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  const signal = opts?.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
  try {
    if (opts?.requireComplete && opts.relays?.length === 1 && isRelaySource(client)) {
      return await readUntilEose(client, opts.relays[0], filters, signal);
    }
    const events = await client.query(filters, { ...opts, signal });
    if (opts?.requireComplete) signal.throwIfAborted();
    return events;
  } finally {
    clearTimeout(timer);
  }
}

async function queryWithCallerDeadline(client: NostrClient, filters: NostrFilter[], opts?: CachedNostrQueryOptions): Promise<NostrEvent[]> {
  const signal = opts?.signal ?? AbortSignal.timeout(5000);
  if (opts?.requireComplete && opts.relays?.length === 1 && isRelaySource(client)) {
    return readUntilEose(client, opts.relays[0], filters, signal);
  }
  const events = await client.query(filters, { ...opts, signal });
  if (opts?.requireComplete) signal.throwIfAborted();
  return events;
}

function isPrimaryRelay(url: string): boolean {
  try {
    return new URL(url).href === new URL(PRIMARY_RELAY.url).href;
  } catch {
    return false;
  }
}

async function queryListSources(
  client: NostrClient,
  filters: NostrFilter[],
  opts: CachedNostrQueryOptions | undefined,
  getReadRoutes: CachedNostrOptions['getReadRoutes'],
): Promise<NostrEvent[]> {
  const routes = opts?.relays
    ? new Map(opts.relays.map(url => [url, filters]))
    : getReadRoutes?.(filters);
  if (!routes) return queryWithCallerDeadline(client, filters, opts);

  const controller = new AbortController();
  const signal = AbortSignal.any([opts?.signal ?? AbortSignal.timeout(5000), controller.signal]);
  const primaryFilters = new Set<NostrFilter>();
  const requests: Promise<NostrEvent[]>[] = [];
  for (const [url, relayFilters] of routes) {
    if (isPrimaryRelay(url)) {
      relayFilters.forEach(filter => primaryFilters.add(filter));
    } else {
      const recovery = relayFilters.every(filter => filter.authors?.length &&
        filter.kinds?.every(kind => LIST_KINDS.includes(kind) || kind === 5));
      const query = recovery ? queryListPhase : queryWithCallerDeadline;
      requests.push(query(client, relayFilters, { ...opts, signal, relays: [url] }));
    }
  }
  if (primaryFilters.size > 0) {
    requests.push(queryWithCallerDeadline(client, [...primaryFilters], { ...opts, signal, relays: [PRIMARY_RELAY.url] }));
  }
  try {
    let snapshots: NostrEvent[][];
    if (opts?.requireComplete) {
      snapshots = await Promise.all(requests);
    } else {
      const settled = await Promise.allSettled(requests);
      snapshots = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      if (settled.length > 0 && snapshots.length === 0) {
        const firstRejected = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (firstRejected) throw firstRejected.reason;
      }
    }
    const merged = new NSet();
    for (const event of snapshots.flat()) merged.add(event);
    return Array.from(merged.values());
  } finally {
    controller.abort();
  }
}

async function readLocalListDeletions(filters: NostrFilter[], signal?: AbortSignal): Promise<NostrEvent[]> {
  let timer!: ReturnType<typeof setTimeout>;
  let cancel!: () => void;
  const deadline = new Promise<NostrEvent[]>(resolve => {
    cancel = () => {
      clearTimeout(timer);
      timer = setTimeout(() => resolve([]), 0);
    };
    timer = setTimeout(() => resolve([]), signal?.aborted ? 0 : 1500);
    signal?.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([eventCache.query(filters).catch((): NostrEvent[] => []), deadline]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function recordSeriesDeletionEvidence(
  listEvents: readonly NostrEvent[],
  deletionEvents: readonly NostrEvent[],
): void {
  for (const event of listEvents) {
    if (event.kind !== 30005 || !event.pubkey || !event.id) continue;
    const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1];
    if (!dTag) continue;
    const owner = event.pubkey.toLowerCase();
    const isSeries = event.tags.some((tag) => tag[0] === 'series' && tag[1] === 'true');
    recordObservedSeriesRevision(`30005:${owner}:${dTag}`, owner, event.id, event.created_at, isSeries);
  }
  for (const event of deletionEvents) {
    if (event.kind !== 5 || !event.pubkey) continue;
    const author = event.pubkey.toLowerCase();
    for (const tag of event.tags) {
      if (tag[0] === 'a' && tag[1]) {
        const firstColon = tag[1].indexOf(':');
        const secondColon = firstColon > 0 ? tag[1].indexOf(':', firstColon + 1) : -1;
        if (secondColon <= firstColon + 1) continue;
        const kindPart = tag[1].slice(0, firstColon);
        const targetOwner = tag[1].slice(firstColon + 1, secondColon).toLowerCase();
        const dTag = tag[1].slice(secondColon + 1);
        if (kindPart === '30005' && targetOwner === author && dTag) {
          markSeriesDeleted(`30005:${targetOwner}:${dTag}`, event.created_at);
        }
      } else if (tag[0] === 'e' && tag[1]) {
        markSeriesEventDeleted(author, tag[1]);
      }
    }
  }
}

async function queryStrictDeletions(
  client: NostrClient,
  filters: NostrFilter[],
  opts: CachedNostrQueryOptions | undefined,
  getReadRoutes: CachedNostrOptions['getReadRoutes'],
): Promise<NostrEvent[]> {
  if (!opts?.requireComplete || !isRelaySource(client)) {
    return queryListPhase(client, filters, opts);
  }
  const routes = opts.relays
    ? new Map(opts.relays.map((url) => [url, filters]))
    : getReadRoutes?.(filters);
  if (!routes || routes.size === 0) {
    return queryListPhase(client, filters, opts);
  }
  const snapshots = await Promise.all(
    Array.from(routes.entries()).map(([url, relayFilters]) => (
      isPrimaryRelay(url)
        ? queryWithCallerDeadline(client, relayFilters, { ...opts, relays: [url] })
        : queryListPhase(client, relayFilters, { ...opts, relays: [url] })
    )),
  );
  const merged = new NSet();
  for (const event of snapshots.flat()) merged.add(event);
  return Array.from(merged.values());
}

/**
 * Wrap a Nostr client with caching layer
 * Order: Local cache -> WebSocket
 */
export function createCachedNostr<T extends NostrClient>(
  baseNostr: T,
  options: CachedNostrOptions = {},
): T {
  const cachedNostr = Object.create(baseNostr) as T;

  // Wrap query method with cache-first logic
  cachedNostr.query = async (filters: NostrFilter[], opts?: CachedNostrQueryOptions): Promise<NostrEvent[]> => {
    const startTime = performance.now();
    // debugLog('[CachedNostr] Query with filters:', filters);

    // Check if this is a profile/contact query that should be cached
    const isProfileQuery = filters.some(f => f.kinds?.includes(0));
    const isContactQuery = filters.some(f => f.kinds?.includes(3));
    const isCacheable = isProfileQuery || isContactQuery;

    // 1. Try local cache first for cacheable queries
    if (isCacheable) {
      const cachedResults = await eventCache.query(filters);
      if (cachedResults.length > 0) {
        debugLog(`[CachedNostr] Cache hit: ${cachedResults.length} events in ${(performance.now() - startTime).toFixed(0)}ms`);

        // Background refresh via WebSocket
        _refreshInBackground(baseNostr.query.bind(baseNostr), filters, opts);

        return cachedResults;
      } else {
        debugLog('[CachedNostr] Cache miss');
      }
    }

    // 2. Query via WebSocket
    const _wsStart = performance.now();
    const isListRead = filters.some(filter => filter.kinds?.some(kind => LIST_KINDS.includes(kind)));
    const response = isListRead ? await queryListSources(baseNostr, filters, opts, options.getReadRoutes) : await baseNostr.query(filters, opts);
    let results = response;
    const deletionFilters = buildListDeletionFilters(results);
    // Also query #a and #e deletions for any owner-scoped kind-30005 filter whose coordinate
    // already has previously observed revisions, even when the relay returned no surviving list
    // (e.g. a deleted collaborator revision already removed by the relay).
    const knownCoordAuthors = new Set<string>();
    const knownCoords = new Set<string>();
    const extraObservedIds = new Set<string>();
    for (const event of results) {
      if (event.kind !== 30005 || !event.pubkey) continue;
      const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1];
      if (!dTag) continue;
      for (const knownId of getKnownHydratedSeriesEventIds(`30005:${event.pubkey.toLowerCase()}:${dTag}`)) {
        extraObservedIds.add(knownId);
      }
    }
    if (isListRead) {
      for (const filter of filters) {
        if (!filter.kinds?.includes(30005) || !filter.authors?.length || !filter['#d']?.length) continue;
        for (const author of filter.authors) {
          for (const dTag of filter['#d']) {
            const coord = `30005:${author.toLowerCase()}:${dTag}`;
            const knownIds = getKnownHydratedSeriesEventIds(coord);
            if (knownIds.length === 0) continue;
            knownCoordAuthors.add(author.toLowerCase());
            knownCoords.add(coord);
            for (const knownId of knownIds) {
              extraObservedIds.add(knownId);
            }
          }
        }
      }
    }
    if (knownCoords.size > 0 && knownCoordAuthors.size > 0) {
      const aFilter = deletionFilters.find((filter) => Array.isArray(filter['#a']));
      if (aFilter && Array.isArray(aFilter['#a'])) {
        aFilter['#a'] = Array.from(new Set([...aFilter['#a'], ...knownCoords]));
        if (Array.isArray(aFilter.authors)) {
          aFilter.authors = Array.from(new Set([...aFilter.authors, ...knownCoordAuthors]));
        }
      } else {
        deletionFilters.push({
          kinds: [5],
          authors: Array.from(knownCoordAuthors),
          '#a': Array.from(knownCoords),
        });
      }
    }
    if (extraObservedIds.size > 0) {
      const eFilter = deletionFilters.find((filter) => Array.isArray(filter['#e']));
      if (eFilter && Array.isArray(eFilter['#e'])) {
        eFilter['#e'] = Array.from(new Set([...eFilter['#e'], ...extraObservedIds]));
        if (knownCoordAuthors.size > 0 && Array.isArray(eFilter.authors)) {
          eFilter.authors = Array.from(new Set([...eFilter.authors, ...knownCoordAuthors]));
        }
      } else if (knownCoordAuthors.size > 0) {
        deletionFilters.push({
          kinds: [5],
          authors: Array.from(knownCoordAuthors),
          '#e': Array.from(extraObservedIds),
        });
      }
    }
    if (deletionFilters.length > 0) {
      const [localDeletions, deletions] = await Promise.all([
        readLocalListDeletions(deletionFilters, opts?.signal),
        opts?.signal?.aborted ? [] : queryStrictDeletions(baseNostr, deletionFilters, opts, options.getReadRoutes),
      ]);
      const allDeletions = [...response, ...localDeletions, ...deletions];
      recordSeriesDeletionEvidence(results, allDeletions);
      results = excludeDeletedListEvents(results, allDeletions);
    }
    if (isListRead && results.length > 0) {
      results = results.filter((event) => {
        if (event.kind !== 30005 || !event.pubkey) return true;
        if (isSeriesEventDeleted(event.pubkey, event.id)) return false;
        const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1];
        if (!dTag) return true;
        const deletedAt = getLocalSeriesDeletedAt(`30005:${event.pubkey.toLowerCase()}:${dTag}`);
        return deletedAt === undefined || event.created_at > deletedAt;
      });
    }
    if (opts?.requireComplete) opts.signal?.throwIfAborted();
    // debugLog(`[CachedNostr] WebSocket returned ${results.length} events in ${(performance.now() - _wsStart).toFixed(0)}ms`);

    // Cache the results if cacheable
    if (isCacheable && results.length > 0) {
      await cacheResults(results);
    }

    return results;
  };

  // Wrap event method to cache published events
  cachedNostr.event = async (event: NostrEvent, opts?: { signal?: AbortSignal; relays?: string[] }): Promise<void> => {
    // Publish to relay
    await baseNostr.event(event, opts);

    // Cache the event
    const cacheWrite = eventCache.event(event);
    if (requiresPrimaryPublication(event)) {
      void cacheWrite.catch(error => debugLog('[CachedNostr] Local event cache write failed:', error));
    } else {
      await cacheWrite;
    }
    debugLog('[CachedNostr] Event published and cached:', event.id);
  };

  return cachedNostr;
}

/**
 * Background refresh via WebSocket
 */
async function _refreshInBackground(
  queryFn: (filters: NostrFilter[], opts?: { signal?: AbortSignal; relays?: string[] }) => Promise<NostrEvent[]>,
  filters: NostrFilter[],
  opts?: { signal?: AbortSignal; relays?: string[] }
): Promise<void> {
  try {
    const results = await queryFn(filters, opts);
    await cacheResults(results);
    debugLog(`[CachedNostr] Background cache update: ${results.length} events`);
  } catch (err) {
    debugLog('[CachedNostr] Background cache update failed:', err);
  }
}

/**
 * Cache multiple events
 */
async function cacheResults(events: NostrEvent[]): Promise<void> {
  for (const event of events) {
    await eventCache.event(event);
  }
}
