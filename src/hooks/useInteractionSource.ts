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
    const builtInUrls = enabled((presetRelays ?? []).map(({ url }) => url));
    // With all configured ones off, likes still go to the built-in relays, so ask there.
    const readUrls = configuredUrls.length > 0 ? configuredUrls : builtInUrls;
    const [mainRelayUrl = relayUrl, ...otherRelayUrls] = readUrls;
    const builtInRelayUrls = builtInUrls.filter((url) => !readUrls.includes(url));
    return { nostr, mainRelayUrl, otherRelayUrls, builtInRelayUrls };
  }, [nostr, relayUrl, relayUrls, customRelayUrls, disabledPresetUrls, presetRelays]);
}
