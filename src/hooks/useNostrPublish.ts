import { useNostr } from "@nostrify/react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";

import { useCurrentUser } from "./useCurrentUser";
import { useAppContext } from '@/hooks/useAppContext';
import { VIEW_EVENT_KIND } from '@/types/video';
import { PRIMARY_RELAY, viewEventRelay } from '@/config/relays';
import { isListPublication, publishListToPrimary } from '@/lib/publishListToPrimary';
import { debugLog } from '@/lib/debug';

import type { NostrEvent } from "@nostrify/nostrify";

type PublishTemplate = Omit<NostrEvent, 'id' | 'pubkey' | 'sig'> & {
  expectedPubkey?: string;
  /** Aborting stops the event from being signed or sent, even when a signer answers later. */
  signal?: AbortSignal;
};

export interface UseNostrPublishOptions {
  silent?: boolean;
}

export function useNostrPublish(options: UseNostrPublishOptions = {}): UseMutationResult<NostrEvent> {
  const { silent = false } = options;
  const { nostr } = useNostr();
  const { user, signer } = useCurrentUser();
  const { config, getConfig } = useAppContext();

  return useMutation({
    retry: false,
    mutationFn: async (t: PublishTemplate) => {
      if (user && signer) {
        if (t.expectedPubkey && user.pubkey !== t.expectedPubkey) {
          throw new Error('Account changed before publishing');
        }
        const currentConfig = getConfig?.() ?? config;
        if (t.kind === VIEW_EVENT_KIND && !viewEventRelay(currentConfig.relayUrl, currentConfig.disabledPresetUrls)) {
          throw new Error('No enabled relay for view events');
        }
        const requiresPrimary = isListPublication(t);
        if (requiresPrimary && currentConfig.disabledPresetUrls?.includes(PRIMARY_RELAY.url)) {
          throw new Error('Enable the Divine primary relay to save lists');
        }
        const tags = t.tags ?? [];

        // Add the client tag if it doesn't exist
        if (location.protocol === "https:" && !tags.some(([name]) => name === "client")) {
          tags.push(["client", location.hostname]);
        }

        t.signal?.throwIfAborted();
        const event = await signer.signEvent({
          kind: t.kind,
          content: t.content ?? "",
          tags,
          created_at: t.created_at ?? Math.floor(Date.now() / 1000),
        });

        if (t.expectedPubkey && event.pubkey !== t.expectedPubkey) {
          throw new Error('Signer returned an event for another account');
        }

        t.signal?.throwIfAborted();

        if (requiresPrimary) {
          await publishListToPrimary(nostr, event);
          void nostr.event(event, { signal: AbortSignal.timeout(5000) })
            .catch(error => debugLog('[useNostrPublish] Backup replication failed:', error));
        } else {
          const timeout = AbortSignal.timeout(5000);
          await nostr.event(event, { signal: t.signal ? AbortSignal.any([t.signal, timeout]) : timeout });
        }
        return event;
      } else {
        throw new Error("User is not logged in");
      }
    },
    onError: (error) => {
      if (silent) {
        debugLog("Failed to publish event:", error);
        return;
      }
      console.error("Failed to publish event:", error);
    },
    onSuccess: (data) => {
      if (silent) {
        debugLog("Event published successfully:", data);
        return;
      }
      console.log("Event published successfully:", data);
    },
  });
}
