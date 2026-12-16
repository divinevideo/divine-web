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

function makeSigner(overrides?: Partial<NostrSigner>): NostrSigner {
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
    ...overrides,
  };
}

function makeStoredEvent(payload: string, createdAt = 1700000000): NostrEvent {
  return {
    id: 'd'.repeat(64),
    pubkey: PUBKEY,
    kind: ACCOUNT_PREFERENCES_KIND,
    created_at: createdAt,
    tags: [['d', ACCOUNT_PREFERENCES_NAMESPACE]],
    content: payload,
    sig: 'e'.repeat(128),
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
    expect(parseAccountPreferencesPayload(raw)).toEqual({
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

  it('merges entries by latest updated_at and resolves boolean ties toward false', () => {
    const merged = mergeAccountPreferenceEntries([
      {
        content_language: { value: 'fr', updated_at: 500 },
        [ADULT_VERIFIED_KEY]: { value: true, updated_at: 2000 },
        [NUDITY_FILTER_KEY]: { value: 'hide', updated_at: 1000 },
      },
      {
        [ADULT_VERIFIED_KEY]: { value: false, updated_at: 2000 },
        [NUDITY_FILTER_KEY]: { value: 'warn', updated_at: 2000 },
        [SEXUAL_FILTER_KEY]: { value: 'show', updated_at: 1500 },
      },
    ]);
    expect(merged).toEqual({
      content_language: { value: 'fr', updated_at: 500 },
      [ADULT_VERIFIED_KEY]: { value: false, updated_at: 2000 },
      [NUDITY_FILTER_KEY]: { value: 'warn', updated_at: 2000 },
      [SEXUAL_FILTER_KEY]: { value: 'show', updated_at: 1500 },
    });

    // Reverse source order still resolves equal-timestamp booleans to false.
    const reversed = mergeAccountPreferenceEntries([
      { [ADULT_VERIFIED_KEY]: { value: false, updated_at: 2000 } },
      { [ADULT_VERIFIED_KEY]: { value: true, updated_at: 2000 } },
    ]);
    expect(reversed[ADULT_VERIFIED_KEY]?.value).toBe(false);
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

  it('bumps updated_at monotonically on change and skips unchanged values', () => {
    const changed = applyAccountPreferenceUpdates(
      { [NUDITY_FILTER_KEY]: { value: 'hide', updated_at: 5000 } },
      { [NUDITY_FILTER_KEY]: 'warn' },
      3000,
    );
    expect(changed.changed).toBe(true);
    expect(changed.entries[NUDITY_FILTER_KEY]).toEqual({ value: 'warn', updated_at: 5001 });

    const unchanged = applyAccountPreferenceUpdates(
      { [NUDITY_FILTER_KEY]: { value: 'warn', updated_at: 5001 } },
      { [NUDITY_FILTER_KEY]: 'warn' },
      9000,
    );
    expect(unchanged.changed).toBe(false);
    expect(unchanged.entries[NUDITY_FILTER_KEY]).toEqual({ value: 'warn', updated_at: 5001 });
  });

  it('preserves mobile keys and queries with requireComplete: true', async () => {
    const signer = makeSigner();
    const existingPayload = JSON.stringify({
      version: 1,
      entries: {
        content_language: { value: 'es', updated_at: 1000 },
        'notifications/likesEnabled': { value: false, updated_at: 1000 },
      },
    });
    const existingEvent = makeStoredEvent(`enc:${existingPayload}`);

    const published: NostrEvent[] = [];
    const nostr: NostrPreferenceClient = {
      query: vi.fn(async () => [existingEvent]),
      event: vi.fn(async (ev) => {
        published.push(ev);
      }),
    };

    const next = await publishAccountPreferenceUpdates(nostr, signer, PUBKEY, {
      [ADULT_VERIFIED_KEY]: true,
      [NUDITY_FILTER_KEY]: 'warn',
    });

    expect(nostr.query).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ requireComplete: true }),
    );
    expect(nostr.query).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ relays: ['wss://relay.divine.video'] }),
    );
    expect(nostr.event).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ relays: ['wss://relay.divine.video'] }),
    );
    expect(published).toHaveLength(1);
    expect(published[0].kind).toBe(ACCOUNT_PREFERENCES_KIND);
    expect(published[0].tags).toEqual([['d', ACCOUNT_PREFERENCES_NAMESPACE]]);
    expect(published[0].created_at).toBeGreaterThan(existingEvent.created_at);
    expect(next.entries.content_language?.value).toBe('es');
    expect(next.entries['notifications/likesEnabled']?.value).toBe(false);
    expect(next.entries[ADULT_VERIFIED_KEY]?.value).toBe(true);
    expect(next.entries[NUDITY_FILTER_KEY]?.value).toBe('warn');
  });

  it('skips signing and publishing for no-op updates', async () => {
    const signer = makeSigner();
    const existingPayload = JSON.stringify({
      version: 1,
      entries: { [NUDITY_FILTER_KEY]: { value: 'warn', updated_at: 2000 } },
    });
    const nostr: NostrPreferenceClient = {
      query: vi.fn(async () => [makeStoredEvent(`enc:${existingPayload}`)]),
      event: vi.fn(async () => {}),
    };

    await publishAccountPreferenceUpdates(nostr, signer, PUBKEY, {
      [NUDITY_FILTER_KEY]: 'warn',
    });

    expect(signer.signEvent).not.toHaveBeenCalled();
    expect(nostr.event).not.toHaveBeenCalled();
  });

  it('fails closed without publishing when the relay read throws', async () => {
    const signer = makeSigner();
    const nostr: NostrPreferenceClient = {
      query: vi.fn(async () => {
        throw new Error('relay unreachable');
      }),
      event: vi.fn(async () => {}),
    };

    await expect(
      publishAccountPreferenceUpdates(nostr, signer, PUBKEY, { [ADULT_VERIFIED_KEY]: true }),
    ).rejects.toThrow('relay unreachable');
    expect(signer.signEvent).not.toHaveBeenCalled();
    expect(nostr.event).not.toHaveBeenCalled();
  });

  it('fails closed when the read signal aborts (timeout)', async () => {
    const signer = makeSigner();
    const controller = new AbortController();
    const nostr: NostrPreferenceClient = {
      query: vi.fn(async () => {
        controller.abort(new DOMException('timed out', 'TimeoutError'));
        return [];
      }),
      event: vi.fn(async () => {}),
    };

    await expect(
      fetchAccountPreferenceSnapshot(nostr, signer, PUBKEY, controller.signal),
    ).rejects.toThrow('timed out');
  });

  it('gives up on a silent relay even when the caller signal has no deadline', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(
      AbortSignal.abort(new DOMException('timed out', 'TimeoutError')),
    );
    const nostr: NostrPreferenceClient = {
      query: vi.fn(async () => []),
      event: vi.fn(async () => {}),
    };
    try {
      await expect(
        fetchAccountPreferenceSnapshot(nostr, makeSigner(), PUBKEY, new AbortController().signal),
      ).rejects.toThrow('timed out');
    } finally {
      timeout.mockRestore();
    }
  });

  it('fails closed without publishing when decrypt rejects or payload is malformed', async () => {
    const rejectingSigner = makeSigner({
      nip44: {
        encrypt: vi.fn(async () => 'enc:{}'),
        decrypt: vi.fn(async () => {
          throw new Error('signer declined');
        }),
      },
    });
    const nostr: NostrPreferenceClient = {
      query: vi.fn(async () => [makeStoredEvent('enc:opaque')]),
      event: vi.fn(async () => {}),
    };

    await expect(
      publishAccountPreferenceUpdates(nostr, rejectingSigner, PUBKEY, {
        [ADULT_VERIFIED_KEY]: true,
      }),
    ).rejects.toThrow('signer declined');
    expect(rejectingSigner.signEvent).not.toHaveBeenCalled();
    expect(nostr.event).not.toHaveBeenCalled();

    const malformedSigner = makeSigner();
    const malformedNostr: NostrPreferenceClient = {
      query: vi.fn(async () => [makeStoredEvent('enc:{"version":99}')]),
      event: vi.fn(async () => {}),
    };
    await expect(
      publishAccountPreferenceUpdates(malformedNostr, malformedSigner, PUBKEY, {
        [ADULT_VERIFIED_KEY]: true,
      }),
    ).rejects.toThrow('Unreadable account preferences payload');
    expect(malformedSigner.signEvent).not.toHaveBeenCalled();
    expect(malformedNostr.event).not.toHaveBeenCalled();
  });
});
