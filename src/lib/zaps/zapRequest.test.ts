import { bech32 } from '@scure/base';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';

import {
  buildZapRequest,
  fetchZapInvoice,
  invoiceAmountMsat,
  resolveZapProviderInfo,
  resolveZapReceiptAuthorizer,
} from './zapRequest';
import { zapTargetFromVideo } from './zapTarget';

const CREATOR = 'aa'.repeat(32);
const VIDEO_ID = 'cc'.repeat(32);
const video = { id: VIDEO_ID, pubkey: CREATOR, kind: 34236, vineId: 'loop-1' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildZapRequest', () => {
  it('tags a video zap by event ID and by coordinate', () => {
    const request = buildZapRequest({
      target: zapTargetFromVideo(video),
      amountMsat: 21000,
      relays: ['wss://relay.divine.video', 'wss://relay.divine.video'],
      comment: 'Nice loop!',
      createdAt: 1765500000,
    });
    expect(request).toEqual({
      kind: 9734,
      created_at: 1765500000,
      content: 'Nice loop!',
      tags: [
        ['p', CREATOR],
        ['amount', '21000'],
        ['relays', 'wss://relay.divine.video'],
        ['e', VIDEO_ID],
        ['a', `34236:${CREATOR}:loop-1`],
        ['k', '34236'],
      ],
    });
  });

  it('tags a profile zap with the recipient only', () => {
    const request = buildZapRequest({ target: { pubkey: CREATOR }, amountMsat: 1000, relays: ['wss://r'], comment: '' });
    expect(request.tags.map((tag) => tag[0])).toEqual(['p', 'amount', 'relays']);
  });
});

// Invoices issued by a fake-sats test mint: 21 sats and 4,900 sats.
const INVOICE_21 = 'lnbc210n1p43ewzkdqqpp5hjugrjuw8xvpf3jfav0y5m62mp3nenl99ld3a4ndua5pnnl45xlqsp59g4z52329g4z52329g4z52329g4z52329g4z52329g4z52329g4q9qrsgqcqzysdpaelkew2mlv9g4ttyzk5dav9ny3fpu8ccd4xdus0ylwqtzmccsxfas4xz72ws37xh8prmqxw93zkj8rh9ws34qkedup3g548pcru4sp67m79q';
const INVOICE_4900 = 'lnbc49u1p43ewzkdqqpp5crqhjwlfvjp8uapgu4mzxhdmt2f57h58yk73mu8kp3pxmztyg5dssp59g4z52329g4z52329g4z52329g4z52329g4z52329g4z52329g4q9qrsgqcqzystdqqcpf2aas7v99teez2cyen6e727jgrqygl8tqf0hcqh0wef3wzhv5trtknzckmmqzu09jwvanhxkuvtgm5qct84vk63hxqp8n2m3gq7rqefz';

describe('invoiceAmountMsat', () => {
  it('reads the amount an invoice asks for', () => {
    expect(invoiceAmountMsat(INVOICE_21)).toBe(21_000);
    expect(invoiceAmountMsat(INVOICE_4900)).toBe(4_900_000);
  });

  it('has no amount for text that is not an invoice', () => {
    expect(invoiceAmountMsat('lnbc1invoice')).toBeNull();
    expect(invoiceAmountMsat('')).toBeNull();
  });
});

describe('fetchZapInvoice', () => {
  const zapRequest = { id: 'id', kind: 9734, content: 'a&b #1 + ?', tags: [], pubkey: CREATOR, sig: 'sig', created_at: 1 } as NostrEvent;
  const respondWith = (body: object, init?: ResponseInit) => (
    vi.fn(async (_url: URL) => new Response(JSON.stringify(body), init))
  );

  it('URL-encodes the zap request, including characters that break a query string', async () => {
    const fetchMock = respondWith({ pr: INVOICE_21 });
    vi.stubGlobal('fetch', fetchMock);

    const invoice = await fetchZapInvoice('https://pay.example.com/lnurlp/cb?existing=1', 21000, zapRequest);
    expect(invoice).toBe(INVOICE_21);
    const url = fetchMock.mock.calls[0][0];
    expect(url.searchParams.get('existing')).toBe('1');
    expect(url.searchParams.get('amount')).toBe('21000');
    expect(JSON.parse(url.searchParams.get('nostr')!)).toEqual(zapRequest);
    expect(url.search).not.toContain('#');
  });

  it('refuses an invoice for more than was asked', async () => {
    vi.stubGlobal('fetch', respondWith({ pr: INVOICE_4900 }));
    await expect(fetchZapInvoice('https://pay.example.com/cb', 21000, zapRequest)).rejects.toThrow('different amount');
  });

  it('refuses an invoice for less than was asked, and one it cannot read', async () => {
    vi.stubGlobal('fetch', respondWith({ pr: INVOICE_21 }));
    await expect(fetchZapInvoice('https://pay.example.com/cb', 4_900_000, zapRequest)).rejects.toThrow('different amount');
    vi.stubGlobal('fetch', respondWith({ pr: 'lnbc1invoice' }));
    await expect(fetchZapInvoice('https://pay.example.com/cb', 21000, zapRequest)).rejects.toThrow('different amount');
  });

  it('surfaces the service reason when it refuses', async () => {
    vi.stubGlobal('fetch', respondWith({ status: 'ERROR', reason: 'Amount too small' }));
    await expect(fetchZapInvoice('https://pay.example.com/cb', 1000, zapRequest)).rejects.toThrow('Amount too small');
  });

  it('reports an HTTP failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 502 })));
    await expect(fetchZapInvoice('https://pay.example.com/cb', 1000, zapRequest)).rejects.toThrow('HTTP 502');
  });
});

describe('resolveZapProviderInfo', () => {
  const PROVIDER_PUBKEY = 'dd'.repeat(32);
  const LNURL = 'lnurl1dp68gurn8ghj7urp0yhx27rpd4cxcefwvdhk6tmvde6hymp0v9kxjcm9tudx4e';
  const encodeLnurl = (url: string, prefix = 'lnurl') => (
    bech32.encode(prefix, bech32.toWords(new TextEncoder().encode(url)), false)
  );
  const LONGEST_URL = `https://pay.example.com/${'a'.repeat(1248)}`;

  it.each([LNURL, LNURL.toUpperCase()])('resolves a bech32 Lightning address in either case', async (lud06) => {
    const callback = 'https://pay.example.com/cb';
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      allowsNostr: true,
      nostrPubkey: PROVIDER_PUBKEY,
      callback,
    })));
    vi.stubGlobal('fetch', fetch);

    await expect(resolveZapProviderInfo({ lud06 })).resolves.toEqual({
      callback,
      nostrPubkey: PROVIDER_PUBKEY,
    });
    expect(fetch).toHaveBeenCalledWith('https://pay.example.com/lnurl/alice', expect.any(Object));
  });

  it('resolves a bech32 Lightning address of 2048 characters', async () => {
    const lud06 = encodeLnurl(LONGEST_URL);
    const fetch = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetch);

    expect(lud06).toHaveLength(2048);
    await resolveZapProviderInfo({ lud06 });
    expect(fetch).toHaveBeenCalledWith(LONGEST_URL, expect.any(Object));
  });

  it.each([
    ['mixed case', `LNURL${LNURL.slice(5)}`],
    ['a wrong checksum', `${LNURL.slice(0, -1)}q`],
    ['no bech32 data', 'invalid-lnurl'],
    ['another prefix', encodeLnurl('https://pay.example.com/lnurl/alice', 'npub')],
    ['2049 characters', encodeLnurl(`${LONGEST_URL}a`)],
  ])('rejects a bech32 Lightning address with %s before fetching', async (_problem, lud06) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);

    await expect(resolveZapProviderInfo({ lud06 })).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('resolves callback and nostrPubkey from lud16', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      allowsNostr: true,
      nostrPubkey: PROVIDER_PUBKEY.toUpperCase(),
      callback: 'https://pay.example.com/lnurlp/alice/callback',
    }))));

    const info = await resolveZapProviderInfo({ lud16: 'alice@pay.example.com' });
    expect(info).toEqual({
      callback: 'https://pay.example.com/lnurlp/alice/callback',
      nostrPubkey: PROVIDER_PUBKEY,
    });
  });

  it('resolveZapReceiptAuthorizer keeps nostrPubkey verifiable even after allowsNostr is disabled', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      allowsNostr: false,
      nostrPubkey: PROVIDER_PUBKEY.toUpperCase(),
    }))));

    expect(await resolveZapProviderInfo({ lud16: 'alice@pay.example.com' })).toBeNull();
    expect(await resolveZapReceiptAuthorizer({ lud16: 'alice@pay.example.com' })).toBe(PROVIDER_PUBKEY);
  });

  it('keeps temporary LNURL errors separate from a provider without a receipt key', async () => {
    const address = { lud16: 'alice@pay.example.com' };
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);

    await expect(resolveZapReceiptAuthorizer(address)).rejects.toThrow('HTTP 503');
    await expect(resolveZapReceiptAuthorizer(address)).rejects.toThrow('Failed to fetch');
    await expect(resolveZapReceiptAuthorizer(address)).resolves.toBeNull();
    await expect(resolveZapProviderInfo(address)).resolves.toBeNull();
  });

  it('rejects 64-char hex nostrPubkey values that are not valid BIP-340 secp256k1 points', async () => {
    const offCurveHex = 'ff'.repeat(32);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      allowsNostr: true,
      nostrPubkey: offCurveHex,
      callback: 'https://pay.example.com/lnurlp/alice/callback',
    }))));

    expect(await resolveZapProviderInfo({ lud16: 'alice@pay.example.com' })).toBeNull();
    expect(await resolveZapReceiptAuthorizer({ lud16: 'alice@pay.example.com' })).toBeNull();
  });

  it('rejects providers without allowsNostr, invalid nostrPubkey, or non-https callback', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      allowsNostr: false,
      nostrPubkey: PROVIDER_PUBKEY,
      callback: 'https://pay.example.com/cb',
    }))));
    expect(await resolveZapProviderInfo({ lud16: 'alice@pay.example.com' })).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      allowsNostr: true,
      nostrPubkey: 'not-hex',
      callback: 'https://pay.example.com/cb',
    }))));
    expect(await resolveZapProviderInfo({ lud16: 'alice@pay.example.com' })).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      allowsNostr: true,
      nostrPubkey: PROVIDER_PUBKEY,
      callback: 'http://pay.example.com/cb',
    }))));
    expect(await resolveZapProviderInfo({ lud16: 'alice@pay.example.com' })).toBeNull();
  });
});
