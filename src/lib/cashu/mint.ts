// ABOUTME: Mint operations (deposit, lock, redeem, melt, state checks) on top of @cashu/cashu-ts
// ABOUTME: Loads the library on demand and speaks only our wire proofs, so wallet.ts can be tested with a fake

import type { Proof, Wallet as LibWallet } from '@cashu/cashu-ts';

import { isSupportedKeysetId, normalizeLockPubkey } from './keys';
import { WALLET_UNIT, parseWireProof, type WireProof } from './nip60';

type CashuLib = typeof import('@cashu/cashu-ts');

const LIB_LOAD_TIMEOUT_MS = 15000;

let libPromise: Promise<CashuLib> | null = null;

/** One shared dynamic import, so feed routes never download the Cashu library. */
export function loadCashuLib(): Promise<CashuLib> {
  if (!libPromise) {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('Cashu library load timeout')), LIB_LOAD_TIMEOUT_MS);
    });
    libPromise = Promise.race([import('@cashu/cashu-ts'), timeout])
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

export type ProofState = 'UNSPENT' | 'PENDING' | 'SPENT';
export type QuoteState = 'UNPAID' | 'PENDING' | 'PAID' | 'ISSUED';

export interface DepositQuote {
  quote: string;
  /** BOLT11 invoice to pay. */
  request: string;
  expiry?: number;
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

export interface MintInfoSummary {
  keysetId: string;
  feePpk: number;
}

/** Everything wallet.ts needs from a mint. Network or unknown failures throw. */
export interface MintOps {
  describe(mintUrl: string): Promise<MintInfoSummary>;
  createDeposit(mintUrl: string, amount: number): Promise<DepositQuote>;
  getDepositState(mintUrl: string, quote: string): Promise<QuoteState>;
  mintDeposit(mintUrl: string, amount: number, quote: string): Promise<WireProof[]>;
  quoteMelt(mintUrl: string, invoice: string): Promise<MeltQuote>;
  /** Swap so `send` is exactly `amount` after the fee of spending it; `keep` is the rest. */
  split(mintUrl: string, proofs: WireProof[], amount: number): Promise<{ send: WireProof[]; keep: WireProof[] }>;
  melt(mintUrl: string, quote: MeltQuote, proofs: WireProof[]): Promise<MeltResult>;
  getMeltState(mintUrl: string, quote: string): Promise<QuoteState>;
  /** Swap into proofs locked to `lockPubkey`; the recipient nets `amount` after their swap fee. */
  sendLocked(mintUrl: string, proofs: WireProof[], amount: number, lockPubkey: string): Promise<{ send: WireProof[]; keep: WireProof[] }>;
  /** Swap received proofs into fresh unlocked ones, signing with `privkey` when they are locked. */
  receive(mintUrl: string, proofs: WireProof[], privkey?: string): Promise<WireProof[]>;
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

export function createMintOps(load: () => Promise<CashuLib> = loadCashuLib): MintOps {
  const wallets = new Map<string, Promise<LibWallet>>();

  async function connect(mintUrl: string): Promise<{ lib: CashuLib; wallet: LibWallet }> {
    const lib = await load();
    let pending = wallets.get(mintUrl);
    if (!pending) {
      pending = (async () => {
        const wallet = new lib.Wallet(mintUrl, { unit: WALLET_UNIT });
        await wallet.loadMint();
        // Version 02 keysets are a different protocol (D12). Refuse rather than guess.
        if (!isSupportedKeysetId(wallet.keysetId)) {
          throw new UnsupportedMintError('This mint uses a keyset version this wallet does not support yet');
        }
        return wallet;
      })();
      wallets.set(mintUrl, pending);
      pending.catch(() => wallets.delete(mintUrl));
    }
    return { lib, wallet: await pending };
  }

  return {
    async describe(mintUrl) {
      const { wallet } = await connect(mintUrl);
      return { keysetId: wallet.keysetId, feePpk: wallet.getKeyset().fee };
    },

    async createDeposit(mintUrl, amount) {
      const { wallet } = await connect(mintUrl);
      const quote = await wallet.createMintQuoteBolt11(amount);
      return { quote: quote.quote, request: quote.request, expiry: quote.expiry ?? undefined };
    },

    async getDepositState(mintUrl, quote) {
      const { wallet } = await connect(mintUrl);
      return (await wallet.checkMintQuoteBolt11(quote)).state as QuoteState;
    },

    async mintDeposit(mintUrl, amount, quote) {
      const { lib, wallet } = await connect(mintUrl);
      return toWire(lib, await wallet.mintProofsBolt11(amount, quote));
    },

    async quoteMelt(mintUrl, invoice) {
      const { wallet } = await connect(mintUrl);
      const quote = await wallet.createMeltQuoteBolt11(invoice);
      return { quote: quote.quote, amount: toNumber(quote.amount), feeReserve: toNumber(quote.fee_reserve) };
    },

    async split(mintUrl, proofs, amount) {
      const { lib, wallet } = await connect(mintUrl);
      const { send, keep } = await wallet.send(amount, toLib(lib, proofs), { includeFees: true });
      return { send: toWire(lib, send), keep: toWire(lib, keep) };
    },

    async melt(mintUrl, quote, proofs) {
      const { lib, wallet } = await connect(mintUrl);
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
      }
    },

    async getMeltState(mintUrl, quote) {
      const { wallet } = await connect(mintUrl);
      return (await wallet.checkMeltQuoteBolt11(quote)).state as QuoteState;
    },

    async sendLocked(mintUrl, proofs, amount, lockPubkey) {
      const { lib, wallet } = await connect(mintUrl);
      const options = new lib.LockBuilder().addMainPubkey(normalizeLockPubkey(lockPubkey)).toOptions();
      const { send, keep } = await wallet.send(
        amount,
        toLib(lib, proofs),
        { includeFees: true },
        { send: { type: 'p2pk', options } },
      );
      return { send: toWire(lib, send), keep: toWire(lib, keep) };
    },

    async receive(mintUrl, proofs, privkey) {
      const { lib, wallet } = await connect(mintUrl);
      return toWire(lib, await wallet.receive(toLib(lib, proofs), privkey ? { privkey } : undefined));
    },

    async checkStates(mintUrl, proofs) {
      if (proofs.length === 0) return [];
      const { wallet } = await connect(mintUrl);
      const states = await wallet.checkProofsStates(proofs.map(({ secret, id }) => ({ secret, id })));
      return states.map((state) => state.state as ProofState);
    },

    async verifyDleq(mintUrl, proofs) {
      if (proofs.length === 0) return false;
      const { lib, wallet } = await connect(mintUrl);
      const result = await wallet.verifyMintSignatures(toLib(lib, proofs), { require: true });
      return result.invalid.length === 0 && result.valid.length === proofs.length;
    },
  };
}
