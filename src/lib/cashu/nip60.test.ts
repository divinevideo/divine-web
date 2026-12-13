import { describe, expect, it } from 'vitest';
import { nip44 } from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils';

import {
  chunkProofs,
  dedupeProofs,
  encodeTokenContent,
  encodeWalletContent,
  parseTokenContent,
  parseWalletContent,
  parseWireProof,
  sumProofs,
} from './nip60';
import * as v from './testVectors';

const conversationKey = nip44.v2.utils.getConversationKey(hexToBytes(v.NOSTR_PRIVKEY), v.NOSTR_PUBKEY);

describe('17375 wallet content (Vector 1)', () => {
  it('decrypts the shared ciphertext to the shared plaintext', () => {
    expect(nip44.v2.decrypt(v.V1_CIPHERTEXT, conversationKey)).toBe(v.V1_PLAINTEXT);
    expect(nip44.v2.encrypt(v.V1_PLAINTEXT, conversationKey, hexToBytes(v.V1_NONCE))).toBe(v.V1_CIPHERTEXT);
  });

  it('parses the wallet key and mints', () => {
    expect(parseWalletContent(v.V1_PLAINTEXT)).toEqual({
      privkey: v.WALLET_PRIVKEY_ODD,
      mints: [v.MINT_1, v.MINT_2],
    });
  });

  it('encodes to the exact shared plaintext', () => {
    expect(encodeWalletContent({ privkey: v.WALLET_PRIVKEY_ODD, mints: [v.MINT_1, v.MINT_2] })).toBe(v.V1_PLAINTEXT);
  });

  it('normalizes and de-duplicates mints, and drops ones it cannot use', () => {
    const content = JSON.stringify([
      ['mint', 'https://Mint-1.Example.com/'],
      ['privkey', v.WALLET_PRIVKEY_EVEN],
      ['mint', v.MINT_1],
      ['mint', 'http://plain.example.com'],
    ]);
    expect(parseWalletContent(content)).toEqual({ privkey: v.WALLET_PRIVKEY_EVEN, mints: [v.MINT_1] });
  });

  it('refuses a payload with no usable wallet key', () => {
    expect(parseWalletContent('[["mint","https://mint-1.example.com"]]')).toBeNull();
    expect(parseWalletContent('[["privkey","abc"]]')).toBeNull();
    expect(parseWalletContent('{"privkey":"x"}')).toBeNull();
    expect(parseWalletContent('not json')).toBeNull();
  });
});

describe('7375 token content (Vector 2)', () => {
  it('decrypts the shared ciphertext to the shared plaintext', () => {
    expect(nip44.v2.decrypt(v.V2_CIPHERTEXT, conversationKey)).toBe(v.V2_PLAINTEXT);
    expect(nip44.v2.encrypt(v.V2_PLAINTEXT, conversationKey, hexToBytes(v.V2_NONCE))).toBe(v.V2_CIPHERTEXT);
  });

  it('parses mint, unit, integer amounts and del', () => {
    const content = parseTokenContent(v.V2_PLAINTEXT);
    expect(content).toEqual({ mint: v.MINT_1, unit: 'sat', proofs: v.V2_PROOFS, del: [v.V2_DEL], skipped: 0 });
    expect(sumProofs(content!.proofs)).toBe(24);
  });

  it('encodes to the exact shared plaintext', () => {
    expect(encodeTokenContent({ mint: v.MINT_1, unit: 'sat', proofs: v.V2_PROOFS, del: [v.V2_DEL] })).toBe(v.V2_PLAINTEXT);
  });

  it('counts the proofs it could not use, so the event holding them is never treated as fully read', () => {
    const content = parseTokenContent(JSON.stringify({
      mint: v.MINT_1,
      unit: 'sat',
      proofs: [v.V2_PROOFS[0], { ...v.V2_PROOFS[1], id: `02${v.V7_ID_V2.slice(2)}` }, { amount: 4 }],
    }));
    expect(content?.proofs).toEqual([v.V2_PROOFS[0]]);
    expect(content?.skipped).toBe(2);
  });

  it('omits del when nothing was replaced, and defaults the unit to sat when reading', () => {
    expect(encodeTokenContent({ mint: v.MINT_1, unit: 'sat', proofs: [] })).toBe(`{"mint":"${v.MINT_1}","unit":"sat","proofs":[]}`);
    expect(parseTokenContent(`{"mint":"${v.MINT_1}","proofs":[]}`)?.unit).toBe('sat');
  });
});

describe('parseWireProof', () => {
  const base = v.V2_PROOFS[0];

  it('accepts a numeric-string amount from another encoder and stores an integer', () => {
    expect(parseWireProof({ ...base, amount: '8' })?.amount).toBe(8);
  });

  it('drops a witness and keeps a DLEQ and unknown fields', () => {
    const proof = parseWireProof({
      ...base,
      witness: '{"signatures":["00"]}',
      dleq: { e: 'aa', s: 'bb', r: 'cc' },
      future_field: 1,
    });
    expect(proof).toEqual({ ...base, dleq: { e: 'aa', s: 'bb', r: 'cc' }, future_field: 1 });
  });

  it('accepts a full v2 keyset ID and refuses a short one or a v3 one', () => {
    expect(parseWireProof({ ...base, id: v.V7_ID_V2 })?.id).toBe(v.V7_ID_V2);
    expect(parseWireProof({ ...base, id: v.V7_ID_V2.slice(0, 16) })).toBeNull();
    expect(parseWireProof({ ...base, id: `02${v.V7_ID_V2.slice(2)}` })).toBeNull();
  });

  it.each([
    { ...base, amount: 0 },
    { ...base, amount: 1.5 },
    { ...base, amount: '-1' },
    { ...base, secret: '' },
    { ...base, C: '04abcd' },
    null,
    'proof',
  ])('refuses %j', (value) => {
    expect(parseWireProof(value)).toBeNull();
  });
});

describe('proof bookkeeping (D10)', () => {
  it('de-duplicates by secret', () => {
    const [first, second] = v.V2_PROOFS;
    expect(dedupeProofs([first, second, { ...first }])).toEqual([first, second]);
  });

  it('caps a token event at 64 proofs', () => {
    const many = Array.from({ length: 130 }, (_, i) => ({ ...v.V2_PROOFS[0], secret: `s${i}` }));
    expect(chunkProofs(many).map((chunk) => chunk.length)).toEqual([64, 64, 2]);
    expect(chunkProofs([])).toEqual([]);
  });
});
