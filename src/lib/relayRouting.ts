// ABOUTME: Pure routing functions for Nostr reads and publishes.
// ABOUTME: Extracted from NostrProvider so the routing rules can be unit-tested
// ABOUTME: without mounting the provider or mocking React context.

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { MUTE_LIST_KIND } from '@/hooks/useModeration';
import { BADGE_RELAYS, PROFILE_RELAYS, getRelayUrls, viewEventRelay } from '@/config/relays';
import { BADGE_READ_KINDS } from '@/lib/badges';
import { VIDEO_KINDS, VIEW_EVENT_KIND } from '@/types/video';
import { LIST_KINDS } from '@/lib/listEventDeletions';
import { isReactionChange } from '@/lib/buildVideoLikeTags';
import { reactionRelayCandidates, REACTION_RELAY_LIMIT } from '@/lib/reactionRelays';
import { relayUrlKey } from '@/lib/relayUrlPolicy';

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
  return urls.filter((url) => !disabled.has(relayUrlKey(url)));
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

    const disabled = new Set(ctx.disabledPresetUrls?.map(relayUrlKey));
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

    if (result.size === 0 && ctx.relayUrl && (!hasListLookup || !disabled.has(relayUrlKey(ctx.relayUrl)))) {
      result.set(ctx.relayUrl, filters);
    }

    return result;
  };
}

export function buildEventRouter(ctx: RoutingContext): EventRouter {
  return (event) => {
    if (event.kind === VIEW_EVENT_KIND) {
      const relay = viewEventRelay(ctx.relayUrl, ctx.disabledPresetUrls);
      if (!relay) throw new Error('No enabled relay for view events');
      return [relay];
    }
    const disabled = new Set(ctx.disabledPresetUrls?.map(relayUrlKey));
    const isEnabled = (url: string) => !disabled.has(relayUrlKey(url));
    const allRelays = new Set([ctx.relayUrl].filter(isEnabled));
    const profileRelayUrls = getRelayUrls(PROFILE_RELAYS).filter(isEnabled);

    if (event.kind === 0 || event.kind === 3 || event.kind === 10011) {
      profileRelayUrls.forEach((url) => allRelays.add(url));
    }

    if (isReactionChange(event)) {
      const urls = reactionRelayCandidates(ctx);
      if (urls.length === 0) throw new Error('No enabled relays for reactions');
      return pick(ctx, urls, REACTION_RELAY_LIMIT);
    }

    const isListEvent = LIST_KINDS.includes(event.kind);
    const isListDeletion = event.kind === 5 && event.tags.some(
      ([name, kind]) => name === 'k' && LIST_KINDS.includes(Number(kind)),
    );

    if (isListEvent || isListDeletion) {
      profileRelayUrls.forEach((url) => allRelays.add(url));
    }

    // Mute lists must stay primary-relay-only to avoid clobbering a
    // user's populated mute list on public relays where we never read.
    if (event.kind === MUTE_LIST_KIND) {
      if (!isEnabled(ctx.relayUrl)) throw new Error('Enable the primary relay to save the mute list');
      return [ctx.relayUrl];
    }

    for (const url of ctx.customRelayUrls ?? []) {
      if (isEnabled(url)) allRelays.add(url);
    }

    const isProfileOrList =
      event.kind === 0 ||
      event.kind === 3 ||
      event.kind === 10011 ||
      isListEvent ||
      isListDeletion;

    if (!isProfileOrList) {
      for (const { url } of (ctx.presetRelays ?? [])) {
        if (!isEnabled(url)) continue;
        allRelays.add(url);
        if (allRelays.size >= 5) break;
      }
    }

    const ranked = pick(ctx, [...allRelays], 5);
    const destinations = isProfileOrList ? [...new Set([...ranked, ...profileRelayUrls])] : ranked;
    // NPool treats an empty write route as success without sending the event.
    if (destinations.length === 0) {
      throw new Error(isListEvent || isListDeletion ? 'No enabled relays for lists' : 'No enabled relays for publishing');
    }
    return destinations;
  };
}
