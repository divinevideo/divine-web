import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NostrFilter, type NostrSigner } from '@nostrify/nostrify';
import { hexToBytes } from '@noble/hashes/utils';

import { lockedXOnlyKey, walletPubkeyXOnly } from './keys';
import { MintRefusedError, MintUnreachableError, type BeforeSend, type MeltResult, type MintOps, type ProofState, type QuoteState, type SavedOutputs } from './mint';
import { KIND_NUTZAP, KIND_NUTZAP_INFO, KIND_TOKEN, KIND_WALLET, parseTokenContent, parseWalletContent, sumProofs, type WireProof } from './nip60';
import { parseNutzapInfo } from './nip61';
import * as v from './testVectors';
import { CashuWallet, type WalletNostrClient } from './wallet';
import { createMemoryWalletStore, type WalletStore } from './walletStore';

const RELAY = 'wss://relay.divine.video';
const MINT = v.MINT_1;

/** A blinded output as this mint's wallet side would store it. */
interface FakeOutput {
  amount: number;
  secret: string;
}

/**
 * An in-memory mint: enough behaviour to exercise the wallet's bookkeeping.
 *
 * A request that creates ecash goes through the same steps as a real one: the
 * outputs are made, `beforeSend` is called, and only then does the mint act.
 * It spends the inputs and signs the outputs together, and `restoreOutputs`
 * returns ecash only for outputs it signed.
 */
class FakeMint implements MintOps {
  private counter = 0;
  readonly spent = new Set<string>();
  /** Secrets of the outputs this mint has signed. */
  readonly signed = new Set<string>();
  readonly deposits = new Map<string, { amount: number; state: QuoteState }>();
  readonly melts = new Map<string, QuoteState>();
  meltBehaviour: 'paid' | 'pending' | 'rejected' | 'throw' = 'paid';
  withDleq = true;
  /**
   * What happens to requests that create ecash. `dropped`: never reaches the
   * mint. `answer-lost`: the mint acts on it and the answer never arrives.
   * `refused`: the mint answers with a refusal. `busy`: the mint refuses
   * because it is still working on an earlier copy. `acted-then-refused`: the
   * mint acts on it, the answer is lost, and the library's own retry of the
   * same request is refused as already spent.
   */
  fault: 'none' | 'dropped' | 'answer-lost' | 'refused' | 'busy' | 'acted-then-refused' = 'none';
  /** How a `busy` refusal is told apart: by the mint's error code, or only by its wording. */
  busyBy: 'code' | 'wording' = 'code';
  /** Runs while a request is on its way, before the network or the mint decides what becomes of it. */
  inTransit?: () => void;
  /** Requests that create ecash which reached the mint. */
  arrived = 0;
  failStateChecks = false;
  failRestore = false;
  /** Mints (by URL) that cannot be asked what they signed, while others can. */
  restoreDownAt = new Set<string>();
  /** Mints (by URL) without a restore endpoint at all. */
  withoutRestore = new Set<string>();
  /** Answer restore for the outputs handed on only, as if asked while a request was landing. */
  restoresOnlySend = false;
  /** Output secrets whose record can never be answered for, whatever the mint's health. */
  unanswerable = new Set<string>();
  restoreCalls = 0;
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

  private output(amount: number, secret = `secret-${++this.counter}`): FakeOutput {
    return { amount, secret };
  }

  private spend(proofs: WireProof[]): void {
    if (proofs.some((proof) => this.spent.has(proof.secret))) throw new MintRefusedError('Token Already Spent');
    proofs.forEach((proof) => this.spent.add(proof.secret));
  }

  /** Send a request that spends `inputs` and asks for `outputs` to be signed. */
  private async request(
    inputs: WireProof[],
    outputs: { keep: FakeOutput[]; send: FakeOutput[] },
    beforeSend: BeforeSend | undefined,
    check?: () => void,
  ): Promise<{ keep: WireProof[]; send: WireProof[] }> {
    await beforeSend?.(outputs, inputs.map((proof) => proof.secret));
    this.inTransit?.();
    if (this.fault === 'dropped') throw new MintUnreachableError('Failed to fetch');
    this.arrived += 1;
    if (this.fault === 'refused') throw new MintRefusedError('Request refused');
    if (this.fault === 'busy') {
      throw this.busyBy === 'code'
        ? new MintRefusedError('Proofs are being processed', 11002)
        : new MintRefusedError('Token pending');
    }
    check?.();
    this.spend(inputs);
    const sign = (output: FakeOutput) => {
      this.signed.add(output.secret);
      return this.proof(output.amount, output.secret);
    };
    const result = { keep: outputs.keep.map(sign), send: outputs.send.map(sign) };
    if (this.fault === 'answer-lost') throw new MintUnreachableError('Failed to fetch');
    if (this.fault === 'acted-then-refused') throw new MintRefusedError('Proofs already spent', 11001);
    return result;
  }

  /** Carry out a request the wallet gave up on, as a mint does when it arrives late. */
  land(operation: { outputs: SavedOutputs; spends: string[] }): void {
    operation.spends.forEach((secret) => this.spent.add(secret));
    [...operation.outputs.keep, ...operation.outputs.send].forEach((output) => this.signed.add((output as FakeOutput).secret));
  }

  /** Pick inputs covering `amount`, as a wallet does, leaving the rest unselected. */
  private select(proofs: WireProof[], amount: number): { inputs: WireProof[]; unselected: WireProof[] } {
    if (sumProofs(proofs) < amount) throw new Error('Not enough funds');
    const inputs: WireProof[] = [];
    for (const proof of proofs) {
      if (sumProofs(inputs) >= amount) break;
      inputs.push(proof);
    }
    return { inputs, unselected: proofs.filter((proof) => !inputs.includes(proof)) };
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

  /** Runs once the mint has read a quote's state and before the wallet has the answer. */
  afterDepositState?: () => void;
  /** While set, a quote's state is not answered until it resolves. */
  holdDepositState?: Promise<void>;

  async getDepositState(_mint: string, quote: string) {
    await this.holdDepositState;
    const { state } = this.deposits.get(quote)!;
    this.afterDepositState?.();
    return state;
  }

  async mintDeposit(_mint: string, amount: number, quote: string, options: { beforeSend?: BeforeSend } = {}) {
    const deposit = this.deposits.get(quote)!;
    const { keep } = await this.request([], { keep: [this.output(amount)], send: [] }, options.beforeSend, () => {
      if (deposit.state !== 'PAID') throw new MintRefusedError(`Quote is ${deposit.state}`);
      deposit.state = 'ISSUED';
    });
    return keep;
  }

  async quoteMelt(_mint: string, invoice: string) {
    const quote = `melt-${++this.counter}`;
    this.melts.set(quote, 'UNPAID');
    return { quote, amount: Number(invoice.split(':')[1]), feeReserve: 2 };
  }

  async split(_mint: string, proofs: WireProof[], amount: number, beforeSend?: BeforeSend) {
    const { inputs, unselected } = this.select(proofs, amount);
    const change = sumProofs(inputs) - amount;
    const outputs = { send: [this.output(amount)], keep: change > 0 ? [this.output(change)] : [] };
    const { send, keep } = await this.request(inputs, outputs, beforeSend);
    return { send, keep: [...keep, ...unselected] };
  }

  async melt(_mint: string, quote: { quote: string }, proofs: WireProof[]): Promise<MeltResult> {
    if (this.meltBehaviour === 'throw') throw new MintUnreachableError('Failed to fetch');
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

  async sendLocked(_mint: string, proofs: WireProof[], amount: number, lockPubkey: string, beforeSend?: BeforeSend) {
    const { inputs, unselected } = this.select(proofs, amount);
    const change = sumProofs(inputs) - amount;
    const secret = `["P2PK",{"nonce":"${String(++this.counter).padStart(64, '0')}","data":"${lockPubkey}"}]`;
    const outputs = { send: [this.output(amount, secret)], keep: change > 0 ? [this.output(change)] : [] };
    const { send, keep } = await this.request(inputs, outputs, beforeSend);
    return { send, keep: [...keep, ...unselected] };
  }

  /** Secrets of proofs the wallet's library cannot process: it fails on them itself, before any request leaves. */
  unprocessable = new Set<string>();

  async receive(_mint: string, proofs: WireProof[], privkey?: string, beforeSend?: BeforeSend) {
    const outputs = { keep: [this.output(sumProofs(proofs))], send: [] };
    if (proofs.some((proof) => this.unprocessable.has(proof.secret))) {
      await beforeSend?.(outputs, proofs.map((proof) => proof.secret));
      throw new SyntaxError('Unexpected token in proof');
    }
    const { keep } = await this.request(proofs, outputs, beforeSend, () => {
      for (const proof of proofs) {
        const lock = lockedXOnlyKey(proof.secret);
        if (lock && (!privkey || lock !== walletPubkeyXOnly(privkey))) {
          throw new MintRefusedError('Witness signatures not provided');
        }
      }
    });
    return keep;
  }

  async restoreOutputs(mint: string, outputs: SavedOutputs) {
    this.restoreCalls += 1;
    if (this.failRestore || this.restoreDownAt.has(mint)) throw new MintUnreachableError('Failed to fetch');
    if ([...outputs.keep, ...outputs.send].some((output) => this.unanswerable.has((output as FakeOutput).secret))) {
      throw new Error('Keyset has no keys loaded');
    }
    const restore = (saved: unknown[]) => (saved as FakeOutput[])
      .filter((output) => this.signed.has(output.secret))
      .map((output) => this.proof(output.amount, output.secret));
    const keep = this.restoresOnlySend ? [] : restore(outputs.keep);
    const send = restore(outputs.send);
    this.afterRestore?.();
    return { keep, send, complete: keep.length === outputs.keep.length && send.length === outputs.send.length };
  }

  /** Runs once the mint has worked out a restore answer and before the wallet has it. */
  afterRestore?: () => void;

  async canReceive(mint: string) {
    if (this.restoreDownAt.has(mint)) throw new MintUnreachableError('Failed to fetch');
    return !this.withoutRestore.has(mint);
  }

  async checkStates(_mint: string, proofs: WireProof[]): Promise<ProofState[]> {
    if (this.failStateChecks) throw new MintUnreachableError('Failed to fetch');
    return proofs.map((proof) => (
      this.spent.has(proof.secret) ? 'SPENT' : this.pending.has(proof.secret) ? 'PENDING' : 'UNSPENT'
    ));
  }

  verifyCalls = 0;

  async verifyDleq(mint: string, proofs: WireProof[]) {
    this.verifyCalls += 1;
    if (this.restoreDownAt.has(mint)) throw new MintUnreachableError('Failed to fetch');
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
  /** Answer every page with the newest events, as a relay that does not honour `until` would. */
  ignoresUntil = false;

  query = vi.fn(async (filters: NostrFilter[]) => {
    if (this.failReads) return [];
    const [{ limit, until }] = filters;
    return this.match(filters)
      .filter((event) => this.ignoresUntil || until === undefined || event.created_at <= until)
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

  it('adds a mint from a tab that was still waiting while another tab created the wallet', async () => {
    const first = setup({ defaultMints: [] });
    const second = setup({ defaultMints: [], relay: first.relay, store: first.store });
    await first.wallet.load();
    await second.wallet.load();
    await first.wallet.addMint(MINT);
    const [initial] = first.relay.ofKind(KIND_WALLET);

    await second.wallet.addMint(v.MINT_2);

    const [updated] = first.relay.ofKind(KIND_WALLET);
    const initialMeta = parseWalletContent(await decrypt(first.signer, initial.content))!;
    expect(parseWalletContent(await decrypt(first.signer, updated.content))).toEqual({
      privkey: initialMeta.privkey,
      mints: [MINT, v.MINT_2],
    });
    expect(second.wallet.getSnapshot()).toMatchObject({ status: 'ready', mints: [MINT, v.MINT_2] });
  });

  it('reports a rejected signature when adding a mint, and allows the same mint to be retried', async () => {
    const s = setup();
    await s.wallet.load();
    vi.spyOn(s.signer, 'signEvent').mockRejectedValueOnce(new Error('Signature rejected'));

    await expect(s.wallet.addMint(v.MINT_2)).rejects.toThrow('Signature rejected');
    expect(s.wallet.getSnapshot().mints).toEqual([MINT]);

    await s.wallet.addMint(v.MINT_2);

    const [updated] = s.relay.ofKind(KIND_WALLET);
    expect(parseWalletContent(await decrypt(s.signer, updated.content))?.mints).toEqual([MINT, v.MINT_2]);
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

    it('does not create a wallet unasked when the account names a relay this client will not connect to', async () => {
      const s = setup({ lookupRelays: [LOOKUP] });
      s.relay.events.push(
        await s.signer.signEvent({ kind: 10002, content: '', tags: [['r', OWN], ['r', 'ws://relay.insecure.example']], created_at: 1765000000 }),
      );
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

  it('advertises for nutzaps only the mints it will collect them at', async () => {
    const s = setup({ defaultMints: [MINT, v.MINT_2] });
    // A mint that cannot restore ecash is not collected from, so ecash sent there would sit unseen.
    s.mint.withoutRestore.add(v.MINT_2);
    await s.wallet.load();

    const [info] = s.relay.ofKind(KIND_NUTZAP_INFO);
    expect(parseNutzapInfo(info)!.mints.map((mint) => mint.normalized)).toEqual([MINT]);

    // Nothing is advertised at all when no mint qualifies.
    const alone = setup({ defaultMints: [v.MINT_2] });
    alone.mint.withoutRestore.add(v.MINT_2);
    await alone.wallet.load();
    expect(alone.wallet.getSnapshot().status).toBe('ready');
    expect(alone.relay.ofKind(KIND_NUTZAP_INFO)).toEqual([]);
  });

  describe('keeping the published nutzap details as they are when there is no reason to change them', () => {
    const published = async (s: Setup) => s.relay.ofKind(KIND_NUTZAP_INFO).map((event) => event.id);
    const reload = async (s: Setup) => {
      const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store, defaultMints: [MINT, v.MINT_2] });
      await reloaded.wallet.load();
      return reloaded;
    };

    it('does not re-sign them or drop a mint while that mint cannot be asked', async () => {
      const s = setup({ defaultMints: [MINT, v.MINT_2] });
      await s.wallet.load();
      const before = await published(s);

      s.mint.restoreDownAt.add(v.MINT_2);
      await reload(s);
      expect(await published(s)).toEqual(before);
    });

    it('leaves in a mint this device does not hold, which another device or app may collect at', async () => {
      const s = setup({ defaultMints: [MINT] });
      await s.wallet.load();
      const [ours] = s.relay.ofKind(KIND_NUTZAP_INFO);
      const wider = await s.signer.signEvent({
        kind: KIND_NUTZAP_INFO,
        content: '',
        tags: [...ours.tags, ['mint', 'https://mint.elsewhere.example', 'sat']],
        created_at: ours.created_at + 10,
      });
      await s.relay.event(wider);

      const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store, defaultMints: [MINT] });
      await reloaded.wallet.load();
      expect(await published(s)).toEqual([wider.id]);
    });

    it('keeps the other app’s relay and mint units when adding a mint to the same nutzap key', async () => {
      const s = setup({ defaultMints: [MINT] });
      await s.wallet.load();
      const [ours] = s.relay.ofKind(KIND_NUTZAP_INFO);
      const foreignRelay = 'wss://elsewhere.example';
      const foreignMint = 'https://mint.elsewhere.example/';
      const wider = await s.signer.signEvent({
        kind: KIND_NUTZAP_INFO,
        content: '',
        tags: [...ours.tags, ['relay', foreignRelay], ['mint', foreignMint, 'usd']],
        created_at: ours.created_at + 10,
      });
      await s.relay.event(wider);

      await s.wallet.addMint(v.MINT_2);

      const [updated] = s.relay.ofKind(KIND_NUTZAP_INFO);
      expect(updated.tags).toContainEqual(['mint', v.MINT_2, 'sat']);
      expect(updated.tags).toContainEqual(['mint', foreignMint, 'usd']);
      expect(updated.tags).toContainEqual(['relay', foreignRelay]);
    });

    it('takes out a mint once it is known that nutzaps cannot be collected there', async () => {
      const s = setup({ defaultMints: [MINT, v.MINT_2] });
      await s.wallet.load();
      s.mint.withoutRestore.add(v.MINT_2);

      await reload(s);
      const [info] = s.relay.ofKind(KIND_NUTZAP_INFO);
      expect(parseNutzapInfo(info)!.mints.map((mint) => mint.normalized)).toEqual([MINT]);
    });

    it('takes one mint out and puts another in when both change at once', async () => {
      const s = setup({ defaultMints: [MINT] });
      await s.wallet.load();
      // The listed mint stops being usable, and the user adds another.
      s.mint.withoutRestore.add(MINT);
      await s.wallet.addMint(v.MINT_2);

      const reloaded = await reload(s);
      await idle(reloaded.wallet);
      const [info] = s.relay.ofKind(KIND_NUTZAP_INFO);
      expect(parseNutzapInfo(info)!.mints.map((mint) => mint.normalized)).toEqual([v.MINT_2]);
    });

    it('replaces details that name a key this wallet does not hold', async () => {
      const s = setup({ defaultMints: [MINT] });
      await s.wallet.load();
      const [ours] = s.relay.ofKind(KIND_NUTZAP_INFO);
      const stale = await s.signer.signEvent({
        kind: KIND_NUTZAP_INFO,
        content: '',
        tags: [
          ...ours.tags.map((tag) => (tag[0] === 'pubkey' ? ['pubkey', `02${'ab'.repeat(32)}`] : tag)),
          ['mint', 'https://mint.elsewhere.example', 'sat'],
        ],
        created_at: ours.created_at + 10,
      });
      await s.relay.event(stale);
      await s.store.update((state) => {
        delete state.nutzapInfoEvent;
      });

      const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store, defaultMints: [MINT] });
      await reloaded.wallet.load();
      const [info] = s.relay.ofKind(KIND_NUTZAP_INFO);
      expect(info.id).not.toBe(stale.id);
      expect(parseNutzapInfo(info)!.lockPubkey).toBe(parseNutzapInfo(ours)!.lockPubkey);
      expect(parseNutzapInfo(info)!.mints.map((mint) => mint.normalized)).toEqual([MINT]);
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

  it('is unavailable in a browser that cannot take wallet operations one at a time across tabs', async () => {
    const s = setup({ locks: null });
    await s.wallet.load();
    expect(s.wallet.getSnapshot().status).toBe('unavailable');
    expect(s.relay.ofKind(KIND_WALLET)).toHaveLength(0);
  });

  it('takes every wallet operation under one lock named for the account', async () => {
    const names: string[] = [];
    let running = 0;
    let overlapped = false;
    const locks = {
      request: async (name: string, task: () => Promise<unknown>) => {
        names.push(name);
        overlapped ||= running > 0;
        running += 1;
        try {
          return await task();
        } finally {
          running -= 1;
        }
      },
    } as unknown as LockManager;
    const s = setup({ locks });
    await s.wallet.load();
    const deposit = await s.wallet.startDeposit(100);
    s.mint.payDeposit(deposit.quote);
    await Promise.all([s.wallet.checkDeposit(deposit.quote), s.wallet.refresh(), s.wallet.claimNutzaps()]);

    expect(new Set(names)).toEqual(new Set([`divine-cashu-wallet:${v.NOSTR_PUBKEY}`]));
    expect(names.length).toBeGreaterThanOrEqual(5);
    expect(overlapped).toBe(false);
    expect(s.wallet.getSnapshot().total).toBe(100);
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

  it('forgets a deposit the mint issued to outputs this wallet has no record of', async () => {
    const s = setup();
    await s.wallet.load();
    const deposit = await s.wallet.startDeposit(100);
    s.mint.deposits.get(deposit.quote)!.state = 'ISSUED';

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

    it('reads such an event again later and takes the proof once it is no longer in flight', async () => {
      const s = setup();
      await s.wallet.load();
      s.mint.pending.add('theirs-in-flight');
      await tokenFrom(s, [good, { ...good, secret: 'theirs-in-flight' }]);

      const first = setup({ relay: s.relay, mint: s.mint, store: s.store });
      await first.wallet.load();
      expect(first.wallet.getSnapshot().total).toBe(8);

      // The payment it was part of fell through, so the mint honours it again.
      s.mint.pending.clear();
      const second = setup({ relay: s.relay, mint: s.mint, store: s.store });
      await second.wallet.load();
      expect(second.wallet.getSnapshot().total).toBe(16);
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

  it('reports a paid invoice even when saving its change fails', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    await idle(s.wallet);
    const melt = s.mint.melt.bind(s.mint);
    vi.spyOn(s.mint, 'melt').mockImplementationOnce(async (...args) => {
      const result = await melt(...args);
      vi.spyOn(s.store, 'update').mockRejectedValueOnce(new Error('Wallet storage write failed'));
      return result;
    });

    expect(await s.wallet.payInvoice('lnbc:10')).toEqual({ status: 'paid', spent: 11 });
    expect((await s.store.read()).pendingMelts).toHaveLength(1);

    await s.wallet.refresh();
    expect(s.wallet.getSnapshot()).toMatchObject({ total: 88, pendingTotal: 0 });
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

  it('keeps melts from different mints separate when their quote IDs match', async () => {
    const s = setup({ defaultMints: [MINT, v.MINT_2] });
    await s.wallet.load();
    await fund(s, 100);
    const deposit = await s.wallet.startDeposit(50, v.MINT_2);
    s.mint.payDeposit(deposit.quote);
    expect(await s.wallet.checkDeposit(deposit.quote, v.MINT_2)).toBe(true);
    vi.spyOn(s.mint, 'quoteMelt').mockImplementation(async (_mint, invoice) => ({
      quote: 'same-quote', amount: Number(invoice.split(':')[1]), feeReserve: 2,
    }));

    s.mint.meltBehaviour = 'throw';
    expect(await s.wallet.payInvoice('lnbc:55')).toMatchObject({ status: 'unknown' });
    s.mint.meltBehaviour = 'paid';
    expect(await s.wallet.payInvoice('lnbc:45')).toMatchObject({ status: 'paid' });
    expect(s.wallet.getSnapshot().pendingTotal).toBe(57);

    vi.spyOn(s.mint, 'getMeltState').mockResolvedValue('UNPAID');
    await s.wallet.refresh();
    expect(s.wallet.getSnapshot()).toMatchObject({ pendingTotal: 0, balances: { [MINT]: 100, [v.MINT_2]: 4 } });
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

  it('reports a refused locking swap as a failure, with the funds untouched', async () => {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    s.mint.fault = 'refused';

    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'failed', reason: 'mint-rejected' });
    expect(s.wallet.getSnapshot().total).toBe(100);
    expect((await s.store.read()).pendingOps).toEqual([]);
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

  it('finds an older nutzap when a single second holds a whole page of events', async () => {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    const recipient = setup({ relay: s.relay, mint: s.mint, defaultMints: [] });
    s.relay.events.push(await recipient.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 }));
    await recipient.wallet.load();
    const info = parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!;
    await s.wallet.sendNutzap(info, 21, target, '');

    // More events than fit in a page, all newer and all in the same second.
    const second = Math.floor(Date.now() / 1000) + 100;
    for (let i = 0; i < 120; i++) {
      s.relay.events.push(await s.signer.signEvent({
        kind: KIND_NUTZAP,
        content: String(i),
        tags: [['p', v.NOSTR_PUBKEY], ['u', v.MINT_2]],
        created_at: second,
      }));
    }

    expect(await recipient.wallet.claimNutzaps()).toBe(21);
  });

  it('finds an older nutzap behind two separate seconds that each hold a whole page', async () => {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    const recipient = setup({ relay: s.relay, mint: s.mint, defaultMints: [] });
    s.relay.events.push(await recipient.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 }));
    await recipient.wallet.load();
    const info = parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!;
    await s.wallet.sendNutzap(info, 21, target, '');

    const later = Math.floor(Date.now() / 1000) + 100;
    for (const second of [later + 50, later]) {
      for (let i = 0; i < 120; i++) {
        s.relay.events.push(await s.signer.signEvent({
          kind: KIND_NUTZAP,
          content: `${second}-${i}`,
          tags: [['p', v.NOSTR_PUBKEY], ['u', v.MINT_2]],
          created_at: second,
        }));
      }
    }

    expect(await recipient.wallet.claimNutzaps()).toBe(21);
  });

  it('gives up paging on a relay that keeps answering with the same page', async () => {
    const s = sender();
    const recipient = setup({ relay: s.relay, mint: s.mint });
    await recipient.wallet.load();
    for (let i = 0; i < 120; i++) {
      s.relay.events.push(await s.signer.signEvent({
        kind: KIND_NUTZAP,
        content: String(i),
        tags: [['p', v.NOSTR_PUBKEY], ['u', v.MINT_2]],
        created_at: 1765000000 + i,
      }));
    }
    s.relay.ignoresUntil = true;
    s.relay.query.mockClear();

    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(s.relay.query.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('ignores a nutzap locked to someone else or sent on a mint we did not list', async () => {
    const recipient = setup({ defaultMints: [v.MINT_2] });
    await recipient.wallet.load();
    recipient.relay.events.push(v.V9_NUTZAP);
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(recipient.mint.spent.size).toBe(0);
  });
});

describe('a request to the mint whose answer never arrived', () => {
  const MINUTE = 60 * 1000;
  const recipientInfo = () => parseNutzapInfo(v.V9_NUTZAP_INFO)!;
  const target = { pubkey: v.NOSTR_PUBKEY, event: { id: v.V9_VIDEO_ID, kind: 34236, dTag: v.V9_VIDEO_D_TAG } };
  const sender = (overrides: Parameters<typeof setup>[0] = {}) => (
    setup({ pubkey: v.SENDER_PUBKEY, signer: signerFor(v.SENDER_PRIVKEY), ...overrides })
  );
  const amounts = (proofs: WireProof[] = []) => proofs.map((proof) => proof.amount).sort((a, b) => a - b);

  /** A store whose writes can be made to fail, as blocked or full storage would. */
  function flakyStore(): WalletStore & { failWrites: boolean; failReads: boolean } {
    const inner = createMemoryWalletStore();
    const store: WalletStore & { failWrites: boolean; failReads: boolean } = {
      failWrites: false,
      failReads: false,
      read: async () => {
        if (store.failReads) throw new Error('Wallet storage is unreadable');
        return inner.read();
      },
      update: async (change) => {
        if (store.failWrites) throw new Error('Wallet storage write failed');
        return inner.update(change);
      },
    };
    return store;
  }

  async function paidDeposit(s: Setup): Promise<string> {
    await s.wallet.load();
    const deposit = await s.wallet.startDeposit(100);
    s.mint.payDeposit(deposit.quote);
    return deposit.quote;
  }

  /** A sender who has nutzapped 21 sats to a recipient that has not collected them yet. */
  async function withNutzap(): Promise<{ s: Setup; recipient: Setup }> {
    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    // The recipient owns the Vector 1 wallet.
    const recipient = setup({ relay: s.relay, mint: s.mint, defaultMints: [] });
    s.relay.events.push(await recipient.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 }));
    await recipient.wallet.load();
    const info = parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!;
    expect(await s.wallet.sendNutzap(info, 21, target, '')).toMatchObject({ status: 'paid' });
    return { s, recipient };
  }

  describe('a deposit', () => {
    it('is collected when the mint issued it and the answer was lost', async () => {
      const s = setup();
      const quote = await paidDeposit(s);
      s.mint.fault = 'answer-lost';

      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('is collected in a later session when the mint could not be asked at the time', async () => {
      const s = setup();
      const quote = await paidDeposit(s);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;

      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      // Not being able to ask is not an answer: nothing is concluded, and the request is not repeated.
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      expect(s.mint.arrived).toBe(1);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 0 });
      expect(await s.store.read()).toMatchObject({ pendingOps: [{ kind: 'deposit', quote }], deposits: [{ quote }] });

      s.mint.fault = 'none';
      s.mint.failRestore = false;
      const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
      await reloaded.wallet.load();
      expect(reloaded.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
      expect((await s.store.read()).pendingOps).toEqual([]);
      expect(s.mint.arrived).toBe(1);
    });

    it('is not asked for twice while the first request may still arrive', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = setup({ now: () => clock });
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';

      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      s.mint.fault = 'none';
      expect(await s.wallet.checkDeposit(quote)).toBe(false);
      expect(s.mint.arrived).toBe(0);
      expect((await s.store.read()).pendingOps).toHaveLength(1);

      clock += 4 * MINUTE;
      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.mint.arrived).toBe(1);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('is collected when the first request reaches the mint late', async () => {
      const s = setup();
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      s.mint.fault = 'none';

      // The request the wallet gave up on is carried out after all.
      const [operation] = (await s.store.read()).pendingOps;
      (operation.outputs.keep as Array<{ secret: string }>).forEach((output) => s.mint.signed.add(output.secret));
      s.mint.deposits.get(quote)!.state = 'ISSUED';

      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
    });

    it('still waits for a request that took minutes to fail', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = setup({ now: () => clock });
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';
      // The request hangs for five minutes before the connection gives up.
      s.mint.inTransit = () => {
        clock += 5 * MINUTE;
      };
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      s.mint.inTransit = undefined;
      s.mint.fault = 'none';

      // The wait for a late arrival starts now, not when the request was made.
      const [operation] = (await s.store.read()).pendingOps;
      expect(operation).toMatchObject({ kind: 'deposit', quote });
      expect(await s.wallet.checkDeposit(quote)).toBe(false);
      expect(s.mint.arrived).toBe(0);

      s.mint.land(operation);
      s.mint.deposits.get(quote)!.state = 'ISSUED';
      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
    });

    it('is collected when the mint acted and a repeat of the request was refused', async () => {
      const s = setup();
      const quote = await paidDeposit(s);
      // The library re-sends a request whose answer was lost; the mint refuses the copy.
      s.mint.fault = 'acted-then-refused';

      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it.each(['code', 'wording'] as const)(
      'does not take "still working on it" for a refusal (told by %s)',
      async (busyBy) => {
        const s = setup();
        const quote = await paidDeposit(s);
        s.mint.fault = 'busy';
        s.mint.busyBy = busyBy;
        await expect(s.wallet.checkDeposit(quote)).rejects.toThrow();
        s.mint.fault = 'none';

        // The record stays: an earlier copy of the request may be the one in progress.
        const [operation] = (await s.store.read()).pendingOps;
        expect(operation).toMatchObject({ kind: 'deposit', quote });

        s.mint.land(operation);
        s.mint.deposits.get(quote)!.state = 'ISSUED';
        expect(await s.wallet.checkDeposit(quote)).toBe(true);
        expect(s.wallet.getSnapshot().total).toBe(100);
      },
    );

    it('is collected when a request the wallet had stopped waiting for is carried out after all', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = setup({ now: () => clock });
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      const [operation] = (await s.store.read()).pendingOps;

      // The wait runs out, and a second request is lost on the way as well.
      clock += 10 * MINUTE;
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      expect((await s.store.read()).pendingOps).toHaveLength(2);

      // Then the first request reaches the mint. Its record is still there to rebuild from.
      s.mint.fault = 'none';
      s.mint.land(operation);
      s.mint.deposits.get(quote)!.state = 'ISSUED';
      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('keeps every request made for it on record until the deposit is in, then forgets them all', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = setup({ now: () => clock });
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');

      clock += 4 * MINUTE;
      s.mint.fault = 'none';
      s.mint.inTransit = () => {
        // The first request's record is still held while the second is on its way.
        expect(s.wallet.getSnapshot().deposits).toHaveLength(1);
      };
      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.mint.arrived).toBe(1);
      expect(await s.store.read()).toMatchObject({ pendingOps: [], deposits: [] });
      expect(s.wallet.getSnapshot().total).toBe(100);
    });

    it('is not lost when the old request lands between the wallet\'s two questions to the mint', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = setup({ now: () => clock });
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      const [first] = (await s.store.read()).pendingOps;
      // The wait for the first request runs out and a second is lost as well.
      clock += 4 * MINUTE;
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      s.mint.fault = 'none';

      // The mint answers "paid", and the first request is carried out before the wallet has acted on that.
      s.mint.afterDepositState = () => {
        s.mint.afterDepositState = undefined;
        s.mint.land(first);
        s.mint.deposits.get(quote)!.state = 'ISSUED';
      };
      expect(await s.wallet.checkDeposit(quote)).toBe(false);
      expect((await s.store.read()).deposits).toHaveLength(1);

      // Next time the mint says "issued", and the request that holds the ecash is still on record.
      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('is not lost when a request still within its wait lands just after the mint was asked about it', async () => {
      const s = setup();
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      const [operation] = (await s.store.read()).pendingOps;
      s.mint.fault = 'none';

      // The mint answers "nothing signed", and the request is carried out before the wallet's next question.
      s.mint.afterRestore = () => {
        s.mint.afterRestore = undefined;
        s.mint.land(operation);
        s.mint.deposits.get(quote)!.state = 'ISSUED';
      };
      expect(await s.wallet.checkDeposit(quote)).toBe(false);
      expect(await s.store.read()).toMatchObject({ deposits: [{ quote }], pendingOps: [{ id: operation.id }] });

      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
    });

    it('is collected from the request that holds it even when another request for it can never be answered for', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = setup({ now: () => clock });
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      clock += 4 * MINUTE;
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      s.mint.fault = 'none';
      const [first, second] = (await s.store.read()).pendingOps;

      // The first can never be answered for; the second is the one the mint carried out.
      (first.outputs.keep as Array<{ secret: string }>).forEach((output) => s.mint.unanswerable.add(output.secret));
      s.mint.land(second);
      s.mint.deposits.get(quote)!.state = 'ISSUED';

      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
    });

    it('keeps an issued deposit on record while one of its requests cannot be answered for and none has the ecash', async () => {
      const s = setup();
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      s.mint.fault = 'none';
      const [operation] = (await s.store.read()).pendingOps;
      (operation.outputs.keep as Array<{ secret: string }>).forEach((output) => s.mint.unanswerable.add(output.secret));
      s.mint.deposits.get(quote)!.state = 'ISSUED';

      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Keyset has no keys loaded');
      expect(await s.store.read()).toMatchObject({ deposits: [{ quote }], pendingOps: [{ id: operation.id }] });
    });

    it('does not keep asking about a request whose wait is over while the quote is still unissued', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = setup({ now: () => clock });
      const quote = await paidDeposit(s);
      s.mint.fault = 'dropped';
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      clock += 4 * MINUTE;
      // A second request is lost too, leaving one record whose wait is over and one still waiting.
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');
      expect((await s.store.read()).pendingOps.map((operation) => !!operation.stale)).toEqual([true, false]);

      // Each check asks about the one still waiting, and a load does not ask about the other either.
      s.mint.restoreCalls = 0;
      expect(await s.wallet.checkDeposit(quote)).toBe(false);
      expect(s.mint.restoreCalls).toBe(1);
      s.mint.payDeposit(quote);
      s.mint.restoreCalls = 0;
      await s.wallet.refresh();
      expect(s.mint.restoreCalls).toBe(2); // the waiting one twice: in the pass over all records, and for the deposit
    });

    it('checks and hides the deposit at the mint named when two mints share a quote ID', async () => {
      const s = setup({ defaultMints: [MINT, v.MINT_2] });
      const quote = await paidDeposit(s);
      const other = { mint: v.MINT_2, quote, request: 'lnbc-other', amount: 100, createdAt: Math.floor(Date.now() / 1000) };
      await s.store.update((state) => {
        state.deposits.unshift(other);
      });

      await s.wallet.dismissDeposit(quote, MINT);
      expect((await s.store.read()).deposits.map((deposit) => [deposit.mint, !!deposit.hidden])).toEqual([[v.MINT_2, false], [MINT, true]]);

      expect(await s.wallet.checkDeposit(quote, MINT)).toBe(true);
      expect(s.wallet.getSnapshot().balances).toMatchObject({ [MINT]: 100, [v.MINT_2]: 0 });
      expect((await s.store.read()).deposits).toEqual([other]);
    });

    it('leaves another mint\'s deposit alone when the two share a quote ID', async () => {
      const s = setup();
      const quote = await paidDeposit(s);
      const other = { mint: v.MINT_2, quote, request: 'lnbc-other', amount: 7, createdAt: Math.floor(Date.now() / 1000) };
      await s.store.update((state) => {
        state.deposits.push(other);
      });

      expect(await s.wallet.checkDeposit(quote, MINT)).toBe(true);
      expect((await s.store.read()).deposits).toEqual([other]);
    });

    it('is not requested at all when the request cannot be recorded first', async () => {
      const store = flakyStore();
      const s = setup({ store });
      const quote = await paidDeposit(s);
      store.failWrites = true;

      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Wallet storage write failed');
      expect(s.mint.arrived).toBe(0);
      expect(s.mint.deposits.get(quote)!.state).toBe('PAID');

      store.failWrites = false;
      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot().total).toBe(100);
    });

    it('is not touched by a record for the same quote ID at another mint', async () => {
      const s = setup();
      await s.wallet.load();
      const deposit = await s.wallet.startDeposit(100);
      // Quote IDs are chosen by each mint, so two mints can hand out the same one.
      await s.store.update((state) => {
        state.pendingOps.push({
          id: 'other-mint-request',
          kind: 'deposit',
          mint: v.MINT_2,
          quote: deposit.quote,
          outputs: { keep: [{ amount: 5, secret: 'issued-by-the-other-mint' }], send: [] },
          spends: [],
          createdAt: Math.floor(Date.now() / 1000),
        });
      });
      s.mint.signed.add('issued-by-the-other-mint');

      // Not this deposit's request: checking the deposit leaves it alone.
      expect(await s.wallet.checkDeposit(deposit.quote)).toBe(false);
      expect((await s.store.read()).pendingOps).toHaveLength(1);

      // Settling it brings in the other mint's ecash and keeps this deposit on record.
      await s.wallet.refresh();
      expect(await s.store.read()).toMatchObject({ pendingOps: [], deposits: [{ quote: deposit.quote, mint: MINT }] });
      expect(s.wallet.getSnapshot().balances[v.MINT_2]).toBe(5);

      s.mint.payDeposit(deposit.quote);
      expect(await s.wallet.checkDeposit(deposit.quote)).toBe(true);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 105, deposits: [] });
    });

    it('keeps a record for as long as the mint cannot be asked, and settles it when it can', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = setup({ now: () => clock });
      const quote = await paidDeposit(s);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      await expect(s.wallet.checkDeposit(quote)).rejects.toThrow('Failed to fetch');

      clock += 90 * 24 * 60 * MINUTE;
      await s.wallet.refresh();
      expect((await s.store.read()).pendingOps).toHaveLength(1);

      s.mint.failRestore = false;
      await s.wallet.refresh();
      expect((await s.store.read()).pendingOps).toEqual([]);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 100, deposits: [] });
    });
  });

  describe('a swap before a payment', () => {
    it('leaves the balance exact when it went through and the answer was lost', async () => {
      const s = setup();
      await s.wallet.load();
      await fund(s, 50);
      await fund(s, 30);
      s.mint.fault = 'answer-lost';

      // 20 sats + 2 reserved for fees comes out of the 50; the 30 is not part of the swap.
      expect(await s.wallet.payInvoice('lnbc:20')).toMatchObject({ status: 'failed', reason: 'insufficient-balance' });
      const state = await s.store.read();
      expect(amounts(state.proofs[MINT])).toEqual([22, 28, 30]);
      expect(await s.mint.checkStates(MINT, state.proofs[MINT])).toEqual(['UNSPENT', 'UNSPENT', 'UNSPENT']);
      expect(state).toMatchObject({ pendingOps: [], pendingMelts: [] });
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 80, pendingTotal: 0 });

      s.mint.fault = 'none';
      expect(await s.wallet.payInvoice('lnbc:20')).toEqual({ status: 'paid', spent: 21 });
      expect(s.wallet.getSnapshot().total).toBe(59);
    });

    it('publishes ecash recovered immediately when the Lightning payment cannot proceed', async () => {
      const s = setup();
      await s.wallet.load();
      await fund(s, 50);
      await idle(s.wallet);
      const [before] = s.relay.ofKind(KIND_TOKEN);
      s.mint.fault = 'answer-lost';

      expect(await s.wallet.payInvoice('lnbc:20')).toMatchObject({ status: 'failed' });
      await idle(s.wallet);

      const [after] = s.relay.ofKind(KIND_TOKEN);
      expect(after.id).not.toBe(before.id);
      const content = parseTokenContent(await decrypt(s.signer, after.content))!;
      expect(content.del).toEqual([before.id]);
      expect(sumProofs(content.proofs)).toBe(50);
    });

    it('leaves the ecash untouched when it never reached the mint', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = setup({ now: () => clock });
      await s.wallet.load();
      await fund(s, 50);
      await fund(s, 30);
      s.mint.fault = 'dropped';

      expect(await s.wallet.payInvoice('lnbc:20')).toMatchObject({ status: 'failed' });
      expect(amounts((await s.store.read()).proofs[MINT])).toEqual([30, 50]);
      expect((await s.store.read()).pendingOps).toMatchObject([{ kind: 'split' }]);
      // Only a nutzap's own request counts as an undelivered nutzap.
      expect(s.wallet.getSnapshot().undeliveredNutzaps).toBe(0);

      s.mint.fault = 'none';
      clock += 4 * MINUTE;
      await s.wallet.refresh();
      expect((await s.store.read()).pendingOps).toEqual([]);
      expect(s.wallet.getSnapshot().total).toBe(80);
    });

    it('asks a mint that is down twice in a pass, not once for every record, and still settles the rest', async () => {
      const s = setup({ defaultMints: [MINT, v.MINT_2] });
      await s.wallet.load();
      const record = (id: string, mint: string, secret: string) => ({
        id,
        kind: 'split' as const,
        mint,
        outputs: { keep: [{ amount: 5, secret }], send: [] },
        spends: [],
        createdAt: Math.floor(Date.now() / 1000),
      });
      await s.store.update((state) => {
        for (let i = 0; i < 6; i++) state.pendingOps.push(record(`down-${i}`, v.MINT_2, `down-secret-${i}`));
        state.pendingOps.push(record('up', MINT, 'up-secret'));
      });
      s.mint.signed.add('up-secret');
      s.mint.restoreDownAt.add(v.MINT_2);
      s.mint.restoreCalls = 0;

      await s.wallet.refresh();
      expect(s.mint.restoreCalls).toBe(3);
      expect(s.wallet.getSnapshot().balances[MINT]).toBe(5);
      expect((await s.store.read()).pendingOps.map((operation) => operation.mint)).toEqual(Array(6).fill(v.MINT_2));

      s.mint.restoreDownAt.clear();
      s.mint.signed.add('down-secret-5');
      await s.wallet.refresh();
      expect(s.wallet.getSnapshot().balances[v.MINT_2]).toBe(5);
    });

    it('does not let records that can never be settled use up the attempts of a mint that is answering', async () => {
      const s = setup();
      await s.wallet.load();
      await s.store.update((state) => {
        for (const secret of ['bad-1', 'bad-2', 'bad-3', 'good']) {
          state.pendingOps.push({
            id: secret,
            kind: 'split',
            mint: MINT,
            outputs: { keep: [{ amount: 5, secret }], send: [] },
            spends: [],
            createdAt: Math.floor(Date.now() / 1000),
          });
        }
      });
      s.mint.unanswerable.add('bad-1').add('bad-2').add('bad-3');
      s.mint.signed.add('good');

      await s.wallet.refresh();
      expect(s.wallet.getSnapshot().total).toBe(5);
      expect((await s.store.read()).pendingOps.map((operation) => operation.id)).toEqual(['bad-1', 'bad-2', 'bad-3']);
    });

    it('drops ecash another device has spent when the swap is refused for it', async () => {
      const s = setup();
      await s.wallet.load();
      await fund(s, 50);
      const [held] = (await s.store.read()).proofs[MINT];
      s.mint.spent.add(held.secret);

      expect(await s.wallet.payInvoice('lnbc:20')).toMatchObject({ status: 'failed' });
      expect(s.wallet.getSnapshot().total).toBe(0);
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('publishes the recovered ecash to the relay once it is settled', async () => {
      const s = setup();
      await s.wallet.load();
      await fund(s, 50);
      await fund(s, 30);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      expect(await s.wallet.payInvoice('lnbc:20')).toMatchObject({ status: 'failed' });
      // The spent input is gone and what replaced it is not known yet.
      expect(s.wallet.getSnapshot().total).toBe(30);

      s.mint.fault = 'none';
      s.mint.failRestore = false;
      await s.wallet.refresh();
      await idle(s.wallet);
      expect(s.wallet.getSnapshot().total).toBe(80);

      const published: string[] = [];
      for (const event of s.relay.ofKind(KIND_TOKEN)) {
        published.push(...parseTokenContent(await decrypt(s.signer, event.content))!.proofs.map((proof) => proof.secret));
      }
      expect(published.sort()).toEqual((await s.store.read()).proofs[MINT].map((proof) => proof.secret).sort());
    });
  });

  describe('a nutzap being sent', () => {
    it('is never reported as failed while its request may still reach the mint', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'dropped';

      // "Failed" would send the caller off to pay over Lightning as well.
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, 'Nice loop!')).toEqual({ status: 'unknown', reason: 'payment-pending' });
      expect(s.wallet.getSnapshot().total).toBe(100);
      const [operation] = (await s.store.read()).pendingOps;
      expect(operation).toMatchObject({ kind: 'lock' });

      // The request reaches the mint after all.
      s.mint.fault = 'none';
      s.mint.land(operation);
      await s.wallet.refresh();
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 0 });
    });

    it('is forgotten, with the funds untouched, when its request never reaches the mint', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = sender({ now: () => clock });
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'dropped';
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });

      s.mint.fault = 'none';
      clock += 4 * MINUTE;
      await s.wallet.refresh();
      expect((await s.store.read()).pendingOps).toEqual([]);
      expect(s.relay.ofKind(KIND_NUTZAP)).toEqual([]);
      expect(s.wallet.getSnapshot().total).toBe(100);
    });

    it('is not sent a second time to the same target while the first is unresolved', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'dropped';
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });

      s.mint.fault = 'none';
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({ status: 'unknown', reason: 'payment-pending' });
      expect(s.mint.arrived).toBe(1); // the deposit that funded the wallet, and nothing since
      expect((await s.store.read()).pendingOps).toHaveLength(1);

      // A different target is not held up.
      const other = { pubkey: v.NOSTR_PUBKEY };
      expect(await s.wallet.sendNutzap(recipientInfo(), 5, other, '')).toEqual({ status: 'paid', spent: 5 });
    });

    it('delivers the first attempt instead of sending a second when the first turns out to have gone through', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });

      s.mint.fault = 'none';
      s.mint.failRestore = false;
      // Asked for 50 this time; what went out is the 21 of the first attempt, and the answer says so.
      expect(await s.wallet.sendNutzap(recipientInfo(), 50, target, '')).toEqual({ status: 'paid', delivered: 21 });
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
      expect(s.wallet.getSnapshot().total).toBe(79);
    });

    it('is not acted on from an answer that covers only part of the request', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      // Asked while the request was landing: the mint reports the locked ecash and not yet the change.
      s.mint.restoresOnlySend = true;

      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({ status: 'unknown', reason: 'payment-pending' });
      expect(s.relay.ofKind(KIND_NUTZAP)).toEqual([]);
      expect((await s.store.read()).pendingOps).toHaveLength(1);

      s.mint.fault = 'none';
      s.mint.restoresOnlySend = false;
      await s.wallet.refresh();
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
      // The change is not lost: 100 less the 21 sent.
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 0 });
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('holds up any other way of paying the same target, even when the balance no longer covers a nutzap', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      expect(await s.wallet.sendNutzap(recipientInfo(), 60, target, '')).toMatchObject({ status: 'unknown' });

      // The ecash the nutzap took is gone from the balance, so the wallet could not send another.
      s.mint.fault = 'none';
      expect(s.wallet.canNutzap(recipientInfo(), 60)).toBe(false);
      expect(s.wallet.getSnapshot().undeliveredNutzaps).toBe(1);
      const before = s.mint.arrived;
      expect(await s.wallet.settleEarlierNutzap(target)).toEqual({ status: 'unknown', reason: 'payment-pending' });
      expect(await s.wallet.sendNutzap(recipientInfo(), 60, target, '')).toEqual({ status: 'unknown', reason: 'payment-pending' });
      expect(s.mint.arrived).toBe(before);

      // Someone else, or the same person for another video, is not held up.
      expect(await s.wallet.settleEarlierNutzap({ pubkey: v.SENDER_PUBKEY, event: target.event })).toBeNull();
      expect(await s.wallet.settleEarlierNutzap({ pubkey: target.pubkey })).toBeNull();

      // Once the mint can say, the nutzap that went through is delivered, and reported for what it was.
      s.mint.failRestore = false;
      expect(await s.wallet.settleEarlierNutzap(target)).toEqual({ status: 'paid', delivered: 60 });
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
      expect(await s.wallet.settleEarlierNutzap(target)).toBeNull();
    });

    it('holds the target while a signed nutzap has not reached a relay, and delivers that one when it can', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.relay.rejectedKinds.add(KIND_NUTZAP);
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown', reason: 'delivery-pending' });
      expect((await s.store.read()).outbox).toHaveLength(1);
      const before = s.mint.arrived;

      // A second tap does not lock a second nutzap.
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({ status: 'unknown', reason: 'delivery-pending', delivered: 21 });
      expect(await s.wallet.settleEarlierNutzap(target)).toEqual({ status: 'unknown', reason: 'delivery-pending', delivered: 21 });
      expect(s.mint.arrived).toBe(before);
      expect((await s.store.read()).outbox).toHaveLength(1);
      expect(s.wallet.getSnapshot().total).toBe(79);

      s.relay.rejectedKinds.clear();
      expect(await s.wallet.settleEarlierNutzap(target)).toEqual({ status: 'paid', delivered: 21 });
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
      expect(await s.wallet.settleEarlierNutzap(target)).toBeNull();
    });

    it('treats an edited video as the same target, and another video or creator as a different one', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.relay.rejectedKinds.add(KIND_NUTZAP);
      await s.wallet.sendNutzap(recipientInfo(), 21, target, '');

      // An edit gives a video a new event ID; its address stays the same.
      const edited = { pubkey: target.pubkey, event: { ...target.event, id: 'ee'.repeat(32) } };
      expect(await s.wallet.settleEarlierNutzap(edited)).toMatchObject({ status: 'unknown' });

      const anotherVideo = { pubkey: target.pubkey, event: { ...target.event, id: 'dd'.repeat(32), dTag: 'another-video' } };
      expect(await s.wallet.settleEarlierNutzap(anotherVideo)).toBeNull();
      expect(await s.wallet.settleEarlierNutzap({ pubkey: target.pubkey })).toBeNull();
      expect(await s.wallet.settleEarlierNutzap({ pubkey: v.SENDER_PUBKEY, event: target.event })).toBeNull();
    });

    it('answers at once, without waiting for the wallet\'s turn, when nothing is in the way', async () => {
      const s = sender();
      await s.wallet.load();
      const deposit = await s.wallet.startDeposit(100);
      // A slow mint keeps the wallet busy.
      let release!: () => void;
      s.mint.holdDepositState = new Promise((resolve) => {
        release = resolve;
      });
      const busy = s.wallet.checkDeposit(deposit.quote);

      expect(await s.wallet.settleEarlierNutzap(target)).toBeNull();

      release();
      expect(await busy).toBe(false);
    });

    it('goes by what is on record, and takes nothing as in the way when the record cannot be read', async () => {
      const store = flakyStore();
      const s = sender({ store });
      await s.wallet.load();
      store.failReads = true;
      expect(await s.wallet.settleEarlierNutzap(target)).toBeNull();
    });

    it('reports an earlier nutzap as paid when the recipient has already collected it', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      await s.wallet.sendNutzap(recipientInfo(), 21, target, '');
      const [operation] = (await s.store.read()).pendingOps;
      (operation.outputs.send as Array<{ secret: string }>).forEach((output) => s.mint.spent.add(output.secret));
      s.mint.fault = 'none';
      s.mint.failRestore = false;

      expect(await s.wallet.settleEarlierNutzap(target)).toEqual({ status: 'paid' });
      expect(s.relay.ofKind(KIND_NUTZAP)).toEqual([]);
    });

    it('says so when an earlier nutzap that went through still cannot be delivered', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      await s.wallet.sendNutzap(recipientInfo(), 21, target, '');

      s.mint.fault = 'none';
      s.mint.failRestore = false;
      s.relay.rejectedKinds.add(KIND_NUTZAP);
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({
        status: 'unknown',
        reason: 'delivery-pending',
        delivered: 21,
      });
      expect(s.mint.arrived).toBe(2); // the funding deposit and the first lock; no second lock
    });

    it('stops holding the target up after an hour when the mint still cannot be asked', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const s = sender({ now: () => clock });
      await s.wallet.load();
      await fund(s, 100);
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });
      s.mint.fault = 'none';

      clock += 30 * MINUTE;
      expect(await s.wallet.settleEarlierNutzap(target)).toEqual({ status: 'unknown', reason: 'payment-pending' });

      clock += 31 * MINUTE;
      expect(await s.wallet.settleEarlierNutzap(target)).toBeNull();
      // The record is kept all the same: the first nutzap is delivered if the mint ever answers.
      expect((await s.store.read()).pendingOps).toHaveLength(1);
      s.mint.failRestore = false;
      await s.wallet.refresh();
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
    });

    it('delivers a nutzap that is locked and waiting to be announced, instead of locking a second', async () => {
      const base = signerFor(v.SENDER_PRIVKEY);
      let refuseNutzaps = true;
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
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown', reason: 'delivery-pending' });

      // It answers for its own target only.
      expect(await s.wallet.settleEarlierNutzap({ pubkey: v.SENDER_PUBKEY })).toBeNull();

      refuseNutzaps = false;
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({ status: 'paid', delivered: 21 });
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 0 });
    });

    it('does not answer for one target with a nutzap that is queued for another', async () => {
      const base = signerFor(v.SENDER_PRIVKEY);
      const signer: NostrSigner = {
        getPublicKey: () => base.getPublicKey(),
        nip44: base.nip44,
        signEvent: (event) => (event.kind === KIND_NUTZAP ? Promise.reject(new Error('Request timeout')) : base.signEvent(event)),
      };
      const s = sender({ signer });
      await s.wallet.load();
      await fund(s, 100);
      // One nutzap is locked and waiting for a signature.
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown', reason: 'delivery-pending' });
      // Another, for a different video, has a locking request that was never heard back from.
      const other = { pubkey: v.NOSTR_PUBKEY, event: { id: 'cc'.repeat(32), kind: 34236, dTag: 'another-video' } };
      s.mint.fault = 'dropped';
      expect(await s.wallet.sendNutzap(recipientInfo(), 5, other, '')).toEqual({ status: 'unknown', reason: 'payment-pending' });
      s.mint.fault = 'none';

      // Asked about the second, the wallet answers about the second.
      expect(await s.wallet.settleEarlierNutzap(other)).toEqual({ status: 'unknown', reason: 'payment-pending' });
    });

    it('is delivered on the next load when the mint could not be asked at the time', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });

      s.mint.fault = 'none';
      s.mint.failRestore = false;
      const reloaded = sender({ relay: s.relay, mint: s.mint, store: s.store });
      await reloaded.wallet.load();
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
      expect(reloaded.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 0 });
    });

    it('is delivered when the locking swap went through and the answer was lost', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';

      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, 'Nice loop!')).toEqual({ status: 'paid', spent: 21 });
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 0 });
      expect((await s.store.read()).pendingOps).toEqual([]);

      const nutzaps = s.relay.ofKind(KIND_NUTZAP);
      expect(nutzaps).toHaveLength(1);
      const proof = JSON.parse(nutzaps[0].tags.find((tag) => tag[0] === 'proof')![1]);
      expect(proof).toMatchObject({ amount: 21, dleq: { e: 'aa', s: 'bb', r: 'cc' } });
      expect(lockedXOnlyKey(proof.secret)).toBe(v.WALLET_XONLY_ODD);
    });

    it('is delivered later when the mint could not be asked at the time', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;

      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, 'Nice loop!')).toEqual({ status: 'unknown', reason: 'payment-pending' });
      expect(s.relay.ofKind(KIND_NUTZAP)).toEqual([]);
      expect(s.wallet.getSnapshot().total).toBe(0);
      expect((await s.store.read()).pendingOps).toMatchObject([{ kind: 'lock' }]);

      s.mint.fault = 'none';
      s.mint.failRestore = false;
      await s.wallet.refresh();
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 0 });
      expect((await s.store.read()).pendingOps).toEqual([]);
      const nutzaps = s.relay.ofKind(KIND_NUTZAP);
      expect(nutzaps).toHaveLength(1);
      expect(nutzaps[0].content).toBe('Nice loop!');
      expect(JSON.parse(nutzaps[0].tags.find((tag) => tag[0] === 'proof')![1]).amount).toBe(21);
    });

    it('does not announce locked ecash the recipient has already collected', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      await s.wallet.sendNutzap(recipientInfo(), 21, target, '');

      const [operation] = (await s.store.read()).pendingOps;
      (operation.outputs.send as Array<{ secret: string }>).forEach((output) => s.mint.spent.add(output.secret));
      s.mint.fault = 'none';
      s.mint.failRestore = false;
      await s.wallet.refresh();

      expect(s.relay.ofKind(KIND_NUTZAP)).toEqual([]);
      expect(s.wallet.getSnapshot()).toMatchObject({ total: 79, undeliveredNutzaps: 0 });
    });
  });

  describe('a nutzap being collected', () => {
    it('is collected when the answer was lost, not written off as already spent', async () => {
      const { s, recipient } = await withNutzap();
      s.mint.fault = 'answer-lost';

      expect(await recipient.wallet.claimNutzaps()).toBe(21);
      expect(recipient.wallet.getSnapshot().total).toBe(21);
      expect((await recipient.store.read()).pendingOps).toEqual([]);

      s.mint.fault = 'none';
      expect(await recipient.wallet.claimNutzaps()).toBe(0);
      expect(recipient.wallet.getSnapshot().total).toBe(21);
    });

    it('is collected on a later pass when the mint could not be asked at the time', async () => {
      const { s, recipient } = await withNutzap();
      const before = s.mint.arrived;
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;

      expect(await recipient.wallet.claimNutzaps()).toBe(0);
      s.mint.fault = 'none';
      // Asking the mint to swap it again would be told "already spent" and write it off.
      expect(await recipient.wallet.claimNutzaps()).toBe(0);
      expect(s.mint.arrived).toBe(before + 1);
      expect(await recipient.store.read()).toMatchObject({ pendingOps: [{ kind: 'receive' }], redeemedNutzaps: [] });

      s.mint.failRestore = false;
      expect(await recipient.wallet.claimNutzaps()).toBe(21);
      expect(recipient.wallet.getSnapshot().total).toBe(21);
      expect((await recipient.store.read()).pendingOps).toEqual([]);
    });

    it('is collected when the mint acted and a repeat of the request was refused as already spent', async () => {
      const { s, recipient } = await withNutzap();
      s.mint.fault = 'acted-then-refused';

      expect(await recipient.wallet.claimNutzaps()).toBe(21);
      expect(recipient.wallet.getSnapshot().total).toBe(21);
      expect((await recipient.store.read()).pendingOps).toEqual([]);
    });

    it('tries a mint that does not answer twice in a pass, not once for every nutzap waiting there', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      const recipient = setup({ relay: s.relay, mint: s.mint, defaultMints: [] });
      s.relay.events.push(await recipient.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 }));
      await recipient.wallet.load();
      const info = parseNutzapInfo(s.relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!;
      for (let i = 0; i < 6; i++) {
        expect(await s.wallet.sendNutzap(info, 5, { pubkey: v.NOSTR_PUBKEY, event: { id: `${i}`.repeat(64), kind: 34236, dTag: `video-${i}` } }, '')).toMatchObject({ status: 'paid' });
      }

      s.mint.restoreDownAt.add(MINT);
      s.mint.verifyCalls = 0;
      expect(await recipient.wallet.claimNutzaps()).toBe(0);
      expect(s.mint.verifyCalls).toBe(2);

      s.mint.restoreDownAt.clear();
      expect(await recipient.wallet.claimNutzaps()).toBe(30);
    });

    it('is not held up by other nutzaps the wallet cannot process, or by collections that can never be settled', async () => {
      const { s, recipient } = await withNutzap();
      const [real] = s.relay.ofKind(KIND_NUTZAP);
      const proof = JSON.parse(real.tags.find((tag) => tag[0] === 'proof')![1]);

      // Three newer events that pass every check this wallet makes and then fail inside the library.
      for (let i = 0; i < 3; i++) {
        const secret = proof.secret.replace(/"nonce":"\d+"/, `"nonce":"${String(900 + i).padStart(64, '0')}"`);
        s.mint.unprocessable.add(secret);
        s.relay.events.push(await s.signer.signEvent({
          kind: KIND_NUTZAP,
          content: '',
          tags: real.tags.map((tag) => (tag[0] === 'proof' ? ['proof', JSON.stringify({ ...proof, secret })] : tag)),
          created_at: real.created_at + 600 + i,
        }));
      }
      // And three collections left on record that the mint can never answer for.
      await recipient.store.update((state) => {
        for (const secret of ['stuck-1', 'stuck-2', 'stuck-3']) {
          state.pendingOps.push({
            id: secret,
            kind: 'receive',
            mint: MINT,
            outputs: { keep: [{ amount: 5, secret }], send: [] },
            spends: [],
            createdAt: Math.floor(Date.now() / 1000),
            nutzapId: secret.padEnd(64, '0'),
          });
          s.mint.unanswerable.add(secret);
        }
      });

      // None of that says the mint is down, so the real nutzap behind them is still collected.
      expect(await recipient.wallet.claimNutzaps()).toBe(21);
      expect(recipient.wallet.getSnapshot().total).toBe(21);
    });

    it('leaves no record behind when the mint refuses it, however often it is tried', async () => {
      const { s, recipient } = await withNutzap();
      s.mint.fault = 'refused';

      expect(await recipient.wallet.claimNutzaps()).toBe(0);
      expect(await recipient.wallet.claimNutzaps()).toBe(0);
      expect(await recipient.store.read()).toMatchObject({ pendingOps: [], redeemedNutzaps: [] });

      // Collected by another device in the meantime.
      s.mint.fault = 'none';
      const [nutzap] = s.relay.ofKind(KIND_NUTZAP);
      s.mint.spent.add(JSON.parse(nutzap.tags.find((tag) => tag[0] === 'proof')![1]).secret);
      expect(await recipient.wallet.claimNutzaps()).toBe(0);
      expect(await recipient.store.read()).toMatchObject({ pendingOps: [], redeemedNutzaps: [nutzap.id] });
      expect(recipient.wallet.getSnapshot().total).toBe(0);
    });
  });
});
