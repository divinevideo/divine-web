// ABOUTME: Client-side cryptographic verification for NIP-61 (9321) and NIP-57 (9735) video zaps
// ABOUTME: Never trusts server totals; enforces NIP-57 provider auth, D11 DLEQ/unit/P2PK checks, and chronological dedup

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { decode as decodeBolt11 } from 'light-bolt11-decoder';
import { verifyEvent } from 'nostr-tools/pure';
import type { NostrEvent } from '@nostrify/nostrify';

import { isHex64, isSupportedKeysetId, toXOnly } from '@/lib/cashu/keys';
import { KIND_NUTZAP, WALLET_UNIT, type WireProof } from '@/lib/cashu/nip60';
import { parseNutzap, type NutzapInfo } from '@/lib/cashu/nip61';
import type { NormalizeMintUrlOptions } from '@/lib/cashu/mintUrl';
import { isNostrEventExpired } from '@/lib/zaps/nutzapInfo';
import { zapTargetCoordinate, type ZapTarget } from '@/lib/zaps/zapTarget';

export const KIND_ZAP_RECEIPT = 9735;

export interface VerifiedZapEntry {
  id: string;
  senderPubkey: string;
  amountSats: number;
  comment: string;
  createdAt: number;
  kind: 9321 | 9735;
}

export interface VerifyVideoZapsResult {
  entries: VerifiedZapEntry[];
  totalSats: number;
  count: number;
}

export type VerifyDleqFn = (
  mintUrl: string,
  proofs: WireProof[],
  signal?: AbortSignal,
) => Promise<boolean>;

interface DecodedBolt11 {
  amountMsat: number | null;
  paymentHash: string | null;
  descriptionHash: string | null;
}

function decodeZapBolt11(invoice: string): DecodedBolt11 {
  try {
    const decoded = decodeBolt11(invoice.trim());
    let amountMsat: number | null = null;
    let paymentHash: string | null = null;
    let descriptionHash: string | null = null;
    for (const section of decoded.sections as Array<{ name: string; value?: unknown }>) {
      if (section.name === 'amount') {
        const parsed = Number(section.value);
        if (Number.isSafeInteger(parsed) && parsed > 0) {
          amountMsat = parsed;
        }
      } else if (section.name === 'payment_hash' && typeof section.value === 'string') {
        paymentHash = section.value.toLowerCase();
      } else if (section.name === 'description_hash' && typeof section.value === 'string') {
        descriptionHash = section.value.toLowerCase();
      }
    }
    return { amountMsat, paymentHash, descriptionHash };
  } catch {
    return { amountMsat: null, paymentHash: null, descriptionHash: null };
  }
}

function safeVerifyEvent(event: unknown): event is NostrEvent {
  if (!event || typeof event !== 'object') return false;
  const candidate = event as Record<string, unknown>;
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.pubkey !== 'string' ||
    typeof candidate.created_at !== 'number' ||
    typeof candidate.kind !== 'number' ||
    !Array.isArray(candidate.tags) ||
    typeof candidate.content !== 'string' ||
    typeof candidate.sig !== 'string'
  ) {
    return false;
  }
  try {
    // Pass a fresh plain object so nostr-tools' verifiedSymbol cache cannot bypass verification.
    return verifyEvent({
      id: candidate.id,
      pubkey: candidate.pubkey,
      created_at: candidate.created_at,
      kind: candidate.kind,
      tags: candidate.tags as string[][],
      content: candidate.content,
      sig: candidate.sig,
    });
  } catch {
    return false;
  }
}

function tagValues(event: Pick<NostrEvent, 'tags'>, name: string): string[] {
  return event.tags
    .filter((tag) => tag[0] === name && typeof tag[1] === 'string')
    .map((tag) => tag[1]);
}

function isConfirmedVideoEventId(
  id: string,
  target: ZapTarget,
  confirmedRevisionIds?: ReadonlySet<string>,
): boolean {
  if (!target.event) return false;
  if (id === target.event.id) return true;
  return Boolean(confirmedRevisionIds?.has(id));
}

function matchesVideoTarget(
  event: Pick<NostrEvent, 'tags'>,
  target: ZapTarget,
  targetCoordinate: string | null,
  confirmedRevisionIds?: ReadonlySet<string>,
): boolean {
  if (!target.event) return true;

  const aTags = tagValues(event, 'a');
  const eTags = tagValues(event, 'e');

  if (targetCoordinate) {
    if (aTags.length > 0) {
      if (!aTags.includes(targetCoordinate)) return false;
      // When an `e` tag is also present alongside a matching `a` tag, reject if
      // `e` is not a valid hex ID (allow historical revision `e` paired with a verified `a` tag).
      if (eTags.length > 0 && !eTags.some((id) => isHex64(id))) return false;
      return true;
    }
    return eTags.some((id) => isConfirmedVideoEventId(id, target, confirmedRevisionIds));
  }

  return eTags.some((id) => isConfirmedVideoEventId(id, target, confirmedRevisionIds));
}

/**
 * Returns the x-only P2PK lock key ONLY when the proof is an unconditional
 * single-key NUT-11 P2PK lock (no `p2pk_e`, no multisig `n_sigs > 1`, no
 * `pubkeys`, no `locktime`/`refund`, no `SIG_ALL`, and no unknown spending tags).
 */
export function plainSingleKeyP2pkXOnly(proof: WireProof): string | null {
  if ('p2pk_e' in proof && proof.p2pk_e !== undefined) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(proof.secret);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed) || parsed.length !== 2 || parsed[0] !== 'P2PK') return null;
  const body = parsed[1] as { nonce?: unknown; data?: unknown; tags?: unknown } | undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (typeof body.nonce !== 'string' || body.nonce.length === 0) return null;
  if (typeof body.data !== 'string') return null;

  const lockKey = toXOnly(body.data);
  if (!lockKey) return null;

  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags)) return null;
    for (const tag of body.tags) {
      if (!Array.isArray(tag) || tag.length < 2 || !tag.every((item) => typeof item === 'string')) {
        return null;
      }
      const [key, ...values] = tag;
      if (key === 'sigflag') {
        if (values.length !== 1 || values[0] !== 'SIG_INPUTS') return null;
      } else if (key === 'n_sigs') {
        if (values.length !== 1 || values[0] !== '1') return null;
      } else {
        // Reject locktime, refund, pubkeys, n_sigs_refund, or any unknown spending condition.
        return null;
      }
    }
  }

  return lockKey;
}

function verifyLightningZapReceipt(
  event: NostrEvent,
  target: ZapTarget,
  targetCoordinate: string | null,
  recipientLightningPubkey: string | null,
  confirmedRevisionIds: ReadonlySet<string> | undefined,
  seenPaymentHashes: Set<string>,
  nowSec: number,
): VerifiedZapEntry | null {
  if (event.kind !== KIND_ZAP_RECEIPT) return null;
  if (!recipientLightningPubkey || !isHex64(recipientLightningPubkey)) return null;
  if (event.pubkey !== recipientLightningPubkey) return null;
  if (isNostrEventExpired(event, nowSec)) return null;
  if (!safeVerifyEvent(event)) return null;

  const receiptPTags = tagValues(event, 'p');
  if (!receiptPTags.includes(target.pubkey)) return null;
  if (!matchesVideoTarget(event, target, targetCoordinate, confirmedRevisionIds)) return null;

  const description = tagValues(event, 'description')[0];
  if (!description) return null;

  let zapRequest: unknown;
  try {
    zapRequest = JSON.parse(description);
  } catch {
    return null;
  }

  if (!safeVerifyEvent(zapRequest) || zapRequest.kind !== 9734) return null;
  const requestPTags = tagValues(zapRequest, 'p');
  if (!requestPTags.includes(target.pubkey)) return null;

  // Bind the embedded 9734 request to the same video target as the receipt.
  if (target.event) {
    if (!matchesVideoTarget(zapRequest, target, targetCoordinate, confirmedRevisionIds)) {
      return null;
    }
    const receiptATags = tagValues(event, 'a');
    const requestATags = tagValues(zapRequest, 'a');
    if (targetCoordinate && receiptATags.length > 0 && requestATags.length > 0) {
      if (!requestATags.includes(targetCoordinate)) return null;
    }
    const receiptETags = tagValues(event, 'e');
    const requestETags = tagValues(zapRequest, 'e');
    if (receiptETags.length > 0 && requestETags.length > 0) {
      const sharesEventId = requestETags.some((id) => receiptETags.includes(id));
      if (!sharesEventId) return null;
    }
  }

  const bolt11 = tagValues(event, 'bolt11')[0];
  if (!bolt11) return null;

  const { amountMsat, paymentHash, descriptionHash } = decodeZapBolt11(bolt11);
  if (amountMsat === null) return null;

  // Per NIP-57 Appendix F, the BOLT11 invoice MUST commit to sha256(description)
  // and carry a valid 32-byte payment hash for replay deduplication.
  if (!descriptionHash || !isHex64(descriptionHash)) return null;
  const expectedHash = bytesToHex(sha256(new TextEncoder().encode(description)));
  if (expectedHash !== descriptionHash) return null;

  if (!paymentHash || !isHex64(paymentHash)) return null;

  const requestedAmountRaw = tagValues(zapRequest, 'amount')[0];
  if (requestedAmountRaw !== undefined) {
    if (!/^\d+$/.test(requestedAmountRaw)) return null;
    const requestedAmount = Number(requestedAmountRaw);
    if (!Number.isSafeInteger(requestedAmount) || requestedAmount !== amountMsat) {
      return null;
    }
  }

  const amountSats = Math.floor(amountMsat / 1000);
  if (amountSats <= 0) return null;

  if (seenPaymentHashes.has(paymentHash)) return null;
  seenPaymentHashes.add(paymentHash);

  return {
    id: event.id,
    senderPubkey: zapRequest.pubkey,
    amountSats,
    comment: zapRequest.content,
    createdAt: event.created_at,
    kind: 9735,
  };
}

export async function verifyVideoZaps(params: {
  events: NostrEvent[];
  target: ZapTarget;
  recipientNutzapInfo: NutzapInfo | null;
  recipientLightningPubkey: string | null;
  allowedMints: ReadonlySet<string>;
  verifyDleq: VerifyDleqFn;
  confirmedRevisionIds?: ReadonlySet<string>;
  signal?: AbortSignal;
  nowSec?: number;
} & NormalizeMintUrlOptions): Promise<VerifyVideoZapsResult> {
  const {
    events,
    target,
    recipientNutzapInfo,
    recipientLightningPubkey,
    allowedMints,
    verifyDleq,
    confirmedRevisionIds,
    signal,
    allowInsecureLocal,
    nowSec = Math.floor(Date.now() / 1000),
  } = params;

  const targetCoordinate = zapTargetCoordinate(target);

  // Deduplicate raw events by ID and verify in chronological (oldest-first) order so
  // the earliest valid event always owns attribution and a later copy cannot hijack it.
  const uniqueEvents = Array.from(new Map(events.map((event) => [event.id, event])).values())
    .sort((a, b) => (a.created_at - b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const seenPaymentHashes = new Set<string>();
  const seenProofSecrets = new Set<string>();
  const recipientLockXOnly = recipientNutzapInfo ? toXOnly(recipientNutzapInfo.lockPubkey) : null;
  const entries: VerifiedZapEntry[] = [];

  for (const event of uniqueEvents) {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    if (event.kind === KIND_ZAP_RECEIPT) {
      const verified = verifyLightningZapReceipt(
        event,
        target,
        targetCoordinate,
        recipientLightningPubkey,
        confirmedRevisionIds,
        seenPaymentHashes,
        nowSec,
      );
      if (verified) entries.push(verified);
      continue;
    }

    if (event.kind !== KIND_NUTZAP) continue;
    if (!recipientNutzapInfo || !recipientLockXOnly) continue;
    if (isNostrEventExpired(event, nowSec)) continue;
    if (!safeVerifyEvent(event)) continue;
    if (!matchesVideoTarget(event, target, targetCoordinate, confirmedRevisionIds)) continue;

    const nutzap = parseNutzap(event, { allowInsecureLocal });
    if (!nutzap) continue;
    if (nutzap.recipient !== target.pubkey || nutzap.unit !== WALLET_UNIT || nutzap.amount <= 0) continue;

    const recipientListsMint = recipientNutzapInfo.mints.some((mint) => (
      mint.normalized === nutzap.mint &&
      (mint.units.length === 0 || mint.units.includes(WALLET_UNIT))
    ));
    if (!recipientListsMint) continue;

    // Require every proof to use a supported keyset, carry a DLEQ, and be an
    // unconditional single-key P2PK lock to the recipient's 10019 pubkey.
    const allProofsMeetConditions = nutzap.proofs.every((proof) => (
      isSupportedKeysetId(proof.id) &&
      typeof proof.dleq?.r === 'string' &&
      plainSingleKeyP2pkXOnly(proof) === recipientLockXOnly
    ));
    if (!allProofsMeetConditions) continue;

    // D11 privacy boundary: never contact a mint outside default + viewer mints.
    if (!allowedMints.has(nutzap.mint)) continue;

    // Deduplicate proofs within the event and against earlier verified events so
    // partial overlaps still credit unique proofs without double-counting shared ones.
    const uniqueProofs: WireProof[] = [];
    const uniqueKeys: string[] = [];
    const seenInEvent = new Set<string>();
    for (const proof of nutzap.proofs) {
      const key = `${nutzap.mint}\0${proof.secret}`;
      if (seenInEvent.has(key) || seenProofSecrets.has(key)) continue;
      seenInEvent.add(key);
      uniqueProofs.push(proof);
      uniqueKeys.push(key);
    }
    if (uniqueProofs.length === 0) continue;

    let dleqValid = false;
    try {
      dleqValid = await verifyDleq(nutzap.mint, uniqueProofs, signal);
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err;
      }
      dleqValid = false;
    }
    if (!dleqValid) continue;

    for (const key of uniqueKeys) {
      seenProofSecrets.add(key);
    }

    const creditedAmount = uniqueProofs.reduce((sum, proof) => sum + proof.amount, 0);
    if (creditedAmount <= 0) continue;

    entries.push({
      id: event.id,
      senderPubkey: nutzap.sender,
      amountSats: creditedAmount,
      comment: event.content,
      createdAt: event.created_at,
      kind: 9321,
    });
  }

  // Present verified zaps newest-first for UI display.
  entries.sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

  const totalSats = entries.reduce((sum, entry) => sum + entry.amountSats, 0);
  return {
    entries,
    totalSats,
    count: entries.length,
  };
}
