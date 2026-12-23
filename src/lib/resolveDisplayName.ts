// ABOUTME: Single source of truth for turning profile metadata into a display name.
// ABOUTME: Treats empty and invisible values as absent - Funnelcake returns name: "" widely.

import type { NostrMetadata } from '@nostrify/nostrify';

import { genUserName } from '@/lib/genUserName';

/** Anything a reader can see: not whitespace, a control, a blank Braille cell, or a character Unicode renders as nothing. */
const VISIBLE_CHARACTER = /[^\s\u2800\p{Cc}\p{Default_Ignorable_Code_Point}]/u;

/** Returns the trimmed value, or undefined when it is absent or shows nothing. */
function presentValue(value: string | undefined): string | undefined {
  return value && VISIBLE_CHARACTER.test(value) ? value.trim() : undefined;
}

/** True when the profile carries a name a reader can see. */
export function hasDisplayName(metadata: Pick<NostrMetadata, 'display_name' | 'name'> | undefined): boolean {
  return Boolean(presentValue(metadata?.display_name) ?? presentValue(metadata?.name));
}

/**
 * Resolve the name to show for a pubkey.
 * Prefers display_name, then name, then a deterministic generated name.
 * Never returns an empty string.
 *
 * Display-only. Do not use where the raw name/handle is wanted: if the string is
 * about to be prefixed with `@`, it is a handle, not a display name.
 */
export function resolveDisplayName(
  metadata: Pick<NostrMetadata, 'display_name' | 'name'> | undefined,
  pubkey: string,
): string {
  return presentValue(metadata?.display_name)
    ?? presentValue(metadata?.name)
    ?? genUserName(pubkey);
}
