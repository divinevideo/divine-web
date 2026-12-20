// ABOUTME: The relays to read the viewer's own likes and reposts from
// ABOUTME: The main relay decides, or the next enabled one when it is turned off; the rest only add to it

import { useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useAppContext } from '@/hooks/useAppContext';
import type { InteractionSource } from '@/lib/videoUserInteractions';

export function useInteractionSource(): InteractionSource {
  const { nostr } = useNostr();
  const { config, presetRelays } = useAppContext();
  const { relayUrl, relayUrls, customRelayUrls, disabledPresetUrls } = config;

  return useMemo(() => {
    const disabled = new Set(disabledPresetUrls ?? []);
    // Likes are also sent to the built-in relays, and any one of them may be the only one to accept.
    const urls = [relayUrl, ...(relayUrls ?? []), ...(customRelayUrls ?? []), ...(presetRelays ?? []).map(({ url }) => url)];
    const enabledUrls = [...new Set(urls)].filter((url) => !disabled.has(url));
    const [mainRelayUrl = relayUrl, ...otherRelayUrls] = enabledUrls;
    return { nostr, mainRelayUrl, otherRelayUrls };
  }, [nostr, relayUrl, relayUrls, customRelayUrls, disabledPresetUrls, presetRelays]);
}
