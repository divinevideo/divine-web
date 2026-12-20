// ABOUTME: The relays to read the viewer's own likes and reposts from
// ABOUTME: The main relay decides, or the next enabled one when it is turned off; the rest only add to it

import { useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useAppContext } from '@/hooks/useAppContext';
import { reactionRelayCandidates } from '@/lib/reactionRelays';
import type { InteractionSource } from '@/lib/videoUserInteractions';

export function useInteractionSource(): InteractionSource {
  const { nostr } = useNostr();
  const { config, presetRelays } = useAppContext();
  const { relayUrl, relayUrls, customRelayUrls, disabledPresetUrls } = config;

  return useMemo(() => {
    const disabled = new Set(disabledPresetUrls ?? []);
    const enabled = (urls: string[]) => [...new Set(urls)].filter((url) => !disabled.has(url));
    const configuredUrls = enabled([relayUrl, ...(relayUrls ?? []), ...(customRelayUrls ?? [])]);
    const destinations = reactionRelayCandidates({ relayUrl, customRelayUrls, disabledPresetUrls, presetRelays });
    // With all configured ones off, likes still go to the built-in relays, so ask there.
    const readUrls = configuredUrls.length > 0 ? configuredUrls : destinations;
    const [mainRelayUrl = null, ...otherRelayUrls] = readUrls;
    const builtInRelayUrls = destinations.filter((url) => !readUrls.includes(url));
    return { nostr, mainRelayUrl, otherRelayUrls, builtInRelayUrls };
  }, [nostr, relayUrl, relayUrls, customRelayUrls, disabledPresetUrls, presetRelays]);
}
