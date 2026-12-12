// Pins the behaviour of the pinned @cashu/cashu-ts version that the wallet relies on.
// Re-run on every bump of the library (coordination doc Section 6).
import { describe, expect, it } from 'vitest';
import * as cashu from '@cashu/cashu-ts';

import * as v from './testVectors';

const keyset = { id: v.V7_ID_V1, keys: v.V7_KEYS };
const proofOf = (json: string | object) => cashu.deserializeProofs([typeof json === 'string' ? json : JSON.stringify(json)])[0];
const lockedProof = (secret: string) => proofOf({ id: v.V2_KEYSET_ID, amount: 8, secret, C: v.V2_PROOFS[0].C });

describe('@cashu/cashu-ts interop (Vectors 4-7)', () => {
  it('supports keyset version bytes 00 and 01 only (D12)', () => {
    expect(() => cashu.deriveKeysetId(v.V7_KEYS, { versionByte: 2, unit: 'sat' })).toThrow();
  });

  it('derives the shared keyset IDs (Vector 7)', () => {
    expect(cashu.deriveKeysetId(v.V7_KEYS, { versionByte: 0 })).toBe(v.V7_ID_V1);
    expect(cashu.deriveKeysetId(v.V7_KEYS, { versionByte: 1, unit: 'sat' })).toBe(v.V7_ID_V2);
    expect(cashu.deriveKeysetId(v.V7_KEYS, { versionByte: 1, unit: 'sat', input_fee_ppk: 100 })).toBe(v.V7_ID_V2_FEE_100);
  });

  it('resolves a short v2 keyset ID in a cashuB token only with the mint keysets (Vector 7)', () => {
    const token = cashu.getDecodedToken(v.V7_CASHU_B, [v.V7_ID_V2]);
    expect(token.proofs[0].id).toBe(v.V7_ID_V2);
    expect(() => cashu.getDecodedToken(v.V7_CASHU_B, [])).toThrow(/short keyset ID/);
  });

  it('decodes cashuB and cashuA to the same token (Vector 5)', () => {
    for (const encoded of [v.V5_CASHU_B, v.V5_CASHU_A]) {
      const token = cashu.getDecodedToken(encoded, [v.V2_KEYSET_ID]);
      expect(token.mint).toBe(v.MINT_1);
      expect(token.unit).toBe('sat');
      expect(token.memo).toBe('Nice loop!');
      expect(cashu.serializeProofs(token.proofs).map((s) => JSON.parse(s).amount)).toEqual([8, 16]);
    }
    expect(cashu.getEncodedToken(cashu.getDecodedToken(v.V5_CASHU_A, [v.V2_KEYSET_ID]))).toBe(v.V5_CASHU_B);
  });

  it('writes integer amounts from serializeProofs, unlike JSON.stringify', () => {
    const proof = proofOf(v.V6_PROOF_TAG);
    expect(cashu.serializeProofs(proof)[0]).toBe(v.V6_PROOF_TAG);
    expect(JSON.stringify(proof)).toContain('"amount":"8"');
  });

  it('verifies the DLEQ of the shared nutzap proof and rejects a tampered or missing one (Vector 6)', () => {
    expect(cashu.hasValidDleq(proofOf(v.V6_PROOF_TAG), keyset, { require: true })).toBe(true);

    const tampered = JSON.parse(v.V6_PROOF_TAG);
    tampered.dleq.s = `${tampered.dleq.s.slice(0, -1)}e`;
    expect(cashu.hasValidDleq(proofOf(tampered), keyset, { require: true })).toBe(false);

    const missing = JSON.parse(v.V6_PROOF_TAG);
    delete missing.dleq;
    expect(cashu.hasValidDleq(proofOf(missing), keyset, { require: true })).toBe(false);
  });

  it('signs a 02-locked proof with an odd-Y wallet key and refuses a key the lock does not name (Vector 4)', () => {
    const signed = cashu.signP2PKProof(lockedProof(v.V4_SECRET_B), v.WALLET_PRIVKEY_ODD);
    expect(cashu.verifyP2PKSpendingConditions(signed).success).toBe(true);
    expect(() => cashu.signP2PKProof(lockedProof(v.V4_SECRET_B), v.WALLET_PRIVKEY_EVEN)).toThrow(/Signature not required/);
    expect(cashu.schnorrVerifyMessage(v.V4_SIG_B, v.V4_SECRET_B, `02${v.WALLET_XONLY_ODD}`)).toBe(true);
    expect(cashu.schnorrVerifyMessage(v.V4_SIG_A, v.V4_SECRET_A, `02${v.WALLET_XONLY_EVEN}`)).toBe(true);
  });

  it('normalizes a lock key only through LockBuilder, never through createP2PKsecret', () => {
    expect(new cashu.LockBuilder().addMainPubkey(v.WALLET_XONLY_ODD).toOptions().pubkey).toBe(`02${v.WALLET_XONLY_ODD}`);
    expect(JSON.parse(cashu.createP2PKsecret(v.WALLET_XONLY_ODD))[1].data).toBe(v.WALLET_XONLY_ODD);
  });
});
