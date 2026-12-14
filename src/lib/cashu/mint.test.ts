// The mint layer run with the real Cashu library against an in-process mint,
// so the rules it carries (store the outputs first, rebuild from them later)
// are tested in CI and not only by the opt-in live test.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as cashu from '@cashu/cashu-ts';
import { bytesToHex } from '@noble/hashes/utils';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';

import {
  MintRefusedError,
  MintUnreachableError,
  ObserverKeysetTransportError,
  UnsupportedMintError,
  createMintOps,
  isAlreadySpentRefusal,
  isMintUnreachable,
  isStillWorkingRefusal,
  resetObserverKeysetCache,
  verifyObserverDleq,
  type SavedOutputs,
} from './mint';
import { sumProofs } from './nip60';
import {
  MINT_1,
  NOSTR_PUBKEY,
  V6_PROOF_TAG,
  V7_ID_V1,
  V7_KEYS,
  V9_NUTZAP,
  V9_VIDEO_D_TAG,
  V9_VIDEO_ID,
  WALLET_XONLY_ODD,
} from './testVectors';
import { resetObserverKeysetFailureOrder, verifyVideoZaps } from '@/lib/zaps/verifyVideoZaps';

const MINT = 'https://mint.example.com';

interface BlindedOutput {
  amount: number | string;
  B_: string;
  id: string;
}

/** The fields of the library's request bodies that this mint reads. */
interface WireBody {
  amount?: number | string;
  quote?: string;
  /** NUT-20: the wallet key's signature over the quote and outputs, for a locked quote. */
  signature?: string;
  outputs?: BlindedOutput[];
  inputs?: Array<{ secret: string }>;
  Ys?: string[];
}

interface Keyset {
  id: string;
  active: boolean;
  keys: Record<string, string>;
  priv: Record<string, Uint8Array>;
}

/** A mint that signs with the library's own cryptography and answers over a stubbed `fetch`. */
class HttpMint {
  keysets: Keyset[] = [];
  signedByOutput = new Map<string, { id: string; amount: number; C_: string; dleq: { e: string; s: string } }>();
  spent = new Set<string>();
  quotes = new Map<string, { amount: number; state: string; pubkey?: string; raw?: Record<string, unknown> }>();
  requests: string[] = [];
  /** Path whose answer is dropped after the mint has acted. */
  losesAnswersTo: string | null = null;
  supportsRestore = true;
  restoresDleq = true;
  /** Answer restore with at most this many of the outputs it signed, as a mint part-way through a request might. */
  restoresAtMost = Infinity;
  /** Active keysets of a version this wallet does not use, listed beside the mint's own. */
  foreignKeysets: Array<{ id: string; unit: string; active: boolean; input_fee_ppk: number }> = [];
  /** Paths the mint never answers. */
  hangsOn: string | null = null;
  /** Runs as a request arrives, before it is answered. */
  onRequest?: (path: string) => Promise<void>;

  /** Retire every keyset and announce one of a version this wallet refuses as the only active one. */
  moveToUnsupportedKeyset(): void {
    this.keysets.forEach((keyset) => {
      keyset.active = false;
    });
    this.foreignKeysets = [{ id: `02${'ab'.repeat(32)}`, unit: 'sat', active: true, input_fee_ppk: 0 }];
  }

  /** Add a keyset and retire the ones before it. */
  rotateKeyset(seed: number): void {
    const pair = cashu.createNewMintKeys(8, new Uint8Array(32).fill(seed));
    this.keysets.forEach((keyset) => {
      keyset.active = false;
    });
    this.keysets.push({ id: pair.keysetId, active: true, keys: cashu.serializeMintKeys(pair.pubKeys), priv: pair.privKeys });
  }

  /** A paid quote only the holder of `pubkey` can mint (NUT-20), as a Lightning address server asks for. */
  lockedQuote(amount: number, pubkey: string): string {
    const quote = `quote-${this.quotes.size + 1}`;
    this.quotes.set(quote, { amount, state: 'PAID', pubkey });
    return quote;
  }

  private refuse(code: number, detail: string): never {
    throw Object.assign(new Error(detail), { code });
  }

  private sign(output: BlindedOutput) {
    const keyset = this.keysets.find((candidate) => candidate.id === output.id)!;
    if (!keyset.active) this.refuse(12002, 'Keyset is inactive, cannot sign messages');
    const priv = keyset.priv[String(output.amount)];
    const blinded = cashu.pointFromHex(output.B_);
    const dleq = cashu.createDLEQProof(blinded, priv);
    const signature = {
      id: output.id,
      amount: Number(output.amount),
      C_: cashu.createBlindSignature(blinded, priv, output.id).C_.toHex(true),
      dleq: { e: bytesToHex(dleq.e), s: bytesToHex(dleq.s) },
    };
    this.signedByOutput.set(output.B_, signature);
    return signature;
  }

  private pointOf(secret: string): string {
    return cashu.hashToCurve(new TextEncoder().encode(secret)).toHex(true);
  }

  handle(method: string, path: string, body: WireBody = {}): unknown {
    this.requests.push(`${method} ${path}`);
    const bolt11 = [{ method: 'bolt11', unit: 'sat' }];
    if (path === '/v1/info') {
      return {
        name: 'in-process mint',
        pubkey: `02${'ab'.repeat(32)}`,
        version: 'test/0',
        nuts: {
          4: { methods: bolt11, disabled: false },
          5: { methods: bolt11, disabled: false },
          7: { supported: true },
          8: { supported: true },
          9: { supported: this.supportsRestore },
          10: { supported: true },
          11: { supported: true },
          12: { supported: true },
        },
      };
    }
    if (path === '/v1/keysets') {
      return {
        keysets: [
          ...this.keysets.map(({ id, active }) => ({ id, unit: 'sat', active, input_fee_ppk: 0 })),
          ...this.foreignKeysets,
        ],
      };
    }
    if (path === '/v1/keys') {
      return { keysets: this.keysets.filter((keyset) => keyset.active).map(({ id, keys }) => ({ id, unit: 'sat', keys })) };
    }
    if (path.startsWith('/v1/keys/')) {
      const keyset = this.keysets.find((candidate) => candidate.id === path.slice('/v1/keys/'.length))!;
      return { keysets: [{ id: keyset.id, unit: 'sat', keys: keyset.keys }] };
    }
    if (path === '/v1/mint/quote/bolt11' && method === 'POST') {
      const quote = `quote-${this.quotes.size + 1}`;
      this.quotes.set(quote, { amount: Number(body.amount), state: 'PAID' });
      // The library checks the invoice against the quote: this one is for 100 sats.
      return { quote, request: 'lnbc1u1ptest', state: 'PAID', expiry: 9999999999, amount: Number(body.amount), unit: 'sat' };
    }
    if (path.startsWith('/v1/mint/quote/bolt11/')) {
      const quote = path.split('/').pop()!;
      const { amount, state, pubkey, raw } = this.quotes.get(quote)!;
      return { quote, request: 'lnbc1u1ptest', state, expiry: 9999999999, amount, unit: 'sat', ...(pubkey ? { pubkey } : {}), ...raw };
    }
    if (path === '/v1/mint/bolt11') {
      const quote = this.quotes.get(body.quote!)!;
      if (quote.state !== 'PAID') this.refuse(20002, 'Quote has already been issued');
      if (quote.pubkey) {
        const signed = !!body.signature &&
          cashu.verifyMintQuoteSignature(quote.pubkey, body.quote!, (body.outputs ?? []) as unknown as cashu.SerializedBlindedMessage[], body.signature);
        if (!signed) this.refuse(20008, 'Mint quote with pubkey but no valid signature provided');
      }
      quote.state = 'ISSUED';
      return { signatures: (body.outputs ?? []).map((output) => this.sign(output)) };
    }
    if (path === '/v1/swap') {
      const points = (body.inputs ?? []).map((input) => this.pointOf(input.secret));
      if (points.some((point) => this.spent.has(point))) this.refuse(11001, 'Proofs already spent');
      points.forEach((point) => this.spent.add(point));
      return { signatures: (body.outputs ?? []).map((output) => this.sign(output)) };
    }
    if (path === '/v1/restore') {
      const outputs = (body.outputs ?? []).filter((output) => this.signedByOutput.has(output.B_)).slice(0, this.restoresAtMost);
      const signatures = outputs.map((output) => {
        const { dleq, ...bare } = this.signedByOutput.get(output.B_)!;
        return this.restoresDleq ? { ...bare, dleq } : bare;
      });
      return { outputs, signatures };
    }
    if (path.startsWith('/v1/melt/quote/bolt11/')) {
      return { quote: path.split('/').pop(), amount: 10, fee_reserve: 2, state: 'UNPAID', expiry: 9999999999, unit: 'sat', request: 'lnbc100n1ptest' };
    }
    if (path === '/v1/checkstate') {
      return { states: (body.Ys ?? []).map((Y) => ({ Y, state: this.spent.has(Y) ? 'SPENT' : 'UNSPENT', witness: null })) };
    }
    throw new Error(`unhandled ${method} ${path}`);
  }

  sent(path: string): number {
    return this.requests.filter((request) => request === `POST ${path}`).length;
  }
}

let mint: HttpMint;

beforeEach(() => {
  mint = new HttpMint();
  mint.rotateKeyset(1);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    await mint.onRequest?.(url.pathname);
    if (mint.hangsOn === url.pathname) {
      // No answer ever comes; the request ends only if the caller gives up on it.
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
      });
    }
    let payload: unknown;
    try {
      payload = mint.handle((init?.method ?? 'GET').toUpperCase(), url.pathname, init?.body ? JSON.parse(String(init.body)) : undefined);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code !== 'number') throw error;
      return new Response(JSON.stringify({ code, detail: (error as Error).message }), { status: 400 });
    }
    if (mint.losesAnswersTo === url.pathname) throw new TypeError('fetch failed');
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  return () => vi.unstubAllGlobals();
});

/** What storage does to a record: only plain data survives. */
const stored = <T>(value: T): T => JSON.parse(JSON.stringify(value));

async function funded(amount = 100) {
  const ops = createMintOps();
  const quote = await ops.createDeposit(MINT, amount);
  return { ops, held: await ops.mintDeposit(MINT, amount, quote.quote) };
}

/** A deposit the mint issued whose answer never arrived; resolves with the outputs stored for it. */
async function depositWithLostAnswer(): Promise<SavedOutputs> {
  const ops = createMintOps();
  const quote = await ops.createDeposit(MINT, 100);
  let saved: SavedOutputs | undefined;
  mint.losesAnswersTo = '/v1/mint/bolt11';
  await expect(ops.mintDeposit(MINT, 100, quote.quote, {
    beforeSend: async (outputs) => {
      saved = stored(outputs);
    },
  })).rejects.toThrow();
  mint.losesAnswersTo = null;
  expect(mint.quotes.get(quote.quote)!.state).toBe('ISSUED');
  return saved!;
}

describe('storing a request before it is sent', () => {
  it('hands over the outputs before the request for a deposit leaves', async () => {
    const ops = createMintOps();
    const quote = await ops.createDeposit(MINT, 100);
    let sentWhenCalled = -1;
    await ops.mintDeposit(MINT, 100, quote.quote, {
      beforeSend: async (outputs, spends) => {
        sentWhenCalled = mint.sent('/v1/mint/bolt11');
        expect(outputs.keep.length).toBeGreaterThan(0);
        expect(spends).toEqual([]);
      },
    });
    expect(sentWhenCalled).toBe(0);
    expect(mint.sent('/v1/mint/bolt11')).toBe(1);
  });

  it('hands over the outputs and the spent inputs before a swap leaves', async () => {
    const { ops, held } = await funded();
    let sentWhenCalled = -1;
    let spends: string[] = [];
    await ops.split(MINT, held, 23, async (_outputs, inputs) => {
      sentWhenCalled = mint.sent('/v1/swap');
      spends = inputs;
    });
    expect(sentWhenCalled).toBe(0);
    expect(spends.length).toBeGreaterThan(0);
    expect(spends.every((secret) => held.some((proof) => proof.secret === secret))).toBe(true);
  });

  it('sends nothing when the outputs could not be stored', async () => {
    const { ops, held } = await funded();
    const quote = await ops.createDeposit(MINT, 100);
    const cannotStore = async () => {
      throw new Error('storage is full');
    };
    const lockKey = `02${bytesToHex(cashu.getPubKeyFromPrivKey(new Uint8Array(32).fill(7))).slice(-64)}`;

    await expect(ops.mintDeposit(MINT, 100, quote.quote, { beforeSend: cannotStore })).rejects.toThrow('storage is full');
    await expect(ops.split(MINT, held, 23, cannotStore)).rejects.toThrow('storage is full');
    await expect(ops.sendLocked(MINT, held, 21, lockKey, cannotStore)).rejects.toThrow('storage is full');
    await expect(ops.receive(MINT, held, undefined, cannotStore)).rejects.toThrow('storage is full');

    expect(mint.sent('/v1/mint/bolt11')).toBe(1); // the funding deposit only
    expect(mint.sent('/v1/swap')).toBe(0);
    expect(await ops.checkStates(MINT, held)).toEqual(held.map(() => 'UNSPENT'));
  });
});

describe('rebuilding ecash from stored outputs', () => {
  it('rebuilds a deposit in a later session, with a DLEQ that verifies', async () => {
    const saved = await depositWithLostAnswer();
    const later = createMintOps();
    const restored = await later.restoreOutputs(MINT, saved);

    expect(restored.send).toEqual([]);
    expect(sumProofs(restored.keep)).toBe(100);
    expect(await later.verifyDleq(MINT, restored.keep)).toBe(true);
    expect(await later.checkStates(MINT, restored.keep)).toEqual(restored.keep.map(() => 'UNSPENT'));
  });

  it('returns nothing for a request the mint never acted on', async () => {
    const { ops, held } = await funded();
    let saved: SavedOutputs | undefined;
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/v1/swap')) throw new TypeError('fetch failed');
      return original(input, init);
    });
    await expect(ops.split(MINT, held, 23, async (outputs) => {
      saved = stored(outputs);
    })).rejects.toThrow();
    vi.stubGlobal('fetch', original);

    expect(await createMintOps().restoreOutputs(MINT, saved!)).toEqual({ keep: [], send: [], complete: false });
  });

  it('rebuilds both halves of a swap; with the untouched inputs they add up to what was held', async () => {
    const { ops, held } = await funded();
    let saved: SavedOutputs | undefined;
    let spends: string[] = [];
    mint.losesAnswersTo = '/v1/swap';
    await expect(ops.split(MINT, held, 23, async (outputs, inputs) => {
      saved = stored(outputs);
      spends = inputs;
    })).rejects.toThrow();
    mint.losesAnswersTo = null;

    const restored = await createMintOps().restoreOutputs(MINT, saved!);
    const untouched = held.filter((proof) => !spends.includes(proof.secret));
    expect(sumProofs(restored.send)).toBe(23);
    expect(sumProofs(restored.keep) + sumProofs(restored.send) + sumProofs(untouched)).toBe(100);
    expect(await ops.checkStates(MINT, untouched)).toEqual(untouched.map(() => 'UNSPENT'));
  });

  it('rebuilds ecash locked for a nutzap, still locked and still carrying its DLEQ', async () => {
    const { ops, held } = await funded();
    const lockKey = `02${bytesToHex(cashu.getPubKeyFromPrivKey(new Uint8Array(32).fill(7))).slice(-64)}`;
    let saved: SavedOutputs | undefined;
    mint.losesAnswersTo = '/v1/swap';
    await expect(ops.sendLocked(MINT, held, 21, lockKey, async (outputs) => {
      saved = stored(outputs);
    })).rejects.toThrow();
    mint.losesAnswersTo = null;

    const later = createMintOps();
    const restored = await later.restoreOutputs(MINT, saved!);
    expect(sumProofs(restored.send)).toBe(21);
    expect(restored.send.every((proof) => proof.secret.includes(lockKey))).toBe(true);
    expect(await later.verifyDleq(MINT, restored.send)).toBe(true);
  });

  it('asks about both halves of a swap in one request, so the answer describes one moment', async () => {
    const { ops, held } = await funded();
    let saved: SavedOutputs | undefined;
    mint.losesAnswersTo = '/v1/swap';
    await expect(ops.split(MINT, held, 23, async (outputs) => {
      saved = stored(outputs);
    })).rejects.toThrow();
    mint.losesAnswersTo = null;
    expect(saved!.keep.length).toBeGreaterThan(0);
    expect(saved!.send.length).toBeGreaterThan(0);

    const restored = await createMintOps().restoreOutputs(MINT, saved!);
    expect(mint.sent('/v1/restore')).toBe(1);
    expect(restored.complete).toBe(true);
  });

  it('says so when the mint reports only some of a request\'s outputs as signed', async () => {
    const { ops, held } = await funded();
    let saved: SavedOutputs | undefined;
    mint.losesAnswersTo = '/v1/swap';
    await expect(ops.split(MINT, held, 23, async (outputs) => {
      saved = stored(outputs);
    })).rejects.toThrow();
    mint.losesAnswersTo = null;
    mint.restoresAtMost = 1;

    const restored = await createMintOps().restoreOutputs(MINT, saved!);
    expect(restored.keep.length + restored.send.length).toBe(1);
    expect(restored.complete).toBe(false);
  });

  it('still rebuilds, and can check the result, after the mint moves to a keyset version this wallet does not use', async () => {
    const saved = await depositWithLostAnswer();
    mint.moveToUnsupportedKeyset();

    const later = createMintOps();
    await expect(later.getDepositState(MINT, 'quote-1')).resolves.toBe('ISSUED');
    await expect(later.getDeposit(MINT, 'quote-1')).resolves.toMatchObject({ state: 'ISSUED' });
    const restored = await later.restoreOutputs(MINT, saved);
    expect(sumProofs(restored.keep)).toBe(100);
    expect(await later.checkStates(MINT, restored.keep)).toEqual(restored.keep.map(() => 'UNSPENT'));
    expect(await later.verifyDleq(MINT, restored.keep)).toBe(true);
    // Ecash is not brought in there, though what it issued earlier can still be rebuilt.
    expect(await later.canReceive(MINT)).toBe(false);

    // New ecash is still not made there.
    await expect(later.createDeposit(MINT, 100)).rejects.toBeInstanceOf(UnsupportedMintError);
    await expect(later.split(MINT, restored.keep, 23)).rejects.toBeInstanceOf(UnsupportedMintError);
  });

  it('still rebuilds after the mint has retired the keyset the outputs were made for', async () => {
    const saved = await depositWithLostAnswer();
    mint.rotateKeyset(2);

    const later = createMintOps();
    const restored = await later.restoreOutputs(MINT, saved);
    expect(sumProofs(restored.keep)).toBe(100);
    expect(await later.verifyDleq(MINT, restored.keep)).toBe(true);
  });

  it('passes on ecash a mint restores without a DLEQ, which then does not verify', async () => {
    const saved = await depositWithLostAnswer();
    mint.restoresDleq = false;

    const later = createMintOps();
    const restored = await later.restoreOutputs(MINT, saved);
    expect(sumProofs(restored.keep)).toBe(100);
    expect(await later.verifyDleq(MINT, restored.keep)).toBe(false);
  });
});

describe('telling a refusal from a lost answer', () => {
  it('reports a mint\'s refusal as one, with the mint\'s error code', async () => {
    const { ops, held } = await funded();
    await ops.receive(MINT, held);

    const refusal = await ops.receive(MINT, held).then(() => null, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(MintRefusedError);
    expect(refusal).toMatchObject({ code: 11001 });
    expect(isAlreadySpentRefusal(refusal)).toBe(true);
  });

  it('does not report a lost answer as a refusal', async () => {
    const { ops, held } = await funded();
    mint.losesAnswersTo = '/v1/swap';
    const failure = await ops.split(MINT, held, 23).then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(MintRefusedError);
  });

  it('tells a mint that did not answer from every other kind of failure', async () => {
    const { ops, held } = await funded();
    mint.losesAnswersTo = '/v1/swap';
    const lost = await ops.split(MINT, held, 23).then(() => null, (error: unknown) => error);
    mint.losesAnswersTo = null;
    expect(isMintUnreachable(lost)).toBe(true);

    // The swap above did reach the mint, so its inputs are spent and using them again is refused.
    const refused = await ops.receive(MINT, held).then(() => null, (error: unknown) => error);
    expect(refused).toBeInstanceOf(MintRefusedError);
    expect(isMintUnreachable(refused)).toBe(false);

    // A failure inside the wallet's own code, before any request, says nothing about the mint.
    expect(isMintUnreachable(new SyntaxError('Unexpected token in proof'))).toBe(false);
    expect(isMintUnreachable(new TypeError('x is not a function'))).toBe(false);
    expect(isMintUnreachable(new UnsupportedMintError('no'))).toBe(false);
    expect(isMintUnreachable(new MintUnreachableError('Failed to fetch'))).toBe(true);

    // The library's own types, as they reach the wallet from calls that are not wrapped:
    // a gateway error is the mint not answering, the mint's refusal is an answer.
    expect(isMintUnreachable(new cashu.HttpResponseError('Bad Gateway', 502))).toBe(true);
    expect(isMintUnreachable(new cashu.HttpResponseError('Unprocessable Entity', 422))).toBe(false);
    expect(isMintUnreachable(new cashu.HttpResponseError('Too Many Requests', 429))).toBe(true);
    expect(isMintUnreachable(new cashu.MintOperationError(11001, 'Proofs already spent'))).toBe(false);
  });
});

describe('reading what a refusal means', () => {
  it.each([
    [11001, 'Proofs already spent', { spent: true, working: false }],
    [11002, 'Proofs are being processed', { spent: false, working: true }],
    [11004, 'Outputs are being processed', { spent: false, working: true }],
    [20005, 'Quote is being processed', { spent: false, working: true }],
    [20002, 'Quote has already been issued', { spent: false, working: false }],
    [11003, 'Outputs already signed', { spent: false, working: false }],
  ])('goes by the mint\'s error code %i', (code, message, expected) => {
    const refusal = new MintRefusedError(message, code);
    expect({ spent: isAlreadySpentRefusal(refusal), working: isStillWorkingRefusal(refusal) }).toEqual(expected);
  });

  it('falls back on the wording for a mint that gives no code it knows', () => {
    expect(isAlreadySpentRefusal(new MintRefusedError('Token already spent.'))).toBe(true);
    expect(isStillWorkingRefusal(new MintRefusedError('Token pending'))).toBe(true);
    expect(isStillWorkingRefusal(new MintRefusedError('quote is pending', 99999))).toBe(true);
  });

  it('reads nothing into an error that is not a refusal', () => {
    expect(isAlreadySpentRefusal(new Error('Token already spent'))).toBe(false);
    expect(isStillWorkingRefusal(new TypeError('pending'))).toBe(false);
  });
});

describe('a mint that does not answer', () => {
  it('is given a minute for a swap, not the library\'s five', async () => {
    const { ops, held } = await funded();
    mint.hangsOn = '/v1/swap';
    vi.useFakeTimers();
    try {
      let outcome: 'waiting' | 'given up' = 'waiting';
      void ops.split(MINT, held, 23).catch(() => {
        outcome = 'given up';
      });
      await vi.advanceTimersByTimeAsync(59_000);
      expect(outcome).toBe('waiting');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(outcome).toBe('given up');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is given the full five minutes for a Lightning payment, and a minute again after it', async () => {
    const { ops, held } = await funded();
    mint.hangsOn = '/v1/melt/bolt11';
    vi.useFakeTimers();
    try {
      let outcome: 'waiting' | 'given up' = 'waiting';
      // Another wallet object makes its first connection (an account switch) while the
      // payment is being set up. The limit is shared by the page, and must not be put back.
      mint.onRequest = async (path) => {
        if (!path.startsWith('/v1/melt/quote/')) return;
        mint.onRequest = undefined;
        await createMintOps().describe(MINT);
      };
      void ops.melt(MINT, { quote: 'melt-1', amount: 10, feeReserve: 2 }, held).catch(() => {
        outcome = 'given up';
      });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(outcome).toBe('waiting');
      await vi.advanceTimersByTimeAsync(181_000);
      expect(outcome).toBe('given up');

      mint.hangsOn = '/v1/swap';
      let swap: 'waiting' | 'given up' = 'waiting';
      void ops.split(MINT, held, 23).catch(() => {
        swap = 'given up';
      });
      await vi.advanceTimersByTimeAsync(61_000);
      expect(swap).toBe('given up');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a swap the wallet does not need', () => {
  it('hands over proofs that already add up to the amount, without a request or a record', async () => {
    const { ops, held } = await funded(); // 64 + 32 + 4
    let recorded = false;
    const { send, keep } = await ops.split(MINT, held, 36, async () => {
      recorded = true;
    });

    expect(sumProofs(send)).toBe(36);
    expect(sumProofs(keep)).toBe(64);
    expect(recorded).toBe(false);
    expect(mint.sent('/v1/swap')).toBe(0);
  });
});

describe('a mint that cannot restore ecash', () => {
  it('is refused for anything that would bring ecash in, before a request is made', async () => {
    const { held } = await funded();
    mint.supportsRestore = false;
    const unable = createMintOps();
    const before = mint.requests.filter((request) => request.startsWith('POST')).length;

    await expect(unable.describe(MINT)).rejects.toBeInstanceOf(UnsupportedMintError);
    await expect(unable.createDeposit(MINT, 100)).rejects.toBeInstanceOf(UnsupportedMintError);
    await expect(unable.mintDeposit(MINT, 100, 'quote-1')).rejects.toBeInstanceOf(UnsupportedMintError);
    await expect(unable.receive(MINT, held)).rejects.toBeInstanceOf(UnsupportedMintError);
    // Nor is ecash locked there for someone else: a lost answer would strand it.
    const lockKey = `02${bytesToHex(cashu.getPubKeyFromPrivKey(new Uint8Array(32).fill(7))).slice(-64)}`;
    await expect(unable.sendLocked(MINT, held, 21, lockKey)).rejects.toBeInstanceOf(UnsupportedMintError);
    expect(mint.requests.filter((request) => request.startsWith('POST')).length).toBe(before);
    expect(await unable.canReceive(MINT)).toBe(false);

    // Ecash already held there can still be split to pay an invoice.
    const { send } = await unable.split(MINT, held, 23);
    expect(sumProofs(send)).toBe(23);
  });

  it('refreshes cached mint capabilities when a mint drops NUT-09 mid-session', async () => {
    const ops = createMintOps();
    expect(await ops.canReceive(MINT)).toBe(true);
    const quote = await ops.createDeposit(MINT, 100);

    mint.supportsRestore = false;
    const before = mint.sent('/v1/mint/bolt11');

    expect(await ops.canReceive(MINT)).toBe(false);
    await expect(ops.mintDeposit(MINT, 100, quote.quote)).rejects.toBeInstanceOf(UnsupportedMintError);
    expect(mint.sent('/v1/mint/bolt11')).toBe(before);
  });

  it('notices on a warm mint client when all supported sat keysets are retired mid-session', async () => {
    const ops = createMintOps();
    expect(await ops.canReceive(MINT)).toBe(true);
    const quote = await ops.createDeposit(MINT, 100);

    mint.moveToUnsupportedKeyset();
    const before = mint.sent('/v1/mint/bolt11');

    expect(await ops.canReceive(MINT)).toBe(false);
    await expect(ops.mintDeposit(MINT, 100, quote.quote)).rejects.toBeInstanceOf(UnsupportedMintError);
    expect(mint.sent('/v1/mint/bolt11')).toBe(before);
  });
});

describe('a quote locked to a wallet key', () => {
  /** A private key whose compressed public key starts with the given byte, and its x-only form. */
  function keyWithParity(prefix: 2 | 3) {
    for (let seed = 1; seed < 50; seed++) {
      const privkey = seed.toString(16).padStart(64, '0');
      if (secp256k1.getPublicKey(privkey, true)[0] === prefix) {
        return { privkey, xOnly: bytesToHex(schnorr.getPublicKey(privkey)) };
      }
    }
    throw new Error('no key found');
  }

  it('is read with its state, amount, expiry and the key it is locked to', async () => {
    const { xOnly } = keyWithParity(2);
    // 100 sats, like the invoice this mint answers with: the library checks the two agree.
    const quote = mint.lockedQuote(100, `02${xOnly}`);

    expect(await createMintOps().getDeposit(MINT, quote)).toEqual({ state: 'PAID', amount: 100, expiry: 9999999999, lockXOnly: xOnly });
  });

  it('reads an ordinary quote as not locked', async () => {
    const ops = createMintOps();
    const quote = await ops.createDeposit(MINT, 100);

    expect(await ops.getDeposit(MINT, quote.quote)).toEqual({ state: 'PAID', amount: 100, expiry: 9999999999 });
  });

  it.each([2, 3] as const)('is minted with a signature the mint accepts, for a key whose public key starts 0%i', async (prefix) => {
    // The server always locks to 02 + the x-only key, whichever way the wallet's own key points.
    const { privkey, xOnly } = keyWithParity(prefix);
    const quote = mint.lockedQuote(21, `02${xOnly}`);
    const ops = createMintOps();

    const proofs = await ops.mintDeposit(MINT, 21, quote, { privkey });

    expect(sumProofs(proofs)).toBe(21);
    expect(mint.quotes.get(quote)!.state).toBe('ISSUED');
  });

  it('is refused by the mint without the key, and with the wrong one', async () => {
    const { xOnly } = keyWithParity(2);
    const quote = mint.lockedQuote(21, `02${xOnly}`);
    const ops = createMintOps();

    await expect(ops.mintDeposit(MINT, 21, quote)).rejects.toBeInstanceOf(MintRefusedError);
    await expect(ops.mintDeposit(MINT, 21, quote, { privkey: 'ee'.repeat(32) })).rejects.toBeInstanceOf(MintRefusedError);
    expect(mint.quotes.get(quote)!.state).toBe('PAID');
  });

  it('never downgrades a PENDING or paid-counter quote response to UNPAID', async () => {
    const { xOnly } = keyWithParity(2);
    const ops = createMintOps();

    mint.quotes.set('q-pending', {
      amount: 21,
      state: 'PENDING',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 0, amount_issued: 0 },
    });
    mint.quotes.set('q-unpaid-paid-counter', {
      amount: 21,
      state: 'UNPAID',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 21, amount_issued: 0 },
    });
    mint.quotes.set('q-unpaid-issued-counter', {
      amount: 21,
      state: 'UNPAID',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 21, amount_issued: 21 },
    });
    mint.quotes.set('q-unpaid-bad-counter', {
      amount: 21,
      state: 'UNPAID',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: null },
    });
    mint.quotes.set('q-really-unpaid', {
      amount: 21,
      state: 'UNPAID',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 0, amount_issued: 0 },
    });

    expect((await ops.getDeposit(MINT, 'q-pending')).state).toBe('PENDING');
    expect((await ops.getDeposit(MINT, 'q-unpaid-paid-counter')).state).toBe('PAID');
    expect((await ops.getDeposit(MINT, 'q-unpaid-issued-counter')).state).toBe('ISSUED');
    expect((await ops.getDeposit(MINT, 'q-unpaid-bad-counter')).state).toBe('PENDING');
    expect((await ops.getDeposit(MINT, 'q-really-unpaid')).state).toBe('UNPAID');
  });

  it('uses remaining paid minus issued balance for partial issuance and treats contradictory or null-state counters as PENDING', async () => {
    const { xOnly } = keyWithParity(2);
    const ops = createMintOps();

    mint.quotes.set('q-partial-issued-state', {
      amount: 21,
      state: 'ISSUED',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 21, amount_issued: 8 },
    });
    mint.quotes.set('q-partial-paid-state', {
      amount: 21,
      state: 'PAID',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 21, amount_issued: 8 },
    });
    mint.quotes.set('q-contradictory', {
      amount: 21,
      state: 'ISSUED',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 10, amount_issued: 21 },
    });
    mint.quotes.set('q-issued-bad-counter', {
      amount: 21,
      state: 'ISSUED',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: null, amount_issued: 0 },
    });
    mint.quotes.set('q-null-state', {
      amount: 21,
      state: 'UNPAID',
      pubkey: `02${xOnly}`,
      raw: { state: null, amount_paid: 0, amount_issued: 0 },
    });
    mint.quotes.set('q-issued-zero-counters', {
      amount: 21,
      state: 'ISSUED',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 0, amount_issued: 0 },
    });
    mint.quotes.set('q-paid-zero-counters', {
      amount: 21,
      state: 'PAID',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 0, amount_issued: 0 },
    });
    mint.quotes.set('q-issued-only-paid-counter', {
      amount: 21,
      state: 'ISSUED',
      pubkey: `02${xOnly}`,
      raw: { amount_paid: 21 },
    });

    expect(await ops.getDeposit(MINT, 'q-partial-issued-state')).toMatchObject({ state: 'PAID', amount: 13, hasIssuance: true });
    expect(await ops.getDeposit(MINT, 'q-partial-paid-state')).toMatchObject({ state: 'PAID', amount: 13, hasIssuance: true });
    expect((await ops.getDeposit(MINT, 'q-contradictory')).state).toBe('PENDING');
    expect((await ops.getDeposit(MINT, 'q-issued-bad-counter')).state).toBe('PENDING');
    expect((await ops.getDeposit(MINT, 'q-null-state')).state).toBe('PENDING');
    expect((await ops.getDeposit(MINT, 'q-issued-zero-counters')).state).toBe('PENDING');
    expect((await ops.getDeposit(MINT, 'q-paid-zero-counters')).state).toBe('PENDING');
    expect((await ops.getDeposit(MINT, 'q-issued-only-paid-counter')).state).toBe('PENDING');
  });

  it('uses no-store caching, omit credentials, no-referrer, encodes quote IDs, and keeps 429/5xx JSON errors and body-read aborts unreachable on quote reads', async () => {
    const { xOnly } = keyWithParity(2);
    const quote = mint.lockedQuote(100, `02${xOnly}`);
    const ops = createMintOps();
    const baseFetch = globalThis.fetch;
    let mode: 'normal' | 'rate-limit' | 'server-error' | 'body-abort' = 'normal';
    let seenCache: RequestCache | undefined;
    let seenCredentials: RequestCredentials | undefined;
    let seenReferrerPolicy: ReferrerPolicy | undefined;
    const requestedPaths: string[] = [];

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      requestedPaths.push(url.pathname);
      if (url.pathname === `/v1/mint/quote/bolt11/${quote}`) {
        seenCache = init?.cache;
        seenCredentials = init?.credentials;
        seenReferrerPolicy = init?.referrerPolicy;
        if (mode === 'rate-limit') {
          return new Response(JSON.stringify({ code: 42900, detail: 'Slow down' }), { status: 429 });
        }
        if (mode === 'server-error') {
          return new Response(JSON.stringify({ code: 50300, detail: 'Overloaded' }), { status: 503 });
        }
        if (mode === 'body-abort') {
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            text: async () => {
              throw new DOMException('Body stream aborted', 'AbortError');
            },
          } as unknown as Response;
        }
      }
      if (url.pathname === '/v1/mint/quote/bolt11/a%2Fb') {
        return Response.json({
          quote: 'a/b',
          request: 'lnbc-slash',
          amount: 21,
          unit: 'sat',
          state: 'PAID',
          amount_paid: 21,
          amount_issued: 0,
          updated_at: 1700000123,
          pubkey: `02${xOnly}`,
        });
      }
      return baseFetch(input, init);
    });

    expect((await ops.getDeposit(MINT, quote)).state).toBe('PAID');
    expect(seenCache).toBe('no-store');
    expect(seenCredentials).toBe('omit');
    expect(seenReferrerPolicy).toBe('no-referrer');

    const slashQuote = await ops.getDeposit(MINT, 'a/b');
    expect(slashQuote).toMatchObject({ state: 'PAID', amount: 21, updatedAt: 1700000123, lockXOnly: xOnly });
    expect(requestedPaths).toContain('/v1/mint/quote/bolt11/a%2Fb');

    mode = 'rate-limit';
    const rateLimited = await ops.getDeposit(MINT, quote).then(() => null, (error: unknown) => error);
    expect(rateLimited).toBeInstanceOf(cashu.HttpResponseError);
    expect(isMintUnreachable(rateLimited)).toBe(true);

    mode = 'server-error';
    const serverErr = await ops.getDeposit(MINT, quote).then(() => null, (error: unknown) => error);
    expect(serverErr).toBeInstanceOf(cashu.HttpResponseError);
    expect(isMintUnreachable(serverErr)).toBe(true);

    mode = 'body-abort';
    const aborted = await ops.getDeposit(MINT, quote).then(() => null, (error: unknown) => error);
    expect(aborted).toBeInstanceOf(cashu.NetworkError);
    expect(isMintUnreachable(aborted)).toBe(true);
  });

  it('still reads melt quote status via getMeltState after a warm cache sees the active keyset retire', async () => {
    const ops = createMintOps();
    expect(await ops.canReceive(MINT)).toBe(true);

    // Mint retires its supported keyset; canReceive refreshes the warm cache.
    mint.moveToUnsupportedKeyset();
    expect(await ops.canReceive(MINT)).toBe(false);

    // Existing melts must still be inspectable so unspent proofs can be settled.
    await expect(ops.getMeltState(MINT, 'melt-1')).resolves.toBe('UNPAID');
  });

  it('verifyObserverDleq verifies sat keyset DLEQ offline, rejects non-sat keysets, and rejects HTTP redirects', async () => {
    resetObserverKeysetCache();
    const proof = JSON.parse(V6_PROOF_TAG);
    const seenRedirects: Array<RequestRedirect | undefined> = [];

    const stubMintUnit = (unit: string) => {
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        seenRedirects.push(init?.redirect);
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/v1/keysets')) {
          return new Response(JSON.stringify({ keysets: [{ id: V7_ID_V1, unit, active: true }] }));
        }
        if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
          return new Response(JSON.stringify({ keysets: [{ id: V7_ID_V1, unit, keys: V7_KEYS }] }));
        }
        return new Response('not found', { status: 404 });
      }));
    };

    stubMintUnit('sat');
    expect(await verifyObserverDleq('https://observer-mint.example.com', [proof])).toBe(true);
    expect(seenRedirects.length).toBeGreaterThanOrEqual(2);
    expect(seenRedirects.every((r) => r === 'error')).toBe(true);

    // Non-sat keyset (e.g. usd) must be rejected even with valid DLEQ signatures.
    resetObserverKeysetCache();
    stubMintUnit('usd');
    expect(await verifyObserverDleq('https://observer-mint.example.com', [proof])).toBe(false);

    // Inventory caching: checking a second keyset on the same mint reuses /v1/keysets.
    const keysetsCalls = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/keysets')) {
        return new Response(JSON.stringify({
          keysets: [
            { id: V7_ID_V1, unit: 'sat', active: true },
            { id: '00deadbeef123456', unit: 'usd', active: true },
          ],
        }));
      }
      if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
        return new Response(JSON.stringify({ keysets: [{ id: V7_ID_V1, unit: 'sat', keys: V7_KEYS }] }));
      }
      return new Response('not found', { status: 404 });
    });
    resetObserverKeysetCache();
    vi.stubGlobal('fetch', keysetsCalls);
    expect(await verifyObserverDleq('https://observer-mint.example.com', [proof])).toBe(true);
    expect(await verifyObserverDleq('https://observer-mint.example.com', [{ ...proof, id: '00deadbeef123456' }])).toBe(false);
    const inventoryFetches = keysetsCalls.mock.calls.filter(([u]) => String(u).endsWith('/v1/keysets'));
    expect(inventoryFetches).toHaveLength(1);

    // Redirect rejection or unreachable mint throws a transport error and caches the
    // mint-level failure so subsequent receipts do not repeat the network request.
    resetObserverKeysetCache();
    const failFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      throw new TypeError('Failed to fetch: redirect not allowed');
    });
    vi.stubGlobal('fetch', failFetch);
    await expect(verifyObserverDleq('https://observer-mint.example.com', [proof])).rejects.toThrow();
    await expect(verifyObserverDleq('https://observer-mint.example.com', [proof])).rejects.toThrow();
    expect(failFetch).toHaveBeenCalledTimes(1);

    // Timeout of the underlying /v1/keysets request caches the 30-second cooldown, while
    // explicit caller AbortController cancellation does not poison the mint cache.
    vi.useFakeTimers();
    try {
      resetObserverKeysetCache();
      const timeoutFetch = vi.fn((_input: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }));
      vi.stubGlobal('fetch', timeoutFetch);
      const stalledCall = verifyObserverDleq('https://stalled-mint.example.com', [proof]);
      const stalledAssertion = expect(stalledCall).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(8_500);
      await stalledAssertion;
      await expect(
        verifyObserverDleq('https://stalled-mint.example.com', [proof]),
      ).rejects.toThrow();
      expect(timeoutFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    resetObserverKeysetCache();
    const callerController = new AbortController();
    const cancelFetch = vi.fn((_input: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      callerController.abort();
    }));
    vi.stubGlobal('fetch', cancelFetch);
    await expect(
      verifyObserverDleq('https://cancelled-mint.example.com', [proof], callerController.signal),
    ).rejects.toThrow();
    stubMintUnit('sat');
    expect(await verifyObserverDleq('https://cancelled-mint.example.com', [proof])).toBe(true);
  });

  it('isolates failing historical /v1/keys/{id} responses so healthy sat keysets on the same mint still verify', async () => {
    resetObserverKeysetCache();
    const proof = JSON.parse(V6_PROOF_TAG);
    const brokenKeysetId = '00deadbeef999999';
    const brokenProof = { ...proof, id: brokenKeysetId };
    let brokenKeysetFetches = 0;

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/keysets')) {
        return new Response(JSON.stringify({
          keysets: [
            { id: brokenKeysetId, unit: 'sat', active: false },
            { id: V7_ID_V1, unit: 'sat', active: true },
          ],
        }));
      }
      if (url.endsWith(`/v1/keys/${brokenKeysetId}`)) {
        brokenKeysetFetches += 1;
        return new Response('unavailable', { status: 503 });
      }
      if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
        return new Response(JSON.stringify({ keysets: [{ id: V7_ID_V1, unit: 'sat', keys: V7_KEYS }] }));
      }
      return new Response('not found', { status: 404 });
    }));

    // Failing historical keyset throws a keyset-scoped transport error and caches only that keyset.
    await expect(
      verifyObserverDleq('https://two-keyset-mint.example.com', [brokenProof]),
    ).rejects.toThrow(ObserverKeysetTransportError);
    await expect(
      verifyObserverDleq('https://two-keyset-mint.example.com', [brokenProof]),
    ).rejects.toMatchObject({ keysetId: brokenKeysetId });
    expect(brokenKeysetFetches).toBe(1);

    // Healthy keyset on the exact same mint must still verify cleanly.
    expect(await verifyObserverDleq('https://two-keyset-mint.example.com', [proof])).toBe(true);
  });

  it('skips a stalled /v1/keys/{id} keyset on the 30-second retry pass so healthy receipts on the same mint verify', async () => {
    vi.useFakeTimers();
    try {
      resetObserverKeysetCache();
      resetObserverKeysetFailureOrder();
      const stalledKeysetId = '00deadbeef999999';
      const stalledProof = JSON.stringify({
        ...JSON.parse(V6_PROOF_TAG),
        id: stalledKeysetId,
        amount: 16,
        secret: JSON.stringify(['P2PK', { nonce: 'stalled-keyset-1', data: `02${WALLET_XONLY_ODD}` }]),
      });
      const olderStalledReceipt = finalizeEvent({
        kind: 9321,
        created_at: V9_NUTZAP.created_at - 100,
        content: 'Older receipt on stalled keyset',
        tags: [
          ['proof', stalledProof],
          ['unit', 'sat'],
          ['u', MINT_1],
          ['e', V9_VIDEO_ID],
          ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
          ['p', NOSTR_PUBKEY],
        ],
      }, generateSecretKey());

      let stalledFetches = 0;
      let healthyFetches = 0;
      vi.stubGlobal('fetch', vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/v1/keysets')) {
          return Promise.resolve(new Response(JSON.stringify({
            keysets: [
              { id: stalledKeysetId, unit: 'sat', active: false },
              { id: V7_ID_V1, unit: 'sat', active: true },
            ],
          })));
        }
        if (url.endsWith(`/v1/keys/${stalledKeysetId}`)) {
          stalledFetches += 1;
          return new Promise<Response>((_resolve, reject) => {
            if (init?.signal?.aborted) {
              reject(init.signal.reason);
              return;
            }
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
          });
        }
        if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
          healthyFetches += 1;
          return Promise.resolve(new Response(JSON.stringify({
            keysets: [{ id: V7_ID_V1, unit: 'sat', keys: V7_KEYS }],
          })));
        }
        return Promise.resolve(new Response('not found', { status: 404 }));
      }));

      const verifyParams = {
        events: [olderStalledReceipt, V9_NUTZAP],
        target: { pubkey: NOSTR_PUBKEY, event: { id: V9_VIDEO_ID, kind: 34236, dTag: V9_VIDEO_D_TAG } },
        recipientNutzapInfo: {
          mints: [{ url: MINT_1, normalized: MINT_1, units: ['sat'] }],
          relays: ['wss://relay.divine.video'],
          lockPubkey: `02${WALLET_XONLY_ODD}`,
        },
        recipientLightningPubkey: null,
        allowedMints: new Set([MINT_1]),
        verifyDleq: verifyObserverDleq,
      };

      // Pass 1: older stalled keyset hits the shared 8-second pass budget.
      const pass1Promise = verifyVideoZaps(verifyParams);
      await vi.advanceTimersByTimeAsync(8_500);
      const pass1 = await pass1Promise;
      expect(pass1.entries).toEqual([]);
      expect(pass1.hasMintTransportFailure).toBe(true);
      expect(stalledFetches).toBe(1);
      expect(healthyFetches).toBe(0);

      // Pass 2 (30 seconds later, matching useVideoZaps refetchInterval):
      // stalled keyset is still in its 60s transport cooldown, so pass 2 skips
      // it immediately and verifies the newer healthy receipt on the same mint.
      await vi.advanceTimersByTimeAsync(30_000);
      const pass2 = await verifyVideoZaps(verifyParams);
      expect(stalledFetches).toBe(1);
      expect(healthyFetches).toBe(1);
      expect(pass2.entries).toHaveLength(1);
      expect(pass2.entries[0].id).toBe(V9_NUTZAP.id);
      expect(pass2.cashuTotalSats).toBe(8);
      expect(pass2.hasMintTransportFailure).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prevents two stalled historical keysets from alternating and starving a healthy sat receipt on the same mint', async () => {
    vi.useFakeTimers();
    try {
      resetObserverKeysetCache();
      resetObserverKeysetFailureOrder();
      const stalledKeyset1 = '00deadbeef111111';
      const stalledKeyset2 = '00deadbeef222222';
      const makeStalledReceipt = (keysetId: string, createdAt: number, nonce: string) => finalizeEvent({
        kind: 9321,
        created_at: createdAt,
        content: `Stalled receipt ${nonce}`,
        tags: [
          ['proof', JSON.stringify({
            ...JSON.parse(V6_PROOF_TAG),
            id: keysetId,
            amount: 16,
            secret: JSON.stringify(['P2PK', { nonce, data: `02${WALLET_XONLY_ODD}` }]),
          })],
          ['unit', 'sat'],
          ['u', MINT_1],
          ['e', V9_VIDEO_ID],
          ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
          ['p', NOSTR_PUBKEY],
        ],
      }, generateSecretKey());

      const stalled1 = makeStalledReceipt(stalledKeyset1, V9_NUTZAP.created_at - 200, 'two-stalls-1');
      const stalled2 = makeStalledReceipt(stalledKeyset2, V9_NUTZAP.created_at - 100, 'two-stalls-2');

      let stalled1Fetches = 0;
      let stalled2Fetches = 0;
      let healthyFetches = 0;
      vi.stubGlobal('fetch', vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/v1/keysets')) {
          return Promise.resolve(new Response(JSON.stringify({
            keysets: [
              { id: stalledKeyset1, unit: 'sat', active: false },
              { id: stalledKeyset2, unit: 'sat', active: false },
              { id: V7_ID_V1, unit: 'sat', active: true },
            ],
          })));
        }
        if (url.endsWith(`/v1/keys/${stalledKeyset1}`)) {
          stalled1Fetches += 1;
          return new Promise<Response>((_resolve, reject) => {
            if (init?.signal?.aborted) {
              reject(init.signal.reason);
              return;
            }
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
          });
        }
        if (url.endsWith(`/v1/keys/${stalledKeyset2}`)) {
          stalled2Fetches += 1;
          return new Promise<Response>((_resolve, reject) => {
            if (init?.signal?.aborted) {
              reject(init.signal.reason);
              return;
            }
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
          });
        }
        if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
          healthyFetches += 1;
          return Promise.resolve(new Response(JSON.stringify({
            keysets: [{ id: V7_ID_V1, unit: 'sat', keys: V7_KEYS }],
          })));
        }
        return Promise.resolve(new Response('not found', { status: 404 }));
      }));

      const verifyParams = {
        events: [stalled1, stalled2, V9_NUTZAP],
        target: { pubkey: NOSTR_PUBKEY, event: { id: V9_VIDEO_ID, kind: 34236, dTag: V9_VIDEO_D_TAG } },
        recipientNutzapInfo: {
          mints: [{ url: MINT_1, normalized: MINT_1, units: ['sat'] }],
          relays: ['wss://relay.divine.video'],
          lockPubkey: `02${WALLET_XONLY_ODD}`,
        },
        recipientLightningPubkey: null,
        allowedMints: new Set([MINT_1]),
        verifyDleq: verifyObserverDleq,
      };

      // Pass 1: stalledKeyset1 consumes the 8s per-mint budget.
      const pass1Promise = verifyVideoZaps(verifyParams);
      await vi.advanceTimersByTimeAsync(8_500);
      const pass1 = await pass1Promise;
      expect(pass1.entries).toEqual([]);
      expect(pass1.hasMintTransportFailure).toBe(true);
      expect(stalled1Fetches).toBe(1);
      expect(stalled2Fetches).toBe(0);
      expect(healthyFetches).toBe(0);

      // Pass 2 (30s later): stalledKeyset2 (never tried) runs ahead of stalledKeyset1.
      await vi.advanceTimersByTimeAsync(30_000);
      const pass2Promise = verifyVideoZaps(verifyParams);
      await vi.advanceTimersByTimeAsync(8_500);
      const pass2 = await pass2Promise;
      expect(pass2.entries).toEqual([]);
      expect(pass2.hasMintTransportFailure).toBe(true);
      expect(stalled1Fetches).toBe(1);
      expect(stalled2Fetches).toBe(1);
      expect(healthyFetches).toBe(0);

      // Pass 3 (30s later): even though stalledKeyset1's 60s cooldown has expired,
      // the unchecked healthy keyset runs FIRST and verifies before retrying stalledKeyset1.
      await vi.advanceTimersByTimeAsync(30_000);
      const pass3Promise = verifyVideoZaps(verifyParams);
      await vi.advanceTimersByTimeAsync(8_500);
      const pass3 = await pass3Promise;
      expect(healthyFetches).toBe(1);
      expect(pass3.entries).toHaveLength(1);
      expect(pass3.entries[0].id).toBe(V9_NUTZAP.id);
      expect(pass3.cashuTotalSats).toBe(8);
      expect(pass3.hasMintTransportFailure).toBe(true);
      expect(stalled1Fetches).toBe(2);
    } finally {
      resetObserverKeysetFailureOrder();
      vi.useRealTimers();
    }
  });

  it('refreshes a warm cached observer inventory when a receipt uses a newly rotated keyset while negative-caching confirmed misses', async () => {
    resetObserverKeysetCache();
    resetObserverKeysetFailureOrder();
    const oldKeysetId = '00aaaa1111bbbb22';
    const rotatedProof = JSON.parse(V6_PROOF_TAG);
    let rotated = false;
    let inventoryFetches = 0;

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/keysets')) {
        inventoryFetches += 1;
        return new Response(JSON.stringify({
          keysets: rotated
            ? [
                { id: oldKeysetId, unit: 'sat', active: false },
                { id: V7_ID_V1, unit: 'sat', active: true },
              ]
            : [{ id: oldKeysetId, unit: 'sat', active: true }],
        }));
      }
      if (url.endsWith(`/v1/keys/${oldKeysetId}`)) {
        return new Response(JSON.stringify({ keysets: [{ id: oldKeysetId, unit: 'sat', keys: V7_KEYS }] }));
      }
      if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
        return new Response(JSON.stringify({ keysets: [{ id: V7_ID_V1, unit: 'sat', keys: V7_KEYS }] }));
      }
      return new Response('not found', { status: 404 });
    }));

    // Warm the inventory cache before rotation (only oldKeysetId is listed).
    await verifyObserverDleq('https://rotating-mint.example.com', [{ ...rotatedProof, id: oldKeysetId }]);
    expect(inventoryFetches).toBe(1);

    // Mint rotates to V7_ID_V1 while the warm inventory is still within its 60s TTL.
    rotated = true;
    expect(await verifyObserverDleq('https://rotating-mint.example.com', [rotatedProof])).toBe(true);
    expect(inventoryFetches).toBe(2);

    // Confirmed unknown keyset refreshes once, gets negative-cached, and defers
    // a different unseen keyset within the 5s refresh cooldown as retryable.
    expect(await verifyObserverDleq('https://rotating-mint.example.com', [{ ...rotatedProof, id: '00ffff0000111122' }])).toBe(false);
    expect(inventoryFetches).toBe(3);
    expect(await verifyObserverDleq('https://rotating-mint.example.com', [{ ...rotatedProof, id: '00ffff0000111122' }])).toBe(false);
    await expect(
      verifyObserverDleq('https://rotating-mint.example.com', [{ ...rotatedProof, id: '00ffff0000333344' }]),
    ).rejects.toMatchObject({ keysetId: '00ffff0000333344' });
    expect(inventoryFetches).toBe(3);
  });

  it('retries a newly rotated keyset deferred by the 5s miss-refresh cooldown and verifies it on the next pass', async () => {
    vi.useFakeTimers();
    try {
      resetObserverKeysetCache();
      resetObserverKeysetFailureOrder();
      const oldKeysetId = '00aaaa1111bbbb22';
      const unknownKeysetId = '00ffff0000999988';
      let rotated = false;
      let inventoryFetches = 0;

      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/v1/keysets')) {
          inventoryFetches += 1;
          return new Response(JSON.stringify({
            keysets: rotated
              ? [
                  { id: oldKeysetId, unit: 'sat', active: false },
                  { id: V7_ID_V1, unit: 'sat', active: true },
                ]
              : [{ id: oldKeysetId, unit: 'sat', active: true }],
          }));
        }
        if (url.endsWith(`/v1/keys/${oldKeysetId}`)) {
          return new Response(JSON.stringify({ keysets: [{ id: oldKeysetId, unit: 'sat', keys: V7_KEYS }] }));
        }
        if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
          return new Response(JSON.stringify({ keysets: [{ id: V7_ID_V1, unit: 'sat', keys: V7_KEYS }] }));
        }
        return new Response('not found', { status: 404 });
      }));

      const rotatedProof = JSON.parse(V6_PROOF_TAG);
      // Warm cache, then trigger a miss-refresh with an unknown keyset to enter the 5s cooldown.
      await verifyObserverDleq(MINT_1, [{ ...rotatedProof, id: oldKeysetId }]);
      expect(await verifyObserverDleq(MINT_1, [{ ...rotatedProof, id: unknownKeysetId }])).toBe(false);
      expect(inventoryFetches).toBe(2);

      // Mint rotates within the 5s cooldown window.
      rotated = true;
      const verifyParams = {
        events: [V9_NUTZAP],
        target: { pubkey: NOSTR_PUBKEY, event: { id: V9_VIDEO_ID, kind: 34236, dTag: V9_VIDEO_D_TAG } },
        recipientNutzapInfo: {
          mints: [{ url: MINT_1, normalized: MINT_1, units: ['sat'] }],
          relays: ['wss://relay.divine.video'],
          lockPubkey: `02${WALLET_XONLY_ODD}`,
        },
        recipientLightningPubkey: null,
        allowedMints: new Set([MINT_1]),
        verifyDleq: verifyObserverDleq,
      };

      // Pass 1 (inside 5s cooldown): deferred as incomplete so useVideoZaps schedules retry.
      const pass1 = await verifyVideoZaps(verifyParams);
      expect(pass1.entries).toEqual([]);
      expect(pass1.hasMintTransportFailure).toBe(true);
      expect(inventoryFetches).toBe(2);

      // Pass 2 (after cooldown, matching retry): refreshes inventory and verifies the rotated receipt.
      await vi.advanceTimersByTimeAsync(30_000);
      const pass2 = await verifyVideoZaps(verifyParams);
      expect(inventoryFetches).toBe(3);
      expect(pass2.entries).toHaveLength(1);
      expect(pass2.cashuTotalSats).toBe(8);
      expect(pass2.hasMintTransportFailure).toBe(false);
    } finally {
      resetObserverKeysetFailureOrder();
      vi.useRealTimers();
    }
  });

  it('coalesces overlapping observer inventory refreshes per mint while keeping caller cancellation independent', async () => {
    resetObserverKeysetCache();
    resetObserverKeysetFailureOrder();
    const oldKeysetId = '00aaaa1111bbbb22';
    const rotatedProof = JSON.parse(V6_PROOF_TAG);
    let inventoryFetches = 0;
    let releaseSecondInventory!: () => void;

    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/keysets')) {
        inventoryFetches += 1;
        if (inventoryFetches === 1) {
          return Promise.resolve(new Response(JSON.stringify({
            keysets: [{ id: oldKeysetId, unit: 'sat', active: true }],
          })));
        }
        return new Promise<Response>((resolve) => {
          releaseSecondInventory = () => resolve(new Response(JSON.stringify({
            keysets: [
              { id: oldKeysetId, unit: 'sat', active: false },
              { id: V7_ID_V1, unit: 'sat', active: true },
            ],
          })));
        });
      }
      if (url.endsWith(`/v1/keys/${oldKeysetId}`)) {
        return Promise.resolve(new Response(JSON.stringify({ keysets: [{ id: oldKeysetId, unit: 'sat', keys: V7_KEYS }] })));
      }
      if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
        return Promise.resolve(new Response(JSON.stringify({ keysets: [{ id: V7_ID_V1, unit: 'sat', keys: V7_KEYS }] })));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }));

    // Warm the inventory cache first.
    await verifyObserverDleq('https://coalesce-mint.example.com', [{ ...rotatedProof, id: oldKeysetId }]);
    expect(inventoryFetches).toBe(1);

    // Two overlapping misses against the warm cache must issue only one refresh;
    // cancelling the first caller must not abort the second caller's verification.
    const caller1 = new AbortController();
    const p1 = verifyObserverDleq(
      'https://coalesce-mint.example.com',
      [{ ...rotatedProof, id: '00bbbb2222cccc33' }],
      caller1.signal,
    );
    const p2 = verifyObserverDleq('https://coalesce-mint.example.com', [rotatedProof]);

    await vi.waitFor(() => expect(inventoryFetches).toBe(2));
    caller1.abort();
    await expect(p1).rejects.toThrow();

    releaseSecondInventory();
    expect(await p2).toBe(true);
    expect(inventoryFetches).toBe(2);
  });

  it('keeps caller inventory deadlines local so another waiter and a third caller still share and succeed on the healthy mint', async () => {
    resetObserverKeysetCache();
    resetObserverKeysetFailureOrder();
    const oldKeysetId = '00aaaa1111bbbb22';
    const rotatedProof = JSON.parse(V6_PROOF_TAG);
    let inventoryFetches = 0;
    let releaseRefresh!: () => void;

    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/keysets')) {
        inventoryFetches += 1;
        if (inventoryFetches === 1) {
          return Promise.resolve(new Response(JSON.stringify({
            keysets: [{ id: oldKeysetId, unit: 'sat', active: true }],
          })));
        }
        return new Promise<Response>((resolve) => {
          releaseRefresh = () => resolve(new Response(JSON.stringify({
            keysets: [
              { id: oldKeysetId, unit: 'sat', active: false },
              { id: V7_ID_V1, unit: 'sat', active: true },
            ],
          })));
        });
      }
      if (url.endsWith(`/v1/keys/${oldKeysetId}`)) {
        return Promise.resolve(new Response(JSON.stringify({ keysets: [{ id: oldKeysetId, unit: 'sat', keys: V7_KEYS }] })));
      }
      if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
        return Promise.resolve(new Response(JSON.stringify({ keysets: [{ id: V7_ID_V1, unit: 'sat', keys: V7_KEYS }] })));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }));

    // Warm inventory cache before rotation.
    await verifyObserverDleq('https://deadline-mint.example.com', [{ ...rotatedProof, id: oldKeysetId }]);
    expect(inventoryFetches).toBe(1);

    // Caller 1 starts a refresh with a short 20ms deadline; Caller 2 joins with no short deadline.
    const p1 = verifyObserverDleq(
      'https://deadline-mint.example.com',
      [{ ...rotatedProof, id: '00bbbb2222cccc33' }],
      AbortSignal.timeout(20),
    );
    const p1Assertion = expect(p1).rejects.toThrow('Mint observer inventory deadline elapsed');
    const p2 = verifyObserverDleq('https://deadline-mint.example.com', [rotatedProof]);

    await vi.waitFor(() => expect(inventoryFetches).toBe(2));
    // Caller 1 hits its own deadline; shared failure cache must remain clean.
    await p1Assertion;

    // Caller 3 arrives after Caller 1 timed out, joins the same in-flight refresh, and succeeds.
    const p3 = verifyObserverDleq('https://deadline-mint.example.com', [rotatedProof]);
    expect(inventoryFetches).toBe(2);

    releaseRefresh();
    expect(await p2).toBe(true);
    expect(await p3).toBe(true);
    expect(inventoryFetches).toBe(2);
  });

  it('settles three absent keyset IDs against one fresh inventory snapshot without polling, while still refreshing on real rotation', async () => {
    vi.useFakeTimers();
    try {
      resetObserverKeysetCache();
      resetObserverKeysetFailureOrder();
      const activeKeysetId = '00aaaa1111bbbb22';
      const absentKeysetA = '00ffff0000111111';
      const absentKeysetB = '00ffff0000222222';
      const absentKeysetC = '00ffff0000333333';
      let rotated = false;
      let inventoryFetches = 0;

      const makeAbsentReceipt = (keysetId: string, createdAt: number, nonce: string) => finalizeEvent({
        kind: 9321,
        created_at: createdAt,
        content: `Absent keyset ${nonce}`,
        tags: [
          ['proof', JSON.stringify({
            ...JSON.parse(V6_PROOF_TAG),
            id: keysetId,
            amount: 8,
            secret: JSON.stringify(['P2PK', { nonce, data: `02${WALLET_XONLY_ODD}` }]),
          })],
          ['unit', 'sat'],
          ['u', MINT_1],
          ['e', V9_VIDEO_ID],
          ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
          ['p', NOSTR_PUBKEY],
        ],
      }, generateSecretKey());

      const absentEvents = [
        makeAbsentReceipt(absentKeysetA, V9_NUTZAP.created_at - 300, 'absent-a'),
        makeAbsentReceipt(absentKeysetB, V9_NUTZAP.created_at - 200, 'absent-b'),
        makeAbsentReceipt(absentKeysetC, V9_NUTZAP.created_at - 100, 'absent-c'),
      ];

      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/v1/keysets')) {
          inventoryFetches += 1;
          return new Response(JSON.stringify({
            keysets: rotated
              ? [
                  { id: activeKeysetId, unit: 'sat', active: false },
                  { id: V7_ID_V1, unit: 'sat', active: true },
                ]
              : [{ id: activeKeysetId, unit: 'sat', active: true }],
          }));
        }
        if (url.endsWith(`/v1/keys/${V7_ID_V1}`)) {
          return new Response(JSON.stringify({ keysets: [{ id: V7_ID_V1, unit: 'sat', keys: V7_KEYS }] }));
        }
        return new Response('not found', { status: 404 });
      }));

      const baseVerifyParams = {
        target: { pubkey: NOSTR_PUBKEY, event: { id: V9_VIDEO_ID, kind: 34236, dTag: V9_VIDEO_D_TAG } },
        recipientNutzapInfo: {
          mints: [{ url: MINT_1, normalized: MINT_1, units: ['sat'] }],
          relays: ['wss://relay.divine.video'],
          lockPubkey: `02${WALLET_XONLY_ODD}`,
        },
        recipientLightningPubkey: null,
        allowedMints: new Set([MINT_1]),
        verifyDleq: verifyObserverDleq,
      };

      // Pass 1 (cold cache): all 3 absent keysets settle against one /v1/keysets fetch.
      const pass1 = await verifyVideoZaps({ ...baseVerifyParams, events: absentEvents });
      expect(pass1.entries).toEqual([]);
      expect(pass1.hasMintTransportFailure).toBe(false);
      expect(inventoryFetches).toBe(1);

      // Pass 2 (30s later, negative cache expired while 60s inventory cache is still warm):
      // all 3 absent keysets still converge against one refresh without deferring into a loop.
      await vi.advanceTimersByTimeAsync(30_000);
      const pass2 = await verifyVideoZaps({ ...baseVerifyParams, events: absentEvents });
      expect(pass2.entries).toEqual([]);
      expect(pass2.hasMintTransportFailure).toBe(false);
      expect(inventoryFetches).toBe(2);

      // Pass 3 (mint genuinely rotates after the 5s miss-refresh cooldown):
      // a subsequent pass refreshes /v1/keysets and verifies the newly rotated receipt.
      await vi.advanceTimersByTimeAsync(6_000);
      rotated = true;
      const pass3 = await verifyVideoZaps({
        ...baseVerifyParams,
        events: [...absentEvents, V9_NUTZAP],
      });
      expect(pass3.hasMintTransportFailure).toBe(false);
      expect(pass3.entries).toHaveLength(1);
      expect(pass3.cashuTotalSats).toBe(8);
      expect(inventoryFetches).toBe(3);
    } finally {
      resetObserverKeysetFailureOrder();
      vi.useRealTimers();
    }
  });
});
