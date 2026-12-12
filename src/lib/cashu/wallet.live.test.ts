// End-to-end run of the wallet against a real mint, with an in-memory relay.
// Skipped unless a mint is named, because it needs the network:
//
//   CASHU_LIVE_MINT=https://testnut.cashu.space npx vitest run src/lib/cashu/wallet.live.test.ts
//
// Use a test mint that pays its own invoices with fake sats. Never a real one.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NostrFilter } from '@nostrify/nostrify';
import { generateSecretKey, getPublicKey } from 'nostr-tools';

import { createMintOps } from './mint';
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

  beforeAll(() => {
    // Under jsdom the library's AbortSignal is jsdom's, which Node's fetch refuses.
    // Drop it here; a browser has one AbortSignal and no such mismatch.
    const nativeFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => nativeFetch(input, { ...init, signal: undefined }));
    return () => vi.unstubAllGlobals();
  });

  function account(store: WalletStore = createMemoryWalletStore()) {
    const secret = generateSecretKey();
    const pubkey = getPublicKey(secret);
    const signer = new NSecSigner(secret);
    const open = (walletStore: WalletStore = store) => new CashuWallet({
      pubkey,
      signer,
      nostr: relay,
      mint,
      store: walletStore,
      relayUrl: RELAY,
      defaultMints: [LIVE_MINT!],
      nutzapsEnabled: true,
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
});
