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
    const enabled = (urls: string[]) => [...new Set(urls)].filter((url) => !disabled.has(url));
    const configuredUrls = enabled([relayUrl, ...(relayUrls ?? []), ...(customRelayUrls ?? [])]);
    // With all of those off, likes still go to the built-in relays, so ask there.
    const enabledUrls = configuredUrls.length > 0
      ? configuredUrls
      : enabled((presetRelays ?? []).map(({ url }) => url));
    const [mainRelayUrl = relayUrl, ...otherRelayUrls] = enabledUrls;
    return { nostr, mainRelayUrl, otherRelayUrls };
  }, [nostr, relayUrl, relayUrls, customRelayUrls, disabledPresetUrls, presetRelays]);
}
