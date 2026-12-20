// ABOUTME: Pure routing functions for Nostr reads and publishes.
// ABOUTME: Extracted from NostrProvider so the routing rules can be unit-tested
// ABOUTME: without mounting the provider or mocking React context.

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { MUTE_LIST_KIND } from '@/hooks/useModeration';
import { BADGE_RELAYS, PRIMARY_RELAY, PROFILE_RELAYS, getRelayUrls, hasFunnelcake } from '@/config/relays';
import { BADGE_READ_KINDS } from '@/lib/badges';
import { VIDEO_KINDS, VIEW_EVENT_KIND } from '@/types/video';
import { LIST_KINDS } from '@/lib/listEventDeletions';

export interface RoutingContext {
  relayUrl: string;
  relayUrls: string[];
  customRelayUrls?: string[];
  disabledPresetUrls?: string[];
  presetRelays?: { url: string }[];
  pickTopN?: (urls: string[], n: number, kind?: number) => string[];
  refreshSticky?: (url: string, kind: number) => void;
}

export type ReqRouter = (filters: NostrFilter[]) => ReadonlyMap<string, NostrFilter[]>;

export type EventRouter = (event: NostrEvent) => string[];

function enabledUrls(urls: string[], disabled: ReadonlySet<string>): string[] {
  return urls.filter((url) => !disabled.has(url));
}

function addFilters(
  result: Map<string, NostrFilter[]>,
  relay: string,
  filters: NostrFilter[],
): void {
  result.set(relay, [...(result.get(relay) ?? []), ...filters]);
}

function pick(ctx: RoutingContext, urls: string[], n: number, kind?: number): string[] {
  return ctx.pickTopN ? ctx.pickTopN(urls, n, kind) : urls.slice(0, n);
}

export function buildReqRouter(ctx: RoutingContext): ReqRouter {
  return (filters) => {
    const result = new Map<string, NostrFilter[]>();

    const profileRelayFilters: NostrFilter[] = [];
    const listFilters: NostrFilter[] = [];
    const badgeRelayFilters: NostrFilter[] = [];
    const videoFilters: NostrFilter[] = [];
    const otherFilters: NostrFilter[] = [];
    const hasListDeletionFilter = filters.some(filter => filter.kinds?.includes(5) &&
      filter['#a']?.some(coordinate => LIST_KINDS.some(kind => coordinate.startsWith(`${kind}:`))));
    const hasListLookup = hasListDeletionFilter || filters.some(filter =>
      filter.kinds?.some(kind => LIST_KINDS.includes(kind)));

    for (const filter of filters) {
      if (filter.kinds?.includes(0) || filter.kinds?.includes(3) || filter.kinds?.includes(10011)) {
        profileRelayFilters.push(filter);
      } else if ((filter.authors?.length && filter.kinds?.some((kind) => LIST_KINDS.includes(kind))) ||
        (hasListDeletionFilter && filter.kinds?.includes(5))) {
        listFilters.push(filter);
      } else if (filter.kinds?.some((k) => BADGE_READ_KINDS.includes(k))) {
        badgeRelayFilters.push(filter);
      } else if (filter.kinds?.some((k) => VIDEO_KINDS.includes(k))) {
        videoFilters.push(filter);
      } else {
        otherFilters.push(filter);
      }
    }

    const disabled = new Set(ctx.disabledPresetUrls ?? []);
    const profileRelayUrls = enabledUrls(getRelayUrls(PROFILE_RELAYS), disabled);

    if (profileRelayFilters.length > 0) {
      for (const relay of profileRelayUrls) {
        addFilters(result, relay, profileRelayFilters);
      }
    }

    if (listFilters.length > 0) {
      const listRelayUrls = enabledUrls(Array.from(new Set([
        ctx.relayUrl,
        ...ctx.relayUrls,
        ...(ctx.customRelayUrls ?? []),
        ...profileRelayUrls,
      ])), disabled);
      for (const relay of listRelayUrls) {
        addFilters(result, relay, listFilters);
      }
    }

    if (badgeRelayFilters.length > 0) {
      const relayUrls = pick(ctx, enabledUrls(getRelayUrls(BADGE_RELAYS), disabled), 3);
      for (const relay of relayUrls) {
        addFilters(result, relay, badgeRelayFilters);
      }
    }

    if (videoFilters.length > 0) {
      const videoKind = VIDEO_KINDS[0];
      const relayUrls = pick(
        ctx,
        enabledUrls(Array.from(new Set([
          ...ctx.relayUrls,
          ...(ctx.customRelayUrls ?? []),
          ...profileRelayUrls,
        ])), disabled),
        2,
        videoKind,
      );
      for (const relay of relayUrls) {
        addFilters(result, relay, videoFilters);
        ctx.refreshSticky?.(relay, videoKind);
      }
    }

    if (otherFilters.length > 0) {
      const relayUrls = pick(
        ctx,
        enabledUrls(Array.from(new Set([
          ...ctx.relayUrls,
          ...(ctx.customRelayUrls ?? []),
        ])), disabled),
        2,
      );
      for (const relay of relayUrls) {
        addFilters(result, relay, otherFilters);
      }
    }

    if (result.size === 0 && ctx.relayUrl && (!hasListLookup || !disabled.has(ctx.relayUrl))) {
      result.set(ctx.relayUrl, filters);
    }

    return result;
  };
}

/**
 * Views go to one relay, so the others don't learn what someone watched: the main
 * relay when it is a Divine one, else the Divine relay, which counts them. With
 * that one turned off they go to the main relay, as they always have.
 */
function viewEventRelay(ctx: RoutingContext, disabled: ReadonlySet<string>): string {
  if (hasFunnelcake(ctx.relayUrl) || disabled.has(PRIMARY_RELAY.url)) return ctx.relayUrl;
  return PRIMARY_RELAY.url;
}

export function buildEventRouter(ctx: RoutingContext): EventRouter {
  return (event) => {
    const disabled = new Set(ctx.disabledPresetUrls ?? []);
    if (event.kind === VIEW_EVENT_KIND) return [viewEventRelay(ctx, disabled)];

    const allRelays = new Set<string>([ctx.relayUrl]);
    const profileRelayUrls = enabledUrls(getRelayUrls(PROFILE_RELAYS), disabled);

    if (event.kind === 0 || event.kind === 3 || event.kind === 10011) {
      profileRelayUrls.forEach((url) => allRelays.add(url));
    }

    const isListEvent = LIST_KINDS.includes(event.kind);
    const isListDeletion = event.kind === 5 && event.tags.some(
      ([name, kind]) => name === 'k' && LIST_KINDS.includes(Number(kind)),
    );

    if ((isListEvent || isListDeletion) && disabled.has(ctx.relayUrl)) {
      allRelays.delete(ctx.relayUrl);
    }

    if (isListEvent || isListDeletion) {
      profileRelayUrls.forEach((url) => allRelays.add(url));
    }

    // Mute lists must stay primary-relay-only to avoid clobbering a
    // user's populated mute list on public relays where we never read.
    if (event.kind === MUTE_LIST_KIND) {
      return [...allRelays];
    }

    for (const url of ctx.customRelayUrls ?? []) {
      if (!disabled.has(url)) allRelays.add(url);
    }

    const isProfileOrList =
      event.kind === 0 ||
      event.kind === 3 ||
      event.kind === 10011 ||
      isListEvent ||
      isListDeletion;

    if (!isProfileOrList) {
      for (const { url } of (ctx.presetRelays ?? [])) {
        if (disabled.has(url)) continue;
        allRelays.add(url);
        if (allRelays.size >= 5) break;
      }
    }

    const ranked = pick(ctx, [...allRelays], 5);
    if (isProfileOrList) {
      const destinations = Array.from(new Set([...ranked, ...profileRelayUrls]));
      if ((isListEvent || isListDeletion) && destinations.length === 0) {
        throw new Error('No enabled relays for lists');
      }
      return destinations;
    }
    return ranked;
  };
}
