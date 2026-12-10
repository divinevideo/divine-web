import { describe, expect, it, vi } from 'vitest';
import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';

import {
  ACCOUNT_PREFERENCES_KIND,
  ACCOUNT_PREFERENCES_NAMESPACE,
  ADULT_VERIFIED_KEY,
  NUDITY_FILTER_KEY,
  SEXUAL_FILTER_KEY,
  applyAccountPreferenceUpdates,
  fetchAccountPreferenceSnapshot,
  mergeAccountPreferenceEntries,
  parseAccountPreferencesPayload,
  publishAccountPreferenceUpdates,
  readAdultContentPreferences,
  type NostrPreferenceClient,
} from './accountPreferences';

const PUBKEY = 'a'.repeat(64);

function makeSigner(): NostrSigner {
  return {
    getPublicKey: vi.fn(async () => PUBKEY),
    signEvent: vi.fn(async (template) => ({
      ...template,
      id: 'b'.repeat(64),
      pubkey: PUBKEY,
      sig: 'c'.repeat(128),
    })),
    nip44: {
      encrypt: vi.fn(async (_pk: string, plaintext: string) => `enc:${plaintext}`),
      decrypt: vi.fn(async (_pk: string, ciphertext: string) =>
        ciphertext.startsWith('enc:') ? ciphertext.slice(4) : ciphertext,
      ),
    },
  };
}

describe('accountPreferences', () => {
  it('parses valid version-1 mobile AccountStateRepository payloads', () => {
    const raw = JSON.stringify({
      version: 1,
      entries: {
        content_language: { value: 'en', updated_at: 1000 },
        [ADULT_VERIFIED_KEY]: { value: true, updated_at: 2000 },
        [NUDITY_FILTER_KEY]: { value: 'warn', updated_at: 2000 },
      },
    });
    const parsed = parseAccountPreferencesPayload(raw);
    expect(parsed).toEqual({
      content_language: { value: 'en', updated_at: 1000 },
      [ADULT_VERIFIED_KEY]: { value: true, updated_at: 2000 },
      [NUDITY_FILTER_KEY]: { value: 'warn', updated_at: 2000 },
    });
  });

  it('rejects unsupported versions or malformed entries', () => {
    expect(parseAccountPreferencesPayload(JSON.stringify({ version: 2, entries: {} }))).toBeNull();
    expect(
      parseAccountPreferencesPayload(
        JSON.stringify({ version: 1, entries: { a: { value: true, updated_at: -1 } } }),
      ),
    ).toBeNull();
  });

  it('merges entries by latest updated_at without dropping unrelated keys', () => {
    const merged = mergeAccountPreferenceEntries([
      {
        content_language: { value: 'fr', updated_at: 500 },
        [NUDITY_FILTER_KEY]: { value: 'hide', updated_at: 1000 },
      },
      {
        [NUDITY_FILTER_KEY]: { value: 'warn', updated_at: 2000 },
        [SEXUAL_FILTER_KEY]: { value: 'show', updated_at: 1500 },
      },
    ]);
    expect(merged).toEqual({
      content_language: { value: 'fr', updated_at: 500 },
      [NUDITY_FILTER_KEY]: { value: 'warn', updated_at: 2000 },
      [SEXUAL_FILTER_KEY]: { value: 'show', updated_at: 1500 },
    });
  });

  it('locks adult filter preferences to hide until adult_content_verified is true', () => {
    expect(
      readAdultContentPreferences({
        [ADULT_VERIFIED_KEY]: { value: false, updated_at: 1000 },
        [NUDITY_FILTER_KEY]: { value: 'show', updated_at: 1000 },
        [SEXUAL_FILTER_KEY]: { value: 'warn', updated_at: 1000 },
      }),
    ).toEqual({ isAdultVerified: false, nudity: 'hide', sexual: 'hide' });

    expect(
      readAdultContentPreferences({
        [ADULT_VERIFIED_KEY]: { value: true, updated_at: 1000 },
        [NUDITY_FILTER_KEY]: { value: 'warn', updated_at: 1000 },
        [SEXUAL_FILTER_KEY]: { value: 'show', updated_at: 1000 },
      }),
    ).toEqual({ isAdultVerified: true, nudity: 'warn', sexual: 'show' });
  });

  it('bumps updated_at monotonically past existing field timestamps', () => {
    const updated = applyAccountPreferenceUpdates(
      { [NUDITY_FILTER_KEY]: { value: 'hide', updated_at: 5000 } },
      { [NUDITY_FILTER_KEY]: 'warn' },
      3000,
    );
    expect(updated[NUDITY_FILTER_KEY]).toEqual({ value: 'warn', updated_at: 5001 });
  });

  it('preserves mobile keys when publishing adult preference updates', async () => {
    const signer = makeSigner();
    const existingPayload = JSON.stringify({
      version: 1,
      entries: {
        content_language: { value: 'es', updated_at: 1000 },
        'notifications/likesEnabled': { value: false, updated_at: 1000 },
      },
    });
    const existingEvent: NostrEvent = {
      id: 'd'.repeat(64),
      pubkey: PUBKEY,
      kind: ACCOUNT_PREFERENCES_KIND,
      created_at: 1700000000,
      tags: [['d', ACCOUNT_PREFERENCES_NAMESPACE]],
      content: `enc:${existingPayload}`,
      sig: 'e'.repeat(128),
    };

    const published: NostrEvent[] = [];
    const nostr: NostrPreferenceClient = {
      query: vi.fn(async () => [existingEvent]),
      event: vi.fn(async (ev) => {
        published.push(ev);
      }),
    };

    const snapshot = await fetchAccountPreferenceSnapshot(nostr, signer, PUBKEY);
    expect(snapshot.entries.content_language?.value).toBe('es');

    const next = await publishAccountPreferenceUpdates(nostr, signer, PUBKEY, {
      [ADULT_VERIFIED_KEY]: true,
      [NUDITY_FILTER_KEY]: 'warn',
    });

    expect(published).toHaveLength(1);
    expect(published[0].kind).toBe(ACCOUNT_PREFERENCES_KIND);
    expect(published[0].tags).toEqual([['d', ACCOUNT_PREFERENCES_NAMESPACE]]);
    expect(published[0].created_at).toBeGreaterThan(existingEvent.created_at);
    expect(next.entries.content_language?.value).toBe('es');
    expect(next.entries['notifications/likesEnabled']?.value).toBe(false);
    expect(next.entries[ADULT_VERIFIED_KEY]?.value).toBe(true);
    expect(next.entries[NUDITY_FILTER_KEY]?.value).toBe('warn');
  });
});
