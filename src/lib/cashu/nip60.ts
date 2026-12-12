// ABOUTME: NIP-60 wallet (17375) and token (7375) payloads, in the wire form both Divine clients share
// ABOUTME: Pure encode/parse helpers; encryption and relay I/O live in wallet.ts

import { isHex64, isSupportedKeysetId } from './keys';
import { tryNormalizeMintUrl, type NormalizeMintUrlOptions } from './mintUrl';

export const KIND_WALLET = 17375;
export const KIND_TOKEN = 7375;
export const KIND_NUTZAP_INFO = 10019;
export const KIND_NUTZAP = 9321;

/** v1 is sat-only; the data model stays keyed by (mint, unit). */
export const WALLET_UNIT = 'sat';

/** Most proofs one 7375 event may carry (coordination doc D10). */
export const MAX_PROOFS_PER_TOKEN_EVENT = 64;

export interface WireDleq {
  e: string;
  s: string;
  r?: string;
}

/**
 * A proof as it appears in `7375` content and `9321` proof tags: integer
 * amount, full keyset ID, optional DLEQ, no witness. Unknown fields are kept.
 */
export interface WireProof {
  id: string;
  amount: number;
  secret: string;
  C: string;
  dleq?: WireDleq;
  [extra: string]: unknown;
}

export interface WalletMeta {
  /** Dedicated wallet key (64 hex). Never the Nostr identity key. */
  privkey: string;
  /** Normalized mint URLs. */
  mints: string[];
}

export interface TokenContent {
  mint: string;
  unit: string;
  proofs: WireProof[];
  del?: string[];
}

export function encodeWalletContent(meta: WalletMeta): string {
  return JSON.stringify([
    ['privkey', meta.privkey],
    ...meta.mints.map((mint) => ['mint', mint]),
  ]);
}

/** Null when the payload is not a wallet event we can use. */
export function parseWalletContent(plaintext: string, options?: NormalizeMintUrlOptions): WalletMeta | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  let privkey: string | null = null;
  const mints: string[] = [];
  for (const row of parsed) {
    if (!Array.isArray(row) || typeof row[1] !== 'string') continue;
    if (row[0] === 'privkey' && privkey === null) {
      privkey = row[1].toLowerCase();
    } else if (row[0] === 'mint') {
      const mint = tryNormalizeMintUrl(row[1], options);
      if (mint && !mints.includes(mint)) mints.push(mint);
    }
  }

  if (!isHex64(privkey)) return null;
  return { privkey, mints };
}

function parseAmount(value: unknown): number | null {
  // Some encoders write amounts as numeric strings; ours never does.
  const amount = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

/**
 * A proof in our wire form, or null when it is malformed or sits on a keyset
 * version this client does not support.
 */
export function parseWireProof(value: unknown): WireProof | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const amount = parseAmount(raw.amount);
  if (amount === null) return null;
  if (typeof raw.id !== 'string' || !isSupportedKeysetId(raw.id)) return null;
  if (typeof raw.secret !== 'string' || !raw.secret) return null;
  if (typeof raw.C !== 'string' || !/^0[23][0-9a-f]{64}$/.test(raw.C)) return null;

  const { witness: _witness, ...rest } = raw;
  const proof: WireProof = { ...rest, id: raw.id, amount, secret: raw.secret, C: raw.C };

  const dleq = raw.dleq as Record<string, unknown> | undefined;
  if (dleq && typeof dleq.e === 'string' && typeof dleq.s === 'string') {
    proof.dleq = { e: dleq.e, s: dleq.s, ...(typeof dleq.r === 'string' ? { r: dleq.r } : {}) };
  } else {
    delete proof.dleq;
  }
  return proof;
}

export function encodeTokenContent(content: TokenContent): string {
  return JSON.stringify({
    mint: content.mint,
    unit: content.unit,
    proofs: content.proofs,
    ...(content.del?.length ? { del: content.del } : {}),
  });
}

/** A token event as read: its usable proofs, and how many entries could not be used. */
export interface ParsedTokenContent extends TokenContent {
  /**
   * Proofs in the event this client could not parse (a keyset version it does
   * not support, a field it does not understand). An event with any of these
   * still holds ecash for some other client and must never be replaced or deleted.
   */
  skipped: number;
}

/** Null when the payload is not a token event for a mint we can name. */
export function parseTokenContent(plaintext: string, options?: NormalizeMintUrlOptions): ParsedTokenContent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;

  const mint = typeof raw.mint === 'string' ? tryNormalizeMintUrl(raw.mint, options) : null;
  if (!mint || !Array.isArray(raw.proofs)) return null;

  const proofs = raw.proofs
    .map(parseWireProof)
    .filter((proof): proof is WireProof => proof !== null);
  const del = Array.isArray(raw.del) ? raw.del.filter(isHex64) : [];

  return {
    mint,
    unit: typeof raw.unit === 'string' && raw.unit ? raw.unit : WALLET_UNIT,
    proofs,
    ...(del.length ? { del } : {}),
    skipped: raw.proofs.length - proofs.length,
  };
}

/** Proofs with duplicate secrets removed, first occurrence kept. */
export function dedupeProofs(proofs: WireProof[]): WireProof[] {
  const seen = new Set<string>();
  return proofs.filter((proof) => {
    if (seen.has(proof.secret)) return false;
    seen.add(proof.secret);
    return true;
  });
}

export function sumProofs(proofs: Array<Pick<WireProof, 'amount'>>): number {
  return proofs.reduce((total, proof) => total + proof.amount, 0);
}

/** Split proofs across token events so none exceeds the per-event cap. */
export function chunkProofs(proofs: WireProof[], size = MAX_PROOFS_PER_TOKEN_EVENT): WireProof[][] {
  const chunks: WireProof[][] = [];
  for (let i = 0; i < proofs.length; i += size) {
    chunks.push(proofs.slice(i, i + size));
  }
  return chunks;
}
