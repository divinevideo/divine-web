import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';

import { buildZapRequest, fetchZapInvoice, zapTargetCoordinate, zapTargetFromVideo } from './zapRequest';

const CREATOR = 'aa'.repeat(32);
const VIDEO_ID = 'cc'.repeat(32);
const video = { id: VIDEO_ID, pubkey: CREATOR, kind: 34236, vineId: 'loop-1' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('zap targets', () => {
  it('builds a video target with its d tag', () => {
    const target = zapTargetFromVideo(video);
    expect(target).toEqual({ pubkey: CREATOR, event: { id: VIDEO_ID, kind: 34236, dTag: 'loop-1' } });
    expect(zapTargetCoordinate(target)).toBe(`34236:${CREATOR}:loop-1`);
  });

  it('has no coordinate for a profile or a non-addressable event', () => {
    expect(zapTargetCoordinate({ pubkey: CREATOR })).toBeNull();
    expect(zapTargetCoordinate({ pubkey: CREATOR, event: { id: VIDEO_ID, kind: 1 } })).toBeNull();
  });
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

describe('fetchZapInvoice', () => {
  const zapRequest = { id: 'id', kind: 9734, content: 'a&b #1 + ?', tags: [], pubkey: CREATOR, sig: 'sig', created_at: 1 } as NostrEvent;

  it('URL-encodes the zap request, including characters that break a query string', async () => {
    const fetchMock = vi.fn(async (_url: URL) => new Response(JSON.stringify({ pr: 'lnbc1invoice' })));
    vi.stubGlobal('fetch', fetchMock);

    const invoice = await fetchZapInvoice('https://pay.example.com/lnurlp/cb?existing=1', 21000, zapRequest);
    expect(invoice).toBe('lnbc1invoice');
    const url = fetchMock.mock.calls[0][0];
    expect(url.searchParams.get('existing')).toBe('1');
    expect(url.searchParams.get('amount')).toBe('21000');
    expect(JSON.parse(url.searchParams.get('nostr')!)).toEqual(zapRequest);
    expect(url.search).not.toContain('#');
  });

  it('surfaces the service reason when it refuses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ERROR', reason: 'Amount too small' }))));
    await expect(fetchZapInvoice('https://pay.example.com/cb', 1000, zapRequest)).rejects.toThrow('Amount too small');
  });

  it('reports an HTTP failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 502 })));
    await expect(fetchZapInvoice('https://pay.example.com/cb', 1000, zapRequest)).rejects.toThrow('HTTP 502');
  });
});
