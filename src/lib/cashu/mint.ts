// ABOUTME: Mint operations (deposit, lock, redeem, melt, state checks) on top of @cashu/cashu-ts
// ABOUTME: Loads the library on demand and speaks only our wire proofs, so wallet.ts can be tested with a fake

import type { Proof, Wallet as LibWallet } from '@cashu/cashu-ts';

import { isSupportedKeysetId, normalizeLockPubkey, toXOnly } from './keys';
import { WALLET_UNIT, parseWireProof, type WireProof } from './nip60';

type CashuLib = typeof import('@cashu/cashu-ts');

const LIB_LOAD_TIMEOUT_MS = 15000;
/**
 * How long one attempt at a request to a mint may take. The library's default
 * is five minutes, during which the wallet (in every tab) would be waiting.
 */
const MINT_REQUEST_TIMEOUT_MS = 60_000;
/**
 * A Lightning payment can properly take longer: the mint answers a melt only
 * once the payment has settled or failed, and giving up on that wait costs the
 * change from the fee reserve. So a melt keeps the library's own limit.
 */
const MELT_REQUEST_TIMEOUT_MS = 300_000;

let libPromise: Promise<CashuLib> | null = null;
/** The library once it has loaded, for telling its error types apart. */
let loadedLib: CashuLib | null = null;

/** One shared dynamic import, so feed routes never download the Cashu library. */
export function loadCashuLib(): Promise<CashuLib> {
  if (!libPromise) {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('Cashu library load timeout')), LIB_LOAD_TIMEOUT_MS);
    });
    libPromise = Promise.race([import('@cashu/cashu-ts'), timeout])
      .then((lib) => {
        loadedLib = lib;
        return lib;
      })
      .catch((error) => {
        libPromise = null;
        throw error;
      })
      .finally(() => clearTimeout(timeoutId));
  }
  return libPromise;
}

export class UnsupportedMintError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedMintError';
  }
}

/**
 * The mint could not be reached. Thrown by stand-ins for the mint; the real
 * library has error types of its own, which `isMintUnreachable` also knows.
 */
export class MintUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MintUnreachableError';
  }
}

/** Whether to throttle further work at the mint after a connection, server or rate-limit error. */
export function isMintUnreachable(error: unknown): boolean {
  if (error instanceof MintUnreachableError) return true;
  if (!loadedLib) return false;
  if (error instanceof loadedLib.NetworkError) return true;
  if (!(error instanceof loadedLib.HttpResponseError) || loadedLib.isMintOperationError(error)) return false;
  return error.status >= 500 || error.status === 408 || error.status === 429;
}

export type ProofState = 'UNSPENT' | 'PENDING' | 'SPENT';
export type QuoteState = 'UNPAID' | 'PENDING' | 'PAID' | 'ISSUED';

interface RawQuoteFields {
  hasState: boolean;
  state?: unknown;
  amount_paid?: unknown;
  amount_issued?: unknown;
  updated_at?: unknown;
}

function encodeQuotePathSegment(quote: string): string {
  if (quote === '.') return '%2E';
  if (quote === '..') return '%2E%2E';
  return encodeURIComponent(quote);
}

function parseQuoteCounter(value: unknown): number | undefined | 'invalid' {
  if (value === undefined) return undefined;
  if (typeof value === 'bigint') {
    return value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : 'invalid';
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  return 'invalid';
}

/**
 * Resolve a mint quote's state and remaining mintable amount from the raw response
 * before SDK normalization. `cashu-ts` rewrites non-standard states like `PENDING`
 * to `UNPAID` when both counters are 0, and leaves `UNPAID` untouched even when
 * `amount_paid > 0`. Reporting a quote as unpaid removes it from the server's list,
 * so contradictory or partial responses are never downgraded to `UNPAID` or `ISSUED`.
 */
function resolveDepositQuote(
  raw: RawQuoteFields | undefined,
  normalizedState: string,
  fallbackAmount: number,
): { state: QuoteState; amount: number; hasIssuance: boolean; updatedAt?: number } {
  const rawState = typeof raw?.state === 'string' ? raw.state : undefined;
  const paid = parseQuoteCounter(raw?.amount_paid);
  const issued = parseQuoteCounter(raw?.amount_issued);
  const updatedAt = typeof raw?.updated_at === 'number' && Number.isFinite(raw.updated_at) && raw.updated_at >= 0
    ? raw.updated_at
    : undefined;
  const withUpdatedAt = (res: { state: QuoteState; amount: number; hasIssuance: boolean }) => (
    updatedAt !== undefined ? { ...res, updatedAt } : res
  );

  if (paid === 'invalid' || issued === 'invalid') {
    return withUpdatedAt({
      state: 'PENDING',
      amount: fallbackAmount,
      hasIssuance: typeof issued === 'number' && issued > 0,
    });
  }

  const hasCounters = paid !== undefined || issued !== undefined;
  if (hasCounters) {
    // One-sided counter responses cannot prove full issuance or unpaid status.
    if (typeof paid !== 'number' || typeof issued !== 'number') {
      return withUpdatedAt({
        state: 'PENDING',
        amount: fallbackAmount,
        hasIssuance: typeof issued === 'number' && issued > 0,
      });
    }
    if (issued > paid) return withUpdatedAt({ state: 'PENDING', amount: fallbackAmount, hasIssuance: issued > 0 });
    if (paid > issued) return withUpdatedAt({ state: 'PAID', amount: paid - issued, hasIssuance: issued > 0 });
    if (paid > 0) return withUpdatedAt({ state: 'ISSUED', amount: paid, hasIssuance: true });
    // Both counters are 0: a response claiming PAID or ISSUED contradicts the counters.
    if (rawState === 'UNPAID' || (raw && !raw.hasState)) {
      return withUpdatedAt({ state: 'UNPAID', amount: fallbackAmount, hasIssuance: false });
    }
    return withUpdatedAt({ state: 'PENDING', amount: fallbackAmount, hasIssuance: false });
  }

  if (rawState === 'PAID' || rawState === 'ISSUED') {
    return withUpdatedAt({ state: rawState, amount: fallbackAmount, hasIssuance: rawState === 'ISSUED' });
  }
  if (rawState === 'UNPAID') {
    return withUpdatedAt({ state: 'UNPAID', amount: fallbackAmount, hasIssuance: false });
  }
  if (raw !== undefined) {
    return withUpdatedAt({ state: 'PENDING', amount: fallbackAmount, hasIssuance: false });
  }
  return withUpdatedAt({
    state: normalizedState === 'PAID' || normalizedState === 'ISSUED' ? normalizedState : 'PENDING',
    amount: fallbackAmount,
    hasIssuance: normalizedState === 'ISSUED',
  });
}

function createQuoteCapturingRequest(
  lib: CashuLib,
  endpoint: string,
  onRaw: (raw: RawQuoteFields) => void,
) {
  return async <T = unknown>(options: {
    endpoint: string;
    method?: string;
    headers?: Record<string, string>;
    redirect?: RequestRedirect;
  }): Promise<T> => {
    let response: Response;
    let text: string;
    try {
      response = await fetch(endpoint, {
        method: options.method ?? 'GET',
        headers: options.headers,
        redirect: options.redirect,
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(MINT_REQUEST_TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      throw new lib.NetworkError(error instanceof Error ? error.message : 'Network error', { cause: error });
    }
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      const record = typeof body === 'object' && body !== null ? body as Record<string, unknown> : undefined;
      const isTransientStatus = response.status >= 500 || response.status === 408 || response.status === 429;
      if (!isTransientStatus && typeof record?.code === 'number') {
        throw new lib.MintOperationError(record.code, typeof record.detail === 'string' ? record.detail : text);
      }
      throw new lib.HttpResponseError(
        typeof record?.detail === 'string' ? record.detail : text || `HTTP ${response.status}`,
        response.status,
      );
    }
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      const record = body as Record<string, unknown>;
      onRaw({
        hasState: 'state' in record,
        state: record.state,
        amount_paid: record.amount_paid,
        amount_issued: record.amount_issued,
        updated_at: record.updated_at,
      });
    }
    return body as T;
  };
}

export interface DepositQuote {
  quote: string;
  /** BOLT11 invoice to pay. */
  request: string;
  expiry?: number;
}

/** A deposit quote as the mint reports it now. */
export interface DepositStatus {
  state: QuoteState;
  /** Sats remaining to mint (or total paid when ISSUED), by the mint's own account. */
  amount: number;
  /** True when the mint reports any ecash has been issued for this quote (partial or full). */
  hasIssuance?: boolean;
  /** Monotonic quote timestamp reported by the mint, when present. */
  updatedAt?: number;
  expiry?: number;
  /** x-only key whose signature the mint requires to mint this quote (NUT-20), when it is locked. */
  lockXOnly?: string;
}

export interface MeltQuote {
  quote: string;
  amount: number;
  feeReserve: number;
}

export type MeltResult =
  /** The mint paid the invoice. */
  | { outcome: 'paid'; change: WireProof[] }
  /** The mint accepted the request and the payment is still in flight. */
  | { outcome: 'pending' }
  /** The mint answered with a protocol error; whether it spent the inputs must be checked. */
  | { outcome: 'rejected'; message: string };

/**
 * The outputs of a request that creates ecash, in the library's storage form.
 *
 * Saved before the request is sent. If the response is lost, the mint can be
 * asked which of these it signed, and the ecash rebuilt from them. They hold
 * the secrets of that ecash, so they are stored as carefully as proofs.
 */
export interface SavedOutputs {
  /** Outputs that come back to this wallet. */
  keep: unknown[];
  /** Outputs handed on: the exact amount for a payment, or ecash locked to someone else. */
  send: unknown[];
}

/**
 * Called once a request's outputs exist and before the request is sent, with
 * the outputs and the secrets of the proofs the request spends. If it rejects,
 * the request is not sent.
 */
export type BeforeSend = (outputs: SavedOutputs, spends: string[]) => Promise<void>;

/**
 * The mint refused an attempt. An earlier attempt may still have succeeded
 * if the library retried after a lost response.
 */
export class MintRefusedError extends Error {
  constructor(
    message: string,
    /** The mint's numeric error code (see the Cashu NUTs' error code table), when it gave one. */
    readonly code?: number,
  ) {
    super(message);
    this.name = 'MintRefusedError';
  }
}

// Cashu error codes. Not every mint version uses the table's numbers, so the
// wording is checked as well.
const CODE_PROOFS_SPENT = 11001;
const CODES_STILL_WORKING = [11002 /* proofs pending */, 11004 /* outputs pending */, 20005 /* quote pending */];

/**
 * The mint refused because it is still working on these proofs, outputs or
 * this quote. That is not its final word on the request: an earlier copy of it
 * may be the one in progress.
 */
export function isStillWorkingRefusal(error: unknown): boolean {
  if (!(error instanceof MintRefusedError)) return false;
  return (error.code !== undefined && CODES_STILL_WORKING.includes(error.code)) || /pending/i.test(error.message);
}

/** The mint refused because the proofs offered have already been spent. */
export function isAlreadySpentRefusal(error: unknown): boolean {
  if (!(error instanceof MintRefusedError)) return false;
  return error.code === CODE_PROOFS_SPENT || /already spent/i.test(error.message);
}

export interface RestoredOutputs {
  keep: WireProof[];
  send: WireProof[];
  /** Whether every output asked about came back signed. */
  complete: boolean;
}

export interface MintInfoSummary {
  keysetId: string;
  feePpk: number;
}

/** Everything wallet.ts needs from a mint. Network or unknown failures throw. */
export interface MintOps {
  /** Vet a mint before it is added. Throws for one this wallet cannot use safely. */
  describe(mintUrl: string): Promise<MintInfoSummary>;
  createDeposit(mintUrl: string, amount: number): Promise<DepositQuote>;
  getDepositState(mintUrl: string, quote: string): Promise<QuoteState>;
  getDeposit(mintUrl: string, quote: string): Promise<DepositStatus>;
  /**
   * The four methods below create ecash. Each calls `beforeSend` before its
   * request leaves, and throws `MintRefusedError` when the mint refuses it.
   *
   * `privkey` signs the request for a quote that was locked to a key (NUT-20).
   */
  mintDeposit(
    mintUrl: string,
    amount: number,
    quote: string,
    options?: { beforeSend?: BeforeSend; privkey?: string },
  ): Promise<WireProof[]>;
  quoteMelt(mintUrl: string, invoice: string): Promise<MeltQuote>;
  /**
   * Swap so `send` is exactly `amount` after the fee of spending it; `keep` is
   * the rest. When proofs already held add up to that exactly, they are
   * returned as they are and no request is made.
   */
  split(
    mintUrl: string,
    proofs: WireProof[],
    amount: number,
    beforeSend?: BeforeSend,
  ): Promise<{ send: WireProof[]; keep: WireProof[] }>;
  melt(mintUrl: string, quote: MeltQuote, proofs: WireProof[]): Promise<MeltResult>;
  getMeltState(mintUrl: string, quote: string): Promise<QuoteState>;
  /** Swap into proofs locked to `lockPubkey`; the recipient nets `amount` after their swap fee. */
  sendLocked(
    mintUrl: string,
    proofs: WireProof[],
    amount: number,
    lockPubkey: string,
    beforeSend?: BeforeSend,
  ): Promise<{ send: WireProof[]; keep: WireProof[] }>;
  /** Swap received proofs into fresh unlocked ones, signing with `privkey` when they are locked. */
  receive(mintUrl: string, proofs: WireProof[], privkey?: string, beforeSend?: BeforeSend): Promise<WireProof[]>;
  /**
   * The ecash the mint issued for outputs saved earlier: empty lists when it
   * has signed none of them. Works however long ago the request was made.
   * Throws when the mint could not be asked; that is not an empty answer.
   *
   * The mint is asked about all the outputs in one request, so the answer
   * describes one moment. `complete` is false when it has signed some of them
   * and not others, which a mint that carries a request out in full never does.
   */
  restoreOutputs(mintUrl: string, outputs: SavedOutputs): Promise<RestoredOutputs>;
  /**
   * Whether this wallet will bring ecash into the mint: it can restore ecash
   * (NUT-09) and its current keyset is one this wallet uses.
   */
  canReceive(mintUrl: string): Promise<boolean>;
  checkStates(mintUrl: string, proofs: WireProof[]): Promise<ProofState[]>;
  /** True only when every proof carries a DLEQ that verifies against the mint's keys. */
  verifyDleq(mintUrl: string, proofs: WireProof[]): Promise<boolean>;
}

function toWire(lib: CashuLib, proofs: Proof[]): WireProof[] {
  return lib.serializeProofs(proofs).map((serialized) => {
    const proof = parseWireProof(JSON.parse(serialized));
    if (!proof) throw new UnsupportedMintError('Mint returned a proof this wallet cannot store');
    return proof;
  });
}

function toLib(lib: CashuLib, proofs: WireProof[]): Proof[] {
  return lib.deserializeProofs(proofs.map((proof) => JSON.stringify(proof)));
}

const toNumber = (value: { toString(): string } | number): number => Number(value.toString());

const spentSecrets = (preview: { inputs: Proof[] }): string[] => preview.inputs.map((proof) => proof.secret);

/** Await a request that was sent, marking a refusal by the mint as one. */
async function sent<T>(lib: CashuLib, request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    throw lib.isMintOperationError(error) ? new MintRefusedError(error.message, error.code) : error;
  }
}

/**
 * Proofs already held that add up to exactly `amount` plus the fee for
 * spending them, when there are such. They are handed over as they are: no
 * request to the mint, no swap fee, and nothing to record.
 */
function selectExact(
  lib: CashuLib,
  wallet: LibWallet,
  proofs: Proof[],
  amount: number,
): { send: WireProof[]; keep: WireProof[] } | null {
  try {
    const { send, keep } = wallet.sendOffline(amount, proofs, { includeFees: true, exactMatch: true, requireDleq: false });
    const total = send.reduce((sum, proof) => sum + toNumber(proof.amount), 0);
    if (send.length === 0 || total !== amount + toNumber(wallet.getFeesForProofs(send))) return null;
    return { send: toWire(lib, send), keep: toWire(lib, keep) };
  } catch {
    return null;
  }
}

function savedOutputs(
  lib: CashuLib,
  preview: { sendOutputs?: Parameters<CashuLib['OutputData']['serialize']>[0][]; keepOutputs?: Parameters<CashuLib['OutputData']['serialize']>[0][] },
): SavedOutputs {
  return {
    keep: (preview.keepOutputs ?? []).map((output) => lib.OutputData.serialize(output)),
    send: (preview.sendOutputs ?? []).map((output) => lib.OutputData.serialize(output)),
  };
}

/** Library instances whose request timeout has been set. */
const timeoutSet = new WeakSet<CashuLib>();

export function createMintOps(load: () => Promise<CashuLib> = loadCashuLib): MintOps {
  const wallets = new Map<string, Promise<LibWallet>>();

  /**
   * `anyKeyset` skips the check on the mint's current keyset. It is for
   * requests that create no new ecash: rebuilding ecash from outputs made
   * earlier uses the keyset they were made for, and asking about a proof's
   * state uses none.
   */
  async function connect(
    mintUrl: string,
    { anyKeyset = false, refresh = false }: { anyKeyset?: boolean; refresh?: boolean } = {},
  ): Promise<{ lib: CashuLib; wallet: LibWallet }> {
    const lib = await load();
    loadedLib = lib;
    let pending = refresh ? undefined : wallets.get(mintUrl);
    if (!pending) {
      pending = (async () => {
        // Set once for the page: the setting is shared by every wallet object,
        // and setting it again here would cut short a payment another one has in flight.
        if (!timeoutSet.has(lib)) {
          timeoutSet.add(lib);
          lib.setGlobalRequestOptions({ requestTimeout: MINT_REQUEST_TIMEOUT_MS });
        }
        const wallet = new lib.Wallet(mintUrl, { unit: WALLET_UNIT });
        await wallet.loadMint();
        return wallet;
      })();
      if (refresh) {
        pending.then(() => wallets.set(mintUrl, pending!), () => {});
      } else {
        wallets.set(mintUrl, pending);
        pending.catch(() => wallets.delete(mintUrl));
      }
    }
    const wallet = await pending;
    // Version 02 keysets are a different protocol (D12). Refuse rather than guess.
    if (!anyKeyset && !hasSupportedKeyset(wallet)) {
      throw new UnsupportedMintError('This mint uses a keyset version this wallet does not support yet');
    }
    return { lib, wallet };
  }

  /** The library has no active supported keyset to offer when the mint's only active ones are unknown or retired. */
  function hasSupportedKeyset(wallet: LibWallet): boolean {
    try {
      const keyset = wallet.getKeyset();
      return keyset.isActive && isSupportedKeysetId(keyset.id);
    } catch {
      return false;
    }
  }

  /**
   * Refuse to bring ecash into a mint that cannot restore it (NUT-09), or to
   * lock ecash there for someone else: a lost answer could not be recovered.
   * Ecash already held at such a mint can still be paid out over Lightning.
   */
  function requireRestore(wallet: LibWallet): void {
    if (!wallet.getMintInfo().isSupported(9).supported) {
      throw new UnsupportedMintError('This mint cannot restore ecash after a lost answer, which this wallet relies on');
    }
  }

  return {
    async describe(mintUrl) {
      const { wallet } = await connect(mintUrl);
      requireRestore(wallet);
      return { keysetId: wallet.keysetId, feePpk: wallet.getKeyset().fee };
    },

    async createDeposit(mintUrl, amount) {
      const { wallet } = await connect(mintUrl);
      requireRestore(wallet);
      const quote = await wallet.createMintQuoteBolt11(amount);
      return { quote: quote.quote, request: quote.request, expiry: quote.expiry ?? undefined };
    },

    async getDepositState(mintUrl, quote) {
      return (await this.getDeposit(mintUrl, quote)).state;
    },

    async getDeposit(mintUrl, quote) {
      const { lib, wallet } = await connect(mintUrl, { anyKeyset: true });
      let raw: RawQuoteFields | undefined;
      const endpoint = `${mintUrl.replace(/\/+$/, '')}/v1/mint/quote/bolt11/${encodeQuotePathSegment(quote)}`;
      const current = await wallet.mint.checkMintQuoteBolt11(
        quote,
        createQuoteCapturingRequest(lib, endpoint, (fields) => {
          raw = fields;
        }),
      );
      const lockXOnly = typeof current.pubkey === 'string' ? toXOnly(current.pubkey) : null;
      const resolved = resolveDepositQuote(raw, current.state, toNumber(current.amount));
      return {
        state: resolved.state,
        amount: resolved.amount,
        ...(resolved.hasIssuance ? { hasIssuance: true } : {}),
        ...(resolved.updatedAt !== undefined ? { updatedAt: resolved.updatedAt } : {}),
        ...(current.expiry ? { expiry: current.expiry } : {}),
        ...(lockXOnly ? { lockXOnly } : {}),
      };
    },

    async mintDeposit(mintUrl, amount, quote, options = {}) {
      const { lib, wallet } = await connect(mintUrl, { refresh: true });
      requireRestore(wallet);
      const preview = await wallet.prepareMint(
        'bolt11',
        amount,
        { quote },
        options.privkey ? { privkey: options.privkey } : undefined,
      );
      await options.beforeSend?.(
        { keep: preview.outputData.map((output) => lib.OutputData.serialize(output)), send: [] },
        [],
      );
      return toWire(lib, await sent(lib, wallet.completeMint(preview)));
    },

    async quoteMelt(mintUrl, invoice) {
      const { wallet } = await connect(mintUrl);
      const quote = await wallet.createMeltQuoteBolt11(invoice);
      return { quote: quote.quote, amount: toNumber(quote.amount), feeReserve: toNumber(quote.fee_reserve) };
    },

    async split(mintUrl, proofs, amount, beforeSend) {
      const { lib, wallet } = await connect(mintUrl);
      const exact = selectExact(lib, wallet, toLib(lib, proofs), amount);
      if (exact) return exact;
      const preview = await wallet.prepareSwapToSend(amount, toLib(lib, proofs), { includeFees: true });
      await beforeSend?.(savedOutputs(lib, preview), spentSecrets(preview));
      // `keep` includes the proofs the swap did not need as inputs.
      const { send, keep } = await sent(lib, wallet.completeSwap(preview));
      return { send: toWire(lib, send), keep: toWire(lib, keep) };
    },

    async melt(mintUrl, quote, proofs) {
      const { lib, wallet } = await connect(mintUrl);
      lib.setGlobalRequestOptions({ requestTimeout: MELT_REQUEST_TIMEOUT_MS });
      try {
        const current = await wallet.checkMeltQuoteBolt11(quote.quote);
        const result = await wallet.meltProofsBolt11(current, toLib(lib, proofs));
        if (result.quote.state === 'PAID') {
          return { outcome: 'paid', change: toWire(lib, result.change) };
        }
        if (result.quote.state === 'PENDING') {
          return { outcome: 'pending' };
        }
        return { outcome: 'rejected', message: 'The mint did not pay the invoice' };
      } catch (error) {
        if (lib.isMintOperationError(error)) {
          return { outcome: 'rejected', message: error.message };
        }
        throw error;
      } finally {
        lib.setGlobalRequestOptions({ requestTimeout: MINT_REQUEST_TIMEOUT_MS });
      }
    },

    async getMeltState(mintUrl, quote) {
      const { wallet } = await connect(mintUrl, { anyKeyset: true });
      return (await wallet.checkMeltQuoteBolt11(quote)).state as QuoteState;
    },

    async sendLocked(mintUrl, proofs, amount, lockPubkey, beforeSend) {
      const { lib, wallet } = await connect(mintUrl);
      requireRestore(wallet);
      const options = new lib.LockBuilder().addMainPubkey(normalizeLockPubkey(lockPubkey)).toOptions();
      const preview = await wallet.prepareSwapToSend(
        amount,
        toLib(lib, proofs),
        { includeFees: true },
        { send: { type: 'p2pk', options } },
      );
      await beforeSend?.(savedOutputs(lib, preview), spentSecrets(preview));
      const { send, keep } = await sent(lib, wallet.completeSwap(preview));
      return { send: toWire(lib, send), keep: toWire(lib, keep) };
    },

    async receive(mintUrl, proofs, privkey, beforeSend) {
      const { lib, wallet } = await connect(mintUrl);
      requireRestore(wallet);
      const preview = await wallet.prepareSwapToReceive(toLib(lib, proofs), privkey ? { privkey } : undefined);
      await beforeSend?.(savedOutputs(lib, preview), spentSecrets(preview));
      const { send, keep } = await sent(lib, wallet.completeSwap(preview, privkey));
      return toWire(lib, [...keep, ...send]);
    },

    async restoreOutputs(mintUrl, outputs) {
      const { lib, wallet } = await connect(mintUrl, { anyKeyset: true });
      const deserialize = (saved: unknown[]) => (
        saved.map((entry) => lib.OutputData.deserialize(entry as Parameters<typeof lib.OutputData.deserialize>[0]))
      );
      const keep = deserialize(outputs.keep);
      const send = deserialize(outputs.send);
      const all = [...keep, ...send];
      if (all.length === 0) return { keep: [], send: [], complete: true };

      // One request for both halves: asked separately, a request that lands in
      // between would look half carried out.
      const response = await wallet.mint.restore({ outputs: all.map((output) => output.blindedMessage) });
      const signed = new Map(response.outputs.map((output, index) => [output.B_, response.signatures[index]]));
      const rebuild = async (data: typeof all): Promise<WireProof[]> => {
        const proofs: Proof[] = [];
        for (const output of data) {
          const signature = signed.get(output.blindedMessage.B_);
          if (!signature) continue;
          // The keyset may have been retired since; a fresh wallet holds keys for current ones only.
          await wallet.keyChain.ensureKeysetKeys(output.blindedMessage.id);
          proofs.push(output.toProof(signature, wallet.getKeyset(output.blindedMessage.id)));
        }
        return toWire(lib, proofs);
      };
      return {
        keep: await rebuild(keep),
        send: await rebuild(send),
        complete: all.every((output) => signed.has(output.blindedMessage.B_)),
      };
    },

    async canReceive(mintUrl) {
      const { wallet } = await connect(mintUrl, { anyKeyset: true, refresh: true });
      return wallet.getMintInfo().isSupported(9).supported && hasSupportedKeyset(wallet);
    },

    async checkStates(mintUrl, proofs) {
      if (proofs.length === 0) return [];
      const { wallet } = await connect(mintUrl, { anyKeyset: true });
      const states = await wallet.checkProofsStates(proofs.map(({ secret, id }) => ({ secret, id })));
      return states.map((state) => state.state as ProofState);
    },

    async verifyDleq(mintUrl, proofs) {
      if (proofs.length === 0) return false;
      const { lib, wallet } = await connect(mintUrl, { anyKeyset: true });
      const result = await wallet.verifyMintSignatures(toLib(lib, proofs), { require: true });
      return result.invalid.length === 0 && result.valid.length === proofs.length;
    },
  };
}

interface VerifiedSatKeyset {
  id: string;
  keys: Record<string, string>;
}

const OBSERVER_KEYSET_CACHE_LIMIT = 128;
export class ObserverMintTransportError extends Error {
  readonly cause?: unknown;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'ObserverMintTransportError';
    this.cause = options?.cause;
  }
}

export class ObserverKeysetTransportError extends ObserverMintTransportError {
  readonly keysetId: string;
  constructor(keysetId: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ObserverKeysetTransportError';
    this.keysetId = keysetId;
  }
}

const OBSERVER_DLEQ_TIMEOUT_MS = 8_000;
const OBSERVER_INVENTORY_TTL_MS = 60_000;
const OBSERVER_INVENTORY_MISS_REFRESH_COOLDOWN_MS = 5_000;
const OBSERVER_FAILURE_TTL_MS = 30_000;
// Longer than useVideoZaps's 30s retry interval so a single stalled /v1/keys/{id}
// keyset is skipped on the immediate next pass, letting healthy keysets on the
// same mint verify before retrying the stalled keyset on a later pass.
const OBSERVER_KEYSET_FAILURE_TTL_MS = 60_000;
const observerSatKeysetCache = new Map<string, VerifiedSatKeyset>();
const observerMintInventoryCache = new Map<string, {
  expiresAt: number;
  lastMissRefreshAt: number;
  unitsByKeysetId: Map<string, string>;
}>();
const observerInFlightInventoryFetches = new Map<string, {
  promise: Promise<Map<string, string>>;
  controller: AbortController;
  activeWaiters: number;
}>();
const observerFailedMintCache = new Map<string, number>();
const observerFailedKeysetCache = new Map<string, number>();
const observerFailedKeysetTransportCache = new Map<string, number>();
// Tracks mints that already fetched a fresh /v1/keysets snapshot for a given
// pass AbortSignal so multiple absent keysets in one pass settle without deferring.
const observerPassRefreshedMints = new WeakMap<AbortSignal, Set<string>>();

function markPassInventoryRefreshed(signal: AbortSignal | undefined, mintUrl: string): void {
  if (!signal) return;
  let mints = observerPassRefreshedMints.get(signal);
  if (!mints) {
    mints = new Set<string>();
    observerPassRefreshedMints.set(signal, mints);
  }
  mints.add(mintUrl);
}

function rememberObserverKeyset(cacheKey: string, keyset: VerifiedSatKeyset): void {
  if (observerSatKeysetCache.size >= OBSERVER_KEYSET_CACHE_LIMIT) {
    const oldest = observerSatKeysetCache.keys().next().value;
    if (oldest !== undefined) observerSatKeysetCache.delete(oldest);
  }
  observerSatKeysetCache.set(cacheKey, keyset);
}

function rememberObserverInventory(
  mintUrl: string,
  unitsByKeysetId: Map<string, string>,
  lastMissRefreshAt: number = 0,
): void {
  if (observerMintInventoryCache.size >= OBSERVER_KEYSET_CACHE_LIMIT) {
    const oldest = observerMintInventoryCache.keys().next().value;
    if (oldest !== undefined) observerMintInventoryCache.delete(oldest);
  }
  observerMintInventoryCache.set(mintUrl, {
    expiresAt: Date.now() + OBSERVER_INVENTORY_TTL_MS,
    lastMissRefreshAt,
    unitsByKeysetId,
  });
}

function rememberObserverFailure(
  cache: Map<string, number>,
  key: string,
  ttlMs: number = OBSERVER_FAILURE_TTL_MS,
): void {
  if (cache.size >= OBSERVER_KEYSET_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, Date.now() + ttlMs);
}

function hasRecentObserverFailure(cache: Map<string, number>, key: string): boolean {
  const expiresAt = cache.get(key);
  if (expiresAt === undefined) return false;
  if (Date.now() < expiresAt) return true;
  cache.delete(key);
  return false;
}

export function resetObserverKeysetCache(): void {
  observerSatKeysetCache.clear();
  observerMintInventoryCache.clear();
  for (const entry of observerInFlightInventoryFetches.values()) {
    entry.activeWaiters = 0;
    entry.controller.abort();
  }
  observerInFlightInventoryFetches.clear();
  observerFailedMintCache.clear();
  observerFailedKeysetCache.clear();
  observerFailedKeysetTransportCache.clear();
}

async function fetchJsonNoRedirect(url: string, signal?: AbortSignal): Promise<unknown> {
  const timeoutSignal = AbortSignal.timeout(OBSERVER_DLEQ_TIMEOUT_MS);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const response = await fetch(url, {
    redirect: 'error',
    signal: combinedSignal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new ObserverMintTransportError(`Mint observer request failed: HTTP ${response.status}`);
  }
  return response.json();
}

/** True only when the caller explicitly cancelled the signal (not when a timeout deadline elapsed). */
function isCallerCancellation(signal?: AbortSignal): boolean {
  if (!signal?.aborted) return false;
  const reason = signal.reason;
  return !(reason instanceof DOMException && reason.name === 'TimeoutError');
}

function awaitWithCallerSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function loadObserverMintInventory(
  mintUrl: string,
  signal?: AbortSignal,
  options: { forceRefresh?: boolean } = {},
): Promise<{
  unitsByKeysetId: Map<string, string>;
  fromCache: boolean;
  canRefreshOnMiss: boolean;
}> {
  const now = Date.now();
  const cached = observerMintInventoryCache.get(mintUrl);
  if (!options.forceRefresh && cached && now < cached.expiresAt) {
    return {
      unitsByKeysetId: cached.unitsByKeysetId,
      fromCache: true,
      canRefreshOnMiss: now - cached.lastMissRefreshAt >= OBSERVER_INVENTORY_MISS_REFRESH_COOLDOWN_MS,
    };
  }
  const previousIds = cached ? new Set(cached.unitsByKeysetId.keys()) : null;
  if (cached && now >= cached.expiresAt) {
    observerMintInventoryCache.delete(mintUrl);
  }

  if (signal?.aborted) {
    if (isCallerCancellation(signal)) {
      throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
    }
    throw new ObserverMintTransportError('Mint observer inventory deadline elapsed', { cause: signal.reason });
  }

  // Coalesce overlapping /v1/keysets requests per mint while keeping each
  // caller's own deadline and cancellation independent.
  let inFlight = observerInFlightInventoryFetches.get(mintUrl);
  if (!inFlight) {
    const controller = new AbortController();
    const entry = {
      controller,
      activeWaiters: 0,
      promise: Promise.resolve(new Map<string, string>()),
    };
    const fetchPromise = (async () => {
      let keysetsPayload: { keysets?: Array<{ id?: unknown; unit?: unknown }> };
      try {
        keysetsPayload = await fetchJsonNoRedirect(`${mintUrl}/v1/keysets`, controller.signal) as {
          keysets?: Array<{ id?: unknown; unit?: unknown }>;
        };
      } catch (err) {
        if (entry.activeWaiters > 0) {
          rememberObserverFailure(observerFailedMintCache, mintUrl);
        }
        throw err instanceof ObserverMintTransportError
          ? err
          : new ObserverMintTransportError('Mint observer inventory fetch failed', { cause: err });
      }

      const unitsByKeysetId = new Map<string, string>();
      if (Array.isArray(keysetsPayload?.keysets)) {
        for (const entryItem of keysetsPayload.keysets) {
          if (typeof entryItem?.id === 'string' && typeof entryItem?.unit === 'string') {
            unitsByKeysetId.set(entryItem.id, entryItem.unit);
          }
        }
      }
      const discoveredNewKeyset = previousIds !== null
        && Array.from(unitsByKeysetId.keys()).some((id) => !previousIds.has(id));
      const lastMissRefreshAt = options.forceRefresh && !discoveredNewKeyset ? Date.now() : 0;
      rememberObserverInventory(mintUrl, unitsByKeysetId, lastMissRefreshAt);
      return unitsByKeysetId;
    })();
    entry.promise = fetchPromise;
    observerInFlightInventoryFetches.set(mintUrl, entry);
    // Clean up and suppress unhandled rejection on the derived finally() promise
    // (individual callers still observe rejections via awaitWithCallerSignal).
    fetchPromise.finally(() => {
      if (observerInFlightInventoryFetches.get(mintUrl) === entry) {
        observerInFlightInventoryFetches.delete(mintUrl);
      }
    }).catch(() => {});
    inFlight = entry;
  }

  inFlight.activeWaiters += 1;
  try {
    const unitsByKeysetId = await awaitWithCallerSignal(inFlight.promise, signal);
    return {
      unitsByKeysetId,
      fromCache: false,
      canRefreshOnMiss: false,
    };
  } catch (err) {
    if (isCallerCancellation(signal)) {
      throw err;
    }
    if (signal?.aborted) {
      // Keep a caller's own deadline local instead of writing to the shared
      // mint failure cache, which is reserved for failures of the underlying
      // /v1/keysets request itself.
      throw err instanceof ObserverMintTransportError
        ? err
        : new ObserverMintTransportError('Mint observer inventory deadline elapsed', { cause: err });
    }
    throw err;
  } finally {
    inFlight.activeWaiters = Math.max(0, inFlight.activeWaiters - 1);
    if (inFlight.activeWaiters === 0 && observerInFlightInventoryFetches.get(mintUrl) === inFlight) {
      observerInFlightInventoryFetches.delete(mintUrl);
      inFlight.controller.abort();
    }
  }
}

async function loadVerifiedObserverSatKeyset(
  mintUrl: string,
  keysetId: string,
  signal?: AbortSignal,
  callState: { refreshed: boolean } = { refreshed: false },
): Promise<VerifiedSatKeyset | null> {
  if (!isSupportedKeysetId(keysetId)) return null;

  const cacheKey = `${mintUrl}\0${keysetId}`;
  const cached = observerSatKeysetCache.get(cacheKey);
  if (cached) return cached;
  if (hasRecentObserverFailure(observerFailedMintCache, mintUrl)) {
    throw new ObserverMintTransportError('Mint recently failed observer verification');
  }
  if (hasRecentObserverFailure(observerFailedKeysetTransportCache, cacheKey)) {
    throw new ObserverKeysetTransportError(keysetId, 'Keyset recently failed observer verification');
  }
  if (hasRecentObserverFailure(observerFailedKeysetCache, cacheKey)) {
    return null;
  }

  let inventoryResult = await loadObserverMintInventory(mintUrl, signal);
  if (!inventoryResult.fromCache) {
    callState.refreshed = true;
    markPassInventoryRefreshed(signal, mintUrl);
  }
  const refreshedThisPass = callState.refreshed
    || Boolean(signal && observerPassRefreshedMints.get(signal)?.has(mintUrl));
  if (!inventoryResult.unitsByKeysetId.has(keysetId) && inventoryResult.fromCache && !refreshedThisPass) {
    if (!inventoryResult.canRefreshOnMiss) {
      // Refresh is temporarily throttled after a recent miss refresh; mark this
      // unseen keyset lookup as incomplete so callers retry after cooldown
      // instead of silently dropping a newly rotated keyset.
      throw new ObserverKeysetTransportError(keysetId, 'Mint observer inventory refresh deferred');
    }
    // A warm cached inventory may predate a mint keyset rotation; refresh once
    // within the existing mint deadline before rejecting an unseen keyset ID.
    inventoryResult = await loadObserverMintInventory(mintUrl, signal, { forceRefresh: true });
    callState.refreshed = true;
    markPassInventoryRefreshed(signal, mintUrl);
  }
  if (inventoryResult.unitsByKeysetId.get(keysetId) !== WALLET_UNIT) {
    rememberObserverFailure(observerFailedKeysetCache, cacheKey);
    return null;
  }

  let keysPayload: { keysets?: Array<{ id?: unknown; unit?: unknown; keys?: unknown }> };
  try {
    keysPayload = await fetchJsonNoRedirect(
      `${mintUrl}/v1/keys/${encodeURIComponent(keysetId)}`,
      signal,
    ) as {
      keysets?: Array<{ id?: unknown; unit?: unknown; keys?: unknown }>;
    };
  } catch (err) {
    if (isCallerCancellation(signal)) throw err;
    // `/v1/keysets` already succeeded for this mint, so scope a `/v1/keys/{id}`
    // error or pass-deadline timeout to this keyset (with a TTL longer than the
    // 30s retry interval) so the next retry pass skips the stalled keyset and
    // verifies healthy keysets on the same mint.
    rememberObserverFailure(
      observerFailedKeysetTransportCache,
      cacheKey,
      OBSERVER_KEYSET_FAILURE_TTL_MS,
    );
    throw new ObserverKeysetTransportError(
      keysetId,
      signal?.aborted
        ? 'Mint observer keyset deadline elapsed'
        : (err instanceof Error ? err.message : 'Mint observer keyset fetch failed'),
      { cause: err },
    );
  }

  const matched = Array.isArray(keysPayload?.keysets)
    ? keysPayload.keysets.find((entry) => entry?.id === keysetId && entry?.unit === WALLET_UNIT)
    : undefined;
  if (!matched || !matched.keys || typeof matched.keys !== 'object' || Array.isArray(matched.keys)) {
    rememberObserverFailure(observerFailedKeysetCache, cacheKey);
    return null;
  }

  const keys: Record<string, string> = {};
  for (const [amount, pubkey] of Object.entries(matched.keys as Record<string, unknown>)) {
    if (typeof pubkey === 'string') {
      keys[amount] = pubkey;
    }
  }
  if (Object.keys(keys).length === 0) {
    rememberObserverFailure(observerFailedKeysetCache, cacheKey);
    return null;
  }

  const verified: VerifiedSatKeyset = { id: keysetId, keys };
  rememberObserverKeyset(cacheKey, verified);
  return verified;
}

/**
 * Observer-side NUT-12 DLEQ verification for displaying third-party kind 9321 nutzaps.
 *
 * Enforces two guarantees beyond `verifyDleq`:
 * 1. Rejects HTTP redirects (`redirect: 'error'`) so allowlisted mint URLs cannot
 *    redirect observer requests to third-party hosts.
 * 2. Confirms every proof's keyset ID is supported (`00`/`01`) and denominated in
 *    `sat` before verifying its DLEQ signature offline against those exact keys.
 */
export async function verifyObserverDleq(
  mintUrl: string,
  proofs: WireProof[],
  signal?: AbortSignal,
): Promise<boolean> {
  if (proofs.length === 0) return false;
  if (signal?.aborted) {
    if (!isCallerCancellation(signal)) {
      throw new ObserverMintTransportError('Mint observer deadline elapsed', { cause: signal.reason });
    }
    throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
  }

  const lib = await loadCashuLib();
  const keysetsById = new Map<string, VerifiedSatKeyset>();
  const callState = { refreshed: false };

  for (const proof of proofs) {
    if (signal?.aborted) {
      if (!isCallerCancellation(signal)) {
        throw new ObserverMintTransportError('Mint observer deadline elapsed', { cause: signal.reason });
      }
      throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
    }
    if (!isSupportedKeysetId(proof.id) || typeof proof.dleq?.r !== 'string') return false;
    if (!keysetsById.has(proof.id)) {
      const keyset = await loadVerifiedObserverSatKeyset(mintUrl, proof.id, signal, callState);
      if (!keyset) return false;
      keysetsById.set(proof.id, keyset);
    }
  }

  const libProofs = toLib(lib, proofs);
  for (const proof of libProofs) {
    const keyset = keysetsById.get(proof.id);
    if (!keyset) return false;
    try {
      if (!lib.hasValidDleq(proof, { id: keyset.id, keys: keyset.keys }, { require: true })) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}
