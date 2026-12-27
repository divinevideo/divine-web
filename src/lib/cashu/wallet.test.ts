import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NostrFilter, type NostrSigner } from '@nostrify/nostrify';
import { hexToBytes } from '@noble/hashes/utils';

import { lockedXOnlyKey, walletPubkeyXOnly } from './keys';
import { createLightningAddressApi, LightningAddressError, type LightningAddressApi, type LightningQuote, type LightningQuoteRef, type LightningRegistration, type RegisterOutcome } from './lightningAddress';
import { MintRefusedError, MintUnreachableError, UnsupportedMintError, type BeforeSend, type DepositStatus, type MeltResult, type MintOps, type ProofState, type QuoteState, type SavedOutputs } from './mint';
import { KIND_NUTZAP, KIND_NUTZAP_INFO, KIND_TOKEN, KIND_WALLET, encodeWalletContent, parseTokenContent, parseWalletContent, sumProofs, type WireProof } from './nip60';
import { parseNutzapInfo } from './nip61';
import * as v from './testVectors';
import { CashuWallet, type CashuWalletDeps, type WalletNostrClient } from './wallet';
import { retractNutzapInfo } from './nutzapRetraction';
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
  readonly deposits = new Map<string, { amount: number; state: QuoteState; hasIssuance?: boolean; updatedAt?: number; lockXOnly?: string; expiry?: number }>();
  /** Mint URLs asked about a deposit quote, in order. */
  readonly depositChecks: string[] = [];
  failDepositChecks = false;
  /** Called as each question about a deposit quote arrives, with how many have been asked. */
  onDepositCheck: (count: number) => void = () => {};
  /** Called when a payment reaches the mint; the payment waits for it. */
  onMelt: () => void | Promise<void> = () => {};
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
  inTransit?: () => void | Promise<void>;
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

  output(amount: number, secret = `secret-${++this.counter}`): FakeOutput {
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
    await this.inTransit?.();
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

  /** A quote created by someone else and locked to a wallet key, as the Lightning address server makes them. */
  lockedQuote(quote: string, amount: number, lockXOnly: string, state: QuoteState = 'PAID', expiry?: number): void {
    this.deposits.set(quote, { amount, state, lockXOnly, expiry });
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

  async getDeposit(mint: string, quote: string): Promise<DepositStatus> {
    await this.holdDepositState;
    this.depositChecks.push(mint);
    this.onDepositCheck(this.depositChecks.length);
    if (this.failDepositChecks) throw new MintUnreachableError('Failed to fetch');
    const deposit = this.deposits.get(quote);
    if (!deposit) throw new Error('quote not found');
    const snapshot = { ...deposit };
    this.afterDepositState?.();
    return snapshot;
  }

  async mintDeposit(
    _mint: string,
    amount: number,
    quote: string,
    options: { beforeSend?: BeforeSend; privkey?: string } = {},
  ) {
    const deposit = this.deposits.get(quote)!;
    const { keep } = await this.request([], { keep: [this.output(amount)], send: [] }, options.beforeSend, () => {
      if (deposit.lockXOnly && (!options.privkey || walletPubkeyXOnly(options.privkey) !== deposit.lockXOnly)) {
        throw new MintRefusedError('Signature missing or invalid');
      }
      // 20002: the quote was already issued.
      if (deposit.state !== 'PAID') throw new MintRefusedError(`Quote is ${deposit.state}`, deposit.state === 'ISSUED' ? 20002 : undefined);
      if (amount !== deposit.amount) throw new MintRefusedError('Outputs do not match the quote amount');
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
    await this.onMelt();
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
    if (relayUrl === RELAY) {
      const seen = new Map<string, NostrEvent>();
      for (const filter of filters) {
        const matched = this.match([filter])
          .filter((event) => this.ignoresUntil || filter.until === undefined || event.created_at <= filter.until)
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, filter.limit ?? Infinity);
        for (const event of matched) seen.set(event.id, event);
      }
      return [...seen.values()];
    }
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

/** An in-memory Lightning address server: one registration and a list of unreported quotes. */
class FakeLightningServer implements LightningAddressApi {
  registration: LightningRegistration | null = null;
  allowedMints = [MINT];
  hasUsername = true;
  enabled = true;
  quotes: LightningQuote[] = [];
  reported: LightningQuoteRef[] = [];
  pageSize = 200;
  failReports = false;
  failRegistrationRead = false;
  /** Fail every list request after this many have been answered. */
  failListAfter = Infinity;
  /** Refuse any list request that carries a cursor, as the server does for one it cannot read. */
  refuseCursors = false;
  readonly calls: string[] = [];
  /** Runs when a report arrives, before it is recorded. */
  onReport: (refs: LightningQuoteRef[]) => void | Promise<void> = () => {};

  add(quoteId: string, walletPubkey: string, overrides: Partial<LightningQuote> = {}): void {
    this.quotes.push({ mintUrl: MINT, quoteId, walletPubkey, expiresAt: 4_000_000_000, ...overrides });
  }

  async getRegistration() {
    this.calls.push('read');
    if (this.failRegistrationRead) throw new Error('server error');
    return this.registration;
  }

  /** Called when a registration request leaves; the request waits for it. */
  onRegister: () => void | Promise<void> = () => {};

  async register(mintUrl: string, walletPubkey: string): Promise<RegisterOutcome> {
    this.calls.push(`register ${mintUrl}`);
    await this.onRegister();
    if (!this.enabled) return { status: 'unavailable' };
    if (!this.allowedMints.includes(mintUrl)) return { status: 'mint-not-allowed' };
    if (!this.hasUsername) return { status: 'no-username' };
    this.registration = { mintUrl, walletPubkey, address: 'alice@divine.video' };
    return { status: 'registered', registration: this.registration };
  }

  async unregister() {
    this.calls.push('unregister');
    const removed = this.registration !== null;
    this.registration = null;
    return removed;
  }

  async listQuotes(cursor?: string) {
    if (this.calls.filter((call) => call.startsWith('list')).length >= this.failListAfter) throw new Error('server error');
    this.calls.push(`list ${cursor ?? 'start'}`);
    if (cursor !== undefined && this.refuseCursors) throw new Error('cursor is not valid');
    const from = cursor === undefined ? 0 : this.quotes.findIndex((quote) => quote.quoteId === cursor) + 1;
    const open = this.quotes.slice(from).filter((quote) => !this.reported.some((ref) => ref.quoteId === quote.quoteId));
    const page = open.slice(0, this.pageSize);
    return { quotes: page, nextCursor: page.length === this.pageSize ? page[page.length - 1].quoteId : null };
  }

  async reportCollected(refs: LightningQuoteRef[]) {
    this.calls.push(`report ${refs.length}`);
    if (refs.length > 200) throw new Error('too many quotes in one report');
    if (this.failReports) throw new Error('server error');
    await this.onReport(refs);
    this.reported.push(...refs);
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

  it.each(['relay lookup', 'signing'])('does not create a wallet after manual sign-in replaces the hosted wallet during %s', async (step) => {
    let released = false;
    const hosted = setup({ released: () => released });
    let reachedStep = () => {};
    let resume = () => {};
    const started = new Promise<void>((resolve) => { reachedStep = resolve; });
    const paused = new Promise<void>((resolve) => { resume = resolve; });
    if (step === 'relay lookup') {
      const read = hosted.relay.readComplete.getMockImplementation()!;
      hosted.relay.readComplete.mockImplementationOnce(async (...args) => {
        reachedStep();
        await paused;
        return read(...args);
      });
    } else {
      const sign = hosted.signer.signEvent.bind(hosted.signer);
      vi.spyOn(hosted.signer, 'signEvent').mockImplementationOnce(async (event) => {
        reachedStep();
        await paused;
        return sign(event);
      });
    }

    const opening = hosted.wallet.load();
    await started;
    released = true;
    const manual = setup({ autoCreate: false, relay: hosted.relay, store: hosted.store });
    resume();
    await opening;
    await manual.wallet.load();

    expect(hosted.relay.ofKind(KIND_WALLET)).toHaveLength(0);
    expect((await hosted.store.read()).walletEvent).toBeUndefined();
    expect(manual.wallet.getSnapshot().status).toBe('needs-mint');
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

  it('returns storage-error and dispatches no melt when the pre-melt journal write fails', async () => {
    const s = setup();
    await s.wallet.load();
    await fund(s, 100);
    await idle(s.wallet);

    const origUpdate = s.store.update.bind(s.store);
    vi.spyOn(s.store, 'update').mockImplementation(async (change) => {
      const probe = structuredClone(await s.store.read());
      change(probe);
      if (probe.pendingMelts.length > 0) {
        throw new Error('pre-melt storage write failed');
      }
      return origUpdate(change);
    });
    const meltSpy = vi.spyOn(s.mint, 'melt');

    expect(await s.wallet.payInvoice('lnbc:10')).toEqual({
      status: 'failed',
      reason: 'storage-error',
      message: 'pre-melt storage write failed',
    });
    expect(meltSpy).not.toHaveBeenCalled();
    expect((await s.store.read()).pendingMelts).toHaveLength(0);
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

  function addUnredeemableNutzaps(relay: FakeRelay, count: number, timestamp: (index: number) => number) {
    for (let index = 0; index < count; index++) {
      const createdAt = timestamp(index);
      relay.events.push({
        ...v.V9_NUTZAP,
        id: (BigInt(createdAt) * 1_000_000n + BigInt(index)).toString(16).padStart(64, '0'),
        content: '',
        tags: [['p', v.NOSTR_PUBKEY], ['u', v.MINT_2]],
        created_at: createdAt,
      });
    }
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

  it('revalidates routing after acquiring the wallet lock, aborting on withdrawal or expiry and using rotated keys', async () => {
    let releaseLock!: () => void;
    let notifyLockWaiting: (() => void) | null = null;
    let lockHeld = false;
    const locks = {
      request: async <T>(_name: string, fn: () => Promise<T>): Promise<T> => {
        if (lockHeld) {
          await new Promise<void>((resolve) => {
            releaseLock = resolve;
            notifyLockWaiting?.();
          });
        }
        return fn();
      },
    } as unknown as Pick<LockManager, 'request'>;
    const s = sender({ locks });
    await s.wallet.load();
    await fund(s, 100);

    // 1. Routing withdrawn while waiting on the wallet lock: never call sendLocked.
    lockHeld = true;
    const lockWaiting = new Promise<void>((resolve) => {
      notifyLockWaiting = resolve;
    });
    const sendLockedSpy = vi.spyOn(s.mint, 'sendLocked');
    const withdrawnSend = s.wallet.sendNutzap(recipientInfo(), 21, target, '', {
      refreshRouting: async () => null,
    });
    await lockWaiting;
    expect(sendLockedSpy).not.toHaveBeenCalled();
    releaseLock();
    expect(await withdrawnSend).toEqual({ status: 'failed', reason: 'routing-unavailable' });
    expect(sendLockedSpy).not.toHaveBeenCalled();

    // 2. Routing already expired at commit boundary: aborts before writing the journal.
    lockHeld = false;
    const timed = sender({ now: () => 2_000_000 });
    await timed.wallet.load();
    await fund(timed, 100);
    const expiredSendLockedSpy = vi.spyOn(timed.mint, 'sendLocked');
    const expiredSend = await timed.wallet.sendNutzap(recipientInfo(), 21, target, '', {
      refreshRouting: async () => ({ ...recipientInfo(), expiresAt: 1500 }),
    });
    expect(expiredSend).toEqual({ status: 'failed', reason: 'routing-expired' });
    expect(expiredSendLockedSpy).not.toHaveBeenCalled();
    expect(timed.wallet.getSnapshot().total).toBe(100);
    expect((await timed.store.read()).pendingOps).toHaveLength(0);

    // 3. Routing rotated while waiting on the wallet lock: locks to the rotated key.
    const rotatedKey = `02${v.WALLET_XONLY_EVEN}`;
    const rotatedSend = await s.wallet.sendNutzap(recipientInfo(), 21, target, 'Rotated', {
      refreshRouting: async () => ({ ...recipientInfo(), lockPubkey: rotatedKey }),
    });
    expect(rotatedSend).toEqual({ status: 'paid', spent: 21 });
    expect(sendLockedSpy).toHaveBeenCalledWith(
      v.MINT_1,
      expect.any(Array),
      21,
      rotatedKey,
      expect.any(Function),
    );

    // 4. Initial journal write failure during sendNutzap classifies as storage-error,
    // skips the swap, and leaves pendingOps empty and balance intact.
    const initialWriteFail = sender();
    await initialWriteFail.wallet.load();
    await fund(initialWriteFail, 100);
    const origInitialWrite = initialWriteFail.store.update.bind(initialWriteFail.store);
    vi.spyOn(initialWriteFail.store, 'update').mockImplementation(async (change) => {
      const probe = structuredClone(await initialWriteFail.store.read());
      change(probe);
      if (probe.pendingOps.some((op) => op.kind === 'lock')) {
        throw new Error('indexeddb quota exceeded');
      }
      return origInitialWrite(change);
    });
    const origInitialSendLocked = initialWriteFail.mint.sendLocked.bind(initialWriteFail.mint);
    let initialFailSwapSubmitted = false;
    vi.spyOn(initialWriteFail.mint, 'sendLocked').mockImplementationOnce(async (m, p, a, l, beforeSend) => {
      await beforeSend?.({ keep: [], send: [] }, []);
      initialFailSwapSubmitted = true;
      return origInitialSendLocked(m, p, a, l);
    });
    const initialFailResult = await initialWriteFail.wallet.sendNutzap(recipientInfo(), 21, target, '', {
      refreshRouting: async () => recipientInfo(),
    });
    expect(initialFailResult).toEqual({
      status: 'failed',
      reason: 'storage-error',
      message: 'indexeddb quota exceeded',
    });
    expect(initialFailSwapSubmitted).toBe(false);
    expect((await initialWriteFail.store.read()).pendingOps).toHaveLength(0);
    expect(initialWriteFail.wallet.getSnapshot().total).toBe(100);
  });

  it('refuses a lagging kind-10019 downgrade inside refreshRouting without locking ecash', async () => {
    const rotatedKey = `02${v.WALLET_XONLY_EVEN}`;
    const olderRevA = { ...recipientInfo(), createdAt: 1_765_500_100, eventId: '11'.repeat(32) };
    const newerRevB = { ...recipientInfo(), lockPubkey: rotatedKey, createdAt: 1_765_500_200, eventId: '22'.repeat(32) };

    const s = sender();
    await s.wallet.load();
    await fund(s, 100);
    const sendLockedSpy = vi.spyOn(s.mint, 'sendLocked');

    // Older createdAt from a lagging relay must abort before sendLocked.
    expect(await s.wallet.sendNutzap(newerRevB, 21, target, 'Older ts', {
      refreshRouting: async () => olderRevA,
    })).toEqual({ status: 'failed', reason: 'routing-unavailable' });

    // Equal createdAt with a higher eventId loses under NIP-01 tie-breaking.
    const tieWinner = { ...newerRevB, eventId: '11'.repeat(32) };
    const tieLoser = { ...recipientInfo(), createdAt: newerRevB.createdAt, eventId: '99'.repeat(32) };
    expect(await s.wallet.sendNutzap(tieWinner, 21, target, 'Tie downgrade', {
      refreshRouting: async () => tieLoser,
    })).toEqual({ status: 'failed', reason: 'routing-unavailable' });

    // Missing revision metadata against a versioned baseline fails closed.
    expect(await s.wallet.sendNutzap(newerRevB, 21, target, 'Unversioned', {
      refreshRouting: async () => recipientInfo(),
    })).toEqual({ status: 'failed', reason: 'routing-unavailable' });

    expect(sendLockedSpy).not.toHaveBeenCalled();
    expect(s.wallet.getSnapshot().total).toBe(100);
    expect((await s.store.read()).pendingOps).toHaveLength(0);

    // Forward rotation (newer createdAt or equal createdAt with lower eventId) still succeeds.
    expect(await s.wallet.sendNutzap(olderRevA, 21, target, 'Forward ts', {
      refreshRouting: async () => newerRevB,
    })).toEqual({ status: 'paid', spent: 21 });
    expect(sendLockedSpy).toHaveBeenLastCalledWith(
      v.MINT_1,
      expect.any(Array),
      21,
      rotatedKey,
      expect.any(Function),
    );
    expect(await s.wallet.sendNutzap(tieLoser, 11, target, 'Forward tie', {
      refreshRouting: async () => tieWinner,
    })).toEqual({ status: 'paid', spent: 11 });
  });

  it('locks no ecash when the account is restricted while routing is being refreshed', async () => {
    let paused = false;
    const s = sender({ paused: () => paused });
    await s.wallet.load();
    await fund(s, 100);
    const sendLockedSpy = vi.spyOn(s.mint, 'sendLocked');

    const result = await s.wallet.sendNutzap(recipientInfo(), 21, target, '', {
      refreshRouting: async () => {
        paused = true;
        return recipientInfo();
      },
    });

    expect(result).toEqual({ status: 'failed', reason: 'paused' });
    expect(sendLockedSpy).not.toHaveBeenCalled();
    expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(0);
    expect((await s.store.read()).pendingOps).toHaveLength(0);
    expect(s.wallet.getSnapshot().total).toBe(100);
  });

  it('locks no ecash when the account is restricted while the swap is being prepared', async () => {
    let paused = false;
    const s = sender({ paused: () => paused });
    await s.wallet.load();
    await fund(s, 100);
    const original = s.mint.sendLocked.bind(s.mint);
    vi.spyOn(s.mint, 'sendLocked').mockImplementationOnce(async (m, p, a, l, beforeSend) => {
      paused = true;
      return original(m, p, a, l, beforeSend);
    });

    const result = await s.wallet.sendNutzap(recipientInfo(), 21, target, '', {
      refreshRouting: async () => recipientInfo(),
    });

    expect(result).toEqual({ status: 'failed', reason: 'paused' });
    expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(0);
    expect((await s.store.read()).pendingOps).toHaveLength(0);
    expect(s.wallet.getSnapshot().total).toBe(100);
  });

  it('locks no ecash and clears the pending op if paused or expired during the journal write', async () => {
    // 1. Account restricted while the lock journal write is in flight.
    let paused = false;
    const pausedCase = sender({ paused: () => paused });
    await pausedCase.wallet.load();
    await fund(pausedCase, 100);
    const origPausedUpdate = pausedCase.store.update.bind(pausedCase.store);
    vi.spyOn(pausedCase.store, 'update').mockImplementation(async (change) => {
      const next = await origPausedUpdate(change);
      if (!paused && next.pendingOps.some((op) => op.kind === 'lock')) {
        paused = true;
      }
      return next;
    });
    const origPausedSendLocked = pausedCase.mint.sendLocked.bind(pausedCase.mint);
    let pausedSwapSubmitted = false;
    vi.spyOn(pausedCase.mint, 'sendLocked').mockImplementationOnce(async (m, p, a, l, beforeSend) => {
      await beforeSend?.({ keep: [], send: [] }, []);
      pausedSwapSubmitted = true;
      return origPausedSendLocked(m, p, a, l);
    });
    expect(await pausedCase.wallet.sendNutzap(recipientInfo(), 21, target, '', {
      refreshRouting: async () => recipientInfo(),
    })).toEqual({ status: 'failed', reason: 'paused' });
    expect(pausedSwapSubmitted).toBe(false);
    expect((await pausedCase.store.read()).pendingOps).toHaveLength(0);
    expect(pausedCase.wallet.getSnapshot().total).toBe(100);

    // 2. Routing expires while the lock journal write is in flight.
    let clockMs = 1_765_500_000_000;
    const expiredCase = sender({ now: () => clockMs });
    await expiredCase.wallet.load();
    await fund(expiredCase, 100);
    const origExpiredUpdate = expiredCase.store.update.bind(expiredCase.store);
    vi.spyOn(expiredCase.store, 'update').mockImplementation(async (change) => {
      const next = await origExpiredUpdate(change);
      if (clockMs < 1_765_500_010_000 && next.pendingOps.some((op) => op.kind === 'lock')) {
        clockMs = 1_765_500_010_000;
      }
      return next;
    });
    const origExpiredSendLocked = expiredCase.mint.sendLocked.bind(expiredCase.mint);
    let expiredSwapSubmitted = false;
    vi.spyOn(expiredCase.mint, 'sendLocked').mockImplementationOnce(async (m, p, a, l, beforeSend) => {
      await beforeSend?.({ keep: [], send: [] }, []);
      expiredSwapSubmitted = true;
      return origExpiredSendLocked(m, p, a, l);
    });
    const expiringInfo = { ...recipientInfo(), expiresAt: 1_765_500_010 };
    expect(await expiredCase.wallet.sendNutzap(expiringInfo, 21, target, '', {
      refreshRouting: async () => expiringInfo,
    })).toEqual({ status: 'failed', reason: 'routing-expired' });
    expect(expiredSwapSubmitted).toBe(false);
    const expiredState = await expiredCase.store.read();
    expect(expiredState.pendingOps).toHaveLength(0);
    expect(expiredState.settledLockOps).toContainEqual(
      expect.objectContaining({ status: 'unsigned' }),
    );
    expect(expiredCase.wallet.getSnapshot().total).toBe(100);

    // 3. A concurrent settleEarlierNutzap that saw the lock journal before
    // cleanup reads the recorded 'unsigned' outcome instead of reporting pending.
    let releaseCleanup!: () => void;
    let notifyObserved!: () => void;
    const observedJournal = new Promise<void>((resolve) => {
      notifyObserved = resolve;
    });
    const cleanupGate = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    let concurrentClockMs = 1_765_500_000_000;
    const concurrentCase = sender({ now: () => concurrentClockMs });
    await concurrentCase.wallet.load();
    await fund(concurrentCase, 100);
    const origConcurrentUpdate = concurrentCase.store.update.bind(concurrentCase.store);
    let sawLockWrite = false;
    vi.spyOn(concurrentCase.store, 'update').mockImplementation(async (change) => {
      if (!sawLockWrite) {
        const next = await origConcurrentUpdate(change);
        if (next.pendingOps.some((op) => op.kind === 'lock')) {
          sawLockWrite = true;
          concurrentClockMs = 1_765_500_010_000;
          notifyObserved();
          await cleanupGate;
        }
        return next;
      }
      return origConcurrentUpdate(change);
    });
    const concurrentSend = concurrentCase.wallet.sendNutzap(expiringInfo, 21, target, '', {
      refreshRouting: async () => expiringInfo,
    });
    await observedJournal;
    const concurrentSettle = concurrentCase.wallet.settleEarlierNutzap(target);
    // Let settleEarlierNutzap read the store with pendingOps before releasing cleanup.
    await Promise.resolve();
    await Promise.resolve();
    releaseCleanup();
    expect(await concurrentSend).toEqual({ status: 'failed', reason: 'routing-expired' });
    expect(await concurrentSettle).toBeNull();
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
    addUnredeemableNutzaps(s.relay, 150, (index) => now + 100 + Math.floor(index / 3));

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
    addUnredeemableNutzaps(s.relay, 120, () => second);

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
      addUnredeemableNutzaps(s.relay, 120, () => second);
    }

    expect(await recipient.wallet.claimNutzaps()).toBe(21);
  });

  it('gives up paging on a relay that keeps answering with the same page', async () => {
    const s = sender();
    const recipient = setup({ relay: s.relay, mint: s.mint });
    await recipient.wallet.load();
    addUnredeemableNutzaps(s.relay, 120, (index) => 1765000000 + index);
    s.relay.ignoresUntil = true;
    s.relay.readComplete.mockClear();

    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    const nutzapReads = s.relay.readComplete.mock.calls.filter(
      ([filters]) => filters.some((filter) => filter.kinds?.includes(KIND_NUTZAP)),
    );
    expect(nutzapReads.length).toBeGreaterThanOrEqual(2);
    expect(nutzapReads.length).toBeLessThanOrEqual(3);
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

      const [first] = (await s.store.read()).pendingOps;
      clock += 4 * MINUTE;
      s.mint.fault = 'none';
      s.mint.inTransit = async () => {
        const requests = (await s.store.read()).pendingOps;
        expect(requests).toHaveLength(2);
        expect(requests[0]).toMatchObject({ id: first.id, stale: true });
        expect(requests[1]).toMatchObject({ mint: MINT, quote });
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

    it('counts a pending nutzap delivered during refresh as the payment for a retry', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.relay.rejectedKinds.add(KIND_NUTZAP);
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });
      s.relay.rejectedKinds.delete(KIND_NUTZAP);

      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      let delivering = () => {};
      const atRelay = new Promise<void>((resolve) => { delivering = resolve; });
      const publish = s.relay.event.getMockImplementation()!;
      s.relay.event.mockImplementation(async (event) => {
        if (event.kind === KIND_NUTZAP) {
          delivering();
          await held;
        }
        await publish(event);
      });
      const refresh = s.wallet.refresh();
      await atRelay;
      const retry = s.wallet.settleEarlierNutzap(target);
      release();

      await refresh;
      expect(await retry).toEqual({ status: 'paid', delivered: 21 });
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
    });

    it('counts a locked nutzap signed and delivered during refresh as the payment for a retry', async () => {
      const base = signerFor(v.SENDER_PRIVKEY);
      let refuseNutzaps = true;
      let holdSigning: Promise<void> | null = null;
      let signing = () => {};
      const atSigner = new Promise<void>((resolve) => { signing = resolve; });
      const signer: NostrSigner = {
        getPublicKey: () => base.getPublicKey(),
        nip44: base.nip44,
        signEvent: async (event) => {
          if (event.kind === KIND_NUTZAP) {
            if (refuseNutzaps) throw new Error('Request timeout');
            if (holdSigning) {
              signing();
              await holdSigning;
            }
          }
          return base.signEvent(event);
        },
      };
      const s = sender({ signer });
      await s.wallet.load();
      await fund(s, 100);
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });
      expect((await s.store.read()).pendingNutzaps).toHaveLength(1);

      // The retry looks while the nutzap is still only locked; refresh then signs and delivers it.
      refuseNutzaps = false;
      let release = () => {};
      holdSigning = new Promise<void>((resolve) => { release = resolve; });
      const refresh = s.wallet.refresh();
      await atSigner;
      const retry = s.wallet.settleEarlierNutzap(target);
      release();

      await refresh;
      expect(await retry).toEqual({ status: 'paid', delivered: 21 });
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
    });

    it('distinguishes a pending lock op cleared as delivered vs unsigned while a retry waits for the lock', async () => {
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const now = () => clock;

      // Case 1: lock op is recovered and delivered during refresh while retry waits on the lock.
      const s1 = sender({ now });
      await s1.wallet.load();
      await fund(s1, 100);
      s1.mint.fault = 'answer-lost';
      s1.mint.failRestore = true;
      expect(await s1.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });
      s1.mint.fault = 'none';
      s1.mint.failRestore = false;

      let atRestore = () => {};
      const restoring = new Promise<void>((resolve) => { atRestore = resolve; });
      let releaseRestore = () => {};
      const holdRestore = new Promise<void>((resolve) => { releaseRestore = resolve; });
      const origRestore = s1.mint.restoreOutputs.bind(s1.mint);
      s1.mint.restoreOutputs = async (...args) => {
        atRestore();
        await holdRestore;
        return origRestore(...args);
      };

      const refresh1 = s1.wallet.refresh();
      await restoring;
      const retry1 = s1.wallet.settleEarlierNutzap(target);
      releaseRestore();
      await refresh1;
      expect(await retry1).toEqual({ status: 'paid', delivered: 21 });
      expect(s1.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);

      // Case 2: lock op was never carried out and refresh drops it as unsigned while retry waits on the lock.
      const s2 = sender({ now });
      await s2.wallet.load();
      await fund(s2, 100);
      s2.mint.fault = 'dropped';
      s2.mint.failRestore = true;
      expect(await s2.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });
      s2.mint.fault = 'none';
      s2.mint.failRestore = false;
      await s2.wallet.refresh();
      clock += 200_000;

      let atRestore2 = () => {};
      const restoring2 = new Promise<void>((resolve) => { atRestore2 = resolve; });
      let releaseRestore2 = () => {};
      const holdRestore2 = new Promise<void>((resolve) => { releaseRestore2 = resolve; });
      const origRestore2 = s2.mint.restoreOutputs.bind(s2.mint);
      s2.mint.restoreOutputs = async (...args) => {
        atRestore2();
        await holdRestore2;
        return origRestore2(...args);
      };

      const refresh2 = s2.wallet.refresh();
      await restoring2;
      const retry2 = s2.wallet.settleEarlierNutzap(target);
      releaseRestore2();
      await refresh2;
      expect(await retry2).toBeNull();
    });

    it('reports paid to a waiting retry when a recovered lock op fails initial relay delivery and flushOutbox delivers it', async () => {
      const s = sender();
      await s.wallet.load();
      await fund(s, 100);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });
      s.mint.fault = 'none';
      s.mint.failRestore = false;

      let atRestore = () => {};
      const restoring = new Promise<void>((resolve) => { atRestore = resolve; });
      let releaseRestore = () => {};
      const holdRestore = new Promise<void>((resolve) => { releaseRestore = resolve; });
      const origRestore = s.mint.restoreOutputs.bind(s.mint);
      s.mint.restoreOutputs = async (...args) => {
        atRestore();
        await holdRestore;
        return origRestore(...args);
      };

      // Fail the first KIND_NUTZAP publish inside announce(), then succeed when flushOutbox() retries.
      let nutzapPublishes = 0;
      const origEvent = s.relay.event.getMockImplementation()!;
      s.relay.event.mockImplementation(async (event) => {
        if (event.kind === KIND_NUTZAP && ++nutzapPublishes === 1) {
          throw new Error('temporary relay failure');
        }
        return origEvent(event);
      });

      const refresh = s.wallet.refresh();
      await restoring;
      // Retry observes the pending lock op before refresh recovers/signs/delivers it.
      const retry = s.wallet.settleEarlierNutzap(target);
      releaseRestore();
      await refresh;

      expect(await retry).toEqual({ status: 'paid', delivered: 21 });
      expect(s.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
      expect((await s.store.read()).outbox).toEqual([]);
    });

    it('shares settled nutzap lock outcomes across tabs via storage so a waiting tab never double-pays', async () => {
      // Shared mutex mimicking browser Web Locks across two tabs.
      let chain = Promise.resolve();
      const locks: Pick<LockManager, 'request'> = {
        request: ((_name: string, callback: () => Promise<unknown>) => {
          const next = chain.then(callback, callback);
          chain = next.then(() => undefined, () => undefined);
          return next;
        }) as unknown as LockManager['request'],
      };
      const sharedStore = createMemoryWalletStore();
      const tabA = sender({ store: sharedStore, locks });
      const tabB = sender({ relay: tabA.relay, mint: tabA.mint, store: sharedStore, locks });
      await tabA.wallet.load();
      await tabB.wallet.load();
      await fund(tabA, 100);
      tabA.mint.fault = 'answer-lost';
      tabA.mint.failRestore = true;
      expect(await tabA.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'unknown' });
      tabA.mint.fault = 'none';
      tabA.mint.failRestore = false;

      let atRestore = () => {};
      const restoring = new Promise<void>((resolve) => { atRestore = resolve; });
      let releaseRestore = () => {};
      const holdRestore = new Promise<void>((resolve) => { releaseRestore = resolve; });
      const origRestore = tabA.mint.restoreOutputs.bind(tabA.mint);
      let pauseOnce = true;
      tabA.mint.restoreOutputs = async (...args) => {
        if (pauseOnce) {
          pauseOnce = false;
          atRestore();
          await holdRestore;
        }
        return origRestore(...args);
      };

      const refreshA = tabA.wallet.refresh();
      await restoring;
      // Tab B observes the pendingOp in shared storage before acquiring the shared lock.
      const retryB = tabB.wallet.settleEarlierNutzap(target);
      releaseRestore();
      await refreshA;

      expect(await retryB).toEqual({ status: 'paid', delivered: 21 });
      expect(tabA.relay.ofKind(KIND_NUTZAP)).toHaveLength(1);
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

describe('Lightning address', () => {
  const NOW = Date.parse('2026-12-12T00:00:00Z');
  const nowSeconds = NOW / 1000;

  async function ready(overrides: Parameters<typeof setup>[0] = {}) {
    const server = new FakeLightningServer();
    const s = setup({ lightningAddress: server, now: () => NOW, ...overrides });
    await s.wallet.load();
    const privkey = parseWalletContent(await decrypt(s.signer, (await s.store.read()).walletEvent!.content))!.privkey;
    return { ...s, server, key: walletPubkeyXOnly(privkey) };
  }

  describe('registering', () => {
    it('registers the wallet key and mint when the server has none', async () => {
      const s = await ready();

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.registration).toEqual({ mintUrl: MINT, walletPubkey: s.key, address: 'alice@divine.video' });
    });

    it('leaves a registration alone when it already names this wallet', async () => {
      const s = await ready();
      await s.wallet.syncLightningAddress();

      await s.wallet.syncLightningAddress();

      expect(s.server.calls.filter((call) => call.startsWith('register'))).toHaveLength(1);
    });

    it('moves an existing address to a collectable mint if its mint loses restore support', async () => {
      const s = await ready();
      await s.wallet.addMint(v.MINT_2);
      s.server.allowedMints = [MINT, v.MINT_2];
      await s.wallet.syncLightningAddress();
      expect(s.server.registration?.mintUrl).toBe(MINT);

      s.mint.withoutRestore.add(MINT);
      await s.wallet.syncLightningAddress();

      expect(s.server.registration?.mintUrl).toBe(v.MINT_2);
    });

    it('leaves the registration alone without an unconditional delete when no replacement mint qualifies', async () => {
      const s = await ready();
      await s.wallet.syncLightningAddress();
      expect(s.server.registration?.mintUrl).toBe(MINT);

      s.mint.withoutRestore.add(MINT);
      await s.wallet.syncLightningAddress();

      expect(s.server.registration?.mintUrl).toBe(MINT);
      expect(s.server.calls.filter((call) => call.startsWith('register'))).toHaveLength(1);
    });

    it('keeps the current registration when its mint cannot answer', async () => {
      const s = await ready();
      await s.wallet.addMint(v.MINT_2);
      s.server.allowedMints = [MINT, v.MINT_2];
      await s.wallet.syncLightningAddress();
      expect(s.server.registration?.mintUrl).toBe(MINT);

      s.mint.restoreDownAt.add(MINT);
      await s.wallet.syncLightningAddress();

      expect(s.server.registration?.mintUrl).toBe(MINT);
    });

    it('keeps the registered mint for a new key when that mint cannot answer', async () => {
      const s = await ready();
      await s.wallet.addMint(v.MINT_2);
      s.server.allowedMints = [MINT, v.MINT_2];
      s.server.registration = { mintUrl: MINT, walletPubkey: 'ee'.repeat(32), address: 'alice@divine.video' };
      s.mint.restoreDownAt.add(MINT);

      await s.wallet.syncLightningAddress();

      expect(s.server.registration).toMatchObject({ mintUrl: MINT, walletPubkey: s.key });
    });

    it('replaces a registration that names another key', async () => {
      const s = await ready();
      s.server.registration = { mintUrl: MINT, walletPubkey: 'ee'.repeat(32), address: 'alice@divine.video' };

      await s.wallet.syncLightningAddress();

      expect(s.server.registration.walletPubkey).toBe(s.key);
    });

    it('reconciles a newer relay wallet before overwriting a different registered key', async () => {
      const relay = new FakeRelay();
      relay.lagging = true;
      const mint = new FakeMint();
      const server = new FakeLightningServer();
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const now = () => clock;

      const readKey = async (instance: Setup) => walletPubkeyXOnly(
        parseWalletContent(await decrypt(instance.signer, (await instance.store.read()).walletEvent!.content))!.privkey,
      );

      const loser = setup({ relay, mint, lightningAddress: server, now });
      await loser.wallet.load();
      const losingKey = await readKey(loser);

      clock += 5000;
      const winner = setup({ relay, mint, lightningAddress: server, now });
      await winner.wallet.load();
      const winningKey = await readKey(winner);
      expect(winningKey).not.toBe(losingKey);

      relay.catchUp();
      await winner.wallet.syncLightningAddress();
      expect(server.registration?.walletPubkey).toBe(winningKey);

      // The stale browser syncs without reloading: it adopts the winning key
      // instead of overwriting the server registration with its losing key.
      const beforeRegisters = server.calls.filter((call) => call.startsWith('register')).length;
      await loser.wallet.syncLightningAddress();

      expect(server.registration?.walletPubkey).toBe(winningKey);
      expect(server.calls.filter((call) => call.startsWith('register'))).toHaveLength(beforeRegisters);
    });

    it('does not overwrite another device registration while the relay is still lagging behind local wallet creation', async () => {
      const relay = new FakeRelay();
      relay.lagging = true;
      const mint = new FakeMint();
      const server = new FakeLightningServer();
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const now = () => clock;

      const readKey = async (instance: Setup) => walletPubkeyXOnly(
        parseWalletContent(await decrypt(instance.signer, (await instance.store.read()).walletEvent!.content))!.privkey,
      );

      const loser = setup({ relay, mint, lightningAddress: server, now });
      await loser.wallet.load();
      const losingKey = await readKey(loser);

      clock += 5000;
      const winner = setup({ relay, mint, lightningAddress: server, now });
      await winner.wallet.load();
      const winningKey = await readKey(winner);
      expect(winningKey).not.toBe(losingKey);

      // Winner's wallet is already registered on the server while loser's relay reads still lag.
      server.registration = { mintUrl: MINT, walletPubkey: winningKey, address: 'alice@divine.video' };

      // Loser syncs while the relay still returns no wallet event: it must not
      // clobber the server registration with its unconfirmed local key.
      const beforeRegisters = server.calls.filter((call) => call.startsWith('register')).length;
      await loser.wallet.syncLightningAddress();

      expect(server.registration?.walletPubkey).toBe(winningKey);
      expect(server.calls.filter((call) => call.startsWith('register'))).toHaveLength(beforeRegisters);

      // Once the relay catches up, loser reconciles to the winning key.
      relay.catchUp();
      await loser.wallet.syncLightningAddress();
      expect(await readKey(loser)).toBe(winningKey);
      expect(server.registration?.walletPubkey).toBe(winningKey);
    });

    it('prevents a delayed first registration paused on mint capability check from overwriting a newer wallet', async () => {
      const relay = new FakeRelay();
      const mint = new FakeMint();
      const server = new FakeLightningServer();
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const now = () => clock;

      const readKey = async (instance: Setup) => walletPubkeyXOnly(
        parseWalletContent(await decrypt(instance.signer, (await instance.store.read()).walletEvent!.content))!.privkey,
      );

      // Older device loads and confirms its wallet first.
      const older = setup({ relay, mint, lightningAddress: server, now });
      await older.wallet.load();
      const olderKey = await readKey(older);

      // Pause older's mint capability check after it reads an empty registration.
      let paused = () => {};
      const atCanReceive = new Promise<void>((resolve) => { paused = resolve; });
      let resumeCanReceive = () => {};
      const holdCanReceive = new Promise<void>((resolve) => { resumeCanReceive = resolve; });
      const origCanReceive = mint.canReceive.bind(mint);
      let pauseOnce = true;
      mint.canReceive = async (url) => {
        if (pauseOnce) {
          pauseOnce = false;
          paused();
          await holdCanReceive;
        }
        return origCanReceive(url);
      };

      const olderSync = older.wallet.syncLightningAddress();
      await atCanReceive;

      // Meanwhile a newer wallet is written to the relay and registers first.
      clock += 5000;
      const newerStore = createMemoryWalletStore();
      const newerPrivkey = '99'.repeat(32);
      const newerKey = walletPubkeyXOnly(newerPrivkey);
      expect(newerKey).not.toBe(olderKey);
      const newerEvent = await older.signer.signEvent({
        kind: KIND_WALLET,
        created_at: Math.floor(clock / 1000),
        tags: [],
        content: await older.signer.nip44!.encrypt(v.NOSTR_PUBKEY, encodeWalletContent({ privkey: newerPrivkey, mints: [MINT] })),
      });
      await relay.event(newerEvent);
      const newer = setup({ relay, mint, store: newerStore, lightningAddress: server, now });
      await newer.wallet.load();
      await newer.wallet.syncLightningAddress();
      expect(server.registration?.walletPubkey).toBe(newerKey);

      // Older device resumes its capability check and must not overwrite newerKey.
      resumeCanReceive();
      await olderSync;
      expect(server.registration?.walletPubkey).toBe(newerKey);
      expect(await readKey(older)).toBe(newerKey);
    });

    it('rechecks the relay after canReceive even when the server still has no registration', async () => {
      const relay = new FakeRelay();
      const mint = new FakeMint();
      const server = new FakeLightningServer();
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const now = () => clock;

      const older = setup({ relay, mint, lightningAddress: server, now });
      await older.wallet.load();

      let paused = () => {};
      const atCanReceive = new Promise<void>((resolve) => { paused = resolve; });
      let resumeCanReceive = () => {};
      const holdCanReceive = new Promise<void>((resolve) => { resumeCanReceive = resolve; });
      const origCanReceive = mint.canReceive.bind(mint);
      let pauseOnce = true;
      mint.canReceive = async (url) => {
        if (pauseOnce) {
          pauseOnce = false;
          paused();
          await holdCanReceive;
        }
        return origCanReceive(url);
      };

      const olderSync = older.wallet.syncLightningAddress();
      await atCanReceive;

      // Newer wallet arrives on the relay while server.registration is STILL null.
      clock += 5000;
      const newerPrivkey = '88'.repeat(32);
      const newerKey = walletPubkeyXOnly(newerPrivkey);
      const newerEvent = await older.signer.signEvent({
        kind: KIND_WALLET,
        created_at: Math.floor(clock / 1000),
        tags: [],
        content: await older.signer.nip44!.encrypt(v.NOSTR_PUBKEY, encodeWalletContent({ privkey: newerPrivkey, mints: [MINT] })),
      });
      await relay.event(newerEvent);

      resumeCanReceive();
      await olderSync;

      expect(server.registration?.walletPubkey).toBe(newerKey);
    });

    it('does not put a registration back when the account stops being allowed to receive mid-registration', async () => {
      const relay = new FakeRelay();
      const mint = new FakeMint();
      const server = new FakeLightningServer();
      let mayNotReceive = false;
      const settled = vi.fn();
      const s = setup({ relay, mint, lightningAddress: server, paused: () => mayNotReceive, lightningRegistrationSettled: settled });
      await s.wallet.load();

      // Hold the first registration at its mint check.
      let reached = () => {};
      const atCanReceive = new Promise<void>((resolve) => { reached = resolve; });
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      const canReceive = mint.canReceive.bind(mint);
      let holdOnce = true;
      mint.canReceive = async (url) => {
        if (holdOnce) {
          holdOnce = false;
          reached();
          await held;
        }
        return canReceive(url);
      };
      const sync = s.wallet.syncLightningAddress();
      await atCanReceive;

      // The account is marked, and its registration is removed, while that check waits.
      mayNotReceive = true;
      await server.unregister();
      release();
      await sync;

      expect(server.registration).toBeNull();
      expect(server.calls.some((call) => call.startsWith('register'))).toBe(false);
      // Nothing was sent, so there is nothing for the app to remove.
      expect(settled).not.toHaveBeenCalled();
    });

    it('reports a registration that lands, and never removes one itself', async () => {
      const server = new FakeLightningServer();
      const settled = vi.fn();
      let mayNotReceive = false;
      const s = setup({ lightningAddress: server, paused: () => mayNotReceive, lightningRegistrationSettled: settled });
      await s.wallet.load();

      // The registration request is on its way when the account loses the
      // right to receive. Whether that calls for a removal is the app's call:
      // only a marked minor's registration is removed.
      server.onRegister = () => {
        expect(settled).not.toHaveBeenCalled();
        mayNotReceive = true;
      };
      await s.wallet.syncLightningAddress();

      expect(settled).toHaveBeenCalledTimes(1);
      expect(server.registration).not.toBeNull();
      expect(server.calls).not.toContain('unregister');
    });

    it('reports a registration request whose answer was lost', async () => {
      const server = new FakeLightningServer();
      const settled = vi.fn();
      const s = setup({ lightningAddress: server, lightningRegistrationSettled: settled });
      await s.wallet.load();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      server.onRegister = () => {
        throw new LightningAddressError('The Lightning address server could not be reached');
      };

      await s.wallet.syncLightningAddress();

      expect(settled).toHaveBeenCalledTimes(1);
    });

    it('does not register once the app has let go of the wallet', async () => {
      const server = new FakeLightningServer();
      const s = setup({ lightningAddress: server, released: () => true });
      await s.wallet.load();

      await s.wallet.syncLightningAddress();

      expect(server.registration).toBeNull();
      expect(server.calls.some((call) => call.startsWith('register'))).toBe(false);
    });

    describe('when the account stops being allowed to receive while the signer answers', () => {
      /** A wallet whose registration request is being signed when `stop` runs. */
      async function signingWhen(stop: () => void, deps: Pick<CashuWalletDeps, 'paused' | 'released'>) {
        const signer = signerFor(v.NOSTR_PRIVKEY);
        const sign = signer.signEvent.bind(signer);
        vi.spyOn(signer, 'signEvent').mockImplementation(async (event) => {
          const signed = await sign(event);
          if (event.kind === 27235 && event.tags.some(([name, value]) => name === 'method' && value === 'PUT')) stop();
          return signed;
        });
        const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === 'PUT') return Response.json({ ok: false }, { status: 503 });
          if (String(input).endsWith('/wallet')) return Response.json({ ok: false, error: 'No wallet registered' }, { status: 404 });
          return Response.json({ ok: true, quotes: [], next_cursor: null });
        });
        const lightningAddress = createLightningAddressApi({ baseUrl: 'https://names.example', signer, fetch: fetchFn });
        const settled = vi.fn();
        const s = setup({ signer, lightningAddress, lightningRegistrationSettled: settled, ...deps });
        await s.wallet.load();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await s.wallet.syncLightningAddress();
        return { fetchFn, settled, warn, signer };
      }
      const sentARegistration = expect.objectContaining({ method: 'PUT' });
      const signedARegistration = expect.objectContaining({
        kind: 27235,
        tags: expect.arrayContaining([['method', 'PUT']]),
      });

      it('does not send the registration, and that is not a failure', async () => {
        let mayNotReceive = false;
        const { fetchFn, settled, warn, signer } = await signingWhen(() => { mayNotReceive = true; }, { paused: () => mayNotReceive });

        expect(signer.signEvent).toHaveBeenCalledWith(signedARegistration);
        expect(fetchFn).not.toHaveBeenCalledWith(expect.anything(), sentARegistration);
        expect(settled).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      });

      it('does not send it either when the app let go of the wallet meanwhile', async () => {
        let released = false;
        const { fetchFn, settled, signer } = await signingWhen(() => { released = true; }, { released: () => released });

        expect(signer.signEvent).toHaveBeenCalledWith(signedARegistration);
        expect(fetchFn).not.toHaveBeenCalledWith(expect.anything(), sentARegistration);
        expect(settled).not.toHaveBeenCalled();
      });

      it('sends it when nothing changed', async () => {
        const { fetchFn, settled } = await signingWhen(() => {}, {});

        expect(fetchFn).toHaveBeenCalledWith(expect.anything(), sentARegistration);
        expect(settled).toHaveBeenCalledTimes(1);
      });
    });

    it.each([true, false])('registers again after a late removal only if Lightning sync is still allowed (%s)', async (allowed) => {
      const server = new FakeLightningServer();
      let lightningSyncAllowed = true;
      const s = setup({ lightningAddress: server, lightningSyncAllowed: () => lightningSyncAllowed });
      await s.wallet.load();

      let reached = () => {};
      const atListQuotes = new Promise<void>((resolve) => { reached = resolve; });
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      const listQuotes = server.listQuotes.bind(server);
      vi.spyOn(server, 'listQuotes').mockImplementationOnce(async (cursor) => {
        reached();
        await held;
        return listQuotes(cursor);
      });
      const sync = s.wallet.syncLightningAddress();
      await atListQuotes;
      expect(server.registration).not.toBeNull();

      await server.unregister();
      const restore = s.wallet.syncLightningAddress({ afterCurrent: true });
      lightningSyncAllowed = allowed;
      release();
      await sync;
      await restore;

      expect(server.registration !== null).toBe(allowed);
    });

    it('refreshes cached collection keys when another tab already reconciled a replacement wallet', async () => {
      const relay = new FakeRelay();
      const mint = new FakeMint();
      const server = new FakeLightningServer();
      const sharedStore = createMemoryWalletStore();
      let clock = Date.parse('2026-12-12T00:00:00Z');
      const now = () => clock;

      const tabA = setup({ relay, mint, store: sharedStore, lightningAddress: server, now });
      await tabA.wallet.load();

      // A newer wallet is written on the relay and another tab reconciles it into shared storage.
      clock += 5000;
      const newerPrivkey = '77'.repeat(32);
      const newerKey = walletPubkeyXOnly(newerPrivkey);
      const newerEvent = await tabA.signer.signEvent({
        kind: KIND_WALLET,
        created_at: Math.floor(clock / 1000),
        tags: [],
        content: await tabA.signer.nip44!.encrypt(v.NOSTR_PUBKEY, encodeWalletContent({ privkey: newerPrivkey, mints: [MINT] })),
      });
      await relay.event(newerEvent);

      const tabB = setup({ relay, mint, store: sharedStore, lightningAddress: server, now });
      await tabB.wallet.load();
      await tabB.wallet.syncLightningAddress();
      expect(server.registration?.walletPubkey).toBe(newerKey);

      // A payment arrives for newerKey; tabA (still open) must collect it without reloading.
      mint.lockedQuote('q-tab-reconciled', 21, newerKey);
      server.add('q-tab-reconciled', newerKey);
      expect(await tabA.wallet.syncLightningAddress()).toBe(21);
      expect(server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q-tab-reconciled' }]);
    });

    it('registers only durable kind-17375 mints and never an ephemeral local-only balance mint', async () => {
      const s = await ready();
      // Local store has proofs on MINT_2, but durable kind 17375 only lists MINT.
      await s.store.update((state) => {
        state.mints.push(v.MINT_2);
        state.proofs[v.MINT_2] = [{ id: 'k', amount: 10, secret: 'ephemeral-proof', C: '02' + '0'.repeat(64) }];
      });
      s.server.allowedMints = [v.MINT_2];

      await s.wallet.syncLightningAddress();

      // Only durable MINT was tried; ephemeral MINT_2 was never registered.
      expect(s.server.calls.filter((call) => call.startsWith('register'))).toEqual([`register ${MINT}`]);
      expect(s.server.registration).toBeNull();
    });

    it('replaces a registration on a mint the wallet does not use', async () => {
      const s = await ready();
      s.server.registration = { mintUrl: v.MINT_2, walletPubkey: s.key, address: 'alice@divine.video' };

      await s.wallet.syncLightningAddress();

      expect(s.server.registration.mintUrl).toBe(MINT);
    });

    it('tries the wallet\'s next mint when the server does not issue invoices on the first', async () => {
      const s = await ready();
      await s.wallet.addMint(v.MINT_2);
      s.server.allowedMints = [v.MINT_2];

      await s.wallet.syncLightningAddress();

      expect(s.server.calls.filter((call) => call.startsWith('register'))).toEqual([`register ${MINT}`, `register ${v.MINT_2}`]);
      expect(s.server.registration).toMatchObject({ mintUrl: v.MINT_2, walletPubkey: s.key });
    });

    it('registers only a mint where the wallet can collect the resulting ecash', async () => {
      const s = await ready();
      await s.wallet.addMint(v.MINT_2);
      s.server.allowedMints = [MINT, v.MINT_2];
      s.mint.withoutRestore.add(MINT);

      await s.wallet.syncLightningAddress();

      expect(s.server.calls.filter((call) => call.startsWith('register'))).toEqual([`register ${v.MINT_2}`]);
      expect(s.server.registration?.mintUrl).toBe(v.MINT_2);
    });

    it.each([
      ['the account has no username', (server: FakeLightningServer) => { server.hasUsername = false; }],
      ['the server has Lightning addresses switched off', (server: FakeLightningServer) => { server.enabled = false; }],
    ])('stops after one attempt when %s', async (_label, arrange) => {
      const s = await ready();
      await s.wallet.addMint(v.MINT_2);
      arrange(s.server);

      await s.wallet.syncLightningAddress();

      expect(s.server.calls.filter((call) => call.startsWith('register'))).toHaveLength(1);
      expect(s.server.registration).toBeNull();
    });

    it('does not register when the registration cannot be read, and still collects', async () => {
      const s = await ready();
      s.server.failRegistrationRead = true;
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);

      expect(await s.wallet.syncLightningAddress()).toBe(21);

      expect(s.server.calls.some((call) => call.startsWith('register'))).toBe(false);
    });

    it('does nothing when the wallet was given no Lightning address server', async () => {
      const s = setup();
      await s.wallet.load();

      expect(await s.wallet.syncLightningAddress()).toBe(0);
    });

    it('does nothing when the signer is not this wallet\'s account', async () => {
      let signerPubkey = v.NOSTR_PUBKEY;
      const real = signerFor(v.NOSTR_PRIVKEY);
      const signer: NostrSigner = {
        getPublicKey: async () => signerPubkey,
        signEvent: (event) => real.signEvent(event),
        nip44: real.nip44,
      };
      const s = await ready({ signer });
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      signerPubkey = v.SENDER_PUBKEY;

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.calls).toEqual([]);
    });

    it('does nothing until the wallet is loaded', async () => {
      const server = new FakeLightningServer();
      const s = setup({ lightningAddress: server });

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(server.calls).toEqual([]);
    });
  });

  it('shows payments collected by another tab when this tab refreshes', async () => {
    const s = await ready();
    const other = setup({ relay: s.relay, mint: s.mint, store: s.store });
    await other.wallet.load();
    s.mint.lockedQuote('q1', 21, s.key);
    s.server.add('q1', s.key);

    expect(await s.wallet.syncLightningAddress()).toBe(21);
    expect(other.wallet.getSnapshot().total).toBe(0);

    await other.wallet.refresh();

    expect(other.wallet.getSnapshot().total).toBe(21);
  });

  describe('collecting', () => {
    it('mints a paid quote into the balance, then reports it', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      let balanceWhenReported = -1;
      s.server.onReport = async () => {
        balanceWhenReported = sumProofs((await s.store.read()).proofs[MINT] ?? []);
      };

      expect(await s.wallet.syncLightningAddress()).toBe(21);

      expect(s.wallet.getSnapshot()).toMatchObject({ total: 21, balances: { [MINT]: 21 } });
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      // The ecash was saved before the server was told to stop listing the quote.
      expect(balanceWhenReported).toBe(21);
    });

    it('publishes the collected ecash as a token event', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);

      await s.wallet.syncLightningAddress();
      await idle(s.wallet);

      const token = parseTokenContent(await decrypt(s.signer, s.relay.ofKind(KIND_TOKEN)[0].content))!;
      expect(sumProofs(token.proofs)).toBe(21);
    });

    it('leaves an unpaid quote alone while its invoice can still be paid', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key, 'UNPAID');
      s.server.add('q1', s.key, { expiresAt: nowSeconds + 60 });

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.reported).toEqual([]);
    });

    it('keeps an unpaid quote listed for an hour after its invoice expired, then reports it', async () => {
      let clock = NOW;
      const s = await ready({ now: () => clock });
      s.mint.lockedQuote('q1', 21, s.key, 'UNPAID');
      s.server.add('q1', s.key, { expiresAt: nowSeconds - 60 });

      await s.wallet.syncLightningAddress();
      expect(s.server.reported).toEqual([]);

      clock += 3600_000;
      await s.wallet.syncLightningAddress();
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      expect(s.wallet.getSnapshot().total).toBe(0);
    });

    it('goes by the later expiry when the mint and the server disagree', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key, 'UNPAID', nowSeconds + 600);
      s.server.add('q1', s.key, { expiresAt: nowSeconds - 7200 });

      await s.wallet.syncLightningAddress();

      expect(s.server.reported).toEqual([]);
    });

    it.each([
      ['the mint says a payment is in flight', (mint: FakeMint, key: string) => mint.lockedQuote('q1', 21, key, 'PENDING')],
      ['the mint cannot be asked', (mint: FakeMint, key: string) => {
        mint.lockedQuote('q1', 21, key, 'UNPAID');
        mint.failDepositChecks = true;
      }],
    ])('never reports an expired quote when %s', async (_label, arrange) => {
      const s = await ready();
      arrange(s.mint, s.key);
      s.server.add('q1', s.key, { expiresAt: nowSeconds - 86_400 });

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.reported).toEqual([]);
      expect(s.mint.arrived).toBe(0);
    });

    it('keeps a partially issued quote listed and retains other recorded requests after recovering one request', async () => {
      const s = await ready();
      // Quote has 21 sats paid, 8 already issued (recovered below), and 13 still PAID/remaining.
      s.mint.lockedQuote('q-partial', 13, s.key, 'PAID');
      s.server.add('q-partial', s.key);
      s.mint.signed.add('partial-8');
      await s.store.update((state) => {
        state.pendingOps.push(
          {
            id: 'op-1',
            kind: 'deposit',
            mint: MINT,
            quote: 'q-partial',
            outputs: { keep: [{ amount: 8, secret: 'partial-8' }], send: [] },
            spends: [],
            createdAt: nowSeconds,
          },
          {
            id: 'op-2',
            kind: 'deposit',
            mint: MINT,
            quote: 'q-partial',
            outputs: { keep: [{ amount: 13, secret: 'partial-13' }], send: [] },
            spends: [],
            createdAt: nowSeconds,
          },
        );
      });

      expect(await s.wallet.syncLightningAddress()).toBe(8);
      expect(s.wallet.getSnapshot().total).toBe(8);
      // Quote stays listed on the server and op-2 stays on record until remaining balance is issued.
      expect(s.server.reported).toEqual([]);
      expect((await s.store.read()).pendingOps.map((op) => op.id)).toEqual(['op-2']);
    });

    it('restores all signed requests on a fully issued quote before clearing or reporting it', async () => {
      const s = await ready();
      s.mint.lockedQuote('q-two-signed', 21, s.key, 'ISSUED');
      s.server.add('q-two-signed', s.key);
      s.mint.signed.add('part-8');
      s.mint.signed.add('part-13');
      await s.store.update((state) => {
        state.pendingOps.push(
          {
            id: 'op-1',
            kind: 'deposit',
            mint: MINT,
            quote: 'q-two-signed',
            outputs: { keep: [{ amount: 8, secret: 'part-8' }], send: [] },
            spends: [],
            createdAt: nowSeconds,
          },
          {
            id: 'op-2',
            kind: 'deposit',
            mint: MINT,
            quote: 'q-two-signed',
            outputs: { keep: [{ amount: 13, secret: 'part-13' }], send: [] },
            spends: [],
            createdAt: nowSeconds,
          },
        );
      });

      expect(await s.wallet.syncLightningAddress()).toBe(21);
      expect(s.wallet.getSnapshot().total).toBe(21);
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q-two-signed' }]);
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('keeps sibling pending requests during refresh when one request for a partially paid quote is recovered', async () => {
      const s = await ready();
      s.mint.lockedQuote('q-refresh-partial', 13, s.key, 'PAID');
      s.mint.signed.add('part-8');
      await s.store.update((state) => {
        state.pendingOps.push(
          {
            id: 'op-1',
            kind: 'deposit',
            mint: MINT,
            quote: 'q-refresh-partial',
            outputs: { keep: [{ amount: 8, secret: 'part-8' }], send: [] },
            spends: [],
            createdAt: nowSeconds,
          },
          {
            id: 'op-2',
            kind: 'deposit',
            mint: MINT,
            quote: 'q-refresh-partial',
            outputs: { keep: [{ amount: 13, secret: 'part-13' }], send: [] },
            spends: [],
            createdAt: nowSeconds,
            emptySince: nowSeconds,
            stale: true,
          },
        );
      });

      await s.wallet.refresh();

      expect(s.wallet.getSnapshot().total).toBe(8);
      expect((await s.store.read()).pendingOps.map((op) => op.id)).toEqual(['op-2']);
    });

    it('keeps a quote listed after a successful mint when the follow-up status still shows a remaining balance', async () => {
      const s = await ready();
      s.mint.lockedQuote('q-partial-mint', 8, s.key, 'PAID');
      s.server.add('q-partial-mint', s.key);
      const origMint = s.mint.mintDeposit.bind(s.mint);
      s.mint.mintDeposit = async (mintUrl, amount, quoteId, options) => {
        const proofs = await origMint(mintUrl, amount, quoteId, options);
        // Simulate mint keeping quote PAID with 13 sats remaining after issuing 8 sats.
        s.mint.deposits.set(quoteId, { amount: 13, state: 'PAID', lockXOnly: s.key });
        return proofs;
      };

      expect(await s.wallet.syncLightningAddress()).toBe(8);
      expect(s.wallet.getSnapshot().total).toBe(8);
      expect(s.server.reported).toEqual([]);
    });

    it('caps unreachable restore calls per request across stale records for one quote', async () => {
      const s = await ready();
      s.mint.lockedQuote('q-many-stale', 21, s.key, 'ISSUED');
      await s.store.update((state) => {
        for (let index = 0; index < 6; index++) {
          state.pendingOps.push({
            id: `stale-${index}`,
            kind: 'deposit',
            mint: MINT,
            quote: 'q-many-stale',
            outputs: { keep: [{ amount: 21, secret: `stale-secret-${index}` }], send: [] },
            spends: [],
            createdAt: nowSeconds,
            emptySince: nowSeconds,
            stale: true,
          });
        }
      });
      s.mint.failDepositChecks = true;
      s.mint.failRestore = true;
      s.mint.restoreCalls = 0;

      await s.wallet.refresh();

      expect(s.mint.restoreCalls).toBe(2);
      expect((await s.store.read()).pendingOps).toHaveLength(6);
    });

    it('never reports an unexpired quote whose mint status is inconclusive (PENDING)', async () => {
      const s = await ready();
      s.mint.lockedQuote('q-contradictory', 21, s.key, 'PENDING');
      s.server.add('q-contradictory', s.key, { expiresAt: nowSeconds + 3600 });

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.reported).toEqual([]);
      expect(s.mint.arrived).toBe(0);
    });

    it('reports a quote the mint has already issued, without minting again', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key, 'ISSUED');
      s.server.add('q1', s.key);

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      expect(s.wallet.getSnapshot().total).toBe(0);
    });

    it('reports on the next run when the first report did not arrive, without minting twice', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      s.server.failReports = true;
      await expect(s.wallet.syncLightningAddress()).rejects.toThrow('server error');
      expect(s.wallet.getSnapshot().total).toBe(21);

      s.server.failReports = false;
      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      expect(s.wallet.getSnapshot().total).toBe(21);
    });

    it('collects one quote when the mint fails on another', async () => {
      const s = await ready();
      s.server.add('missing', s.key);
      s.mint.lockedQuote('q2', 8, s.key);
      s.server.add('q2', s.key);

      expect(await s.wallet.syncLightningAddress()).toBe(8);

      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q2' }]);
    });

    it('does not contact a mint the wallet does not use, whatever the server lists', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key, { mintUrl: 'https://elsewhere.example.com' });

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.mint.depositChecks).toEqual([]);
      expect(s.wallet.getSnapshot().mints).toEqual([MINT]);
      expect(s.server.reported).toEqual([]);
    });

    it('skips a quote for a key this wallet does not hold', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, 'ee'.repeat(32));
      s.server.add('q1', 'ee'.repeat(32));

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.mint.depositChecks).toEqual([]);
      expect(s.server.reported).toEqual([]);
    });

    it.each([
      ['another key', 'ee'.repeat(32)],
      ['no key', undefined],
    ])('does not sign for a quote the mint says is locked to %s', async (_label, mintSideLock) => {
      const s = await ready();
      s.mint.deposits.set('q1', { amount: 21, state: 'PAID', lockXOnly: mintSideLock });
      s.server.add('q1', s.key);

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.mint.arrived).toBe(0);
      expect(s.server.reported).toEqual([]);
    });

    it('collects a quote locked to a wallet key this device has since replaced', async () => {
      const relay = new FakeRelay();
      relay.lagging = true;
      const mint = new FakeMint();
      let clock = NOW;
      const now = () => clock;

      // Two devices sign in before the relay serves either wallet; this one loses.
      const loser = setup({ relay, mint, now });
      await loser.wallet.load();
      const losingKey = walletPubkeyXOnly(parseWalletContent(await decrypt(loser.signer, (await loser.store.read()).walletEvent!.content))!.privkey);
      clock += 5000;
      await setup({ relay, mint, now }).wallet.load();
      relay.catchUp();
      clock += 60_000;

      const server = new FakeLightningServer();
      const reloaded = setup({ relay, mint, now, store: loser.store, lightningAddress: server });
      await reloaded.wallet.load();
      const currentKey = walletPubkeyXOnly(parseWalletContent(await decrypt(reloaded.signer, (await reloaded.store.read()).walletEvent!.content))!.privkey);
      expect(currentKey).not.toBe(losingKey);

      // An invoice was handed out while the losing key was the registered one.
      mint.lockedQuote('q1', 21, losingKey);
      server.add('q1', losingKey);

      expect(await reloaded.wallet.syncLightningAddress()).toBe(21);
      expect(server.registration!.walletPubkey).toBe(currentKey);
    });

    it('still collects a quote on a retired wallet mint after reload when that mint holds zero local proofs', async () => {
      const relay = new FakeRelay();
      relay.lagging = true;
      const mint = new FakeMint();
      let clock = NOW;
      const now = () => clock;

      // Losing device uses MINT_2; winning device only uses MINT.
      const loser = setup({ relay, mint, now, defaultMints: [v.MINT_2] });
      await loser.wallet.load();
      const losingKey = walletPubkeyXOnly(parseWalletContent(await decrypt(loser.signer, (await loser.store.read()).walletEvent!.content))!.privkey);

      clock += 5000;
      await setup({ relay, mint, now, defaultMints: [MINT] }).wallet.load();
      relay.catchUp();
      clock += 60_000;

      const server = new FakeLightningServer();
      const reloaded = setup({ relay, mint, now, store: loser.store, lightningAddress: server, defaultMints: [v.MINT_2] });
      await reloaded.wallet.load();
      expect(reloaded.wallet.getSnapshot().mints).toEqual([MINT]);

      // A quote was issued on the retired wallet's mint (MINT_2) for the retired key.
      mint.lockedQuote('q-retired-mint', 21, losingKey);
      server.add('q-retired-mint', losingKey, { mintUrl: v.MINT_2 });

      expect(await reloaded.wallet.syncLightningAddress()).toBe(21);
      expect(reloaded.wallet.getSnapshot().balances[v.MINT_2]).toBe(21);
      expect(server.reported).toEqual([{ mintUrl: v.MINT_2, quoteId: 'q-retired-mint' }]);
    });

    it('reports in batches the server accepts', async () => {
      const s = await ready();
      s.server.pageSize = 450;
      for (let index = 0; index < 450; index++) {
        s.mint.lockedQuote(`q${index}`, 1, s.key, 'ISSUED');
        s.server.add(`q${index}`, s.key);
      }

      await s.wallet.syncLightningAddress();

      expect(s.server.calls.filter((call) => call.startsWith('report'))).toEqual(['report 200', 'report 200', 'report 50']);
    });

    it('reaches a paid quote behind pages of unpaid ones in a single run', async () => {
      const s = await ready();
      s.server.pageSize = 2;
      for (const id of ['a', 'b', 'c']) {
        s.mint.lockedQuote(id, 1, s.key, 'UNPAID');
        s.server.add(id, s.key);
      }
      s.mint.lockedQuote('paid', 34, s.key);
      s.server.add('paid', s.key);

      expect(await s.wallet.syncLightningAddress()).toBe(34);

      // A full page always comes with a cursor, so the end shows as an empty page.
      expect(s.server.calls.filter((call) => call.startsWith('list'))).toEqual(['list start', 'list b', 'list paid']);
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'paid' }]);
    });

    it('stops after five pages, resumes there on the next run, then starts over', async () => {
      const s = await ready();
      s.server.pageSize = 1;
      for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
        s.mint.lockedQuote(id, 1, s.key, 'UNPAID');
        s.server.add(id, s.key);
      }
      s.mint.lockedQuote('paid', 34, s.key);
      s.server.add('paid', s.key);

      expect(await s.wallet.syncLightningAddress()).toBe(0);
      expect(s.server.calls.filter((call) => call.startsWith('list'))).toEqual(['list start', 'list a', 'list b', 'list c', 'list d']);

      s.server.calls.length = 0;
      expect(await s.wallet.syncLightningAddress()).toBe(34);
      expect(s.server.calls.filter((call) => call.startsWith('list'))).toEqual(['list e', 'list f', 'list paid']);

      s.server.calls.length = 0;
      await s.wallet.syncLightningAddress();
      expect(s.server.calls.filter((call) => call.startsWith('list'))[0]).toBe('list start');
    });

    it('keeps what one page collected when listing the next page fails', async () => {
      const s = await ready();
      s.server.pageSize = 1;
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      s.server.add('q2', s.key);
      s.server.failListAfter = 1;

      await expect(s.wallet.syncLightningAddress()).rejects.toThrow('server error');

      expect(s.wallet.getSnapshot().total).toBe(21);
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
    });

    it('waits for a payment in progress before minting, so neither write overwrites the other', async () => {
      const s = await ready();
      await fund(s, 100);
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      // Hold a payment at the mint, with the wallet's proofs already read.
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      let reachedMint = () => {};
      const atMint = new Promise<void>((resolve) => { reachedMint = resolve; });
      s.mint.onMelt = () => {
        reachedMint();
        return held;
      };
      const payment = s.wallet.payInvoice('lnbc:10');
      await atMint;
      s.mint.depositChecks.length = 0;

      const sync = s.wallet.syncLightningAddress();
      await vi.waitFor(() => expect(s.mint.depositChecks).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The quote is known to be paid, and still nothing has been asked of the mint.
      expect(s.mint.deposits.get('q1')!.state).toBe('PAID');

      release();
      const paid = await payment;
      expect(paid.status).toBe('paid');
      expect(await sync).toBe(21);
      expect(s.wallet.getSnapshot().total).toBe(100 - paid.spent! + 21);
    });

    it('keeps the ecash when the mint issues it and the answer is lost', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      s.mint.fault = 'answer-lost';

      expect(await s.wallet.syncLightningAddress()).toBe(21);

      expect(s.wallet.getSnapshot().total).toBe(21);
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('recovers on a later run when the mint could not be asked what it had issued', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      s.mint.fault = 'answer-lost';
      s.mint.failRestore = true;
      expect(await s.wallet.syncLightningAddress()).toBe(0);
      expect(s.wallet.getSnapshot().total).toBe(0);
      // Not reported: the server still lists the quote, and the request is on record.
      expect(s.server.reported).toEqual([]);
      expect((await s.store.read()).pendingOps).toMatchObject([{ kind: 'deposit', mint: MINT, quote: 'q1' }]);

      s.mint.fault = 'none';
      s.mint.failRestore = false;
      expect(await s.wallet.syncLightningAddress()).toBe(21);

      expect(s.wallet.getSnapshot().total).toBe(21);
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('does not take a request on record for the same quote id at another mint for this quote', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      // On record: a request for a quote with the same id at a different mint, which that mint signed.
      s.mint.signed.add('signed-elsewhere');
      await s.store.update((state) => {
        state.pendingOps.push({
          id: 'elsewhere',
          kind: 'deposit',
          mint: v.MINT_2,
          quote: 'q1',
          outputs: { keep: [{ amount: 5, secret: 'signed-elsewhere' }], send: [] },
          spends: [],
          createdAt: nowSeconds,
        });
      });

      expect(await s.wallet.syncLightningAddress()).toBe(21);

      expect(s.mint.deposits.get('q1')!.state).toBe('ISSUED');
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
    });

    it('does not ask again while an earlier request may still arrive, then asks once it cannot', async () => {
      let clock = NOW;
      const s = await ready({ now: () => clock });
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      s.mint.fault = 'dropped';
      expect(await s.wallet.syncLightningAddress()).toBe(0);
      expect((await s.store.read()).pendingOps).toHaveLength(1);

      s.mint.fault = 'none';
      expect(await s.wallet.syncLightningAddress()).toBe(0);
      expect(s.mint.arrived).toBe(0);
      expect(s.server.reported).toEqual([]);

      clock += 4 * 60_000;
      expect(await s.wallet.syncLightningAddress()).toBe(21);
      expect(s.mint.arrived).toBe(1);
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('does not ask again about a request whose wait is over while the quote is still only paid', async () => {
      let clock = NOW;
      const s = await ready({ now: () => clock });
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      s.mint.fault = 'dropped';
      await s.wallet.syncLightningAddress();
      // The first request's wait ends; a second is made and is lost too.
      clock += 4 * 60_000;
      await s.wallet.syncLightningAddress();
      expect((await s.store.read()).pendingOps.map((operation) => !!operation.stale)).toEqual([true, false]);

      s.mint.restoreCalls = 0;
      clock += 60_000;
      expect(await s.wallet.syncLightningAddress()).toBe(0);

      // Only the request still within its wait is asked about.
      expect(s.mint.restoreCalls).toBe(1);
    });

    it('finds the ecash in one recorded request when the mint cannot answer for another', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key, 'ISSUED');
      s.server.add('q1', s.key);
      s.mint.unanswerable.add('unanswerable');
      s.mint.signed.add('holds-the-ecash');
      await s.store.update((state) => {
        for (const secret of ['unanswerable', 'holds-the-ecash']) {
          state.pendingOps.push({
            id: secret,
            kind: 'deposit',
            mint: MINT,
            quote: 'q1',
            outputs: { keep: [{ amount: 21, secret }], send: [] },
            spends: [],
            createdAt: nowSeconds,
          });
        }
      });

      expect(await s.wallet.syncLightningAddress()).toBe(21);

      expect(s.wallet.getSnapshot().total).toBe(21);
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('leaves a quote listed when the mint cannot answer for a request made for it', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key, 'ISSUED');
      s.server.add('q1', s.key);
      s.mint.unanswerable.add('unanswerable');
      await s.store.update((state) => {
        state.pendingOps.push({
          id: 'unanswerable',
          kind: 'deposit',
          mint: MINT,
          quote: 'q1',
          outputs: { keep: [{ amount: 21, secret: 'unanswerable' }], send: [] },
          spends: [],
          createdAt: nowSeconds,
        });
      });

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.reported).toEqual([]);
      expect((await s.store.read()).pendingOps).toHaveLength(1);
    });

    describe('a request that arrives at the mint after the wallet stopped waiting for it', () => {
      /** A wallet whose one recorded request for each paid quote has outlived its wait, unsigned. */
      async function withStaleRequest(quotes = ['q1']) {
        const clock = { ms: NOW };
        const x = await ready({ now: () => clock.ms });
        for (const quote of quotes) {
          x.mint.lockedQuote(quote, 21, x.key);
          x.server.add(quote, x.key);
        }
        x.mint.fault = 'dropped';
        await x.wallet.syncLightningAddress();
        // Its wait ends. A second request is made and the mint refuses that one.
        clock.ms += 4 * 60_000;
        x.mint.fault = 'refused';
        await x.wallet.syncLightningAddress();
        x.mint.fault = 'none';
        const records = (await x.store.read()).pendingOps;
        expect(records).toMatchObject(quotes.map((quote) => ({ kind: 'deposit', quote, stale: true })));
        /** The request arrives after all, and another holder of the key reports the quote. */
        const land = (quote = 'q1', reportedElsewhere = false) => {
          x.mint.land(records.find((record) => record.quote === quote)!);
          x.mint.deposits.get(quote)!.state = 'ISSUED';
          if (reportedElsewhere) x.server.reported.push({ mintUrl: MINT, quoteId: quote });
        };
        return { x, land, now: () => clock.ms };
      }

      it.each([
        ['the next sync', async (x: Setup) => {
          await x.wallet.syncLightningAddress();
          return x.wallet;
        }],
        ['the next refresh', async (x: Setup) => {
          await x.wallet.refresh();
          return x.wallet;
        }],
        ['the next load, with no Lightning address server configured', async (x: Setup, now: () => number) => {
          const reopened = setup({ relay: x.relay, mint: x.mint, store: x.store, now });
          await reopened.wallet.load();
          return reopened.wallet;
        }],
      ])('is recovered by %s, after another device reported the quote', async (_label, run) => {
        const { x, land, now } = await withStaleRequest();
        land();
        // Another device holding the same wallet key runs first. It finds the
        // quote issued, has no request of its own on record, and reports it.
        const y = setup({ relay: x.relay, mint: x.mint, lightningAddress: x.server, now });
        await y.wallet.load();
        expect(await y.wallet.syncLightningAddress()).toBe(0);
        expect(x.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);

        const wallet = await run(x, now);

        expect(wallet.getSnapshot().total).toBe(21);
        expect((await x.store.read()).pendingOps).toEqual([]);
      });

      it('is recovered when it lands between the wallet\'s look at its records and its look at the list', async () => {
        const { x, land } = await withStaleRequest();
        x.mint.depositChecks.length = 0;
        x.mint.onDepositCheck = (count) => {
          if (count === 2) land();
        };

        expect(await x.wallet.syncLightningAddress()).toBe(21);

        expect(x.wallet.getSnapshot().total).toBe(21);
        expect(x.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
        expect((await x.store.read()).pendingOps).toEqual([]);
      });

      it('is published as a token event once recovered', async () => {
        const { x, land } = await withStaleRequest();
        land('q1', true);
        const before = x.relay.ofKind(KIND_TOKEN).length;

        expect(await x.wallet.syncLightningAddress()).toBe(21);
        await idle(x.wallet);

        expect(x.relay.ofKind(KIND_TOKEN).length).toBeGreaterThan(before);
      });

      it('recovers signed ecash via restore when the mint no longer serves the quote', async () => {
        const { x, land } = await withStaleRequest();
        land('q1', true);
        // The mint has purged the quote record, so getDeposit throws "quote not found",
        // but NUT-09 restore still holds the signed outputs.
        x.mint.deposits.delete('q1');

        await x.wallet.refresh();

        expect(x.wallet.getSnapshot().total).toBe(21);
        expect((await x.store.read()).pendingOps).toEqual([]);
      });

      it('recovers signed ecash via restore even when the quote endpoint fails as unreachable', async () => {
        const { x, land } = await withStaleRequest();
        land('q1', true);
        x.mint.failDepositChecks = true;

        await x.wallet.refresh();

        expect(x.wallet.getSnapshot().total).toBe(21);
        expect((await x.store.read()).pendingOps).toEqual([]);
      });

      it('keeps the record when the quote is unavailable and restore finds nothing', async () => {
        const { x } = await withStaleRequest();
        x.mint.deposits.delete('q1');

        await x.wallet.refresh();

        expect(x.wallet.getSnapshot().total).toBe(0);
        expect((await x.store.read()).pendingOps).toHaveLength(1);
      });

      it('is recovered for one quote when the mint cannot be asked about another', async () => {
        const { x, land } = await withStaleRequest(['qa', 'qb']);
        land('qb', true);
        // The mint no longer knows the first quote at all.
        x.mint.deposits.delete('qa');
        x.server.reported.push({ mintUrl: MINT, quoteId: 'qa' });

        await x.wallet.refresh();

        expect(x.wallet.getSnapshot().total).toBe(21);
        expect((await x.store.read()).pendingOps).toMatchObject([{ quote: 'qa' }]);
      });

      it('is recovered when an ordinary deposit at another mint has the same quote ID', async () => {
        const { x, land } = await withStaleRequest();
        await x.store.update((state) => {
          state.deposits.push({ mint: v.MINT_2, quote: 'q1', request: 'lnbc-other', amount: 5, createdAt: nowSeconds });
        });
        land('q1', true);

        await x.wallet.refresh();

        expect(x.wallet.getSnapshot().balances[MINT]).toBe(21);
      });

      it('is not recovered in the middle of a payment: the wallet lock is taken first', async () => {
        const { x, land } = await withStaleRequest();
        await fund(x, 100);
        land('q1', true);
        // Hold a payment at the mint, with the wallet's proofs already read.
        let release = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        let reachedMint = () => {};
        const atMint = new Promise<void>((resolve) => { reachedMint = resolve; });
        x.mint.onMelt = () => {
          reachedMint();
          return held;
        };
        const payment = x.wallet.payInvoice('lnbc:10');
        await atMint;
        x.mint.depositChecks.length = 0;
        x.mint.restoreCalls = 0;

        const sync = x.wallet.syncLightningAddress();
        for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
        // Nothing is asked of the mint about the recorded request while the payment holds the lock.
        expect(x.mint.depositChecks).toEqual([]);
        expect(x.mint.restoreCalls).toBe(0);

        release();
        const paid = await payment;
        expect(paid.status).toBe('paid');
        expect(await sync).toBe(21);
        expect(x.wallet.getSnapshot().total).toBe(100 - paid.spent! + 21);
      });

      it('stops asking a mint that does not answer after two tries in a pass over the records', async () => {
        const s = await ready();
        await s.store.update((state) => {
          for (let index = 0; index < 10; index++) {
            s.mint.lockedQuote(`q${index}`, 1, s.key);
            state.pendingOps.push({
              id: `request-${index}`,
              kind: 'deposit',
              mint: MINT,
              quote: `q${index}`,
              outputs: { keep: [{ amount: 1, secret: `output-${index}` }], send: [] },
              spends: [],
              createdAt: nowSeconds,
              emptySince: nowSeconds,
              stale: true,
            });
          }
        });
        s.mint.failDepositChecks = true;

        await s.wallet.refresh();

        expect(s.mint.depositChecks).toHaveLength(2);
        expect((await s.store.read()).pendingOps).toHaveLength(10);
      });

      it('is left on record while the quote is still only paid', async () => {
        const { x } = await withStaleRequest();
        x.server.reported.push({ mintUrl: MINT, quoteId: 'q1' });

        expect(await x.wallet.syncLightningAddress()).toBe(0);
        await x.wallet.refresh();

        expect((await x.store.read()).pendingOps).toHaveLength(1);
      });
    });

    it('treats a quote as settled when its recorded request was carried out and its ecash already spent', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      s.mint.fault = 'dropped';
      await s.wallet.syncLightningAddress();
      s.mint.fault = 'none';
      const [record] = (await s.store.read()).pendingOps;
      // The list path reads the quote as paid. Then the request lands, and its
      // ecash is spent by another holder of the wallet's proofs.
      const ask = s.mint.getDeposit.bind(s.mint);
      let asked = 0;
      s.mint.getDeposit = async (mint, quote) => {
        const status = await ask(mint, quote);
        if (++asked === 2) {
          s.mint.land(record);
          s.mint.deposits.get('q1')!.state = 'ISSUED';
          (record.outputs.keep as Array<{ secret: string }>).forEach((output) => s.mint.spent.add(output.secret));
        }
        return status;
      };
      const arrived = s.mint.arrived;

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      // No second request is made for it, and the server is told it is done.
      expect(s.mint.arrived).toBe(arrived);
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('leaves a request recorded for an ordinary deposit to that deposit', async () => {
      const s = await ready();
      const deposit = await s.wallet.startDeposit(100);
      s.mint.payDeposit(deposit.quote);
      s.mint.fault = 'dropped';
      await expect(s.wallet.checkDeposit(deposit.quote)).rejects.toThrow('Failed to fetch');
      expect((await s.store.read()).pendingOps).toMatchObject([{ kind: 'deposit', quote: deposit.quote }]);
      s.mint.fault = 'none';

      await s.wallet.refresh();
      s.mint.depositChecks.length = 0;
      await s.wallet.syncLightningAddress();

      // The quote is not asked about the way a Lightning address quote is.
      expect(s.mint.depositChecks).toEqual([]);
    });

    it('stops asking a mint that does not answer after two tries in a run', async () => {
      const s = await ready();
      for (let index = 0; index < 50; index++) {
        s.mint.lockedQuote(`q${index}`, 1, s.key);
        s.server.add(`q${index}`, s.key);
      }
      s.mint.failDepositChecks = true;

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.mint.depositChecks).toHaveLength(2);
      expect(s.server.reported).toEqual([]);
    });

    it('forgets its own requests for a quote that another holder of the key collected', async () => {
      let clock = NOW;
      const s = await ready({ now: () => clock });
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      s.mint.fault = 'dropped';
      await s.wallet.syncLightningAddress();
      expect((await s.store.read()).pendingOps).toHaveLength(1);
      s.mint.fault = 'none';
      // Another device mints the quote.
      s.mint.deposits.get('q1')!.state = 'ISSUED';

      // While this wallet's own request might still arrive, the quote stays listed.
      clock += 60_000;
      expect(await s.wallet.syncLightningAddress()).toBe(0);
      expect(s.server.reported).toEqual([]);

      clock += 4 * 60_000;
      expect(await s.wallet.syncLightningAddress()).toBe(0);
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      expect((await s.store.read()).pendingOps).toEqual([]);
      expect(s.mint.arrived).toBe(0);
      expect(s.wallet.getSnapshot().total).toBe(0);
    });

    it('leaves a quote listed when its mint is refused before anything is sent', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      // What the mint layer does for a mint that cannot restore ecash after a lost answer.
      vi.spyOn(s.mint, 'mintDeposit').mockRejectedValue(new UnsupportedMintError('This mint cannot restore ecash'));

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.reported).toEqual([]);
      expect((await s.store.read()).pendingOps).toEqual([]);
    });

    it('comes back to a page whose report failed, and reports then', async () => {
      const s = await ready();
      s.server.pageSize = 1;
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);
      s.mint.lockedQuote('q2', 1, s.key, 'UNPAID');
      s.server.add('q2', s.key);
      s.server.failReports = true;
      await expect(s.wallet.syncLightningAddress()).rejects.toThrow('server error');

      s.server.failReports = false;
      s.server.calls.length = 0;
      await s.wallet.syncLightningAddress();

      expect(s.server.calls.filter((call) => call.startsWith('list'))[0]).toBe('list start');
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q1' }]);
      expect(s.wallet.getSnapshot().total).toBe(21);
    });

    it('starts from the oldest quote again after the server refuses where it had got to', async () => {
      const s = await ready();
      s.server.pageSize = 1;
      for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
        s.mint.lockedQuote(id, 1, s.key, 'UNPAID');
        s.server.add(id, s.key);
      }
      await s.wallet.syncLightningAddress();
      s.server.refuseCursors = true;
      await expect(s.wallet.syncLightningAddress()).rejects.toThrow('cursor is not valid');

      s.server.calls.length = 0;
      await expect(s.wallet.syncLightningAddress()).rejects.toThrow('cursor is not valid');

      expect(s.server.calls.filter((call) => call.startsWith('list'))[0]).toBe('list start');
    });

    it('never reports an unpaid quote whose expiry the server did not give', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key, 'UNPAID', nowSeconds - 86_400);
      s.server.add('q1', s.key, { expiresAt: null });

      expect(await s.wallet.syncLightningAddress()).toBe(0);

      expect(s.server.reported).toEqual([]);
    });

    it('runs once when asked twice at the same time', async () => {
      const s = await ready();
      s.mint.lockedQuote('q1', 21, s.key);
      s.server.add('q1', s.key);

      const [first, second] = await Promise.all([s.wallet.syncLightningAddress(), s.wallet.syncLightningAddress()]);

      expect([first, second]).toEqual([21, 21]);
      expect(s.server.calls.filter((call) => call.startsWith('list'))).toHaveLength(1);
    });

    it('mints only the remaining amount for a partially issued ordinary deposit and keeps inconclusive expired deposits', async () => {
      let clock = 1_700_000_000_000;
      const s = await ready({ now: () => clock });
      const { quote } = await s.wallet.startDeposit(21);
      // 8 sats were already issued earlier; 13 sats remain payable.
      s.mint.deposits.set(quote, { amount: 13, state: 'PAID', hasIssuance: true });

      expect(await s.wallet.checkDeposit(quote)).toBe(true);
      expect(s.wallet.getSnapshot().total).toBe(13);

      // An inconclusive (PENDING) ordinary deposit past expiry is never dropped.
      const { quote: pendingQuote } = await s.wallet.startDeposit(10);
      s.mint.deposits.set(pendingQuote, { amount: 10, state: 'PENDING' });
      clock += 48 * 60 * 60_000;
      expect(await s.wallet.checkDeposit(pendingQuote)).toBe(false);
      expect((await s.store.read()).deposits.some((d) => d.quote === pendingQuote)).toBe(true);
    });

    it('never reports a stale UNPAID snapshot after a paid quote had a dropped mint request or newer updatedAt', async () => {
      let clock = nowSeconds * 1000;
      const s = await ready({ now: () => clock });
      s.mint.deposits.set('q-stale', {
        amount: 21,
        state: 'PAID',
        lockXOnly: s.key,
        expiry: nowSeconds - 86_400,
        updatedAt: 200,
      });
      s.server.add('q-stale', s.key, { expiresAt: nowSeconds - 86_400 });

      // First sync records a mint request whose answer is dropped.
      s.mint.fault = 'dropped';
      expect(await s.wallet.syncLightningAddress()).toBe(0);
      expect((await s.store.read()).pendingOps).toHaveLength(1);
      s.mint.fault = 'none';

      // A stale read replica returns an older UNPAID snapshot after expiry.
      s.mint.deposits.set('q-stale', {
        amount: 21,
        state: 'UNPAID',
        lockXOnly: s.key,
        expiry: nowSeconds - 86_400,
        updatedAt: 100,
      });
      clock += 6 * 60_000;
      expect(await s.wallet.syncLightningAddress()).toBe(0);
      expect(s.server.reported).toEqual([]);

      // When the mint returns PAID again, the quote still collects.
      s.mint.deposits.set('q-stale', {
        amount: 21,
        state: 'PAID',
        lockXOnly: s.key,
        expiry: nowSeconds - 86_400,
        updatedAt: 250,
      });
      expect(await s.wallet.syncLightningAddress()).toBe(21);
      expect(s.server.reported).toEqual([{ mintUrl: MINT, quoteId: 'q-stale' }]);
    });

    it('recovers signed outputs from a stale record on a partially issued quote even when unlisted', async () => {
      const s = await ready();
      const partialOutput = s.mint.output(8);
      s.mint.signed.add(partialOutput.secret);
      s.mint.deposits.set('q-partial', { amount: 13, state: 'PAID', hasIssuance: true, lockXOnly: s.key });
      await s.store.update((state) => {
        state.pendingOps.push({
          id: 'stale-partial',
          kind: 'deposit',
          mint: MINT,
          quote: 'q-partial',
          outputs: { keep: [partialOutput], send: [] },
          spends: [],
          createdAt: 0,
          stale: true,
        });
      });

      expect(await s.wallet.syncLightningAddress()).toBe(8);
      expect(s.wallet.getSnapshot().total).toBe(8);
    });

    it('shares the per-mint restore failure budget across record recovery and listed-quote collection in one sync', async () => {
      const s = await ready();
      s.mint.lockedQuote('q-budget', 21, s.key, 'ISSUED');
      s.server.add('q-budget', s.key);
      await s.store.update((state) => {
        for (let i = 0; i < 6; i++) {
          state.pendingOps.push({
            id: `op-${i}`,
            kind: 'deposit',
            mint: MINT,
            quote: 'q-budget',
            outputs: { keep: [s.mint.output(21)], send: [] },
            spends: [],
            createdAt: 0,
            stale: true,
          });
        }
      });
      let restoreCalls = 0;
      vi.spyOn(s.mint, 'restoreOutputs').mockImplementation(async () => {
        restoreCalls++;
        throw new MintUnreachableError('restore unavailable');
      });

      expect(await s.wallet.syncLightningAddress()).toBe(0);
      expect(restoreCalls).toBe(2);
      expect(s.server.reported).toEqual([]);
    });

    it('reconciles a newer kind 17375 wallet on the relay even when the server registration matches the cached wallet', async () => {
      const s = await ready();
      await s.wallet.syncLightningAddress();
      expect(s.server.registration?.walletPubkey).toBe(s.key);

      // Another device publishes a newer kind 17375 wallet with a new key.
      const newerPrivkey = '22'.repeat(32);
      const newerPubkey = walletPubkeyXOnly(newerPrivkey);
      const accountPubkey = await s.signer.getPublicKey();
      const content = await s.signer.nip44!.encrypt(
        accountPubkey,
        encodeWalletContent({ privkey: newerPrivkey, mints: [MINT] }),
      );
      const newerWalletEvent = await s.signer.signEvent({
        kind: KIND_WALLET,
        content,
        tags: [],
        created_at: nowSeconds + 120,
      });
      s.relay.events.push(newerWalletEvent);

      await s.wallet.syncLightningAddress();

      expect(s.server.registration?.walletPubkey).toBe(newerPubkey);
    });
  });
});

describe('an account that may not send or receive', () => {
  const recipientInfo = () => parseNutzapInfo(v.V9_NUTZAP_INFO)!;
  const target = { pubkey: v.NOSTR_PUBKEY, event: { id: v.V9_VIDEO_ID, kind: 34236, dTag: v.V9_VIDEO_D_TAG } };
  const retract = (s: Setup) => retractNutzapInfo({ pubkey: v.NOSTR_PUBKEY, signer: s.signer, nostr: s.relay, store: s.store, relayUrl: RELAY });

  it('sends nothing, collects nothing, takes no deposit and adds no mint while paused, and leaves the balance alone', async () => {
    let paused = false;
    const s = setup({ pubkey: v.SENDER_PUBKEY, signer: signerFor(v.SENDER_PRIVKEY), paused: () => paused });
    await s.wallet.load();
    await fund(s, 100);
    const arrived = s.mint.arrived;
    paused = true;

    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toEqual({ status: 'failed', reason: 'paused' });
    expect(await s.wallet.payInvoice('lnbc:10')).toEqual({ status: 'failed', reason: 'paused' });
    await expect(s.wallet.startDeposit(50)).rejects.toThrow('Wallet is paused');
    await expect(s.wallet.addMint(v.MINT_2)).rejects.toThrow('Wallet is paused');
    expect(await s.wallet.claimNutzaps()).toBe(0);
    expect(await s.wallet.syncLightningAddress()).toBe(0);

    expect(s.mint.arrived).toBe(arrived);
    expect(s.relay.ofKind(KIND_NUTZAP)).toEqual([]);
    expect(s.wallet.getSnapshot().total).toBe(100);

    paused = false;
    expect(await s.wallet.sendNutzap(recipientInfo(), 21, target, '')).toMatchObject({ status: 'paid' });
  });

  it('does not collect a nutzap that is waiting while paused, and collects it once that is lifted', async () => {
    const sender = setup({ pubkey: v.SENDER_PUBKEY, signer: signerFor(v.SENDER_PRIVKEY) });
    await sender.wallet.load();
    await fund(sender, 100);
    let paused = false;
    const recipient = setup({ relay: sender.relay, mint: sender.mint, defaultMints: [], paused: () => paused });
    sender.relay.events.push(await recipient.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 }));
    await recipient.wallet.load();
    const info = parseNutzapInfo(sender.relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!;
    await sender.wallet.sendNutzap(info, 21, target, '');

    paused = true;
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(await recipient.store.read()).toMatchObject({ redeemedNutzaps: [], pendingOps: [] });

    paused = false;
    expect(await recipient.wallet.claimNutzaps()).toBe(21);
  });

  it('publishes no receive record when it loads paused, and does not ask the signer for one', async () => {
    const base = signerFor(v.NOSTR_PRIVKEY);
    const signed: number[] = [];
    const signer: NostrSigner = {
      getPublicKey: () => base.getPublicKey(),
      nip44: base.nip44,
      signEvent: (event) => {
        signed.push(event.kind);
        return base.signEvent(event);
      },
    };
    const s = setup({ signer, paused: () => true });
    await s.wallet.load();
    expect(s.wallet.getSnapshot().status).toBe('ready');
    expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toEqual([]);
    expect((await s.store.read()).nutzapInfoEvent).toBeUndefined();
    expect(signed).not.toContain(KIND_NUTZAP_INFO);
  });

  it('does not register or collect a Lightning address while paused', async () => {
    let paused = true;
    const server = new FakeLightningServer();
    const s = setup({ lightningAddress: server, paused: () => paused });
    await s.wallet.load();

    expect(await s.wallet.syncLightningAddress()).toBe(0);
    expect(server.calls).toEqual([]);

    paused = false;
    await s.wallet.syncLightningAddress();
    expect(server.calls.length).toBeGreaterThan(0);
  });

  it('does not put a withdrawn receive record back while paused, however often the wallet is loaded', async () => {
    let paused = false;
    const s = setup({ paused: () => paused });
    await s.wallet.load();
    expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toHaveLength(1);

    paused = true;
    expect(await retract(s)).toBe('retracted');
    expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toEqual([]);

    for (let i = 0; i < 2; i++) {
      const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store, paused: () => paused });
      await reloaded.wallet.load();
      await reloaded.wallet.refresh();
      expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toEqual([]);
    }
  });

  it('publishes a fresh receive record, dated after the withdrawal, once the account may receive again', async () => {
    const s = setup();
    await s.wallet.load();
    const [first] = s.relay.ofKind(KIND_NUTZAP_INFO);
    await retract(s);
    const withdrawal = (await s.store.read()).nutzapRetraction!;

    const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
    await reloaded.wallet.load();
    const [second] = s.relay.ofKind(KIND_NUTZAP_INFO);
    expect(second.id).not.toBe(first.id);
    expect(second.created_at).toBeGreaterThan(withdrawal.created_at);
    expect(parseNutzapInfo(second)!.lockPubkey).toBe(parseNutzapInfo(first)!.lockPubkey);
    // The withdrawal has done its work and no longer holds anything back.
    expect((await s.store.read()).nutzapRetraction).toBeUndefined();
  });

  it('puts the receive record back on a wallet that stayed loaded through the pause, when told the pause is over', async () => {
    let paused = false;
    const s = setup({ paused: () => paused });
    await s.wallet.load();
    const [first] = s.relay.ofKind(KIND_NUTZAP_INFO);

    paused = true;
    await retract(s);
    expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toEqual([]);
    // Loading again does nothing on a wallet that is already loaded.
    await s.wallet.load();
    expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toEqual([]);

    paused = false;
    await s.wallet.resume();
    const [second] = s.relay.ofKind(KIND_NUTZAP_INFO);
    expect(second.id).not.toBe(first.id);
    expect(parseNutzapInfo(second)!.lockPubkey).toBe(parseNutzapInfo(first)!.lockPubkey);
  });

  it('puts the record back when a withdrawal went out just after the wallet had resumed', async () => {
    const s = setup();
    await s.wallet.load();
    const [first] = s.relay.ofKind(KIND_NUTZAP_INFO);

    // The restriction is lifted and the wallet resumes: its record is still served, so there is nothing to do.
    await s.wallet.resume();
    expect(s.relay.ofKind(KIND_NUTZAP_INFO).map((event) => event.id)).toEqual([first.id]);

    // A withdrawal that had passed its last check lands now, and takes the record down.
    await retract(s);
    expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toEqual([]);

    // Told again, the wallet finds the withdrawal and signs a fresh record.
    await s.wallet.resume();
    const [second] = s.relay.ofKind(KIND_NUTZAP_INFO);
    expect(second.id).not.toBe(first.id);
    expect(second.created_at).toBeGreaterThan((await s.store.read()).nutzapInfoEvent!.created_at - 1);
  });

  it('does nothing on resume while still paused, or before the wallet is loaded', async () => {
    const s = setup({ paused: () => true });
    await s.wallet.resume();
    await s.wallet.load();
    await s.wallet.resume();
    expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toEqual([]);
  });

  it('signs a fresh record when its own was withdrawn somewhere it has no note of, instead of re-sending the old one for ever', async () => {
    let clock = Date.parse('2026-12-16T00:00:00Z');
    const s = setup({ now: () => clock });
    await s.wallet.load();
    const [old] = s.relay.ofKind(KIND_NUTZAP_INFO);
    // Another device withdrew the record: the relay serves none, and this browser has no deletion stored.
    s.relay.events = s.relay.events.filter((event) => event.id !== old.id);

    // Within the time the relay can take to serve a new event, the same record is sent again.
    clock += 2 * 60_000;
    const soon = setup({ relay: s.relay, mint: s.mint, store: s.store, now: () => clock });
    await soon.wallet.load();
    expect(s.relay.ofKind(KIND_NUTZAP_INFO).map((event) => event.id)).toEqual([old.id]);

    // Long after that, an unserved record was withdrawn, and re-sending it would be ignored.
    s.relay.events = s.relay.events.filter((event) => event.id !== old.id);
    clock += 30 * 60_000;
    const later = setup({ relay: s.relay, mint: s.mint, store: s.store, now: () => clock });
    await later.wallet.load();
    const [fresh] = s.relay.ofKind(KIND_NUTZAP_INFO);
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.created_at).toBeGreaterThan(old.created_at);
  });

  it('signs such a fresh record once: if that one goes unserved too, the relay is not serving this account\'s record, and no more are signed', async () => {
    let clock = Date.parse('2026-12-16T00:00:00Z');
    const base = signerFor(v.NOSTR_PRIVKEY);
    let signedInfos = 0;
    const signer: NostrSigner = {
      getPublicKey: () => base.getPublicKey(),
      nip44: base.nip44,
      signEvent: (event) => {
        if (event.kind === KIND_NUTZAP_INFO) signedInfos += 1;
        return base.signEvent(event);
      },
    };
    const s = setup({ signer, now: () => clock });
    await s.wallet.load();
    expect(signedInfos).toBe(1);
    // A relay that accepts this account's record and never serves it.
    const hide = () => {
      s.relay.events = s.relay.events.filter((event) => event.kind !== KIND_NUTZAP_INFO);
    };

    for (let visit = 0; visit < 4; visit++) {
      hide();
      clock += 11 * 60_000;
      const again = setup({ signer, relay: s.relay, mint: s.mint, store: s.store, now: () => clock });
      await again.wallet.load();
    }
    expect(signedInfos).toBe(2);
  });

  it('signs nothing while the relay serves its record, however old the record is', async () => {
    let clock = Date.parse('2026-12-16T00:00:00Z');
    const base = signerFor(v.NOSTR_PRIVKEY);
    let signedInfos = 0;
    const signer: NostrSigner = {
      getPublicKey: () => base.getPublicKey(),
      nip44: base.nip44,
      signEvent: (event) => {
        if (event.kind === KIND_NUTZAP_INFO) signedInfos += 1;
        return base.signEvent(event);
      },
    };
    const s = setup({ signer, now: () => clock });
    await s.wallet.load();

    clock += 30 * 24 * 60 * 60_000;
    const later = setup({ signer, relay: s.relay, mint: s.mint, store: s.store, now: () => clock });
    await later.wallet.load();
    expect(signedInfos).toBe(1);
    expect(s.relay.ofKind(KIND_NUTZAP_INFO)).toHaveLength(1);
  });

  it('never re-sends the old record after a withdrawal, even if this browser still holds it or a relay still serves it', async () => {
    const s = setup();
    await s.wallet.load();
    const [old] = s.relay.ofKind(KIND_NUTZAP_INFO);
    await retract(s);
    // The relay did not act on the deletion, and the stored copy was not cleared.
    s.relay.events.push(old);
    await s.store.update((state) => {
      state.nutzapInfoEvent = old;
    });

    const reloaded = setup({ relay: s.relay, mint: s.mint, store: s.store });
    await reloaded.wallet.load();
    const current = s.relay.ofKind(KIND_NUTZAP_INFO);
    expect(current).toHaveLength(1);
    expect(current[0].id).not.toBe(old.id);
    expect(current[0].created_at).toBeGreaterThan(old.created_at);
  });
});

describe('nutzaps from accounts this one has blocked', () => {
  const target = { pubkey: v.NOSTR_PUBKEY, event: { id: v.V9_VIDEO_ID, kind: 34236, dTag: v.V9_VIDEO_D_TAG } };

  /** A recipient with one nutzap of 21 waiting from the sender, and a block list the test controls. */
  async function waiting(blockedSenders: () => Promise<ReadonlySet<string>>) {
    const sender = setup({ pubkey: v.SENDER_PUBKEY, signer: signerFor(v.SENDER_PRIVKEY) });
    await sender.wallet.load();
    await fund(sender, 100);
    const recipient = setup({ relay: sender.relay, mint: sender.mint, defaultMints: [], blockedSenders });
    sender.relay.events.push(await recipient.signer.signEvent({ kind: KIND_WALLET, content: v.V1_CIPHERTEXT, tags: [], created_at: 1765000000 }));
    await recipient.wallet.load();
    const info = parseNutzapInfo(sender.relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!;
    expect(await sender.wallet.sendNutzap(info, 21, target, '')).toMatchObject({ status: 'paid' });
    return { sender, recipient };
  }

  it('are not collected unasked, and are left exactly as they were', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    const arrived = sender.mint.arrived;

    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(recipient.wallet.getSnapshot()).toMatchObject({ total: 0, heldNutzaps: { count: 1, total: 21 } });
    // Nothing was asked of the mint and nothing was written down about the nutzap, so it stays claimable.
    expect(sender.mint.arrived).toBe(arrived);
    expect(await recipient.store.read()).toMatchObject({ redeemedNutzaps: [], pendingOps: [] });
  });

  it('can be collected when the person asks', async () => {
    const { recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    await recipient.wallet.claimNutzaps();

    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(21);
    expect(recipient.wallet.getSnapshot()).toMatchObject({ total: 21, heldNutzaps: { count: 0, total: 0 } });
  });

  it('are collected as usual once the sender is unblocked', async () => {
    let blocked = new Set([v.SENDER_PUBKEY]);
    const { recipient } = await waiting(async () => blocked);
    expect(await recipient.wallet.claimNutzaps()).toBe(0);

    blocked = new Set();
    expect(await recipient.wallet.claimNutzaps()).toBe(21);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });

  it('collects from everyone else as before', async () => {
    const { recipient } = await waiting(async () => new Set(['cc'.repeat(32)]));
    expect(await recipient.wallet.claimNutzaps()).toBe(21);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });

  it('matches the sender whatever letter case the block list uses for the key', async () => {
    const { recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY.toLowerCase()]));
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
  });

  it('collects nothing unasked when the block list cannot be read, since that is not an empty list', async () => {
    let readable = false;
    const { sender, recipient } = await waiting(async () => {
      if (!readable) throw new Error('Relay ended the read before sending all stored events');
      return new Set<string>();
    });
    const arrived = sender.mint.arrived;

    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(sender.mint.arrived).toBe(arrived);
    expect(await recipient.store.read()).toMatchObject({ redeemedNutzaps: [], pendingOps: [] });
    // Nothing is known about what is held, so nothing is claimed about it.
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });

    readable = true;
    expect(await recipient.wallet.claimNutzaps()).toBe(21);
  });

  it('still settles an earlier collection whose answer was lost while the block list cannot be read', async () => {
    let readable = true;
    const { sender, recipient } = await waiting(async () => {
      if (!readable) throw new Error('Relay ended the read before sending all stored events');
      return new Set<string>();
    });
    sender.mint.fault = 'answer-lost';
    sender.mint.failRestore = true;
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    sender.mint.fault = 'none';
    sender.mint.failRestore = false;

    // That ecash is already this wallet's; recovering it is not a new collection.
    readable = false;
    expect(await recipient.wallet.claimNutzaps()).toBe(21);
  });

  it('keeps showing what is waiting when the person asks to collect it and the mint cannot be reached', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    sender.mint.restoreDownAt.add(MINT); // the mint's checks fail, as when it is down
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    sender.mint.restoreDownAt.clear();
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(21);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });

  it('keeps showing what is waiting when the answer to the person\'s collection is lost, until it is settled', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    await recipient.wallet.claimNutzaps();

    sender.mint.fault = 'answer-lost';
    sender.mint.failRestore = true;
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });
    // An unasked pass, with the outcome still open, does not lose sight of it either.
    sender.mint.fault = 'none';
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    sender.mint.failRestore = false;
    expect(await recipient.wallet.claimNutzaps()).toBe(21);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });

  it('drops a recovered nutzap from heldNutzaps when refresh or claimNutzaps settles it while the block list cannot be read', async () => {
    let readable = true;
    const { sender, recipient } = await waiting(async () => {
      if (!readable) throw new Error('Relay ended the read before sending all stored events');
      return new Set([v.SENDER_PUBKEY]);
    });
    const info = parseNutzapInfo(sender.relay.ofKind(KIND_NUTZAP_INFO).find((event) => event.pubkey === v.NOSTR_PUBKEY)!)!;
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    // Lose the mint answer for the first nutzap during manual collect; fail restore so it stays pending.
    sender.mint.fault = 'answer-lost';
    sender.mint.failRestore = true;
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    // Add a second blocked nutzap so we also verify unresolved holds stay intact when blocked === null.
    sender.mint.fault = 'none';
    expect(await sender.wallet.sendNutzap(info, 13, target, '')).toMatchObject({ status: 'paid' });
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 2, total: 34 });

    // Now the block list cannot be read while refresh() recovers the first pending receive.
    readable = false;
    sender.mint.failRestore = false;
    await recipient.wallet.refresh();
    expect(recipient.wallet.getSnapshot().total).toBe(21);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 13 });

    // An automatic claimNutzaps pass with unreadable block list keeps the remaining unresolved hold.
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(recipient.wallet.getSnapshot().total).toBe(21);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 13 });

    // Recovering directly via claimNutzaps() (without prior refresh()) also clears the settled hold.
    readable = true;
    sender.mint.fault = 'answer-lost';
    sender.mint.failRestore = true;
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 13 });

    readable = false;
    sender.mint.fault = 'none';
    sender.mint.failRestore = false;
    expect(await recipient.wallet.claimNutzaps()).toBe(13);
    expect(recipient.wallet.getSnapshot().total).toBe(34);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });

  it('stops showing a nutzap that turned out to be spent already when the person asked for it', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    await recipient.wallet.claimNutzaps();
    const [nutzap] = sender.relay.ofKind(KIND_NUTZAP);
    sender.mint.spent.add(JSON.parse(nutzap.tags.find((tag) => tag[0] === 'proof')![1]).secret);

    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });

  it('collects everything when asked even if the block list cannot be read, and still says what did not come through', async () => {
    let readable = true;
    const { sender, recipient } = await waiting(async () => {
      if (!readable) throw new Error('Relay ended the read before sending all stored events');
      return new Set([v.SENDER_PUBKEY]);
    });
    await recipient.wallet.claimNutzaps();
    readable = false;

    sender.mint.restoreDownAt.add(MINT);
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    sender.mint.restoreDownAt.clear();
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(21);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });

  it('keeps the last count of what is held when a later pass cannot read the block list', async () => {
    let readable = true;
    const { recipient } = await waiting(async () => {
      if (!readable) throw new Error('Relay ended the read before sending all stored events');
      return new Set([v.SENDER_PUBKEY]);
    });
    await recipient.wallet.claimNutzaps();
    readable = false;
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });
  });

  it('keeps the last count of what is held when the kind 9321 relay read does not complete', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    sender.relay.failReads = true;
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });
  });

  it('stops counting a blocked sender nutzap after a manual collect finds its DLEQ proof invalid', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    vi.spyOn(sender.mint, 'verifyDleq').mockResolvedValue(false);

    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });

    // A later automatic pass does not resurface the unredeemable nutzap as waiting.
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });

  it('keeps a blocked sender nutzap waiting, and does not give up on it, when its DLEQ cannot be checked', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    const check = vi.spyOn(sender.mint, 'verifyDleq').mockRejectedValue(new MintUnreachableError('Failed to fetch'));

    await recipient.wallet.claimNutzaps();
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });
    expect((await recipient.store.read()).redeemedNutzaps).toEqual([]);

    check.mockRestore();
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(21);
  });

  function addFillerNutzaps(
    relay: FakeRelay,
    count: number,
    timestamp: (index: number) => number,
    position: 'append' | 'prepend' = 'append',
  ) {
    const batch: NostrEvent[] = [];
    for (let index = 0; index < count; index++) {
      const createdAt = timestamp(index);
      batch.push({
        ...v.V9_NUTZAP,
        id: (BigInt(createdAt) * 1_000_000n + BigInt(index)).toString(16).padStart(64, '0'),
        content: '',
        tags: [['p', v.NOSTR_PUBKEY], ['u', v.MINT_2]],
        created_at: createdAt,
      });
    }
    if (position === 'prepend') relay.events.unshift(...batch);
    else relay.events.push(...batch);
  }

  it('keeps the last held count when paging stalls on a relay that ignores until', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    // Newer filler nutzaps push the older held nutzap past page 1; relay ignores `until`.
    const later = Math.max(...sender.relay.ofKind(KIND_NUTZAP).map((event) => event.created_at)) + 10;
    addFillerNutzaps(sender.relay, 120, (index) => later + index);
    sender.relay.ignoresUntil = true;

    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });
  });

  it('keeps the last held count when paging hits the page cap before reaching older events', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    // 2,005 newer events saturate all 20 pages (NUTZAP_MAX_PAGES = 20, NUTZAP_PAGE_SIZE = 100), leaving the older held nutzap unread.
    const later = Math.max(...sender.relay.ofKind(KIND_NUTZAP).map((event) => event.created_at)) + 10;
    addFillerNutzaps(sender.relay, 2005, (index) => later + index);
    sender.relay.readComplete.mockClear();

    await recipient.wallet.claimNutzaps();
    const nutzapReads = sender.relay.readComplete.mock.calls.filter(
      ([filters]) => filters.some((filter) => filter.kinds?.includes(KIND_NUTZAP)),
    );
    expect(nutzapReads).toHaveLength(20);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });
  });

  it('keeps the last held count when paging had to step past a saturated second', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    // Prepend 120 events at the exact same timestamp so the held nutzap sits past index 99
    // and is genuinely missed when paging steps past that saturated second.
    const sameSecond = sender.relay.ofKind(KIND_NUTZAP)[0].created_at;
    addFillerNutzaps(sender.relay, 120, () => sameSecond, 'prepend');

    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });
  });

  it('surfaces newly observed held nutzaps and decrements redeemed ones during partial scans', async () => {
    const { sender, recipient } = await waiting(async () => new Set([v.SENDER_PUBKEY]));
    // Add older filler events that stall paging after page 1, while the held nutzap is newest (on page 1).
    const earlier = Math.min(...sender.relay.ofKind(KIND_NUTZAP).map((event) => event.created_at)) - 200;
    addFillerNutzaps(sender.relay, 120, (index) => earlier + index);
    sender.relay.ignoresUntil = true;

    // Fresh session partial scan still surfaces the page-1 blocked nutzap so "Collect anyway" appears.
    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    // Manual collection during the same partial scan redeems it and clears the held notice.
    expect(await recipient.wallet.claimNutzaps({ includeBlocked: true })).toBe(21);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });

  it('stops showing a nutzap as held during a partial scan once its sender is unblocked, even if collecting it fails', async () => {
    let blocked = new Set([v.SENDER_PUBKEY]);
    const { sender, recipient } = await waiting(async () => blocked);
    const earlier = Math.min(...sender.relay.ofKind(KIND_NUTZAP).map((event) => event.created_at)) - 200;
    addFillerNutzaps(sender.relay, 120, (index) => earlier + index);
    sender.relay.ignoresUntil = true;

    await recipient.wallet.claimNutzaps();
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 1, total: 21 });

    // Unblocked, so this pass tries to collect it, and the mint cannot be reached.
    // The scan saw the nutzap, so it is no longer waiting from a blocked sender.
    blocked = new Set();
    sender.mint.fault = 'dropped';
    expect(await recipient.wallet.claimNutzaps()).toBe(0);
    expect(recipient.wallet.getSnapshot().heldNutzaps).toEqual({ count: 0, total: 0 });
  });
});

