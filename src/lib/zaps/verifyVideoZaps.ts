// ABOUTME: Client-side cryptographic verification for NIP-61 (9321) and NIP-57 (9735) video zaps
// ABOUTME: Never trusts server totals; enforces D11 DLEQ verification, mint privacy, and secret dedup

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { decode as decodeBolt11 } from 'light-bolt11-decoder';
import { verifyEvent } from 'nostr-tools/pure';
import type { NostrEvent } from '@nostrify/nostrify';

import { isHex64, toXOnly } from '@/lib/cashu/keys';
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

export type VerifyDleqFn = (mintUrl: string, proofs: WireProof[]) => Promise<boolean>;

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

function matchesVideoTarget(
  event: Pick<NostrEvent, 'tags'>,
  target: ZapTarget,
  targetCoordinate: string | null,
  allowHistoricalRevisionETag: boolean,
): boolean {
  if (!target.event) return true;

  const aTags = tagValues(event, 'a');
  const eTags = tagValues(event, 'e');

  if (targetCoordinate) {
    if (aTags.includes(targetCoordinate)) return true;
    if (aTags.length > 0) return false;
    if (eTags.includes(target.event.id)) return true;
    if (allowHistoricalRevisionETag && eTags.some((id) => isHex64(id))) return true;
    return false;
  }

  return eTags.includes(target.event.id);
}

function verifyLightningZapReceipt(
  event: NostrEvent,
  target: ZapTarget,
  targetCoordinate: string | null,
  allowHistoricalRevisionETag: boolean,
  seenPaymentHashes: Set<string>,
  nowSec: number,
): VerifiedZapEntry | null {
  if (event.kind !== KIND_ZAP_RECEIPT) return null;
  if (isNostrEventExpired(event, nowSec)) return null;
  if (!safeVerifyEvent(event)) return null;

  const receiptPTags = tagValues(event, 'p');
  if (!receiptPTags.includes(target.pubkey)) return null;
  if (!matchesVideoTarget(event, target, targetCoordinate, allowHistoricalRevisionETag)) return null;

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

  if (target.event) {
    const reqATags = tagValues(zapRequest, 'a');
    if (targetCoordinate && reqATags.length > 0 && !reqATags.includes(targetCoordinate)) {
      return null;
    }
    const reqETags = tagValues(zapRequest, 'e');
    if (!targetCoordinate && reqETags.length > 0 && !reqETags.includes(target.event.id)) {
      return null;
    }
    if (targetCoordinate && reqATags.length === 0 && reqETags.length > 0) {
      const receiptETags = tagValues(event, 'e');
      if (!reqETags.includes(target.event.id) && !reqETags.some((id) => receiptETags.includes(id))) {
        return null;
      }
    }
  }

  const bolt11 = tagValues(event, 'bolt11')[0];
  if (!bolt11) return null;

  const { amountMsat, paymentHash, descriptionHash } = decodeZapBolt11(bolt11);
  if (amountMsat === null) return null;

  if (descriptionHash) {
    const expectedHash = bytesToHex(sha256(new TextEncoder().encode(description)));
    if (expectedHash !== descriptionHash) return null;
  }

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

  if (paymentHash) {
    if (seenPaymentHashes.has(paymentHash)) return null;
    seenPaymentHashes.add(paymentHash);
  }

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
  allowedMints: ReadonlySet<string>;
  verifyDleq: VerifyDleqFn;
  source?: 'rest' | 'ws';
  nowSec?: number;
} & NormalizeMintUrlOptions): Promise<VerifyVideoZapsResult> {
  const {
    events,
    target,
    recipientNutzapInfo,
    allowedMints,
    verifyDleq,
    source = 'rest',
    allowInsecureLocal,
    nowSec = Math.floor(Date.now() / 1000),
  } = params;

  const targetCoordinate = zapTargetCoordinate(target);
  const allowHistoricalRevisionETag = source === 'rest';

  // Deduplicate raw events by ID and process newest-first so replay/duplicate
  // protection is deterministic regardless of input order.
  const uniqueEvents = Array.from(new Map(events.map((event) => [event.id, event])).values())
    .sort((a, b) => (b.created_at - a.created_at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

  const seenPaymentHashes = new Set<string>();
  const seenProofSecrets = new Set<string>();
  const recipientLockXOnly = recipientNutzapInfo ? toXOnly(recipientNutzapInfo.lockPubkey) : null;
  const entries: VerifiedZapEntry[] = [];

  for (const event of uniqueEvents) {
    if (event.kind === KIND_ZAP_RECEIPT) {
      const verified = verifyLightningZapReceipt(
        event,
        target,
        targetCoordinate,
        allowHistoricalRevisionETag,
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
    if (!matchesVideoTarget(event, target, targetCoordinate, allowHistoricalRevisionETag)) continue;

    const nutzap = parseNutzap(event, { allowInsecureLocal });
    if (!nutzap) continue;
    if (nutzap.recipient !== target.pubkey || nutzap.unit !== WALLET_UNIT || nutzap.amount <= 0) continue;

    const recipientListsMint = recipientNutzapInfo.mints.some((mint) => (
      mint.normalized === nutzap.mint &&
      (mint.units.length === 0 || mint.units.includes(WALLET_UNIT))
    ));
    if (!recipientListsMint) continue;

    if (nutzap.lockedTo !== recipientLockXOnly) continue;
    if (!nutzap.proofs.every((proof) => typeof proof.dleq?.r === 'string')) continue;

    // D11 privacy boundary: never fetch keys from a mint outside default + viewer mints.
    if (!allowedMints.has(nutzap.mint)) continue;

    const secretKeys = nutzap.proofs.map((proof) => `${nutzap.mint}\0${proof.secret}`);
    const uniqueInEvent = new Set(secretKeys);
    if (uniqueInEvent.size !== secretKeys.length) continue;
    if (secretKeys.some((key) => seenProofSecrets.has(key))) continue;

    let dleqValid = false;
    try {
      dleqValid = await verifyDleq(nutzap.mint, nutzap.proofs);
    } catch {
      dleqValid = false;
    }
    if (!dleqValid) continue;

    for (const key of secretKeys) {
      seenProofSecrets.add(key);
    }

    entries.push({
      id: event.id,
      senderPubkey: nutzap.sender,
      amountSats: nutzap.amount,
      comment: event.content,
      createdAt: event.created_at,
      kind: 9321,
    });
  }

  const totalSats = entries.reduce((sum, entry) => sum + entry.amountSats, 0);
  return {
    entries,
    totalSats,
    count: entries.length,
  };
}
