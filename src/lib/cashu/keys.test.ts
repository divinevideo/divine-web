import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

import {
  generateWalletPrivkey,
  isLockedToWallet,
  isSupportedKeysetId,
  keysetVersionByte,
  lockedXOnlyKey,
  normalizeLockPubkey,
  toEvenYPrivkey,
  toXOnly,
  walletPubkeyXOnly,
} from './keys';
import * as v from './testVectors';

const utf8 = (text: string) => new TextEncoder().encode(text);

describe('normalizeLockPubkey (Vector 3)', () => {
  it('prefixes an x-only key with 02, whatever the parity of the wallet key', () => {
    expect(normalizeLockPubkey(v.WALLET_XONLY_EVEN)).toBe(`02${v.WALLET_XONLY_EVEN}`);
    expect(normalizeLockPubkey(v.WALLET_XONLY_ODD)).toBe(`02${v.WALLET_XONLY_ODD}`);
  });

  it('keeps a 66-char compressed key from another client as published', () => {
    expect(normalizeLockPubkey(`03${v.WALLET_XONLY_ODD}`)).toBe(`03${v.WALLET_XONLY_ODD}`);
  });

  it('lowercases before use', () => {
    expect(normalizeLockPubkey(v.WALLET_XONLY_ODD.toUpperCase())).toBe(`02${v.WALLET_XONLY_ODD}`);
  });

  it.each([`04${v.WALLET_XONLY_ODD}`, v.WALLET_XONLY_ODD.slice(2), `0202${v.WALLET_XONLY_ODD}`, 'zz', ''])(
    'rejects %j',
    (input) => {
      expect(() => normalizeLockPubkey(input)).toThrow('Invalid P2PK public key');
    },
  );

  it('rejects an x coordinate that is not on the curve', () => {
    expect(() => normalizeLockPubkey('ff'.repeat(32))).toThrow('Invalid P2PK public key');
  });
});

describe('wallet key ownership (Vector 4)', () => {
  it('derives the x-only key published in 10019', () => {
    expect(walletPubkeyXOnly(v.WALLET_PRIVKEY_EVEN)).toBe(v.WALLET_XONLY_EVEN);
    expect(walletPubkeyXOnly(v.WALLET_PRIVKEY_ODD)).toBe(v.WALLET_XONLY_ODD);
  });

  it('treats a 02-prefixed lock as ours even when our compressed key starts with 03', () => {
    expect(isLockedToWallet(v.V4_SECRET_B, v.WALLET_PRIVKEY_ODD)).toBe(true);
    expect(isLockedToWallet(v.V4_SECRET_B, v.WALLET_PRIVKEY_EVEN)).toBe(false);
    expect(isLockedToWallet(v.V4_SECRET_A, v.WALLET_PRIVKEY_EVEN)).toBe(true);
  });

  it('reads the lock of a secret that carries a bare x-only key or a 03 prefix', () => {
    const bare = `["P2PK",{"nonce":"${'cd'.repeat(32)}","data":"${v.WALLET_XONLY_ODD}"}]`;
    const odd = `["P2PK",{"nonce":"${'cd'.repeat(32)}","data":"03${v.WALLET_XONLY_ODD}"}]`;
    expect(lockedXOnlyKey(bare)).toBe(v.WALLET_XONLY_ODD);
    expect(lockedXOnlyKey(odd)).toBe(v.WALLET_XONLY_ODD);
    expect(lockedXOnlyKey('407915bc212be61a')).toBeNull();
    expect(lockedXOnlyKey('["HTLC",{"data":"00"}]')).toBeNull();
  });

  it('hashes the secret exactly as received', () => {
    expect(bytesToHex(sha256(utf8(v.V4_SECRET_A)))).toBe(v.V4_DIGEST_A);
    expect(bytesToHex(sha256(utf8(v.V4_SECRET_B)))).toBe(v.V4_DIGEST_B);
  });

  it('verifies the reference witness signatures against the x-only key', () => {
    expect(schnorr.verify(v.V4_SIG_A, v.V4_DIGEST_A, v.WALLET_XONLY_EVEN)).toBe(true);
    expect(schnorr.verify(v.V4_SIG_B, v.V4_DIGEST_B, v.WALLET_XONLY_ODD)).toBe(true);
  });

  it('produces the reference signatures when the auxiliary randomness is zero', () => {
    const aux = new Uint8Array(32);
    expect(bytesToHex(schnorr.sign(v.V4_DIGEST_A, v.WALLET_PRIVKEY_EVEN, aux))).toBe(v.V4_SIG_A_AUX0);
    expect(bytesToHex(schnorr.sign(v.V4_DIGEST_B, v.WALLET_PRIVKEY_ODD, aux))).toBe(v.V4_SIG_B_AUX0);
    expect(bytesToHex(schnorr.sign(v.V4_DIGEST_B, v.WALLET_PRIVKEY_ODD_NEGATED, aux))).toBe(v.V4_SIG_B_AUX0);
  });
});

describe('even-Y wallet keys (D9)', () => {
  it('negates an odd-Y key and leaves an even-Y key alone', () => {
    expect(toEvenYPrivkey(v.WALLET_PRIVKEY_ODD)).toBe(v.WALLET_PRIVKEY_ODD_NEGATED);
    expect(toEvenYPrivkey(v.WALLET_PRIVKEY_EVEN)).toBe(v.WALLET_PRIVKEY_EVEN);
    expect(walletPubkeyXOnly(v.WALLET_PRIVKEY_ODD_NEGATED)).toBe(v.WALLET_XONLY_ODD);
  });

  it('generates keys whose x-only key round-trips and whose form is already even-Y', () => {
    for (let i = 0; i < 8; i++) {
      const privkey = generateWalletPrivkey();
      expect(privkey).toMatch(/^[0-9a-f]{64}$/);
      expect(toEvenYPrivkey(privkey)).toBe(privkey);
      expect(toXOnly(`02${walletPubkeyXOnly(privkey)}`)).toBe(walletPubkeyXOnly(privkey));
      expect(hexToBytes(privkey)).toHaveLength(32);
    }
  });
});

describe('keyset versions (D12)', () => {
  it('supports version bytes 00 and 01 only', () => {
    expect(isSupportedKeysetId(v.V7_ID_V1)).toBe(true);
    expect(isSupportedKeysetId(v.V7_ID_V2)).toBe(true);
    expect(isSupportedKeysetId(`02${v.V7_ID_V2.slice(2)}`)).toBe(false);
    expect(isSupportedKeysetId(v.V7_ID_V2.slice(0, 16))).toBe(false);
    expect(isSupportedKeysetId('not-a-keyset')).toBe(false);
    expect(keysetVersionByte(v.V7_ID_V2)).toBe(1);
    expect(keysetVersionByte('zz')).toBe(-1);
  });
});
