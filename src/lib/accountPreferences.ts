// ABOUTME: Synced NIP-78 (kind 30078) account preferences encrypted to self with NIP-44
// ABOUTME: Wire-compatible with divine-mobile's AccountStateRepository (divine/preferences/v1)

import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';
import { PRIMARY_RELAY } from '@/config/relays';
import type { CachedNostrQueryOptions } from '@/lib/cachedNostr';

export const ACCOUNT_PREFERENCES_KIND = 30078;
export const ACCOUNT_PREFERENCES_NAMESPACE = 'divine/preferences/v1';

export const ADULT_VERIFIED_KEY = 'adult_content_verified';
export const NUDITY_FILTER_KEY = 'content_filter/nudity';
export const SEXUAL_FILTER_KEY = 'content_filter/sexual';

export type ContentFilterPreference = 'show' | 'warn' | 'hide';
export type AdultContentCategory = 'nudity' | 'sexual';

export interface AccountPreferenceEntry {
  value: unknown;
  updated_at: number;
}

export type AccountPreferenceEntries = Record<string, AccountPreferenceEntry>;

export interface AccountPreferenceSnapshot {
  entries: AccountPreferenceEntries;
  latestCreatedAt: number;
}

export interface AdultContentPreferences {
  isAdultVerified: boolean;
  nudity: ContentFilterPreference;
  sexual: ContentFilterPreference;
}

export interface NostrPreferenceClient {
  query: (
    filters: Array<{
      kinds: number[];
      authors: string[];
      '#d'?: string[];
      limit?: number;
    }>,
    options?: CachedNostrQueryOptions,
  ) => Promise<NostrEvent[]>;
  event: (event: NostrEvent, options?: { signal?: AbortSignal; relays?: string[] }) => Promise<unknown>;
}

const RELAY_TIMEOUT_MS = 8000;

// The apps sync through the Divine relay. Default routing can skip it on reads (it
// ranks relays) and counts any relay's OK as success on writes, so name it both ways.
const PREFERENCE_RELAYS = [PRIMARY_RELAY.url];

const VALID_FILTER_PREFS = new Set<ContentFilterPreference>(['show', 'warn', 'hide']);

export function contentFilterKeyForCategory(category: AdultContentCategory): string {
  return category === 'nudity' ? NUDITY_FILTER_KEY : SEXUAL_FILTER_KEY;
}

export function isValidContentFilterPreference(
  value: unknown,
): value is ContentFilterPreference {
  return typeof value === 'string' && VALID_FILTER_PREFS.has(value as ContentFilterPreference);
}

/** Key-sorted canonical JSON encoding matching mobile's AccountStateRepository._canonical. */
export function canonicalPreferenceValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalPreferenceValue).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalPreferenceValue(record[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function preferenceValuesEqual(left: unknown, right: unknown): boolean {
  return canonicalPreferenceValue(left) === canonicalPreferenceValue(right);
}

function entryWins(next: AccountPreferenceEntry, previous: AccountPreferenceEntry): boolean {
  if (next.updated_at !== previous.updated_at) {
    return next.updated_at > previous.updated_at;
  }
  if (typeof next.value === 'boolean' && typeof previous.value === 'boolean') {
    return next.value === false;
  }
  return canonicalPreferenceValue(next.value) > canonicalPreferenceValue(previous.value);
}

export function parseAccountPreferencesPayload(
  plaintext: string,
): AccountPreferenceEntries | null {
  try {
    const parsed: unknown = JSON.parse(plaintext);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.version !== 1) return null;
    const rawEntries = record.entries;
    if (!rawEntries || typeof rawEntries !== 'object' || Array.isArray(rawEntries)) {
      return null;
    }

    const entries: AccountPreferenceEntries = {};
    for (const [key, raw] of Object.entries(rawEntries)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const entry = raw as Record<string, unknown>;
      if (
        !('value' in entry) ||
        typeof entry.updated_at !== 'number' ||
        !Number.isInteger(entry.updated_at) ||
        entry.updated_at < 0
      ) {
        return null;
      }
      entries[key] = { value: entry.value, updated_at: entry.updated_at };
    }
    return entries;
  } catch {
    return null;
  }
}

export function mergeAccountPreferenceEntries(
  sources: readonly AccountPreferenceEntries[],
): AccountPreferenceEntries {
  const merged: AccountPreferenceEntries = {};
  for (const source of sources) {
    for (const [key, entry] of Object.entries(source)) {
      const current = merged[key];
      if (!current || entryWins(entry, current)) {
        merged[key] = entry;
      }
    }
  }
  return merged;
}

export function applyAccountPreferenceUpdates(
  existing: AccountPreferenceEntries,
  updates: Record<string, unknown>,
  nowMs: number = Date.now(),
): { entries: AccountPreferenceEntries; changed: boolean } {
  const next: AccountPreferenceEntries = { ...existing };
  let changed = false;
  for (const [key, value] of Object.entries(updates)) {
    const previous = next[key];
    if (previous && preferenceValuesEqual(previous.value, value)) continue;
    const updatedAt = Math.max(nowMs, (previous?.updated_at ?? 0) + 1);
    next[key] = { value, updated_at: updatedAt };
    changed = true;
  }
  return { entries: next, changed };
}

export function readAdultContentPreferences(
  entries: AccountPreferenceEntries,
): AdultContentPreferences {
  const isAdultVerified = entries[ADULT_VERIFIED_KEY]?.value === true;
  if (!isAdultVerified) {
    return { isAdultVerified: false, nudity: 'hide', sexual: 'hide' };
  }
  const rawNudity = entries[NUDITY_FILTER_KEY]?.value;
  const rawSexual = entries[SEXUAL_FILTER_KEY]?.value;
  return {
    isAdultVerified: true,
    nudity: isValidContentFilterPreference(rawNudity) ? rawNudity : 'hide',
    sexual: isValidContentFilterPreference(rawSexual) ? rawSexual : 'hide',
  };
}

export async function fetchAccountPreferenceSnapshot(
  nostr: NostrPreferenceClient,
  signer: NostrSigner,
  pubkey: string,
  signal?: AbortSignal,
): Promise<AccountPreferenceSnapshot> {
  if (!signer.nip44) {
    throw new Error('Signer does not support NIP-44 encryption');
  }
  // React Query's signal has no deadline, and a closed or silent relay never settles.
  const deadline = AbortSignal.timeout(RELAY_TIMEOUT_MS);
  const querySignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const events = await nostr.query(
    [
      {
        kinds: [ACCOUNT_PREFERENCES_KIND],
        authors: [pubkey],
        '#d': [ACCOUNT_PREFERENCES_NAMESPACE],
        limit: 5,
      },
    ],
    { signal: querySignal, requireComplete: true, relays: PREFERENCE_RELAYS },
  );
  querySignal.throwIfAborted();

  const decryptedSources: AccountPreferenceEntries[] = [];
  let latestCreatedAt = 0;
  for (const event of events) {
    if (event.pubkey !== pubkey) continue;
    if (event.created_at > latestCreatedAt) latestCreatedAt = event.created_at;
    const plaintext = await signer.nip44.decrypt(pubkey, event.content);
    const parsed = parseAccountPreferencesPayload(plaintext);
    if (!parsed) {
      throw new Error('Unreadable account preferences payload');
    }
    decryptedSources.push(parsed);
  }

  return {
    entries: mergeAccountPreferenceEntries(decryptedSources),
    latestCreatedAt,
  };
}

export async function publishAccountPreferenceUpdates(
  nostr: NostrPreferenceClient,
  signer: NostrSigner,
  pubkey: string,
  updates: Record<string, unknown>,
): Promise<AccountPreferenceSnapshot> {
  if (!signer.nip44) {
    throw new Error('Signer does not support NIP-44 encryption');
  }
  // Fail closed: never republish if reading the latest state fails, times out,
  // or hits an unreadable event, so unrelated synced preferences cannot be lost.
  const latest = await fetchAccountPreferenceSnapshot(nostr, signer, pubkey);
  const { entries: nextEntries, changed } = applyAccountPreferenceUpdates(latest.entries, updates);
  if (!changed) {
    return latest;
  }
  const plaintext = JSON.stringify({ version: 1, entries: nextEntries });
  const content = await signer.nip44.encrypt(pubkey, plaintext);
  const createdAt = Math.max(Math.floor(Date.now() / 1000), latest.latestCreatedAt + 1);

  const signed = await signer.signEvent({
    kind: ACCOUNT_PREFERENCES_KIND,
    content,
    tags: [['d', ACCOUNT_PREFERENCES_NAMESPACE]],
    created_at: createdAt,
  });

  await nostr.event(signed, {
    signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    relays: PREFERENCE_RELAYS,
  });
  return { entries: nextEntries, latestCreatedAt: signed.created_at };
}
