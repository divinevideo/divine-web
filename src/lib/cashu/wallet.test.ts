import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NostrFilter, type NostrSigner } from '@nostrify/nostrify';
import { hexToBytes } from '@noble/hashes/utils';

import { lockedXOnlyKey, walletPubkeyXOnly } from './keys';
import type { MeltResult, MintOps, ProofState, QuoteState } from './mint';
import { KIND_NUTZAP, KIND_NUTZAP_INFO, KIND_TOKEN, KIND_WALLET, parseTokenContent, parseWalletContent, sumProofs, type WireProof } from './nip60';
import { parseNutzapInfo } from './nip61';
import * as v from './testVectors';
import { CashuWallet, type WalletNostrClient } from './wallet';
import { createMemoryWalletStore, type WalletStore } from './walletStore';

const RELAY = 'wss://relay.divine.video';
const MINT = v.MINT_1;

/** An in-memory mint: enough behaviour to exercise the wallet's bookkeeping. */
class FakeMint implements MintOps {
  private counter = 0;
  readonly spent = new Set<string>();
  readonly deposits = new Map<string, { amount: number; state: QuoteState }>();
  readonly melts = new Map<string, QuoteState>();
  meltBehaviour: 'paid' | 'pending' | 'rejected' | 'throw' = 'paid';
  withDleq = true;
  /** Fail the next swap that locks ecash, as a dropped connection would. */
  failLockedSwap = false;
  failStateChecks = false;
  /** Issue the deposit at the mint but lose the response. */
  loseMintResponse = false;
  unknownMeltQuotes = new Set<string>();
  /** Secrets the mint reports as in flight. */
  pending = new Set<string>();

  private proof(amount: number, secret = `secret-${++this.counter}`): WireProof {
    return {
      id: v.V7_ID_V2,
      amount,
      secret,
      C: v.V7_KEYS[8],
      ...(this.withDleq ? { dleq: { e: 'aa', s: 'bb', r: 'cc' } } : {}),
    };
  }

  private spend(proofs: WireProof[]): void {
    if (proofs.some((proof) => this.spent.has(proof.secret))) throw new Error('Token Already Spent');
    proofs.forEach((proof) => this.spent.add(proof.secret));
  }

  payDeposit(quote: string): void {
    this.deposits.get(quote)!.state = 'PAID';
  }

  async describe() {
    return { keysetId: v.V7_ID_V2, feePpk: 0 };
  }

  async createDeposit(_mint: string, amount: number) {
    const quote = `deposit-${++this.counter}`;
    this.deposits.set(quote, { amount, state: 'UNPAID' });
    return { quote, request: `lnbc-deposit-${amount}` };
  }

  async getDepositState(_mint: string, quote: string) {
    return this.deposits.get(quote)!.state;
  }

  async mintDeposit(_mint: string, amount: number, quote: string) {
    this.deposits.get(quote)!.state = 'ISSUED';
    if (this.loseMintResponse) throw new TypeError('Failed to fetch');
    return [this.proof(amount)];
  }

  async quoteMelt(_mint: string, invoice: string) {
    const quote = `melt-${++this.counter}`;
    this.melts.set(quote, 'UNPAID');
    return { quote, amount: Number(invoice.split(':')[1]), feeReserve: 2 };
  }

  async split(_mint: string, proofs: WireProof[], amount: number) {
    const total = sumProofs(proofs);
    if (total < amount) throw new Error('Not enough funds');
    this.spend(proofs);
    return { send: [this.proof(amount)], keep: total > amount ? [this.proof(total - amount)] : [] };
  }

  async melt(_mint: string, quote: { quote: string }, proofs: WireProof[]): Promise<MeltResult> {
    if (this.meltBehaviour === 'throw') throw new TypeError('Failed to fetch');
    if (this.meltBehaviour === 'rejected') return { outcome: 'rejected', message: 'Lightning payment failed' };
    if (this.meltBehaviour === 'pending') {
      this.melts.set(quote.quote, 'PENDING');
      return { outcome: 'pending' };
    }
    this.spend(proofs);
    this.melts.set(quote.quote, 'PAID');
    return { outcome: 'paid', change: [this.proof(1)] };
  }

  async getMeltState(_mint: string, quote: string) {
    if (this.unknownMeltQuotes.has(quote)) throw new Error('quote not found');
    return this.melts.get(quote) ?? 'UNPAID';
  }

  async sendLocked(_mint: string, proofs: WireProof[], amount: number, lockPubkey: string) {
    if (this.failLockedSwap) throw new TypeError('Failed to fetch');
    const total = sumProofs(proofs);
    if (total < amount) throw new Error('Not enough funds');
    this.spend(proofs);
    const secret = `["P2PK",{"nonce":"${String(++this.counter).padStart(64, '0')}","data":"${lockPubkey}"}]`;
    return { send: [this.proof(amount, secret)], keep: [this.proof(total - amount)] };
  }

  async receive(_mint: string, proofs: WireProof[], privkey?: string) {
    for (const proof of proofs) {
      const lock = lockedXOnlyKey(proof.secret);
      if (lock && (!privkey || lock !== walletPubkeyXOnly(privkey))) throw new Error('Witness signatures not provided');
    }
    this.spend(proofs);
    return [this.proof(sumProofs(proofs))];
  }

  async checkStates(_mint: string, proofs: WireProof[]): Promise<ProofState[]> {
    if (this.failStateChecks) throw new TypeError('Failed to fetch');
    return proofs.map((proof) => (
      this.spent.has(proof.secret) ? 'SPENT' : this.pending.has(proof.secret) ? 'PENDING' : 'UNSPENT'
    ));
  }

  async verifyDleq(_mint: string, proofs: WireProof[]) {
    return proofs.every((proof) => !!proof.dleq);
  }
}

/** An in-memory relay that can refuse kinds or fail reads. */
class FakeRelay implements WalletNostrClient {
  events: NostrEvent[] = [];
  rejectedKinds = new Set<number>();
  failReads = false;
  /** Accept writes but do not serve them back until `catchUp()`, like the production relay. */
  lagging = false;
  private unserved = new Set<string>();

  catchUp(): void {
    this.unserved.clear();
  }

  private match(filters: NostrFilter[]): NostrEvent[] {
    return this.events.filter((event) => !this.unserved.has(event.id) && filters.some((filter) => (
      (!filter.kinds || filter.kinds.includes(event.kind)) &&
      (!filter.authors || filter.authors.includes(event.pubkey)) &&
      (!filter['#p'] || event.tags.some((tag) => tag[0] === 'p' && filter['#p']!.includes(tag[1])))
    )));
  }

  /** Events held by other relays, by relay URL. */
  elsewhere: Record<string, NostrEvent[]> = {};
  /** Other relays that do not answer. */
  down = new Set<string>();

  readComplete = vi.fn(async (filters: NostrFilter[], relayUrl: string, _signal: AbortSignal) => {
    const unanswered = relayUrl === RELAY ? this.failReads : this.down.has(relayUrl);
    if (unanswered) throw new Error('Relay ended the read before sending all stored events');
    if (relayUrl === RELAY) return this.match(filters);
    const kinds = new Set(filters.flatMap((filter) => filter.kinds ?? []));
    return (this.elsewhere[relayUrl] ?? []).filter((event) => kinds.has(event.kind));
  });

  // The pooled query answers with whatever it has, even when the relay failed.
  // Like a relay, it returns the newest matches first and honours limit and until.
  query = vi.fn(async (filters: NostrFilter[]) => {
    if (this.failReads) return [];
    const [{ limit, until }] = filters;
    return this.match(filters)
      .filter((event) => until === undefined || event.created_at <= until)
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, limit ?? Infinity);
  });

  event = vi.fn(async (event: NostrEvent) => {
    if (this.rejectedKinds.has(event.kind)) throw new Error('blocked: kind not allowed');
    if (event.kind === 5) {
      const ids = new Set(event.tags.filter((tag) => tag[0] === 'e').map((tag) => tag[1]));
      this.events = this.events.filter((stored) => !ids.has(stored.id));
      return;
    }
    if (this.events.some((stored) => stored.id === event.id)) return;
    if (event.kind >= 10000 && event.kind < 20000) {
      const rivals = this.events.filter((stored) => stored.kind === event.kind && stored.pubkey === event.pubkey);
      const keepsExisting = rivals.some((stored) => (
        stored.created_at > event.created_at || (stored.created_at === event.created_at && stored.id < event.id)
      ));
      if (keepsExisting) return;
      this.events = this.events.filter((stored) => !rivals.includes(stored));
    }
    this.events.push(event);
    if (this.lagging) this.unserved.add(event.id);
  });

  ofKind(kind: number): NostrEvent[] {
    return this.events.filter((event) => event.kind === kind);
  }
}

const signerFor = (privkey: string): NostrSigner => new NSecSigner(hexToBytes(privkey));

interface Setup {
  wallet: CashuWallet;
  mint: FakeMint;
  relay: FakeRelay;
  store: WalletStore;
  signer: NostrSigner;
}

function setup(overrides: Partial<ConstructorParameters<typeof CashuWallet>[0]> & { relay?: FakeRelay; mint?: FakeMint } = {}): Setup {
  const mint = overrides.mint ?? new FakeMint();
  const relay = overrides.relay ?? new FakeRelay();
  const store = overrides.store ?? createMemoryWalletStore();
  const signer = overrides.signer ?? signerFor(v.NOSTR_PRIVKEY);
  const wallet = new CashuWallet({
    pubkey: v.NOSTR_PUBKEY,
    signer,
    nostr: relay,
    mint,
    store,
    relayUrl: RELAY,
    defaultMints: [MINT],
    autoCreate: true,
    nutzapsEnabled: true,
    ...overrides,
  });
  return { wallet, mint, relay, store, signer };
}

async function fund(s: Setup, amount: number): Promise<void> {
  const deposit = await s.wallet.startDeposit(amount);
  s.mint.payDeposit(deposit.quote);
  expect(await s.wallet.checkDeposit(deposit.quote)).toBe(true);
}

/** Let queued background sync finish. */
const idle = (wallet: CashuWallet) => wallet.claimNutzaps();

const decrypt = (signer: NostrSigner, content: string) => signer.nip44!.decrypt(v.NOSTR_PUBKEY, content);

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('wallet creation', () => {
  it('creates a wallet and its nutzap info when the relay confirms there is none', async () => {
    const s = setup();
    await s.wallet.load();

    expect(s.wallet.getSnapshot()).toMatchObject({ status: 'ready', mints: [MINT], total: 0 });
    const [walletEvent] = s.relay.ofKind(KIND_WALLET);
    expect(walletEvent.tags).toEqual([]);
    const meta = parseWalletContent(await decrypt(s.signer, walletEvent.content))!;
    expect(meta.mints).toEqual([MINT]);

    const info = parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO)[0])!;
    expect(info.lockPubkey).toBe(`02${walletPubkeyXOnly(meta.privkey)}`);
    expect(info.mints.map((mint) => mint.url)).toEqual([MINT]);
    expect(info.relays).toEqual([RELAY]);
  });

  it('checks for an existing wallet with a read that must be answered by the Divine relay', async () => {
    const s = setup();
    await s.wallet.load();
    expect(s.relay.readComplete.mock.calls[0]).toEqual([
      [{ kinds: [KIND_WALLET], authors: [v.NOSTR_PUBKEY], limit: 5 }],
      RELAY,
      expect.any(AbortSignal),
    ]);
  });

  it('never creates a wallet when the relay does not answer, even though a pooled query would look empty', async () => {
    const s = setup();
    s.relay.failReads = true;
    await s.wallet.load();

    expect(await s.relay.query([{ kinds: [KIND_WALLET] }])).toEqual([]);
    expect(s.wallet.getSnapshot().status).toBe('error');
    expect(s.relay.event).not.toHaveBeenCalled();
  });

  it('loads on a later attempt once the relay answers', async () => {
    const s = setup();
    s.relay.failReads = true;
    await s.wallet.load();
    s.relay.failReads = false;
    await s.wallet.load();

    expect(s.wallet.getSnapshot().status).toBe('ready');
    expect(s.relay.ofKind(KIND_WALLET)).toHaveLength(1);
  });

  it('never replaces a wallet it cannot decrypt', async () => {
    const s = setup();
    const existing = await s.signer.signEvent({ kind: KIND_WALLET, content: 'not-a-ciphertext', tags: [], created_at: 1765000000 });
    s.relay.events.push(existing);
    await s.wallet.load();

    expect(s.wallet.getSnapshot().status).toBe('error');
    expect(s.relay.ofKind(KIND_WALLET)).toEqual([existing]);
    expect(s.relay.event).not.toHaveBeenCalled();
  });

  it('adopts an existing wallet and publishes nutzap info for its key (Vector 1)', async () => {
    const s = setup({ defaultMints: [] });
    const existing = await s.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 });
    s.relay.events.push(existing);
    await s.wallet.load();

    expect(s.wallet.getSnapshot()).toMatchObject({ status: 'ready', mints: [v.MINT_1, v.MINT_2] });
    expect(s.relay.ofKind(KIND_WALLET)).toEqual([existing]);
    const info = parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO)[0])!;
    expect(info.lockPubkey).toBe(`02${v.WALLET_XONLY_ODD}`);
  });

  describe('on a relay that serves accepted events late', () => {
    const walletKey = async (s: Setup) => (
      parseWalletContent(await decrypt(s.signer, s.relay.ofKind(KIND_WALLET)[0].content))!.privkey
    );

    it('is ready right after creating, without waiting to read the wallet back', async () => {
      const s = setup();
      s.relay.lagging = true;
      await s.wallet.load();

      expect(s.wallet.getSnapshot().status).toBe('ready');
      expect(s.relay.ofKind(KIND_WALLET)).toHaveLength(1);
      expect((await s.store.read()).walletEvent?.id).toBe(s.relay.ofKind(KIND_WALLET)[0].id);
    });

    it('keeps the same wallet key across a reload while the relay still reports none', async () => {
      const s = setup();
      s.relay.lagging = true;
      await s.wallet.load();
      const first = s.relay.ofKind(KIND_WALLET)[0];
      const firstInfo = s.relay.ofKind(KIND_NUTZAP_INFO)[0];
      const signEvent = vi.spyOn(s.signer, 'signEvent');

      const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store, signer: s.signer });
      await reloaded.wallet.load();

      expect(reloaded.wallet.getSnapshot().status).toBe('ready');
      expect(s.relay.ofKind(KIND_WALLET)).toEqual([first]);
      expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toEqual([firstInfo]);
      // Nothing new was signed: the saved events were sent again as they were.
      expect(signEvent).not.toHaveBeenCalled();
    });

    it('re-sends the saved wallet event when the first publish never reached the relay', async () => {
      const s = setup();
      s.relay.rejectedKinds.add(KIND_WALLET);
      await s.wallet.load();
      expect(s.wallet.getSnapshot().status).toBe('error');
      const saved = (await s.store.read()).walletEvent!;
      expect(s.relay.ofKind(KIND_WALLET)).toHaveLength(0);

      s.relay.rejectedKinds.delete(KIND_WALLET);
      await s.wallet.load();
      await idle(s.wallet);
      expect(s.wallet.getSnapshot().status).toBe('ready');
      expect(s.relay.ofKind(KIND_WALLET)).toEqual([saved]);
    });

    it('adds a mint while the relay still reports no wallet, keeping the key', async () => {
      const s = setup();
      s.relay.lagging = true;
      await s.wallet.load();
      const key = await walletKey(s);

      await s.wallet.addMint(v.MINT_2);
      const after = parseWalletContent(await decrypt(s.signer, s.relay.ofKind(KIND_WALLET)[0].content))!;
      expect(after).toEqual({ privkey: key, mints: [v.MINT_1, v.MINT_2] });
    });

    it('settles a first-login race: the losing device adopts the winner and can still collect nutzaps sent to its old key', async () => {
      const relay = new FakeRelay();
      relay.lagging = true;
      const mint = new FakeMint();
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const now = () => clock;

      // Two devices sign in within the window in which the relay serves neither wallet.
      const loser = setup({ relay, mint, now });
      await loser.wallet.load();
      const losingKey = await walletKey(loser);
      const losingInfo = parseNutzapInfo(relay.ofKind(KIND_NUTZAP_INFO)[0])!;

      clock += 5000;
      const winner = setup({ relay, mint, now });
      await winner.wallet.load();
      const winningKey = await walletKey(winner);
      expect(winningKey).not.toBe(losingKey);

      // A nutzap arrives locked to the key the losing device had announced.
      const zapper = setup({ relay, mint, now, pubkey: v.SENDER_PUBKEY, signer: signerFor(v.SENDER_PRIVKEY), nutzapsEnabled: true });
      await zapper.wallet.load();
      await fund(zapper, 100);
      await zapper.wallet.sendNutzap(losingInfo, 21, { pubkey: v.NOSTR_PUBKEY }, '');

      relay.catchUp();
      clock += 60_000;
      const reloaded = setup({ relay, mint, now, store: loser.store });
      await reloaded.wallet.load();

      // One wallet, the winner's; the nutzap info now names its key.
      expect(relay.ofKind(KIND_WALLET).filter((event) => event.pubkey === v.NOSTR_PUBKEY)).toHaveLength(1);
      expect(await walletKey(reloaded)).toBe(winningKey);
      const info = parseNutzapInfo(relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!;
      expect(info.lockPubkey).toBe(`02${walletPubkeyXOnly(winningKey)}`);
      expect((await reloaded.store.read()).retiredWalletEvents).toHaveLength(1);

      // The old key still collects what was sent to it.
      expect(await reloaded.wallet.claimNutzaps()).toBe(21);
    });
  });

  it('waits for a mint when none is configured, then creates the wallet with it', async () => {
    const s = setup({ defaultMints: [] });
    await s.wallet.load();
    expect(s.wallet.getSnapshot().status).toBe('needs-mint');
    expect(s.relay.event).not.toHaveBeenCalled();

    await s.wallet.addMint('https://Mint-1.Example.com/');
    expect(s.wallet.getSnapshot()).toMatchObject({ status: 'ready', mints: [MINT] });
    expect(s.relay.ofKind(KIND_WALLET)).toHaveLength(1);
  });

  it('keeps the same key when a mint is added', async () => {
    const s = setup();
    await s.wallet.load();
    const before = parseWalletContent(await decrypt(s.signer, s.relay.ofKind(KIND_WALLET)[0].content))!;

    await s.wallet.addMint(v.MINT_2);
    const after = parseWalletContent(await decrypt(s.signer, s.relay.ofKind(KIND_WALLET)[0].content))!;
    expect(after).toEqual({ privkey: before.privkey, mints: [v.MINT_1, v.MINT_2] });
    expect(parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO)[0])!.mints.map((mint) => mint.url)).toEqual([v.MINT_1, v.MINT_2]);
  });

  it('takes on the wallet another device replaced ours with when a mint is added', async () => {
    const s = setup();
    await s.wallet.load();
    await s.relay.event(
      await s.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 4102444800 }),
    );

    await s.wallet.addMint('https://mint-3.example.com');

    const wallet = parseWalletContent(await decrypt(s.signer, s.relay.ofKind(KIND_WALLET)[0].content))!;
    expect(wallet).toEqual({
      privkey: v.WALLET_PRIVKEY_ODD,
      mints: [v.MINT_1, v.MINT_2, 'https://mint-3.example.com'],
    });
    expect((await s.store.read()).retiredWalletEvents).toHaveLength(1);
    expect(parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO)[0])!.lockPubkey).toBe(`02${v.WALLET_XONLY_ODD}`);
  });

  it('adds a mint even when the relay does not take the new wallet event yet, and sends it later', async () => {
    const s = setup();
    await s.wallet.load();
    s.relay.rejectedKinds.add(KIND_WALLET);

    await s.wallet.addMint(v.MINT_2);
    expect(s.wallet.getSnapshot().mints).toEqual([v.MINT_1, v.MINT_2]);

    s.relay.rejectedKinds.delete(KIND_WALLET);
    const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
    await reloaded.wallet.load();
    await idle(reloaded.wallet);
    const wallet = parseWalletContent(await decrypt(s.signer, s.relay.ofKind(KIND_WALLET)[0].content))!;
    expect(wallet.mints).toEqual([v.MINT_1, v.MINT_2]);
  });

  it('refuses a mint URL it cannot normalize', async () => {
    const s = setup();
    await s.wallet.load();
    await expect(s.wallet.addMint('https://mint-2.example.com/?ref=1')).rejects.toThrow('query');
  });

  it('does not create a wallet unasked for a key that may have one elsewhere', async () => {
    const s = setup({ autoCreate: false });
    await s.wallet.load();
    expect(s.wallet.getSnapshot().status).toBe('needs-mint');
    expect(s.relay.event).not.toHaveBeenCalled();

    await s.wallet.addMint(MINT);
    expect(s.wallet.getSnapshot().status).toBe('ready');
  });

  describe('looking for a wallet the account already has elsewhere', () => {
    const LOOKUP = 'wss://lookup.example.com';
    const OWN = 'wss://own.example.com';
    const vectorWallet = (signer: NostrSigner) => (
      signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 })
    );

    it('adopts a wallet found on a lookup relay instead of creating one', async () => {
      const s = setup({ lookupRelays: [LOOKUP] });
      const existing = await vectorWallet(s.signer);
      s.relay.elsewhere[LOOKUP] = [existing];
      await s.wallet.load();
      await idle(s.wallet);

      expect(s.wallet.getSnapshot()).toMatchObject({ status: 'ready', mints: [v.MINT_1, v.MINT_2] });
      // The same signed event is copied to the Divine relay; no new key is made.
      expect(s.relay.ofKind(KIND_WALLET)).toEqual([existing]);
      expect(parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO)[0])!.lockPubkey).toBe(`02${v.WALLET_XONLY_ODD}`);
    });

    it('follows the account\'s own relay list to a wallet held only there', async () => {
      const s = setup({ lookupRelays: [LOOKUP] });
      const existing = await vectorWallet(s.signer);
      s.relay.elsewhere[LOOKUP] = [
        await s.signer.signEvent({ kind: 10002, content: '', tags: [['r', `${OWN}/`], ['r', RELAY]], created_at: 1765000000 }),
      ];
      s.relay.elsewhere[OWN] = [existing];
      await s.wallet.load();
      await idle(s.wallet);

      expect(s.wallet.getSnapshot().status).toBe('ready');
      expect(s.relay.ofKind(KIND_WALLET)).toEqual([existing]);
    });

    it('does not create a wallet unasked while a relay that might hold one does not answer', async () => {
      const s = setup({ lookupRelays: [LOOKUP] });
      s.relay.down.add(LOOKUP);
      await s.wallet.load();

      expect(s.wallet.getSnapshot().status).toBe('needs-mint');
      expect(s.relay.event).not.toHaveBeenCalled();

      // Once every relay answers that there is none, the wallet is created.
      s.relay.down.clear();
      const reloaded = setup({ lookupRelays: [LOOKUP], relay: s.relay, mint: s.mint, store: s.store });
      await reloaded.wallet.load();
      expect(reloaded.wallet.getSnapshot().status).toBe('ready');
      expect(s.relay.ofKind(KIND_WALLET)).toHaveLength(1);
    });

    it('does not create a wallet unasked when a relay the account names does not answer', async () => {
      const s = setup({ lookupRelays: [LOOKUP] });
      s.relay.events.push(
        await s.signer.signEvent({ kind: 10002, content: '', tags: [['r', OWN]], created_at: 1765000000 }),
      );
      s.relay.down.add(OWN);
      await s.wallet.load();

      expect(s.wallet.getSnapshot().status).toBe('needs-mint');
      expect(s.relay.ofKind(KIND_WALLET)).toHaveLength(0);
    });

    it('does not create a wallet unasked when the account names more relays than can be checked', async () => {
      const s = setup();
      const many = Array.from({ length: 9 }, (_, i) => ['r', `wss://relay-${i}.example.com`]);
      s.relay.events.push(await s.signer.signEvent({ kind: 10002, content: '', tags: many, created_at: 1765000000 }));
      await s.wallet.load();

      expect(s.wallet.getSnapshot().status).toBe('needs-mint');
      expect(s.relay.ofKind(KIND_WALLET)).toHaveLength(0);
    });

    it('still creates a wallet when the user asks for one by adding a mint', async () => {
      const s = setup({ lookupRelays: [LOOKUP] });
      s.relay.down.add(LOOKUP);
      await s.wallet.load();
      expect(s.wallet.getSnapshot().status).toBe('needs-mint');

      await s.wallet.addMint(MINT);
      expect(s.wallet.getSnapshot().status).toBe('ready');
      expect(s.relay.ofKind(KIND_WALLET)).toHaveLength(1);
    });
  });

  it('does not advertise or collect nutzaps while they are switched off', async () => {
    const s = setup({ nutzapsEnabled: false });
    s.relay.events.push(v.V9_NUTZAP);
    await s.wallet.load();

    expect(s.wallet.getSnapshot().status).toBe('ready');
    expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toHaveLength(0);
    expect(await s.wallet.claimNutzaps()).toBe(0);
    expect(s.mint.spent.size).toBe(0);
  });

  it('is unavailable on a signer without NIP-44', async () => {
    const base = signerFor(v.NOSTR_PRIVKEY);
    const signer: NostrSigner = { getPublicKey: () => base.getPublicKey(), signEvent: (event) => base.signEvent(event) };
    const s = setup({ signer });
    await s.wallet.load();
    expect(s.wallet.getSnapshot().status).toBe('unavailable');
    expect(s.relay.query).not.toHaveBeenCalled();
  });
});

describe('deposits', () => {
  it('adds the sats once the invoice is paid, and not before', async () => {
    const s = setup();
    await s.wallet.load();
    const deposit = await s.wallet.startDeposit(100);
    expect(deposit).toMatchObject({ mint: MINT, amount: 100, request: 'lnbc-deposit-100' });
    expect(s.wallet.getSnapshot().deposits).toHaveLength(1);

    expect(await s.wallet.checkDeposit(deposit.quote)).toBe(false);
    expect(s.wallet.getSnapshot().total).toBe(0);

    s.mint.payDeposit(deposit.quote);
    expect(await s.wallet.checkDeposit(deposit.quote)).toBe(true);
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, balances: { [MINT]: 100 }, deposits: [] });
  });

  it('keeps a dismissed deposit on record and collects it once it is paid', async () => {
    const s = setup();
    await s.wallet.load();
    const deposit = await s.wallet.startDeposit(100);

    await s.wallet.dismissDeposit(deposit.quote);
    expect(s.wallet.getSnapshot().deposits).toEqual([]);
    expect((await s.store.read()).deposits).toHaveLength(1);

    // The invoice was paid after all, from another wallet.
    s.mint.payDeposit(deposit.quote);
    await s.wallet.refresh();
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
    expect((await s.store.read()).deposits).toEqual([]);
  });

  it('collects a paid deposit on the next load, without the wallet panel open', async () => {
    const s = setup();
    await s.wallet.load();
    const deposit = await s.wallet.startDeposit(100);
    s.mint.payDeposit(deposit.quote);

    const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
    await reloaded.wallet.load();
    expect(reloaded.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
  });

  it('keeps an unpaid deposit until its quote has expired, then forgets it', async () => {
    let clock = Date.parse('2026-12-12T00:00:00Z');
    const s = setup({ now: () => clock });
    await s.wallet.load();
    const deposit = await s.wallet.startDeposit(100);

    clock += 2 * 60 * 60 * 1000;
    expect(await s.wallet.checkDeposit(deposit.quote)).toBe(false);
    expect((await s.store.read()).deposits).toHaveLength(1);

    clock += 24 * 60 * 60 * 1000;
    expect(await s.wallet.checkDeposit(deposit.quote)).toBe(false);
    expect((await s.store.read()).deposits).toEqual([]);
  });

  it('cannot recover a deposit whose ecash the mint issued but whose response was lost', async () => {
    // Known gap of this first pass: the outputs are not saved before the request.
    const s = setup();
    await s.wallet.load();
    const deposit = await s.wallet.startDeposit(100);
    s.mint.payDeposit(deposit.quote);
    s.mint.loseMintResponse = true;

    await expect(s.wallet.checkDeposit(deposit.quote)).rejects.toThrow('Failed to fetch');
    expect(await s.wallet.checkDeposit(deposit.quote)).toBe(false);
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 0, deposits: [] });
  });

  it('publishes the proofs as an encrypted token event', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    await idle(s.wallet);

    const [token] = s.relay.ofKind(KIND_TOKEN);
    expect(token.tags).toEqual([]);
    const content = parseTokenContent(await decrypt(s.signer, token.content))!;
    expect(content).toMatchObject({ mint: MINT, unit: 'sat' });
    expect(sumProofs(content.proofs)).toBe(100);
  });

  it('keeps the balance locally and stops retrying when the relay refuses token events', async () => {
    const s = setup();
    s.relay.rejectedKinds.add(KIND_TOKEN);
    await s.wallet.load();
    await fund(s, 100);
    await idle(s.wallet);
    expect(s.wallet.getSnapshot().total).toBe(100);

    const attempts = s.relay.event.mock.calls.length;
    await fund(s, 50);
    await idle(s.wallet);
    expect(s.wallet.getSnapshot().total).toBe(150);
    expect(s.relay.event.mock.calls.length).toBe(attempts);
  });

  it('restores the balance on a second device from the token events', async () => {
    const first = setup();
    await first.wallet.load();
    await fund(first, 100);
    await idle(first.wallet);

    const second = setup({ relay: first.relay, mint: first.mint });
    await second.wallet.load();
    expect(second.wallet.getSnapshot().total).toBe(100);
    expect(first.relay.ofKind(KIND_WALLET)).toHaveLength(1);
  });

  describe('token events it cannot fully account for', () => {
    const good = { id: v.V7_ID_V2, amount: 8, secret: 'theirs-good', C: v.V7_KEYS[8] };
    const tokenFrom = async (s: Setup, proofs: object[]) => {
      const content = JSON.stringify({ mint: MINT, unit: 'sat', proofs });
      const event = await s.signer.signEvent({
        kind: KIND_TOKEN,
        content: await s.signer.nip44!.encrypt(v.NOSTR_PUBKEY, content),
        tags: [],
        created_at: 1765000000,
      });
      s.relay.events.push(event);
      return event;
    };
    const delOf = async (s: Setup, event: NostrEvent) => (
      parseTokenContent(await decrypt(s.signer, event.content))?.del ?? []
    );

    it('uses what it can read from another app\'s token event but never replaces or deletes that event', async () => {
      const s = setup();
      await s.wallet.load();
      const foreign = await tokenFrom(s, [good, { ...good, secret: 'theirs-unreadable', id: `02${v.V7_ID_V2.slice(2)}` }]);

      const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
      await reloaded.wallet.load();
      expect(reloaded.wallet.getSnapshot().total).toBe(8);

      // A balance change rewrites our own token events. The other app's stays.
      await fund(reloaded, 100);
      await idle(reloaded.wallet);
      const tokens = s.relay.ofKind(KIND_TOKEN);
      expect(tokens.map((event) => event.id)).toContain(foreign.id);
      for (const event of tokens.filter((token) => token.id !== foreign.id)) {
        expect(await delOf(s, event)).not.toContain(foreign.id);
      }
    });

    it('leaves a token event alone while one of its proofs is still in flight at the mint', async () => {
      const s = setup();
      await s.wallet.load();
      s.mint.pending.add('theirs-in-flight');
      const foreign = await tokenFrom(s, [good, { ...good, secret: 'theirs-in-flight' }]);

      const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
      await reloaded.wallet.load();
      await fund(reloaded, 100);
      await idle(reloaded.wallet);

      expect(reloaded.wallet.getSnapshot().total).toBe(108);
      expect(s.relay.ofKind(KIND_TOKEN).map((event) => event.id)).toContain(foreign.id);
    });

    it('retires a token event once every proof in it is in the wallet', async () => {
      const s = setup();
      await s.wallet.load();
      const foreign = await tokenFrom(s, [good]);

      const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
      await reloaded.wallet.load();
      await fund(reloaded, 100);
      await idle(reloaded.wallet);

      // Its proof moved into our own token event, and the original was deleted.
      expect(reloaded.wallet.getSnapshot().total).toBe(108);
      expect(s.relay.ofKind(KIND_TOKEN).map((event) => event.id)).not.toContain(foreign.id);
    });
  });

  it('drops proofs another device already spent', async () => {
    const first = setup();
    await first.wallet.load();
    await fund(first, 100);
    await idle(first.wallet);
    const stored = (await first.store.read());

    expect((await first.wallet.payInvoice('lnbc:10')).status).toBe('paid');
    const stale = setup({ relay: new FakeRelay(), mint: first.mint, store: createMemoryWalletStore(stored) });
    stale.relay.events = first.relay.ofKind(KIND_WALLET);
    await stale.wallet.load();
    expect(stale.wallet.getSnapshot().total).toBe(0);
  });
});

describe('paying an invoice', () => {
  it('pays from the balance and keeps the change', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);

    const result = await s.wallet.payInvoice('lnbc:10');
    // 10 sats + 2 reserved for fees, 1 returned as change
    expect(result).toEqual({ status: 'paid', spent: 11 });
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 89, pendingTotal: 0 });
  });

  it('fails before anything is committed when the balance is too small', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 10);

    expect(await s.wallet.payInvoice('lnbc:10')).toMatchObject({ status: 'failed', reason: 'insufficient-balance' });
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 10, pendingTotal: 0 });
  });

  it('refuses an invoice priced above what the caller agreed to, before committing anything', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 5000);
    const split = vi.spyOn(s.mint, 'split');
    const melt = vi.spyOn(s.mint, 'melt');

    expect(await s.wallet.payInvoice('lnbc:4900', { maxAmount: 21 })).toEqual({ status: 'failed', reason: 'amount-mismatch' });
    expect(split).not.toHaveBeenCalled();
    expect(melt).not.toHaveBeenCalled();
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 5000, pendingTotal: 0 });

    expect((await s.wallet.payInvoice('lnbc:21', { maxAmount: 21 })).status).toBe('paid');
  });

  it('fails when the wallet is not loaded', async () => {
    const s = setup();
    expect(await s.wallet.payInvoice('lnbc:10')).toEqual({ status: 'failed', reason: 'not-ready' });
  });

  it('reports unknown, not failed, when the request may have reached the mint', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    s.mint.meltBehaviour = 'throw';

    expect(await s.wallet.payInvoice('lnbc:10')).toEqual({ status: 'unknown', reason: 'payment-pending' });
    // The committed proofs are set aside, not spendable and not lost.
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 88, pendingTotal: 12 });
  });

  it('reports unknown while the mint says the payment is in flight', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    s.mint.meltBehaviour = 'pending';

    expect((await s.wallet.payInvoice('lnbc:10')).status).toBe('unknown');
    expect(s.wallet.getSnapshot().pendingTotal).toBe(12);
  });

  it('returns set-aside proofs on the next load once the mint confirms it did not pay', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    s.mint.meltBehaviour = 'throw';
    await s.wallet.payInvoice('lnbc:10');

    const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
    await reloaded.wallet.load();
    expect(reloaded.wallet.getSnapshot()).toMatchObject({ total: 100, pendingTotal: 0 });
  });

  it('clears set-aside proofs on the next load once the mint confirms it paid', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    s.mint.meltBehaviour = 'throw';
    await s.wallet.payInvoice('lnbc:10');
    const [quote] = [...s.mint.melts.keys()];
    s.mint.melts.set(quote, 'PAID');

    const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
    await reloaded.wallet.load();
    expect(reloaded.wallet.getSnapshot()).toMatchObject({ total: 88, pendingTotal: 0 });
  });

  it('settles each set-aside payment on its own, so one the mint cannot answer for does not block the rest', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    s.mint.meltBehaviour = 'throw';
    await s.wallet.payInvoice('lnbc:10');
    await s.wallet.payInvoice('lnbc:20');
    const [first] = [...s.mint.melts.keys()];
    s.mint.unknownMeltQuotes.add(first);
    expect(s.wallet.getSnapshot().pendingTotal).toBe(34);

    await s.wallet.refresh();
    // The second payment's 22 sats came back; the first stays set aside.
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 88, pendingTotal: 12 });
  });

  it('drops a set-aside payment whose proofs were spent some other way', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    s.mint.meltBehaviour = 'throw';
    await s.wallet.payInvoice('lnbc:10');
    for (const proof of (await s.store.read()).pendingMelts[0].proofs) s.mint.spent.add(proof.secret);

    await s.wallet.refresh();
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 88, pendingTotal: 0 });
  });

  it('fails cleanly when the mint refuses and the proofs are untouched', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    s.mint.meltBehaviour = 'rejected';

    expect(await s.wallet.payInvoice('lnbc:10')).toEqual({
      status: 'failed',
      reason: 'mint-rejected',
      message: 'Lightning payment failed',
    });
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, pendingTotal: 0 });
  });
});

describe('nutzaps', () => {
  const recipientInfo = () => parseNutzapInfo(v.V9_NUTZAP_INFO)!;
  const target = { pubkey: v.NOSTR_PUBKEY, event: { id: v.V9_VIDEO_ID, kind: 34236, dTag: v.V9_VIDEO_D_TAG } };

  function sender(overrides: Parameters<typeof setup>[0] = {}): Setup {
    const signer = signerFor(v.SENDER_PRIVKEY);
    return setup({ pubkey: v.SENDER_PUBKEY, signer, nutzapsEnabled: true, ...overrides });
  }

  it('does not send nutzaps unless they are switched on', async () => {
    const s = sender({ nutzapsEnabled: false });
    await s.wallet.load();
    await fund(s, 100);
    expect(s.wallet.canNutzap(recipientInfo(), 21)).toBe(false);
    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({ status: 'failed', reason: 'not-ready' });
    expect(s.wallet.getSnapshot().total).toBe(100);
  });

  it('locks ecash to the recipient key and announces it', async () => {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    expect(s.wallet.canNutzap(recipientInfo(), 21)).toBe(true);

    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, 'Nice loop!')).toEqual({ status: 'paid', spent: 21 });
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 0 });

    const [nutzap] = s.relay.ofKind(KIND_NUTZAP);
    expect(nutzap.content).toBe('Nice loop!');
    expect(nutzap.tags.filter((tag) => tag[0] !== 'proof')).toEqual(v.V9_NUTZAP.tags.filter((tag) => tag[0] !== 'proof'));
    const proof = JSON.parse(nutzap.tags.find((tag) => tag[0] === 'proof')![1]);
    expect(proof.amount).toBe(21);
    expect(proof.dleq).toEqual({ e: 'aa', s: 'bb', r: 'cc' });
    expect(lockedXOnlyKey(proof.secret)).toBe(v.WALLET_XONLY_ODD);
  });

  it('keeps an undelivered nutzap queued and delivers it on the next load', async () => {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    s.relay.rejectedKinds.add(KIND_NUTZAP);

    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({
      status: 'unknown',
      reason: 'delivery-pending',
      spent: 21,
    });
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 1 });
    expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(0);

    s.relay.rejectedKinds.delete(KIND_NUTZAP);
    const reloaded = sender({ relay: s.relay, mint: s.mint, store: s.store });
    await reloaded.wallet.load();
    expect(reloaded.wallet.getSnapshot().undeliveredNutzaps).toBe(0);
    expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
  });

  it('keeps locked ecash and the change when the signer fails, and announces it on the next load', async () => {
    const base = signerFor(v.SENDER_PRIVKEY);
    let refuseNutzaps = false;
    const signer: NostrSigner = {
      getPublicKey: () => base.getPublicKey(),
      nip44: base.nip44,
      signEvent: (event) => (
        refuseNutzaps && event.kind === KIND_NUTZAP ? Promise.reject(new Error('Request timeout')) : base.signEvent(event)
      ),
    };
    const s = sender({ signer });
    await s.wallet.load();
    await fund(s, 100);
    refuseNutzaps = true;

    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, 'Nice loop!')).toEqual({
      status: 'unknown',
      reason: 'delivery-pending',
      spent: 21,
    });
    // The change is spendable and the locked ecash is on record, not lost.
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 1 });
    expect((await s.store.read()).pendingNutzaps[0]).toMatchObject({ mint: MINT, mintUrl: MINT, comment: 'Nice loop!', target });
    expect(sumProofs((await s.store.read()).pendingNutzaps[0].proofs)).toBe(21);
    expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(0);

    refuseNutzaps = false;
    const reloaded = sender({ signer, relay: s.relay, mint: s.mint, store: s.store });
    await reloaded.wallet.load();
    expect(reloaded.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 0 });
    const [nutzap] = s.relay.ofKind(KIND_NUTZAP);
    expect(nutzap.content).toBe('Nice loop!');
    expect(lockedXOnlyKey(JSON.parse(nutzap.tags.find((tag) => tag[0] === 'proof')![1]).secret)).toBe(v.WALLET_XONLY_ODD);
  });

  it('settles a queued nutzap without a reload when asked to refresh', async () => {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    s.relay.rejectedKinds.add(KIND_NUTZAP);
    await s.wallet.sendNutzap(recipientInfo(), 21, target, '');
    expect(s.wallet.getSnapshot().undeliveredNutzaps).toBe(1);

    s.relay.rejectedKinds.delete(KIND_NUTZAP);
    await s.wallet.refresh();
    expect(s.wallet.getSnapshot().undeliveredNutzaps).toBe(0);
    expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
  });

  it('reports a failed locking swap as a failure only when the mint confirms the funds are untouched', async () => {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    s.mint.failLockedSwap = true;

    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'failed', reason: 'mint-rejected' });

    s.mint.failStateChecks = true;
    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({ status: 'unknown', reason: 'payment-pending' });
    expect(s.wallet.getSnapshot().total).toBe(100);
  });

  it('does not lock funds on a mint that gives no DLEQ', async () => {
    const s = sender();
    s.mint.withDleq = false;
    await s.wallet.load();
    await fund(s, 100);
    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({ status: 'failed', reason: 'mint-without-dleq' });
    expect(s.wallet.getSnapshot().total).toBe(100);
  });

  it('fails without touching funds when no mint is shared', async () => {
    const s = sender({ defaultMints: [v.MINT_2] });
    await s.wallet.load();
    await fund(s, 100);
    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({ status: 'failed', reason: 'no-shared-mint' });
    expect(s.wallet.getSnapshot().total).toBe(100);
  });

  it('lets the recipient collect the nutzap once, with the wallet key', async () => {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);

    // The recipient owns the Vector 1 wallet, whose key is the odd-Y one.
    const recipient = setup({ relay: s.relay, mint: s.mint, defaultMints: [] });
    s.relay.events.push(await recipient.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 }));
    await recipient.wallet.load();
    await s.wallet.sendNutzap(parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!, 21, target, '');

    expect(await recipient.wallet.claimNutzaps()).toBe(21);
    expect(recipient.wallet.getSnapshot().total).toBe(21);
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(recipient.wallet.getSnapshot().total).toBe(21);
  });

  it('finds a nutzap that is older than the first page of results', async () => {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    const recipient = setup({ relay: s.relay, mint: s.mint, defaultMints: [] });
    s.relay.events.push(await recipient.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 }));
    await recipient.wallet.load();
    const info = parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!;
    await s.wallet.sendNutzap(info, 21, target, '');

    // 150 newer events addressed to the recipient that are not redeemable nutzaps.
    const now = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 150; i++) {
      s.relay.events.push(await s.signer.signEvent({
        kind: KIND_NUTZAP,
        content: '',
        tags: [['p', v.NOSTR_PUBKEY], ['u', v.MINT_2]],
        created_at: now + 100 + Math.floor(i / 3),
      }));
    }

    expect(await recipient.wallet.claimNutzaps()).toBe(21);
  });

  it('ignores a nutzap locked to someone else or sent on a mint we did not list', async () => {
    const recipient = setup({ defaultMints: [v.MINT_2] });
    await recipient.wallet.load();
    recipient.relay.events.push(v.V9_NUTZAP);
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(recipient.mint.spent.size).toBe(0);
  });
});
