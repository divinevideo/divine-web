import { getP2PKExpectedWitnessPubkeys } from '@cashu/cashu-ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { describe, expect, it, vi } from 'vitest';

import { parseNutzapInfo } from '@/lib/cashu/nip61';
import {
  MINT_1,
  MINT_2,
  NOSTR_PUBKEY,
  V6_PROOF_TAG,
  V7_ID_V1,
  V9_NUTZAP,
  V9_NUTZAP_INFO,
  V9_VIDEO_D_TAG,
  V9_VIDEO_ID,
  WALLET_XONLY_ODD,
} from '@/lib/cashu/testVectors';
import { plainSingleKeyP2pkXOnly, resetObserverKeysetFailureOrder, verifyVideoZaps } from './verifyVideoZaps';

const MOCK_BOLT11_BY_TOKEN = vi.hoisted(() => new Map<string, Array<{ name: string; value?: unknown }>>());

vi.mock('light-bolt11-decoder', () => ({
  decode: (invoice: string) => {
    const sections = MOCK_BOLT11_BY_TOKEN.get(invoice);
    if (!sections) throw new Error('Invalid invoice');
    return { sections };
  },
}));

const TARGET = {
  pubkey: NOSTR_PUBKEY,
  event: { id: V9_VIDEO_ID, kind: 34236, dTag: V9_VIDEO_D_TAG },
};
const RECIPIENT_INFO = parseNutzapInfo(V9_NUTZAP_INFO)!;
const ALLOWED_MINTS = new Set([MINT_1]);

function makeLightningReceipt(params: {
  zapperSk?: Uint8Array;
  lnurlSk?: Uint8Array;
  amountMsat?: number;
  requestAmountTag?: string | null;
  paymentHash?: string | null;
  descriptionHashOverride?: string | null;
  comment?: string;
  targetPubkey?: string;
  videoId?: string | null;
  requestVideoId?: string | null;
  videoCoordinate?: string | null;
  requestVideoCoordinate?: string | null;
  tamperRequestSig?: boolean;
  createdAt?: number;
}) {
  const zapperSk = params.zapperSk ?? generateSecretKey();
  const lnurlSk = params.lnurlSk ?? generateSecretKey();
  const amountMsat = params.amountMsat ?? 21_000;
  const targetPubkey = params.targetPubkey ?? NOSTR_PUBKEY;
  const videoId = params.videoId === undefined ? V9_VIDEO_ID : params.videoId;
  const requestVideoId = params.requestVideoId === undefined ? videoId : params.requestVideoId;
  const coordinate = params.videoCoordinate === undefined
    ? `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`
    : params.videoCoordinate;
  const requestCoordinate = params.requestVideoCoordinate === undefined
    ? coordinate
    : params.requestVideoCoordinate;

  const reqTags: string[][] = [['p', targetPubkey]];
  if (params.requestAmountTag !== null) {
    reqTags.push(['amount', params.requestAmountTag ?? String(amountMsat)]);
  }
  if (requestVideoId) reqTags.push(['e', requestVideoId]);
  if (requestCoordinate) reqTags.push(['a', requestCoordinate]);

  const zapRequest = finalizeEvent({
    kind: 9734,
    created_at: (params.createdAt ?? 1765500200) - 5,
    content: params.comment ?? 'Great loop!',
    tags: reqTags,
  }, zapperSk);

  const descriptionJson = JSON.stringify(
    params.tamperRequestSig ? { ...zapRequest, sig: '00'.repeat(64) } : zapRequest,
  );
  const bolt11 = `lnbc1mock-${Math.random().toString(36).slice(2)}`;
  const descriptionHash = params.descriptionHashOverride === undefined
    ? bytesToHex(sha256(new TextEncoder().encode(descriptionJson)))
    : params.descriptionHashOverride;

  const sections: Array<{ name: string; value?: unknown }> = [
    { name: 'amount', value: String(amountMsat) },
  ];
  if (params.paymentHash !== null) {
    sections.push({ name: 'payment_hash', value: params.paymentHash ?? 'ab'.repeat(32) });
  }
  if (descriptionHash !== null) {
    sections.push({ name: 'description_hash', value: descriptionHash });
  }
  MOCK_BOLT11_BY_TOKEN.set(bolt11, sections);

  const receiptTags: string[][] = [
    ['p', targetPubkey],
    ['bolt11', bolt11],
    ['description', descriptionJson],
  ];
  if (videoId) receiptTags.push(['e', videoId]);
  if (coordinate) receiptTags.push(['a', coordinate]);

  const receipt = finalizeEvent({
    kind: 9735,
    created_at: params.createdAt ?? 1765500200,
    content: '',
    tags: receiptTags,
  }, lnurlSk);

  return {
    receipt,
    zapperPubkey: getPublicKey(zapperSk),
    providerPubkey: getPublicKey(lnurlSk),
  };
}

function makeProofTag(overrides: Record<string, unknown> = {}): string {
  const base = JSON.parse(V6_PROOF_TAG) as Record<string, unknown>;
  return JSON.stringify({ ...base, ...overrides });
}

describe('plainSingleKeyP2pkXOnly', () => {
  it('accepts plain single-key locks and rejects extra spending conditions or p2pk_e', () => {
    const base = JSON.parse(V6_PROOF_TAG);
    expect(plainSingleKeyP2pkXOnly(base)).toBe(WALLET_XONLY_ODD);

    const withAllowedTags = {
      ...base,
      secret: JSON.stringify(['P2PK', {
        nonce: 'aa'.repeat(16),
        data: `02${WALLET_XONLY_ODD}`,
        tags: [['sigflag', 'SIG_INPUTS'], ['n_sigs', '1']],
      }]),
    };
    expect(plainSingleKeyP2pkXOnly(withAllowedTags)).toBe(WALLET_XONLY_ODD);

    expect(plainSingleKeyP2pkXOnly({ ...base, p2pk_e: '02'.padEnd(66, 'a') })).toBeNull();
    expect(plainSingleKeyP2pkXOnly({
      ...base,
      secret: JSON.stringify(['P2PK', { nonce: '1', data: `02${WALLET_XONLY_ODD}`, tags: [['n_sigs', '2']] }]),
    })).toBeNull();
    expect(plainSingleKeyP2pkXOnly({
      ...base,
      secret: JSON.stringify(['P2PK', { nonce: '1', data: `02${WALLET_XONLY_ODD}`, tags: [['locktime', '1700000000']] }]),
    })).toBeNull();
    expect(plainSingleKeyP2pkXOnly({
      ...base,
      secret: JSON.stringify(['P2PK', { nonce: '1', data: `02${WALLET_XONLY_ODD}`, tags: [['sigflag', 'SIG_ALL']] }]),
    })).toBeNull();
    // Duplicate NUT-11 spending tags must be rejected (pinned Cashu SDK rejects them).
    expect(plainSingleKeyP2pkXOnly({
      ...base,
      secret: JSON.stringify(['P2PK', {
        nonce: '1',
        data: `02${WALLET_XONLY_ODD}`,
        tags: [['n_sigs', '1'], ['n_sigs', '1']],
      }]),
    })).toBeNull();
    expect(plainSingleKeyP2pkXOnly({
      ...base,
      secret: JSON.stringify(['P2PK', {
        nonce: '1',
        data: `02${WALLET_XONLY_ODD}`,
        tags: [['sigflag', 'SIG_INPUTS'], ['sigflag', 'SIG_INPUTS']],
      }]),
    })).toBeNull();
  });
});

describe('verifyVideoZaps', () => {
  it('verifies authorized NIP-61 9321 nutzaps and NIP-57 9735 receipts together', async () => {
    const verifyDleq = vi.fn(async () => true);
    const { receipt, zapperPubkey, providerPubkey } = makeLightningReceipt({
      amountMsat: 50_000,
      comment: 'Lightning love',
      createdAt: 1765500200,
    });

    const result = await verifyVideoZaps({
      events: [V9_NUTZAP, receipt],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      recipientLightningPubkey: providerPubkey,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });

    expect(verifyDleq).toHaveBeenCalledTimes(1);
    expect(result.count).toBe(2);
    expect(result.lightningTotalMsat).toBe(50000);
    expect(result.lightningTotalSats).toBe(50);
    expect(result.cashuTotalSats).toBe(8);
    expect(result.entries).toEqual([
      {
        id: receipt.id,
        senderPubkey: zapperPubkey,
        attributionVerified: true,
        amountMsat: 50000,
        amountSats: 50,
        comment: 'Lightning love',
        createdAt: 1765500200,
        kind: 9735,
      },
      {
        id: V9_NUTZAP.id,
        senderPubkey: null,
        attributionVerified: false,
        amountMsat: 8000,
        amountSats: 8,
        comment: '',
        createdAt: V9_NUTZAP.created_at,
        kind: 9321,
      },
    ]);
  });

  it('requires recipient LNURL nostrPubkey, description_hash, payment_hash, and matching video target on 9735', async () => {
    const providerSk = generateSecretKey();
    const providerPubkey = getPublicKey(providerSk);

    const unauthorizedSigner = makeLightningReceipt({ paymentHash: '10'.repeat(32) });
    const missingDescHash = makeLightningReceipt({ lnurlSk: providerSk, descriptionHashOverride: null, paymentHash: '11'.repeat(32) });
    const missingPaymentHash = makeLightningReceipt({ lnurlSk: providerSk, paymentHash: null });
    const profileOnlyRequest = makeLightningReceipt({
      lnurlSk: providerSk,
      requestVideoId: null,
      requestVideoCoordinate: null,
      paymentHash: '12'.repeat(32),
    });
    const mismatchedETag = makeLightningReceipt({
      lnurlSk: providerSk,
      videoId: V9_VIDEO_ID,
      requestVideoId: 'ee'.repeat(32),
      paymentHash: '13'.repeat(32),
    });
    const receiptInventedETag = makeLightningReceipt({
      lnurlSk: providerSk,
      videoId: V9_VIDEO_ID,
      requestVideoId: null,
      videoCoordinate: `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`,
      requestVideoCoordinate: `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`,
      paymentHash: '16'.repeat(32),
    });
    const unconfirmedHistoricalETagWithMatchingA = makeLightningReceipt({
      lnurlSk: providerSk,
      videoId: 'ee'.repeat(32),
      requestVideoId: 'ee'.repeat(32),
      videoCoordinate: `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`,
      requestVideoCoordinate: `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`,
      paymentHash: '17'.repeat(32),
    });
    const badAmount = makeLightningReceipt({
      lnurlSk: providerSk,
      amountMsat: 21_000,
      requestAmountTag: '99000',
      paymentHash: '14'.repeat(32),
    });
    const valid = makeLightningReceipt({
      lnurlSk: providerSk,
      amountMsat: 21_000,
      paymentHash: '15'.repeat(32),
      createdAt: 1765500300,
    });
    const duplicateLater = makeLightningReceipt({
      lnurlSk: providerSk,
      amountMsat: 21_000,
      paymentHash: '15'.repeat(32),
      createdAt: 1765500350,
    });

    const result = await verifyVideoZaps({
      events: [
        unauthorizedSigner.receipt,
        missingDescHash.receipt,
        missingPaymentHash.receipt,
        profileOnlyRequest.receipt,
        mismatchedETag.receipt,
        receiptInventedETag.receipt,
        unconfirmedHistoricalETagWithMatchingA.receipt,
        badAmount.receipt,
        duplicateLater.receipt,
        valid.receipt,
      ],
      target: TARGET,
      recipientNutzapInfo: null,
      recipientLightningPubkey: providerPubkey,
      allowedMints: new Set(),
      verifyDleq: vi.fn(async () => false),
    });

    // Only the earliest valid receipt from the authorized LNURL provider counts.
    expect(result.count).toBe(1);
    expect(result.lightningTotalSats).toBe(21);
    expect(result.cashuTotalSats).toBe(0);
    expect(result.entries[0].id).toBe(valid.receipt.id);

    // Without a resolved LNURL provider key, no 9735 is accepted.
    const withoutProvider = await verifyVideoZaps({
      events: [valid.receipt],
      target: TARGET,
      recipientNutzapInfo: null,
      recipientLightningPubkey: null,
      allowedMints: new Set(),
      verifyDleq: vi.fn(async () => false),
    });
    expect(withoutProvider.count).toBe(0);
  });

  it('only accepts e-only historical revision receipts when the revision ID is confirmed', async () => {
    const providerSk = generateSecretKey();
    const providerPubkey = getPublicKey(providerSk);
    const oldRevisionId = 'dd'.repeat(32);

    const oldRevisionReceipt = makeLightningReceipt({
      lnurlSk: providerSk,
      videoId: oldRevisionId,
      videoCoordinate: null,
      amountMsat: 10_000,
      paymentHash: '66'.repeat(32),
    });

    const unconfirmed = await verifyVideoZaps({
      events: [oldRevisionReceipt.receipt],
      target: TARGET,
      recipientNutzapInfo: null,
      recipientLightningPubkey: providerPubkey,
      allowedMints: new Set(),
      verifyDleq: vi.fn(async () => false),
    });
    expect(unconfirmed.count).toBe(0);

    const confirmed = await verifyVideoZaps({
      events: [oldRevisionReceipt.receipt],
      target: TARGET,
      recipientNutzapInfo: null,
      recipientLightningPubkey: providerPubkey,
      allowedMints: new Set(),
      verifyDleq: vi.fn(async () => false),
      confirmedRevisionIds: new Set([oldRevisionId]),
    });
    expect(confirmed.count).toBe(1);
    expect(confirmed.lightningTotalSats).toBe(10);
    expect(confirmed.cashuTotalSats).toBe(0);
  });

  it('enforces D11 mint privacy boundary and rejects restricted P2PK spending conditions', async () => {
    const verifyDleq = vi.fn(async () => true);

    const unallowedMint = await verifyVideoZaps({
      events: [V9_NUTZAP],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      recipientLightningPubkey: null,
      allowedMints: new Set([MINT_2]),
      verifyDleq,
    });
    expect(unallowedMint.entries).toEqual([]);
    expect(verifyDleq).not.toHaveBeenCalled();

    const sk = generateSecretKey();
    const multisigNutzap = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at + 1,
      content: 'Multisig lock',
      tags: [
        ['proof', makeProofTag({
          secret: JSON.stringify(['P2PK', {
            nonce: 'bb'.repeat(16),
            data: `02${WALLET_XONLY_ODD}`,
            tags: [['n_sigs', '2'], ['pubkeys', '02'.padEnd(66, 'a')]],
          }]),
        })],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, sk);

    const multisigResult = await verifyVideoZaps({
      events: [multisigNutzap],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      recipientLightningPubkey: null,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });
    expect(multisigResult.entries).toEqual([]);
    expect(verifyDleq).not.toHaveBeenCalled();
  });

  it('omits sender attribution and credits each Cashu proof once across overlapping receipts', async () => {
    const attackerSk = generateSecretKey();
    const uniqueProofTag = JSON.stringify({
      id: V7_ID_V1,
      amount: 4,
      secret: JSON.stringify(['P2PK', { nonce: 'cc'.repeat(16), data: `02${WALLET_XONLY_ODD}` }]),
      C: JSON.parse(V6_PROOF_TAG).C,
      dleq: JSON.parse(V6_PROOF_TAG).dleq,
    });

    const laterFullReplay = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at + 100,
      content: 'Hijacked comment',
      tags: [
        ['proof', V6_PROOF_TAG],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, attackerSk);

    const laterPartialOverlap = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at + 200,
      content: 'Partial overlap with 4 fresh sats',
      tags: [
        ['proof', V6_PROOF_TAG],
        ['proof', uniqueProofTag],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, attackerSk);

    const verifyDleq = vi.fn(async () => true);
    const result = await verifyVideoZaps({
      events: [laterPartialOverlap, laterFullReplay, V9_NUTZAP],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      recipientLightningPubkey: null,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });

    // Public 9321 entries omit unverified sender/comment attribution while
    // deduplicating shared proofs and crediting only unique proofs.
    expect(result.lightningTotalSats).toBe(0);
    expect(result.cashuTotalSats).toBe(12);
    expect(result.entries).toHaveLength(2);
    expect(result.entries.find((e) => e.id === V9_NUTZAP.id)).toMatchObject({
      senderPubkey: null,
      attributionVerified: false,
      amountSats: 8,
      comment: '',
    });
    expect(result.entries.find((e) => e.id === laterPartialOverlap.id)).toMatchObject({
      senderPubkey: null,
      attributionVerified: false,
      amountSats: 4,
      comment: '',
    });
  });

  it('propagates AbortSignal cancellation during DLEQ verification', async () => {
    const controller = new AbortController();
    const verifyDleq = vi.fn(async (_mint, _proofs, signal?: AbortSignal) => {
      expect(signal?.aborted).toBe(false);
      controller.abort();
      expect(signal?.aborted).toBe(true);
      throw new DOMException('Aborted', 'AbortError');
    });

    await expect(verifyVideoZaps({
      events: [V9_NUTZAP],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      recipientLightningPubkey: null,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
      signal: controller.signal,
    })).rejects.toThrow();
  });

  it('verifies historical 9321 receipts created before an expired kind 10019 expiresAt and rejects receipts at or after expiresAt', async () => {
    const verifyDleq = vi.fn(async () => true);

    const beforeExpiry = await verifyVideoZaps({
      events: [V9_NUTZAP],
      target: TARGET,
      recipientNutzapInfo: { ...RECIPIENT_INFO, expiresAt: V9_NUTZAP.created_at + 1 },
      recipientLightningPubkey: null,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });
    expect(beforeExpiry.count).toBe(1);
    expect(beforeExpiry.cashuTotalSats).toBe(8);

    const atOrAfterExpiry = await verifyVideoZaps({
      events: [V9_NUTZAP],
      target: TARGET,
      recipientNutzapInfo: { ...RECIPIENT_INFO, expiresAt: V9_NUTZAP.created_at },
      recipientLightningPubkey: null,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });
    expect(atOrAfterExpiry.count).toBe(0);
  });

  it('reuses a mint failure within a verification pass instead of retrying every receipt on the same unavailable mint', async () => {
    const senderSk = generateSecretKey();
    const secondProof = JSON.stringify({
      ...JSON.parse(V6_PROOF_TAG),
      secret: JSON.stringify(['P2PK', { nonce: 'mint-fail-2', data: `02${WALLET_XONLY_ODD}` }]),
    });
    const secondNutzap = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at + 10,
      content: '',
      tags: [
        ['proof', secondProof],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, senderSk);

    const verifyDleq = vi.fn(async () => {
      throw new Error('mint unreachable');
    });

    const result = await verifyVideoZaps({
      events: [V9_NUTZAP, secondNutzap],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      recipientLightningPubkey: null,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });

    expect(result.count).toBe(0);
    expect(verifyDleq).toHaveBeenCalledTimes(1);
  });

  it('preserves sub-satoshi NIP-57 Lightning zaps and aggregates exact millisatoshi totals', async () => {
    const providerSk = generateSecretKey();
    const providerPk = getPublicKey(providerSk);
    const senderSk = generateSecretKey();

    const { receipt: receipt500 } = makeLightningReceipt({
      lnurlSk: providerSk,
      zapperSk: senderSk,
      amountMsat: 500,
      paymentHash: '31'.repeat(32),
      createdAt: 1765500500,
    });
    const { receipt: receipt1500 } = makeLightningReceipt({
      lnurlSk: providerSk,
      zapperSk: senderSk,
      amountMsat: 1500,
      paymentHash: '32'.repeat(32),
      createdAt: 1765500600,
    });

    const result = await verifyVideoZaps({
      events: [receipt500, receipt1500],
      target: TARGET,
      recipientNutzapInfo: null,
      recipientLightningPubkey: providerPk,
      allowedMints: ALLOWED_MINTS,
      verifyDleq: vi.fn(async () => false),
    });

    expect(result.count).toBe(2);
    expect(result.lightningTotalMsat).toBe(2000);
    expect(result.lightningTotalSats).toBe(2);
    expect(result.entries.find((entry) => entry.id === receipt500.id)).toMatchObject({
      amountMsat: 500,
      amountSats: 0.5,
    });
    expect(result.entries.find((entry) => entry.id === receipt1500.id)).toMatchObject({
      amountMsat: 1500,
      amountSats: 1.5,
    });
  });

  it('rejects Cashu P2PK lock encodings that the pinned Cashu redemption SDK rejects', async () => {
    const verifyDleq = vi.fn(async () => true);
    const sk = generateSecretKey();

    const whitespaceLockedSecret = JSON.stringify(['P2PK', {
      nonce: 'aa'.repeat(16),
      data: ` 02${WALLET_XONLY_ODD} `,
    }]);
    const oversizedSecret = JSON.stringify(['P2PK', {
      nonce: 'a'.repeat(1024),
      data: `02${WALLET_XONLY_ODD}`,
    }]);
    const escapedLoneSurrogateSecret = `["P2PK",{"nonce":"\\ud800","data":"02${WALLET_XONLY_ODD}"}]`;
    const rawLoneSurrogateSecret = `["P2PK",{"nonce":"\ud800","data":"02${WALLET_XONLY_ODD}"}]`;

    // Confirm the pinned redemption SDK rejects each serialized lock.
    for (const badSecret of [whitespaceLockedSecret, oversizedSecret, rawLoneSurrogateSecret]) {
      expect(() => getP2PKExpectedWitnessPubkeys(badSecret)).toThrow();
    }

    const badEvents = [
      whitespaceLockedSecret,
      oversizedSecret,
      escapedLoneSurrogateSecret,
      rawLoneSurrogateSecret,
    ].map((secret, idx) => finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at + 10 + idx,
      content: 'Unredeemable lock encoding',
      tags: [
        ['proof', makeProofTag({ secret })],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, sk));

    const result = await verifyVideoZaps({
      events: badEvents,
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      recipientLightningPubkey: null,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });

    expect(result.entries).toEqual([]);
    expect(result.cashuTotalSats).toBe(0);
    expect(verifyDleq).not.toHaveBeenCalled();
  });

  it('isolates single-keyset transport failures so newer receipts on healthy keysets at the same mint still verify', async () => {
    resetObserverKeysetFailureOrder();
    const sk = generateSecretKey();
    const brokenKeysetId = '00deadbeef999999';
    const healthyKeysetId = '0011223344556677';

    const olderBrokenReceipt = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at - 200,
      content: 'Older receipt on unavailable historical keyset',
      tags: [
        ['proof', makeProofTag({ id: brokenKeysetId, amount: 16, secret: JSON.stringify(['P2PK', { nonce: 'broken-1', data: `02${WALLET_XONLY_ODD}` }]) })],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, sk);

    const secondBrokenReceipt = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at - 100,
      content: 'Second receipt on the same failing keyset',
      tags: [
        ['proof', makeProofTag({ id: brokenKeysetId, amount: 4, secret: JSON.stringify(['P2PK', { nonce: 'broken-2', data: `02${WALLET_XONLY_ODD}` }]) })],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, sk);

    const newerHealthyReceipt = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at,
      content: 'Newer receipt on healthy active keyset',
      tags: [
        ['proof', makeProofTag({ id: healthyKeysetId, amount: 21, secret: JSON.stringify(['P2PK', { nonce: 'healthy-1', data: `02${WALLET_XONLY_ODD}` }]) })],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, sk);

    const verifyDleq = vi.fn(async (_mint: string, proofs: Array<{ id: string }>) => {
      if (proofs.some((p) => p.id === brokenKeysetId)) {
        throw Object.assign(new Error('HTTP 503'), { keysetId: brokenKeysetId });
      }
      return true;
    });

    const result = await verifyVideoZaps({
      events: [newerHealthyReceipt, olderBrokenReceipt, secondBrokenReceipt],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      recipientLightningPubkey: null,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].id).toBe(newerHealthyReceipt.id);
    expect(result.cashuTotalSats).toBe(21);
    expect(result.hasMintTransportFailure).toBe(true);
    // Called once for the failing keyset (skipped on second broken receipt) and once for the healthy keyset.
    expect(verifyDleq).toHaveBeenCalledTimes(2);
  });
});
