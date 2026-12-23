// ABOUTME: Shared reaction routing for the pre-publish check and the write.
// ABOUTME: Presets may fill unused slots but must not displace configured destinations.

import { relayUrlKey } from '@/lib/relayUrlPolicy';

export const REACTION_RELAY_LIMIT = 5;

interface ReactionRouting {
  relayUrl: string;
  customRelayUrls?: string[];
  disabledPresetUrls?: string[];
  presetRelays?: { url: string }[];
}

export function reactionRelayCandidates(ctx: ReactionRouting): string[] {
  const disabled = new Set(ctx.disabledPresetUrls?.map(relayUrlKey));
  const isEnabled = (url: string) => !disabled.has(relayUrlKey(url));
  const urls = new Set([ctx.relayUrl, ...(ctx.customRelayUrls ?? [])].filter(isEnabled));
  for (const { url } of ctx.presetRelays ?? []) {
    if (urls.size >= REACTION_RELAY_LIMIT) break;
    if (isEnabled(url)) urls.add(url);
  }
  return [...urls];
}
