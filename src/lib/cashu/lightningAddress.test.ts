import { describe, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NostrSigner } from '@nostrify/nostrify';
import { hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { verifyEvent } from 'nostr-tools';

import { LightningAddressError, createLightningAddressApi } from './lightningAddress';
import * as v from './testVectors';

const BASE = 'https://names.example';
const WALLET_KEY = 'cd'.repeat(32);

interface Call {
  url: string;
  method: string;
  body?: string;
  auth: NostrEvent;
}

function harness(respond: (call: Call) => Response, signer: NostrSigner = new NSecSigner(hexToBytes(v.NOSTR_PRIVKEY))) {
  const calls: Call[] = [];
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const header = new Headers(init?.headers).get('Authorization') ?? '';
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
      auth: JSON.parse(atob(header.replace(/^Nostr /, ''))) as NostrEvent,
    };
    calls.push(call);
    return respond(call);
  });
  const api = createLightningAddressApi({
    baseUrl: BASE,
    signer,
    fetch: fetchFn as unknown as typeof fetch,
  });
  return { api, calls };
}

const tag = (event: NostrEvent, name: string) => event.tags.find((entry) => entry[0] === name)?.[1];

const quoteRow = (overrides: Record<string, unknown> = {}) => ({
  mint_url: v.MINT_1,
  quote_id: 'quote-1',
  wallet_pubkey: WALLET_KEY,
  amount_sats: 21,
  comment: null,
  created_at: 1000,
  expires_at: 4600,
  collected_at: null,
  ...overrides,
});

describe('getRegistration', () => {
  it('reads the registration with a request signed by the account', async () => {
    const { api, calls } = harness(() => Response.json({
      ok: true,
      wallet: { mint_url: v.MINT_1, wallet_pubkey: WALLET_KEY, updated_at: 5 },
      lightning_address: 'alice@divine.video',
    }));

    expect(await api.getRegistration()).toEqual({ mintUrl: v.MINT_1, walletPubkey: WALLET_KEY, address: 'alice@divine.video' });

    const [call] = calls;
    expect(call.url).toBe(`${BASE}/api/lightning/wallet`);
    expect(call.method).toBe('GET');
    expect(verifyEvent(call.auth)).toBe(true);
    expect(call.auth).toMatchObject({ kind: 27235, pubkey: v.NOSTR_PUBKEY });
    expect(tag(call.auth, 'u')).toBe(call.url);
    expect(tag(call.auth, 'method')).toBe('GET');
  });

  it('answers null when the account has no registration', async () => {
    const { api } = harness(() => Response.json({ ok: false, error: 'No wallet registered' }, { status: 404 }));
    expect(await api.getRegistration()).toBeNull();
  });

  it('reports no address when the server gives none', async () => {
    const { api } = harness(() => Response.json({
      ok: true,
      wallet: { mint_url: v.MINT_1, wallet_pubkey: WALLET_KEY, updated_at: 5 },
      lightning_address: null,
    }));
    expect(await api.getRegistration()).toMatchObject({ address: null });
  });

  it.each([
    ['a route miss', () => Response.json({ ok: false, error: 'Not found' }, { status: 404 })],
    ['a contradictory answer', () => Response.json({ ok: true, error: 'No wallet registered' }, { status: 404 })],
    ['a server error', () => Response.json({ ok: false }, { status: 500 })],
    ['an answer that is not JSON', () => new Response('<html>', { status: 200 })],
    ['a registration with no wallet key', () => Response.json({ ok: true, wallet: { mint_url: v.MINT_1 } })],
  ])('throws on %s, so a failure is never read as "not registered"', async (_label, respond) => {
    const { api } = harness(respond);
    await expect(api.getRegistration()).rejects.toBeInstanceOf(LightningAddressError);
  });
});

describe('register', () => {
  it.each([{ ok: false, code: 'other' }, { ok: true, code: 'no_active_username' }])(
    'throws on an unexpected conflict (%#)', async body => {
      const { api } = harness(() => Response.json(body, { status: 409 }));
      await expect(api.register(v.MINT_1, WALLET_KEY)).rejects.toThrow('Registration was refused (409)');
    },
  );

  it('sends the mint and wallet key, with the body bound into the signature', async () => {
    const { api, calls } = harness(() => Response.json({
      ok: true,
      wallet: { mint_url: v.MINT_1, wallet_pubkey: WALLET_KEY, updated_at: 5 },
      lightning_address: 'alice@divine.video',
    }));

    expect(await api.register(v.MINT_1, WALLET_KEY)).toEqual({
      status: 'registered',
      registration: { mintUrl: v.MINT_1, walletPubkey: WALLET_KEY, address: 'alice@divine.video' },
    });

    const [call] = calls;
    expect(call.url).toBe(`${BASE}/api/lightning/wallet`);
    expect(call.method).toBe('PUT');
    expect(JSON.parse(call.body!)).toEqual({ mint_url: v.MINT_1, wallet_pubkey: WALLET_KEY });
    expect(verifyEvent(call.auth)).toBe(true);
    expect(tag(call.auth, 'method')).toBe('PUT');
    expect(tag(call.auth, 'payload')).toBe(bytesToHex(sha256(new TextEncoder().encode(call.body!))));
  });

  it.each([
    ['mint-not-allowed', 400, { ok: false, code: 'mint_not_allowed' }],
    ['no-username', 409, { ok: false, code: 'no_active_username' }],
    ['unavailable', 503, { ok: false, error: 'Lightning addresses are not enabled' }],
  ])('reports %s as an outcome, not an error', async (status, httpStatus, body) => {
    const { api } = harness(() => Response.json(body, { status: httpStatus }));
    expect(await api.register(v.MINT_1, WALLET_KEY)).toEqual({ status });
  });

  it('throws on a refusal it does not know', async () => {
    const { api } = harness(() => Response.json({ ok: false, code: 'invalid_wallet_pubkey' }, { status: 400 }));
    await expect(api.register(v.MINT_1, WALLET_KEY)).rejects.toBeInstanceOf(LightningAddressError);
  });
});

describe('listQuotes', () => {
  it('lists a page of quotes and the cursor for the next one', async () => {
    const { api, calls } = harness(() => Response.json({ ok: true, quotes: [quoteRow()], next_cursor: 'abc_-' }));

    expect(await api.listQuotes()).toEqual({
      quotes: [{ mintUrl: v.MINT_1, quoteId: 'quote-1', walletPubkey: WALLET_KEY, expiresAt: 4600 }],
      nextCursor: 'abc_-',
    });
    expect(calls[0].url).toBe(`${BASE}/api/lightning/quotes`);
  });

  it('signs the full URL, cursor included', async () => {
    const { api, calls } = harness(() => Response.json({ ok: true, quotes: [], next_cursor: null }));

    expect(await api.listQuotes('a b/c')).toEqual({ quotes: [], nextCursor: null });

    expect(calls[0].url).toBe(`${BASE}/api/lightning/quotes?cursor=a%20b%2Fc`);
    expect(tag(calls[0].auth, 'u')).toBe(calls[0].url);
  });

  it('drops rows it cannot read instead of acting on them', async () => {
    const { api } = harness(() => Response.json({
      ok: true,
      quotes: [
        quoteRow({ quote_id: '' }),
        quoteRow({ quote_id: 7 }),
        quoteRow({ mint_url: null }),
        quoteRow({ wallet_pubkey: 'not-a-key' }),
        null,
        quoteRow({ quote_id: 'good' }),
      ],
      next_cursor: null,
    }));

    expect((await api.listQuotes()).quotes.map((quote) => quote.quoteId)).toEqual(['good']);
  });

  it.each(['a/b', 'base64/id+1=', 'a?b', 'a#b', 'a%2Fb', 'a\\b'])(
    'accepts printable non-whitespace ASCII quote ids aligned with the name server: %s',
    async (quoteId) => {
      const { api } = harness(() => Response.json({ ok: true, quotes: [quoteRow({ quote_id: quoteId })], next_cursor: null }));

      expect((await api.listQuotes()).quotes.map((quote) => quote.quoteId)).toEqual([quoteId]);
    },
  );

  it.each(['', 'a b', 'q\u00e9', 'a\nb', 'a\tb', 'x'.repeat(256)])(
    'drops a quote whose id contains whitespace, non-ASCII, or exceeds length limits: %s',
    async (quoteId) => {
      const { api } = harness(() => Response.json({ ok: true, quotes: [quoteRow({ quote_id: quoteId })], next_cursor: null }));

      expect((await api.listQuotes()).quotes).toEqual([]);
    },
  );

  it.each(['9d745270-1405-46de-b5c5-e2762b4f5e00', 'AbC_def-123', 'a.b=c+d'])('keeps a quote with the id %s', async (quoteId) => {
    const { api } = harness(() => Response.json({ ok: true, quotes: [quoteRow({ quote_id: quoteId })], next_cursor: null }));

    expect((await api.listQuotes()).quotes.map((quote) => quote.quoteId)).toEqual([quoteId]);
  });

  it.each([null, '4600', undefined])('keeps a quote whose expiry it cannot read (%s), with no expiry', async (expiresAt) => {
    const { api } = harness(() => Response.json({ ok: true, quotes: [quoteRow({ expires_at: expiresAt })], next_cursor: null }));

    expect((await api.listQuotes()).quotes).toEqual([
      { mintUrl: v.MINT_1, quoteId: 'quote-1', walletPubkey: WALLET_KEY, expiresAt: null },
    ]);
  });

  it('throws on an error answer even when it carries a quote list', async () => {
    const { api } = harness(() => Response.json({ ok: false, quotes: [quoteRow()], next_cursor: null }, { status: 500 }));
    await expect(api.listQuotes()).rejects.toBeInstanceOf(LightningAddressError);
  });

  it('throws when the answer has no quote list', async () => {
    const { api } = harness(() => Response.json({ ok: true }));
    await expect(api.listQuotes()).rejects.toBeInstanceOf(LightningAddressError);
  });
});

describe('reportCollected', () => {
  it('reports quotes with the body bound into the signature', async () => {
    const { api, calls } = harness(() => Response.json({ ok: true, updated: 1 }));

    await api.reportCollected([{ mintUrl: v.MINT_1, quoteId: 'quote-1' }]);

    const [call] = calls;
    expect(call.url).toBe(`${BASE}/api/lightning/quotes/collected`);
    expect(call.method).toBe('POST');
    expect(JSON.parse(call.body!)).toEqual({ quotes: [{ mint_url: v.MINT_1, quote_id: 'quote-1' }] });
    expect(tag(call.auth, 'payload')).toBe(bytesToHex(sha256(new TextEncoder().encode(call.body!))));
  });

  it('throws when the server refuses the report', async () => {
    const { api } = harness(() => Response.json({ ok: false }, { status: 500 }));
    await expect(api.reportCollected([{ mintUrl: v.MINT_1, quoteId: 'quote-1' }])).rejects.toBeInstanceOf(LightningAddressError);
  });

  it('sends nothing for an empty list', async () => {
    const { api, calls } = harness(() => Response.json({ ok: true }));
    await api.reportCollected([]);
    expect(calls).toHaveLength(0);
  });
});

describe('unregister', () => {
  it('asks the server to remove the registration, with a request signed by the account', async () => {
    const { api, calls } = harness(() => Response.json({ ok: true, removed: true }));

    expect(await api.unregister(v.NOSTR_PUBKEY)).toBe(true);

    const [call] = calls;
    expect(call.url).toBe(`${BASE}/api/lightning/wallet`);
    expect(call.method).toBe('DELETE');
    expect(call.body).toBeUndefined();
    expect(verifyEvent(call.auth)).toBe(true);
    expect(tag(call.auth, 'u')).toBe(call.url);
    expect(tag(call.auth, 'method')).toBe('DELETE');
    expect(call.auth.pubkey).toBe(v.NOSTR_PUBKEY);
  });

  it('does not send a deletion signed by an account other than the expected account', async () => {
    const { api, calls } = harness(() => Response.json({ ok: true, removed: true }));

    await expect(api.unregister('ab'.repeat(32))).rejects.toBeInstanceOf(LightningAddressError);
    expect(calls).toEqual([]);
  });

  it('does not send a deletion if the mark is lifted while the signer answers', async () => {
    const signer = new NSecSigner(hexToBytes(v.NOSTR_PRIVKEY));
    const sign = signer.signEvent.bind(signer);
    let wanted = true;
    vi.spyOn(signer, 'signEvent').mockImplementationOnce(async (event) => {
      const signed = await sign(event);
      wanted = false;
      return signed;
    });
    const { api, calls } = harness(() => Response.json({ ok: true, removed: true }), signer);

    await expect(api.unregister(v.NOSTR_PUBKEY, () => wanted)).rejects.toBeInstanceOf(LightningAddressError);
    expect(calls).toEqual([]);
  });

  it('answers false when there was no registration to remove', async () => {
    const { api } = harness(() => Response.json({ ok: true, removed: false }));
    expect(await api.unregister(v.NOSTR_PUBKEY)).toBe(false);
  });

  it.each([
    ['a server error', () => Response.json({ ok: false }, { status: 500 })],
    ['an error answer that claims it was removed', () => Response.json({ ok: false, removed: true }, { status: 500 })],
    ['a refused signature', () => Response.json({ ok: false, error: 'Event too old' }, { status: 401 })],
    ['an answer that does not say what happened', () => Response.json({ ok: true })],
    ['a 200 response reporting failure', () => Response.json({ ok: false, removed: false })],
    ['a 200 response without confirmation', () => Response.json({ removed: false })],
  ])('throws on %s, so a failure is never read as removed', async (_label, respond) => {
    const { api } = harness(respond);
    await expect(api.unregister(v.NOSTR_PUBKEY)).rejects.toBeInstanceOf(LightningAddressError);
  });
});

describe('a signer that refuses', () => {
  it('throws without sending a request', async () => {
    const fetchFn = vi.fn();
    const api = createLightningAddressApi({
      baseUrl: BASE,
      signer: {
        getPublicKey: async () => v.NOSTR_PUBKEY,
        signEvent: async () => {
          throw new Error('User rejected');
        },
      },
      fetch: fetchFn as unknown as typeof fetch,
    });

    await expect(api.listQuotes()).rejects.toBeInstanceOf(LightningAddressError);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
