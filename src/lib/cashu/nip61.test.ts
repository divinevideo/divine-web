import { describe, expect, it } from 'vitest';
import { getEventHash, verifyEvent } from 'nostr-tools';

import { buildNutzapInfoTags, buildNutzapTags, findSharedMint, isRedeemableNutzap, parseNutzap, parseNutzapInfo } from './nip61';
import * as v from './testVectors';

const RELAY = 'wss://relay.divine.video';

describe('10019 nutzap info (Vector 9)', () => {
  it('has a valid ID and signature', () => {
    expect(getEventHash(v.V9_NUTZAP_INFO)).toBe(v.V9_NUTZAP_INFO.id);
    expect(verifyEvent({ ...v.V9_NUTZAP_INFO })).toBe(true);
  });

  it('builds the shared tags from our wallet state', () => {
    expect(buildNutzapInfoTags({ relays: [RELAY], mints: [{ url: v.MINT_1, units: ['sat'] }], pubkeyXOnly: v.WALLET_XONLY_ODD }))
      .toEqual(v.V9_NUTZAP_INFO.tags);
  });

  it('parses the lock key as a 02-prefixed compressed key', () => {
    expect(parseNutzapInfo(v.V9_NUTZAP_INFO)).toEqual({
      mints: [{ url: v.MINT_1, normalized: v.MINT_1, units: ['sat'] }],
      relays: [RELAY],
      lockPubkey: `02${v.WALLET_XONLY_ODD}`,
    });
  });

  it('keeps the recipient mint string verbatim next to its normalized form', () => {
    const info = parseNutzapInfo({
      kind: 10019,
      tags: [['mint', 'https://Mint-1.Example.com/'], ['pubkey', `03${v.WALLET_XONLY_ODD}`]],
    });
    expect(info?.mints).toEqual([{ url: 'https://Mint-1.Example.com/', normalized: v.MINT_1, units: [] }]);
    expect(info?.lockPubkey).toBe(`03${v.WALLET_XONLY_ODD}`);
    expect(findSharedMint(info!, [v.MINT_1])?.url).toBe('https://Mint-1.Example.com/');
    expect(findSharedMint(info!, [v.MINT_2])).toBeNull();
  });

  it('skips a mint the recipient lists for another unit only', () => {
    const info = parseNutzapInfo({ kind: 10019, tags: [['mint', v.MINT_1, 'usd'], ['pubkey', v.WALLET_XONLY_ODD]] });
    expect(findSharedMint(info!, [v.MINT_1])).toBeNull();
  });

  it('cannot be used without a valid lock key or a mint', () => {
    expect(parseNutzapInfo({ kind: 10019, tags: [['mint', v.MINT_1]] })).toBeNull();
    expect(parseNutzapInfo({ kind: 10019, tags: [['mint', v.MINT_1], ['pubkey', `04${v.WALLET_XONLY_ODD}`]] })).toBeNull();
    expect(parseNutzapInfo({ kind: 10019, tags: [['pubkey', v.WALLET_XONLY_ODD]] })).toBeNull();
    expect(parseNutzapInfo({ kind: 0, tags: v.V9_NUTZAP_INFO.tags })).toBeNull();
  });
});

describe('9321 nutzap (Vector 9)', () => {
  const wallet = { pubkey: v.NOSTR_PUBKEY, mints: [v.MINT_1], walletPubkeyXOnly: v.WALLET_XONLY_ODD };

  it('has a valid ID and signature over the nested-JSON proof tag', () => {
    expect(getEventHash(v.V9_NUTZAP)).toBe(v.V9_NUTZAP.id);
    expect(verifyEvent({ ...v.V9_NUTZAP })).toBe(true);
  });

  it('builds the shared tags for a video zap', () => {
    const tags = buildNutzapTags({
      proofs: [v.V6_PROOF_TAG],
      mintUrl: v.MINT_1,
      target: { pubkey: v.NOSTR_PUBKEY, event: { id: v.V9_VIDEO_ID, kind: 34236, dTag: v.V9_VIDEO_D_TAG } },
      relayHint: RELAY,
    });
    expect(tags).toEqual(v.V9_NUTZAP.tags);
  });

  it('leaves out e, a and k for a profile zap', () => {
    const tags = buildNutzapTags({ proofs: [v.V6_PROOF_TAG], mintUrl: v.MINT_1, target: { pubkey: v.NOSTR_PUBKEY }, relayHint: RELAY });
    expect(tags.map((tag) => tag[0])).toEqual(['proof', 'unit', 'u', 'p']);
  });

  it('parses one 8 sat proof locked to the recipient wallet key', () => {
    const nutzap = parseNutzap(v.V9_NUTZAP);
    expect(nutzap).toMatchObject({
      id: v.V9_NUTZAP.id,
      sender: v.SENDER_PUBKEY,
      recipient: v.NOSTR_PUBKEY,
      mint: v.MINT_1,
      unit: 'sat',
      amount: 8,
      lockedTo: v.WALLET_XONLY_ODD,
    });
    expect(nutzap?.proofs[0].secret).toBe(JSON.parse(v.V6_PROOF_TAG).secret);
    expect(isRedeemableNutzap(nutzap!, wallet)).toBe(true);
  });

  it('is not ours when the mint, the lock key or the recipient differs', () => {
    const nutzap = parseNutzap(v.V9_NUTZAP)!;
    expect(isRedeemableNutzap(nutzap, { ...wallet, mints: [v.MINT_2] })).toBe(false);
    expect(isRedeemableNutzap(nutzap, { ...wallet, walletPubkeyXOnly: v.WALLET_XONLY_EVEN })).toBe(false);
    expect(isRedeemableNutzap(nutzap, { ...wallet, pubkey: v.SENDER_PUBKEY })).toBe(false);
  });

  it('is not redeemable without a DLEQ', () => {
    const proof = JSON.parse(v.V6_PROOF_TAG);
    delete proof.dleq;
    const event = { ...v.V9_NUTZAP, tags: [['proof', JSON.stringify(proof)], ...v.V9_NUTZAP.tags.slice(1)] };
    expect(isRedeemableNutzap(parseNutzap(event)!, wallet)).toBe(false);
  });

  it('rejects an event with a malformed proof, no proof, or no mint', () => {
    const tail = v.V9_NUTZAP.tags.slice(1);
    expect(parseNutzap({ ...v.V9_NUTZAP, tags: [['proof', '{not json'], ...tail] })).toBeNull();
    expect(parseNutzap({ ...v.V9_NUTZAP, tags: tail })).toBeNull();
    expect(parseNutzap({ ...v.V9_NUTZAP, tags: v.V9_NUTZAP.tags.filter((tag) => tag[0] !== 'u') })).toBeNull();
    expect(parseNutzap({ ...v.V9_NUTZAP, kind: 1 })).toBeNull();
  });
});
