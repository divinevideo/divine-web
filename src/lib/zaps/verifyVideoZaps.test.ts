import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { describe, expect, it, vi } from 'vitest';

import { parseNutzapInfo } from '@/lib/cashu/nip61';
import {
  MINT_1,
  MINT_2,
  NOSTR_PUBKEY,
  SENDER_PUBKEY,
  V6_PROOF_TAG,
  V9_NUTZAP,
  V9_NUTZAP_INFO,
  V9_VIDEO_D_TAG,
  V9_VIDEO_ID,
} from '@/lib/cashu/testVectors';
import { verifyVideoZaps } from './verifyVideoZaps';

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
  paymentHash?: string;
  descriptionHashOverride?: string;
  comment?: string;
  targetPubkey?: string;
  videoId?: string;
  videoCoordinate?: string | null;
  tamperRequestSig?: boolean;
  createdAt?: number;
}) {
  const zapperSk = params.zapperSk ?? generateSecretKey();
  const lnurlSk = params.lnurlSk ?? generateSecretKey();
  const amountMsat = params.amountMsat ?? 21_000;
  const targetPubkey = params.targetPubkey ?? NOSTR_PUBKEY;
  const videoId = params.videoId ?? V9_VIDEO_ID;
  const coordinate = params.videoCoordinate === undefined
    ? `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`
    : params.videoCoordinate;

  const reqTags: string[][] = [['p', targetPubkey]];
  if (params.requestAmountTag !== null) {
    reqTags.push(['amount', params.requestAmountTag ?? String(amountMsat)]);
  }
  if (videoId) reqTags.push(['e', videoId]);
  if (coordinate) reqTags.push(['a', coordinate]);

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
  const descriptionHash = params.descriptionHashOverride
    ?? bytesToHex(sha256(new TextEncoder().encode(descriptionJson)));

  MOCK_BOLT11_BY_TOKEN.set(bolt11, [
    { name: 'amount', value: String(amountMsat) },
    { name: 'payment_hash', value: params.paymentHash ?? 'ab'.repeat(32) },
    { name: 'description_hash', value: descriptionHash },
  ]);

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

  return { receipt, zapperPubkey: getPublicKey(zapperSk) };
}

describe('verifyVideoZaps', () => {
  it('verifies valid NIP-61 9321 nutzaps and NIP-57 9735 receipts together', async () => {
    const verifyDleq = vi.fn(async () => true);
    const { receipt, zapperPubkey } = makeLightningReceipt({
      amountMsat: 50_000,
      comment: 'Lightning love',
      createdAt: 1765500200,
    });

    const result = await verifyVideoZaps({
      events: [V9_NUTZAP, receipt],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });

    expect(verifyDleq).toHaveBeenCalledTimes(1);
    expect(result.count).toBe(2);
    expect(result.totalSats).toBe(58);
    expect(result.entries).toEqual([
      {
        id: receipt.id,
        senderPubkey: zapperPubkey,
        amountSats: 50,
        comment: 'Lightning love',
        createdAt: 1765500200,
        kind: 9735,
      },
      {
        id: V9_NUTZAP.id,
        senderPubkey: SENDER_PUBKEY,
        amountSats: 8,
        comment: 'Nice loop!',
        createdAt: V9_NUTZAP.created_at,
        kind: 9321,
      },
    ]);
  });

  it('enforces D11 mint privacy boundary and never calls verifyDleq for unallowed mints', async () => {
    const verifyDleq = vi.fn(async () => true);
    const result = await verifyVideoZaps({
      events: [V9_NUTZAP],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      allowedMints: new Set([MINT_2]),
      verifyDleq,
    });

    expect(result.entries).toEqual([]);
    expect(result.totalSats).toBe(0);
    expect(verifyDleq).not.toHaveBeenCalled();
  });

  it('rejects 9321 when DLEQ fails, signature is tampered, or recipient 10019 is absent', async () => {
    const failingDleq = vi.fn(async () => false);
    expect((await verifyVideoZaps({
      events: [V9_NUTZAP],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      allowedMints: ALLOWED_MINTS,
      verifyDleq: failingDleq,
    })).entries).toEqual([]);

    const okDleq = vi.fn(async () => true);
    expect((await verifyVideoZaps({
      events: [{ ...V9_NUTZAP, sig: '00'.repeat(64) }],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      allowedMints: ALLOWED_MINTS,
      verifyDleq: okDleq,
    })).entries).toEqual([]);

    expect((await verifyVideoZaps({
      events: [V9_NUTZAP],
      target: TARGET,
      recipientNutzapInfo: null,
      allowedMints: ALLOWED_MINTS,
      verifyDleq: okDleq,
    })).entries).toEqual([]);
    expect(okDleq).not.toHaveBeenCalled();
  });

  it('deduplicates replayed proof secrets across distinct 9321 events', async () => {
    const sk = generateSecretKey();
    const replay = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at + 10,
      content: 'Replay attempt',
      tags: [
        ['proof', V6_PROOF_TAG],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, sk);

    const verifyDleq = vi.fn(async () => true);
    const result = await verifyVideoZaps({
      events: [V9_NUTZAP, replay],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });

    // Only one event can count the shared proof secret; the second is skipped before DLEQ.
    expect(result.count).toBe(1);
    expect(result.totalSats).toBe(8);
    expect(verifyDleq).toHaveBeenCalledTimes(1);
  });

  it('does not let a failed-DLEQ event poison a valid 9321 with the same secret', async () => {
    const sk = generateSecretKey();
    const newerBadDleq = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at + 10,
      content: 'Bad DLEQ',
      tags: [
        ['proof', V6_PROOF_TAG],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, sk);

    const verifyDleq = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const result = await verifyVideoZaps({
      events: [newerBadDleq, V9_NUTZAP],
      target: TARGET,
      recipientNutzapInfo: RECIPIENT_INFO,
      allowedMints: ALLOWED_MINTS,
      verifyDleq,
    });

    expect(result.count).toBe(1);
    expect(result.entries[0].id).toBe(V9_NUTZAP.id);
  });

  it('rejects 9735 with invalid zap request signature, mismatched amount, bad description hash, or duplicate payment hash', async () => {
    const badReqSig = makeLightningReceipt({ tamperRequestSig: true, paymentHash: '11'.repeat(32) });
    const badAmount = makeLightningReceipt({ amountMsat: 21_000, requestAmountTag: '99000', paymentHash: '22'.repeat(32) });
    const badDescHash = makeLightningReceipt({ descriptionHashOverride: '33'.repeat(32), paymentHash: '44'.repeat(32) });
    const valid1 = makeLightningReceipt({ amountMsat: 21_000, paymentHash: '55'.repeat(32), createdAt: 1765500300 });
    const validDupPaymentHash = makeLightningReceipt({ amountMsat: 21_000, paymentHash: '55'.repeat(32), createdAt: 1765500290 });

    const result = await verifyVideoZaps({
      events: [
        badReqSig.receipt,
        badAmount.receipt,
        badDescHash.receipt,
        valid1.receipt,
        validDupPaymentHash.receipt,
      ],
      target: TARGET,
      recipientNutzapInfo: null,
      allowedMints: new Set(),
      verifyDleq: vi.fn(async () => false),
    });

    expect(result.count).toBe(1);
    expect(result.totalSats).toBe(21);
    expect(result.entries[0].id).toBe(valid1.receipt.id);
  });

  it('accepts historical-revision e-only receipts from REST but rejects unrelated e-tag on WS', async () => {
    const oldRevisionReceipt = makeLightningReceipt({
      videoId: 'dd'.repeat(32),
      videoCoordinate: null,
      amountMsat: 10_000,
      paymentHash: '66'.repeat(32),
    });

    const fromRest = await verifyVideoZaps({
      events: [oldRevisionReceipt.receipt],
      target: TARGET,
      recipientNutzapInfo: null,
      allowedMints: new Set(),
      verifyDleq: vi.fn(async () => false),
      source: 'rest',
    });
    expect(fromRest.count).toBe(1);
    expect(fromRest.totalSats).toBe(10);

    const fromWs = await verifyVideoZaps({
      events: [oldRevisionReceipt.receipt],
      target: TARGET,
      recipientNutzapInfo: null,
      allowedMints: new Set(),
      verifyDleq: vi.fn(async () => false),
      source: 'ws',
    });
    expect(fromWs.count).toBe(0);
  });
});
