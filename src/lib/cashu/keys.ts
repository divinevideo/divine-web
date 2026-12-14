// ABOUTME: Wallet P2PK key handling for NIP-60/NIP-61 (coordination doc D7, D9, D12)
// ABOUTME: Normalizes lock keys and matches ownership by x coordinate, never by the parity byte

import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

const HEX_64 = /^[0-9a-f]{64}$/;
const COMPRESSED = /^0[23][0-9a-f]{64}$/;

export function isHex64(value: unknown): value is string {
  return typeof value === 'string' && HEX_64.test(value);
}

/** Whether `value` is a canonical 64-char lowercase hex BIP-340 x-only public key on secp256k1. */
export function isValidXOnlyPubkey(value: unknown): value is string {
  if (!isHex64(value)) return false;
  try {
    schnorr.utils.lift_x(BigInt(`0x${value}`));
    return true;
  } catch {
    return false;
  }
}

/**
 * The 33-byte compressed key to put in a NUT-11 `data` field.
 *
 * A recipient's `10019` carries a 64-char x-only key (ours) or a 66-char
 * compressed key (some other clients). NIP-61 says to prefix an x-only key
 * with `02`. Anything else is refused: the Cashu library's `createP2PKsecret`
 * would otherwise write it into the lock unchecked.
 */
export function normalizeLockPubkey(input: string): string {
  const value = input.trim().toLowerCase();
  const compressed = HEX_64.test(value) ? `02${value}` : value;
  if (!COMPRESSED.test(compressed)) {
    throw new Error('Invalid P2PK public key');
  }
  try {
    schnorr.utils.lift_x(BigInt(`0x${compressed.slice(2)}`));
  } catch {
    throw new Error('Invalid P2PK public key');
  }
  return compressed;
}

/** x-only (64 hex) form of a 64- or 66-char public key, or null if it is neither. */
export function toXOnly(pubkey: string): string | null {
  const value = pubkey.trim().toLowerCase();
  if (HEX_64.test(value)) return value;
  if (COMPRESSED.test(value)) return value.slice(2);
  return null;
}

/** The x-only key published in `10019` for a wallet private key. */
export function walletPubkeyXOnly(privkey: string): string {
  return bytesToHex(schnorr.getPublicKey(hexToBytes(privkey)));
}

/**
 * The even-Y form of a private key (D9).
 *
 * Senders lock to `02` + x, so storing the even-Y scalar makes our compressed
 * key equal that lock byte for byte. The x-only key and every BIP-340
 * signature are unchanged.
 */
export function toEvenYPrivkey(privkey: string): string {
  const compressed = secp256k1.getPublicKey(hexToBytes(privkey), true);
  if (compressed[0] === 0x02) return privkey;
  const negated = secp256k1.CURVE.n - BigInt(`0x${privkey}`);
  return negated.toString(16).padStart(64, '0');
}

/** A fresh wallet key, dedicated to the wallet and unrelated to the Nostr identity key. */
export function generateWalletPrivkey(): string {
  return toEvenYPrivkey(bytesToHex(secp256k1.utils.randomPrivateKey()));
}

/**
 * The x-only key a NUT-11 P2PK secret is locked to, or null when the secret
 * is not a plain single-key P2PK lock.
 *
 * Reads a parsed copy only. The secret string itself is what gets signed and
 * must be passed around exactly as received.
 */
export function lockedXOnlyKey(secret: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(secret);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed[0] !== 'P2PK') return null;
  const body = parsed[1] as { data?: unknown } | undefined;
  if (!body || typeof body.data !== 'string') return null;
  return toXOnly(body.data);
}

/** Whether a proof secret is P2PK-locked to this wallet key, compared by x coordinate. */
export function isLockedToWallet(secret: string, privkey: string): boolean {
  const locked = lockedXOnlyKey(secret);
  return locked !== null && locked === walletPubkeyXOnly(privkey);
}

/** Keyset ID version byte, or -1 when the ID is not hex. */
export function keysetVersionByte(keysetId: string): number {
  if (!/^[0-9a-f]{2}/.test(keysetId)) return -1;
  return parseInt(keysetId.slice(0, 2), 16);
}

/**
 * Only keysets with version byte `00` or `01` are supported (D12). Version
 * `02` keysets use a different blind-signature scheme and secret format.
 */
export function isSupportedKeysetId(keysetId: string): boolean {
  const version = keysetVersionByte(keysetId);
  if (version === 0) return /^[0-9a-f]{16}$/.test(keysetId);
  if (version === 1) return /^[0-9a-f]{66}$/.test(keysetId);
  return false;
}
