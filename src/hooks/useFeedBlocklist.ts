// ABOUTME: Hook assembling the per-viewer feed blocklist: own mutes, compatible legacy blocks,
// ABOUTME: plus authors who muted (kind 10000) or legacy-blocked the viewer. Fails open on relay errors.

import { useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import type { NostrFilter } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useMuteList, MUTE_LIST_KIND } from '@/hooks/useModeration';
import { MuteType } from '@/types/moderation';
import {
  LEGACY_BLOCK_LIST_KIND,
  buildFeedBlocklist,
  parseBlockersOfViewer,
  parseMutersOfViewer,
  parseOwnLegacyBlockedPubkeys,
} from '@/lib/blocklistFilter';
import { debugError } from '@/lib/debug';

interface ViewerTargetedLists {
  resolved: boolean;
  mutersOfViewer: string[];
  blockersOfViewer: string[];
  ownLegacyBlockedPubkeys: string[];
}

const EMPTY_LISTS: ViewerTargetedLists = {
  resolved: false,
  mutersOfViewer: [],
  blockersOfViewer: [],
  ownLegacyBlockedPubkeys: [],
};

// Stable empty set so logged-out consumers never re-render on identity changes
const EMPTY_BLOCKLIST: ReadonlySet<string> = new Set();

/**
 * The set of pubkeys whose videos must be hidden from feed surfaces for the
 * current viewer (parity with divine-mobile's shouldFilterFromFeeds):
 * - pubkeys the viewer muted (own kind 10000 mute list, via useMuteList)
 * - pubkeys on the viewer's own legacy kind 30000 d=block list, for
 *   pre-retirement accounts and older clients
 * - authors whose kind 10000 mute list p-tags the viewer
 * - authors whose legacy kind 30000 d=block list p-tags the viewer
 *
 * Divine clients no longer author own kind 30000 d=block lists; current-era
 * own blocks arrive through useMuteList as kind 10000 p-tags.
 *
 * Funnelcake REST feeds apply platform moderation only — per-viewer block/mute
 * filtering is a client responsibility (divine-web#399).
 *
 * Fails open: relay errors/timeouts yield an empty set so feeds render
 * unfiltered rather than blank.
 */
export function useFeedBlocklist(): ReadonlySet<string> {
  return useFeedBlocklistState().blocked;
}

export function useFeedBlocklistState() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const viewerPubkey = user?.pubkey;

  // Own kind 10000 mutes come from useMuteList so mute/unmute mutations
  // (which invalidate ['mute-list']) update the feed filter immediately.
  const { data: muteList, isError: muteError } = useMuteList();

  const { data: targeted = EMPTY_LISTS, isSuccess } = useQuery({
    queryKey: ['feed-blocklist', viewerPubkey],
    queryFn: async (context): Promise<ViewerTargetedLists> => {
      if (!viewerPubkey) return EMPTY_LISTS;

      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(8000),
      ]);

      const candidateFilters: NostrFilter[] = [
        // Authors who muted or blocked the viewer. The d=block check happens
        // client-side because not all relays support #d filtering.
        { kinds: [MUTE_LIST_KIND, LEGACY_BLOCK_LIST_KIND], '#p': [viewerPubkey], limit: 1000 },
        // The viewer's own retired kind 30000 d=block list, retained for legacy compatibility.
        { kinds: [LEGACY_BLOCK_LIST_KIND], authors: [viewerPubkey], limit: 1000 },
      ];

      try {
        const candidateEvents = await nostr.query(candidateFilters, { signal });
        const candidateAuthors = Array.from(new Set(
          candidateEvents
            .filter(event => event.pubkey !== viewerPubkey)
            .map(event => event.pubkey)
        ));
        // A #p query only finds lists that currently tag the viewer. Fetch the
        // candidate authors' latest lists too, so a newer list without the
        // viewer p-tag correctly un-mutes/un-blocks them.
        const latestEvents = candidateAuthors.length > 0
          ? await nostr.query([
              {
                kinds: [MUTE_LIST_KIND],
                authors: candidateAuthors,
                limit: Math.min(1000, Math.max(10, candidateAuthors.length * 5)),
              },
              {
                kinds: [LEGACY_BLOCK_LIST_KIND],
                authors: candidateAuthors,
                limit: Math.min(1000, Math.max(10, candidateAuthors.length * 10)),
              },
            ], { signal })
          : [];
        const events = [...candidateEvents, ...latestEvents];
        return {
          resolved: true,
          mutersOfViewer: parseMutersOfViewer(events, viewerPubkey),
          blockersOfViewer: parseBlockersOfViewer(events, viewerPubkey),
          ownLegacyBlockedPubkeys: parseOwnLegacyBlockedPubkeys(events, viewerPubkey),
        };
      } catch (err) {
        // Fail open: an unreachable relay must not blank the feed.
        debugError('[useFeedBlocklist] blocklist query failed, showing feed unfiltered:', err);
        return EMPTY_LISTS;
      }
    },
    enabled: !!viewerPubkey,
    staleTime: 5 * 60 * 1000, // 5 minutes
    gcTime: 10 * 60 * 1000,
    retry: false,
  });

  const blocked = useMemo(() => {
    if (!viewerPubkey) return EMPTY_BLOCKLIST;
    const ownMutedPubkeys = (muteList ?? [])
      .filter(item => item.type === MuteType.USER)
      .map(item => item.value);
    return buildFeedBlocklist({
      viewerPubkey,
      ownMutedPubkeys,
      ownLegacyBlockedPubkeys: targeted.ownLegacyBlockedPubkeys,
      mutersOfViewer: targeted.mutersOfViewer,
      blockersOfViewer: targeted.blockersOfViewer,
    });
  }, [viewerPubkey, muteList, targeted]);

  const ready = !viewerPubkey || (!!targeted.resolved && !!muteList && !muteError);
  const failed = !!viewerPubkey && (muteError || (isSuccess && !targeted.resolved));
  return { blocked, ready, failed };
}
