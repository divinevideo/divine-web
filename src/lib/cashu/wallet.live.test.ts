// End-to-end run of the wallet against a real mint, with an in-memory relay.
// Skipped unless a mint is named, because it needs the network:
//
//   CASHU_LIVE_MINT=https://testnut.cashu.space npx vitest run src/lib/cashu/wallet.live.test.ts
//
// Use a test mint that pays its own invoices with fake sats. Never a real one.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NostrFilter } from '@nostrify/nostrify';
import { generateSecretKey, getPublicKey } from 'nostr-tools';

import type { LightningAddressApi, LightningQuote, LightningQuoteRef, LightningRegistration } from './lightningAddress';
import { createMintOps, type MintOps } from './mint';
import { KIND_NUTZAP, KIND_NUTZAP_INFO } from './nip60';
import { parseNutzapInfo } from './nip61';
import { CashuWallet, type WalletNostrClient } from './wallet';
import { createMemoryWalletStore, type WalletStore } from './walletStore';

const LIVE_MINT = process.env.CASHU_LIVE_MINT;
const RELAY = 'wss://relay.invalid';

function memoryRelay(): WalletNostrClient & { events: NostrEvent[] } {
  const relay = {
    events: [] as NostrEvent[],
    async readComplete(filters: NostrFilter[]) {
      return relay.query(filters);
    },
    async query(filters: NostrFilter[]) {
      return relay.events.filter((event) => filters.some((filter) => (
        (!filter.kinds || filter.kinds.includes(event.kind)) &&
        (!filter.authors || filter.authors.includes(event.pubkey)) &&
        (!filter['#p'] || event.tags.some((tag) => tag[0] === 'p' && filter['#p']!.includes(tag[1])))
      )));
    },
    async event(event: NostrEvent) {
      if (event.kind === 5) {
        const ids = new Set(event.tags.filter((tag) => tag[0] === 'e').map((tag) => tag[1]));
        relay.events = relay.events.filter((stored) => !ids.has(stored.id));
        return;
      }
      if (event.kind >= 10000 && event.kind < 20000) {
        relay.events = relay.events.filter((stored) => !(stored.kind === event.kind && stored.pubkey === event.pubkey));
      }
      relay.events.push(event);
    },
  };
  return relay;
}

describe.skipIf(!LIVE_MINT)('wallet against a live test mint', () => {
  const mint = createMintOps();
  const relay = memoryRelay();
  /** Network faults, by URL path: answers that are lost after the mint has acted, and paths that cannot be reached. */
  const net: { losesAnswersTo: string | null; cannotReach: string | null } = { losesAnswersTo: null, cannotReach: null };

  beforeAll(() => {
    // Under jsdom the library's AbortSignal is jsdom's, which Node's fetch refuses.
    // Drop it here; a browser has one AbortSignal and no such mismatch.
    const nativeFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (net.cannotReach && url.includes(net.cannotReach)) throw new TypeError('fetch failed');
      const response = await nativeFetch(input, { ...init, signal: undefined });
      if (net.losesAnswersTo && url.includes(net.losesAnswersTo)) {
        // The mint has received and answered the request; the answer goes nowhere.
        await response.arrayBuffer();
        throw new TypeError('fetch failed');
      }
      return response;
    });
    return () => vi.unstubAllGlobals();
  });

  function account(store: WalletStore = createMemoryWalletStore()) {
    const secret = generateSecretKey();
    const pubkey = getPublicKey(secret);
    const signer = new NSecSigner(secret);
    const open = (walletStore: WalletStore = store, ops: MintOps = mint, lightningAddress?: LightningAddressApi) => new CashuWallet({
      pubkey,
      signer,
      nostr: relay,
      mint: ops,
      store: walletStore,
      relayUrl: RELAY,
      defaultMints: [LIVE_MINT!],
      autoCreate: true,
      nutzapsEnabled: true,
      lightningAddress,
    });
    return { pubkey, open };
  }

  async function settle(wallet: CashuWallet): Promise<void> {
    await wallet.claimNutzaps();
  }

  it('deposits, pays an invoice, nutzaps another account, and restores on a second device', async () => {
    const alice = account();
    const bob = account();
    const aliceWallet = alice.open();
    const bobWallet = bob.open();
    await aliceWallet.load();
    await bobWallet.load();
    expect(aliceWallet.getSnapshot().status).toBe('ready');

    // Deposit: the test mint pays its own invoice.
    const deposit = await aliceWallet.startDeposit(64);
    expect(deposit.request.toLowerCase().startsWith('ln')).toBe(true);
    let landed = false;
    for (let attempt = 0; attempt < 20 && !landed; attempt++) {
      landed = await aliceWallet.checkDeposit(deposit.quote);
      if (!landed) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    expect(landed).toBe(true);
    expect(aliceWallet.getSnapshot().total).toBe(64);

    // Pay a 10 sat Lightning invoice. The only invoices at hand are the test
    // mint's own, which it settles by itself within a second or two, so a melt
    // can lose that race and be refused as "already paid". Either way the
    // wallet must end with nothing set aside; retry until one payment wins.
    let paid;
    let refusals = 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      const invoice = await mint.createDeposit(LIVE_MINT!, 10);
      paid = await aliceWallet.payInvoice(invoice.request);
      expect(aliceWallet.getSnapshot().pendingTotal).toBe(0);
      if (paid.status === 'paid') break;
      expect(paid, JSON.stringify(paid)).toMatchObject({ status: 'failed', reason: 'mint-rejected' });
      refusals++;
    }
    console.info(`[live] payment: ${JSON.stringify(paid)} after ${refusals} refused attempt(s); balance ${aliceWallet.getSnapshot().total}`);
    expect(paid, JSON.stringify(paid)).toMatchObject({ status: 'paid' });
    expect(aliceWallet.getSnapshot().total).toBeGreaterThanOrEqual(40);
    expect(aliceWallet.getSnapshot().total).toBeLessThanOrEqual(54);

    // Nutzap Bob 21 sats, locked to the key in his 10019.
    const bobInfo = parseNutzapInfo(relay.events.find((event) => event.kind === KIND_NUTZAP_INFO && event.pubkey === bob.pubkey)!)!;
    const sent = await aliceWallet.sendNutzap(bobInfo, 21, { pubkey: bob.pubkey }, 'live test');
    expect(sent.status).toBe('paid');
    const nutzap = relay.events.find((event) => event.kind === KIND_NUTZAP)!;
    expect(nutzap.tags.find((tag) => tag[0] === 'u')?.[1]).toBe(bobInfo.mints[0].url);
    expect(nutzap.tags.filter((tag) => tag[0] === 'proof').every((tag) => JSON.parse(tag[1]).dleq?.r)).toBe(true);

    // Bob verifies the DLEQ offline, signs with his wallet key, and collects it once.
    expect(await bobWallet.claimNutzaps()).toBe(21);
    expect(bobWallet.getSnapshot().total).toBe(21);
    expect(await bobWallet.claimNutzaps()).toBe(0);

    // A second device with empty local storage rebuilds Alice's balance from her token events.
    await settle(aliceWallet);
    const expected = aliceWallet.getSnapshot().total;
    expect(expected).toBeGreaterThan(0);
    const secondDevice = alice.open(createMemoryWalletStore());
    await secondDevice.load();
    expect(secondDevice.getSnapshot().total).toBe(expected);
  }, 120_000);

  it('recovers ecash the mint issued when the answer never arrived', async () => {
    const store = createMemoryWalletStore();
    const alice = account(store);
    const bob = account();
    const firstSession = alice.open();
    const bobWallet = bob.open();
    await firstSession.load();
    await bobWallet.load();

    const unspentAtMint = async (walletStore: WalletStore) => {
      const proofs = (await walletStore.read()).proofs[LIVE_MINT!] ?? [];
      return (await mint.checkStates(LIVE_MINT!, proofs)).every((state) => state === 'UNSPENT');
    };

    // A deposit whose answer is lost, with the mint unreachable for the rest of the session.
    const deposit = await firstSession.startDeposit(64);
    for (let attempt = 0; attempt < 20 && (await mint.getDepositState(LIVE_MINT!, deposit.quote)) !== 'PAID'; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    net.losesAnswersTo = '/v1/mint/bolt11';
    net.cannotReach = '/v1/restore';
    await expect(firstSession.checkDeposit(deposit.quote)).rejects.toThrow();
    net.losesAnswersTo = null;
    net.cannotReach = null;
    expect(await mint.getDepositState(LIVE_MINT!, deposit.quote)).toBe('ISSUED');
    expect(firstSession.getSnapshot().total).toBe(0);
    const saved = await store.read();
    expect(saved.pendingOps).toHaveLength(1);

    // A later session. Nothing in memory carries over, and the record has been through storage as plain data.
    const laterStore = createMemoryWalletStore(JSON.parse(JSON.stringify(saved)));
    const aliceWallet = alice.open(laterStore, createMintOps());
    await aliceWallet.load();
    expect(aliceWallet.getSnapshot()).toMatchObject({ total: 64, deposits: [] });
    expect((await laterStore.read()).pendingOps).toEqual([]);
    expect(await unspentAtMint(laterStore)).toBe(true);

    // A locking swap whose answer is lost is settled on the spot, and the nutzap goes out.
    const bobInfo = parseNutzapInfo(relay.events.find((event) => event.kind === KIND_NUTZAP_INFO && event.pubkey === bob.pubkey)!)!;
    net.losesAnswersTo = '/v1/swap';
    const sent = await aliceWallet.sendNutzap(bobInfo, 21, { pubkey: bob.pubkey }, 'recovered');
    net.losesAnswersTo = null;
    expect(sent, JSON.stringify(sent)).toMatchObject({ status: 'paid' });
    const nutzap = relay.events.find((event) => event.kind === KIND_NUTZAP && event.pubkey === alice.pubkey)!;
    expect(nutzap.tags.filter((tag) => tag[0] === 'proof').every((tag) => JSON.parse(tag[1]).dleq?.r)).toBe(true);
    expect(aliceWallet.getSnapshot().total).toBe(64 - sent.spent!);
    expect(sent.spent).toBeGreaterThanOrEqual(21);
    expect(sent.spent).toBeLessThanOrEqual(24);
    expect(await unspentAtMint(laterStore)).toBe(true);
    expect((await laterStore.read()).pendingOps).toEqual([]);

    // Bob's collection loses its answer too. He still ends up with the sats, once.
    net.losesAnswersTo = '/v1/swap';
    const collected = await bobWallet.claimNutzaps();
    net.losesAnswersTo = null;
    console.info(`[live] recovery: deposit 64 restored, nutzap spent ${sent.spent}, recipient collected ${collected}`);
    expect(collected).toBe(21);
    expect(bobWallet.getSnapshot().total).toBe(21);
    expect(await bobWallet.claimNutzaps()).toBe(0);
    expect(bobWallet.getSnapshot().total).toBe(21);
  }, 180_000);

  it('collects a Lightning address payment: a quote someone else asked for, locked to the wallet key', async () => {
    // Stands in for the name server: it keeps the registration and the quote list.
    const server = {
      registration: null as LightningRegistration | null,
      quotes: [] as LightningQuote[],
      reported: [] as LightningQuoteRef[],
    };
    const api: LightningAddressApi = {
      getRegistration: async () => server.registration,
      register: async (mintUrl, walletPubkey) => {
        server.registration = { mintUrl, walletPubkey, address: null };
        return { status: 'registered', registration: server.registration };
      },
      unregister: async () => {
        const removed = server.registration !== null;
        server.registration = null;
        return removed;
      },
      listQuotes: async () => ({
        quotes: server.quotes.filter((quote) => !server.reported.some((ref) => ref.quoteId === quote.quoteId)),
        nextCursor: null,
      }),
      reportCollected: async (refs) => {
        server.reported.push(...refs);
      },
    };
    const wallet = account().open(undefined, undefined, api);
    await wallet.load();
    expect(await wallet.syncLightningAddress()).toBe(0);
    const walletPubkey = server.registration!.walletPubkey;

    // What the name server does for a payer: ask the mint for an invoice whose
    // ecash only the wallet key can claim (NUT-20).
    const response = await fetch(`${LIVE_MINT}/v1/mint/quote/bolt11`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 21, unit: 'sat', pubkey: `02${walletPubkey}` }),
    });
    const quote = await response.json() as { quote: string; expiry: number; pubkey?: string };
    expect(quote.pubkey).toBe(`02${walletPubkey}`);
    server.quotes.push({ mintUrl: LIVE_MINT!, quoteId: quote.quote, walletPubkey, expiresAt: quote.expiry });

    // The test mint pays its own invoice.
    let status = await mint.getDeposit(LIVE_MINT!, quote.quote);
    for (let attempt = 0; attempt < 20 && status.state !== 'PAID'; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      status = await mint.getDeposit(LIVE_MINT!, quote.quote);
    }
    expect(status).toMatchObject({ state: 'PAID', amount: 21, lockXOnly: walletPubkey });

    // Knowing the quote id is not enough: the mint refuses a request the wallet key did not sign.
    await expect(mint.mintDeposit(LIVE_MINT!, 21, quote.quote)).rejects.toThrow();

    expect(await wallet.syncLightningAddress()).toBe(21);
    expect(wallet.getSnapshot().total).toBe(21);
    expect(server.reported).toEqual([{ mintUrl: LIVE_MINT, quoteId: quote.quote }]);
    expect(await wallet.syncLightningAddress()).toBe(0);
    console.info(`[live] Lightning address: collected 21 sats from a quote locked to ${walletPubkey}`);
  }, 120_000);
});
