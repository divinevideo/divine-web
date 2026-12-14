// ABOUTME: Client-side cryptographic verification for NIP-61 (9321) and NIP-57 (9735) video zaps
// ABOUTME: Enforces NIP-57 provider auth + strict target binding, D11 DLEQ/unit/P2PK checks, and honest Cashu attribution

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { decode as decodeBolt11 } from 'light-bolt11-decoder';
import { verifyEvent } from 'nostr-tools/pure';
import type { NostrEvent } from '@nostrify/nostrify';

import { isHex64, isSupportedKeysetId, toXOnly } from '@/lib/cashu/keys';
import { KIND_NUTZAP, WALLET_UNIT, type WireProof } from '@/lib/cashu/nip60';
import { parseNutzap } from '@/lib/cashu/nip61';
import type { NormalizeMintUrlOptions } from '@/lib/cashu/mintUrl';
import { isNostrEventExpired, type VerifiedNutzapInfo } from '@/lib/zaps/nutzapInfo';
import { zapTargetCoordinate, type ZapTarget } from '@/lib/zaps/zapTarget';

export const KIND_ZAP_RECEIPT = 9735;
const OBSERVER_MINT_PASS_BUDGET_MS = 8_000;
const OBSERVER_KEYSET_FAILURE_ORDER_LIMIT = 512;

let observerKeysetFailureSeq = 0;
const observerKeysetFailureOrder = new Map<string, number>();

function recordObserverKeysetFailureOrder(mintUrl: string, keysetId: string): void {
  const key = `${mintUrl}\0${keysetId}`;
  observerKeysetFailureOrder.delete(key);
  if (observerKeysetFailureOrder.size >= OBSERVER_KEYSET_FAILURE_ORDER_LIMIT) {
    const oldest = observerKeysetFailureOrder.keys().next().value;
    if (oldest !== undefined) observerKeysetFailureOrder.delete(oldest);
  }
  observerKeysetFailureSeq += 1;
  observerKeysetFailureOrder.set(key, observerKeysetFailureSeq);
}

function clearObserverKeysetFailureOrder(mintUrl: string, keysetId: string): void {
  observerKeysetFailureOrder.delete(`${mintUrl}\0${keysetId}`);
}

function getObserverKeysetFailureOrder(mintUrl: string, keysetId: string): number {
  return observerKeysetFailureOrder.get(`${mintUrl}\0${keysetId}`) ?? 0;
}

export function resetObserverKeysetFailureOrder(): void {
  observerKeysetFailureOrder.clear();
  observerKeysetFailureSeq = 0;
}

export interface VerifiedZapEntry {
  id: string;
  /**
   * Verified sender pubkey for NIP-57 (`9735`) receipts (cryptographically bound
   * by the LNURL provider signature + BOLT11 description_hash). Null for NIP-61
   * (`9321`) events because NUT-12 DLEQ verifies creator-locked sat proofs only,
   * not exclusive sender or video attribution across unloaded pages or videos.
   */
  senderPubkey: string | null;
  attributionVerified: boolean;
  /** Exact payment value in millisatoshis (preserves sub-satoshi NIP-57 zaps). */
  amountMsat: number;
  amountSats: number;
  comment: string;
  createdAt: number;
  kind: 9321 | 9735;
}

export interface VerifyVideoZapsResult {
  entries: VerifiedZapEntry[];
  /** Video-attributed NIP-57 Lightning zap total in exact millisatoshis. */
  lightningTotalMsat: number;
  /** Video-attributed NIP-57 Lightning zap total in sats (`lightningTotalMsat / 1000`). */
  lightningTotalSats: number;
  /** Wallet-verified NIP-61 Cashu proof total deduplicated across loaded receipts (not video-exclusive). */
  cashuTotalSats: number;
  count: number;
  hasMintTransportFailure: boolean;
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

export function verifyNostrEventSignature(event: unknown): event is NostrEvent {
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

/**
 * Cryptographically verifies that `candidate` is an author-signed historical
 * revision of the addressable video `target` (same kind, author pubkey, and `d` tag).
 */
export function isVerifiedHistoricalVideoRevision(
  candidate: unknown,
  target: ZapTarget,
): candidate is NostrEvent {
  if (!target.event || target.event.dTag === undefined) return false;
  if (!verifyNostrEventSignature(candidate)) return false;
  if (candidate.kind !== target.event.kind || candidate.pubkey !== target.pubkey) return false;
  const dTags = tagValues(candidate, 'd');
  return dTags.length === 1 && dTags[0] === target.event.dTag;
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

interface StrictVideoTargetBinding {
  aTag: string | null;
  eTag: string | null;
}

/**
 * Requires an unambiguous single-recipient, single-video target binding.
 * Rejects conflicting multi-`p`, multi-`a`, or multi-`e` tags, and requires any
 * `e` tag to match the current video event ID or a cryptographically confirmed
 * historical revision of the same addressable coordinate.
 */
function extractStrictVideoTarget(
  event: Pick<NostrEvent, 'tags'>,
  target: ZapTarget,
  targetCoordinate: string | null,
  confirmedRevisionIds?: ReadonlySet<string>,
): StrictVideoTargetBinding | null {
  const pTags = tagValues(event, 'p');
  if (pTags.length !== 1 || pTags[0] !== target.pubkey) return null;

  if (!target.event) {
    return { aTag: null, eTag: null };
  }

  const aTags = tagValues(event, 'a');
  const eTags = tagValues(event, 'e');
  if (aTags.length > 1 || eTags.length > 1) return null;

  const aTag = aTags[0] ?? null;
  const eTag = eTags[0] ?? null;

  if (targetCoordinate) {
    if (aTag !== null && aTag !== targetCoordinate) return null;
    if (eTag !== null && !isConfirmedVideoEventId(eTag, target, confirmedRevisionIds)) return null;
    if (aTag === null && eTag === null) return null;
    return { aTag, eTag };
  }

  if (aTag !== null) return null;
  if (eTag === null || !isConfirmedVideoEventId(eTag, target, confirmedRevisionIds)) return null;
  return { aTag: null, eTag };
}

/** Matches `@cashu/cashu-ts` `MAX_SECRET_LENGTH` (`NUT10.ts`). */
const MAX_CASHU_SECRET_LENGTH = 1024;
/** Matches `@cashu/cashu-ts` `normalizePubkey` without trimming surrounding whitespace. */
const STRICT_P2PK_PUBKEY_HEX = /^(?:(?:02|03)[0-9a-f]{64}|[0-9a-f]{64})$/i;

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the x-only P2PK lock key ONLY when the proof is an unconditional
 * single-key NUT-11 P2PK lock that also satisfies the pinned Cashu redemption
 * SDK's serialized secret rules (length <= 1024, no lone UTF-16 surrogates,
 * exact compressed or x-only hex key with no surrounding whitespace, no `p2pk_e`,
 * no duplicate or empty spending tags, no multisig `n_sigs > 1`, no `pubkeys`,
 * no `locktime`/`refund`, no `SIG_ALL`, and no unknown spending tags).
 */
export function plainSingleKeyP2pkXOnly(proof: WireProof): string | null {
  if ('p2pk_e' in proof && proof.p2pk_e !== undefined) return null;
  if (typeof proof.secret !== 'string' || proof.secret.length > MAX_CASHU_SECRET_LENGTH) return null;
  if (hasLoneSurrogate(proof.secret)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(proof.secret);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed) || parsed.length !== 2 || parsed[0] !== 'P2PK') return null;
  const body = parsed[1] as { nonce?: unknown; data?: unknown; tags?: unknown } | undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (typeof body.nonce !== 'string' || body.nonce.length === 0 || hasLoneSurrogate(body.nonce)) return null;
  if (typeof body.data !== 'string' || !STRICT_P2PK_PUBKEY_HEX.test(body.data)) return null;

  const normalized = body.data.toLowerCase();
  const lockKey = normalized.length === 66 ? normalized.slice(2) : normalized;

  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags)) return null;
    const seenTagKeys = new Set<string>();
    for (const tag of body.tags) {
      if (
        !Array.isArray(tag)
        || tag.length < 2
        || !tag.every((item) => typeof item === 'string' && item.length > 0)
      ) {
        return null;
      }
      const [key, ...values] = tag;
      // NUT-11 forbids duplicate spending tag keys (pinned Cashu SDK rejects them).
      if (seenTagKeys.has(key)) return null;
      seenTagKeys.add(key);
      if (key === 'sigflag') {
        if (values.length !== 1 || values[0] !== 'SIG_INPUTS') return null;
      } else if (key === 'n_sigs') {
        if (values.length !== 1 || values[0] !== '1') return null;
      } else {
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
  if (!verifyNostrEventSignature(event)) return null;

  const receiptTarget = extractStrictVideoTarget(event, target, targetCoordinate, confirmedRevisionIds);
  if (!receiptTarget) return null;

  const description = tagValues(event, 'description')[0];
  if (!description) return null;

  let zapRequest: unknown;
  try {
    zapRequest = JSON.parse(description);
  } catch {
    return null;
  }

  if (!verifyNostrEventSignature(zapRequest) || zapRequest.kind !== 9734) return null;
  const requestTarget = extractStrictVideoTarget(zapRequest, target, targetCoordinate, confirmedRevisionIds);
  if (!requestTarget) return null;

  // Per NIP-57 Appendix E, the receipt must carry the exact same video target
  // tags as the embedded zap request (no invented or omitted target tags).
  if (receiptTarget.aTag !== requestTarget.aTag || receiptTarget.eTag !== requestTarget.eTag) {
    return null;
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

  if (amountMsat <= 0) return null;

  if (seenPaymentHashes.has(paymentHash)) return null;
  seenPaymentHashes.add(paymentHash);

  return {
    id: event.id,
    senderPubkey: zapRequest.pubkey,
    attributionVerified: true,
    amountMsat,
    amountSats: amountMsat / 1000,
    comment: zapRequest.content,
    createdAt: event.created_at,
    kind: 9735,
  };
}

function verifiedProofCacheKey(mintUrl: string, proof: WireProof): string {
  return JSON.stringify([
    mintUrl,
    proof.id,
    proof.amount,
    proof.secret,
    proof.C,
    proof.dleq?.e ?? '',
    proof.dleq?.s ?? '',
    proof.dleq?.r ?? '',
  ]);
}

export async function verifyVideoZaps(params: {
  events: NostrEvent[];
  target: ZapTarget;
  recipientNutzapInfo: VerifiedNutzapInfo | null;
  recipientLightningPubkey: string | null;
  allowedMints: ReadonlySet<string>;
  verifyDleq: VerifyDleqFn;
  confirmedRevisionIds?: ReadonlySet<string>;
  /**
   * Optional per-scope cache of proof signatures already verified against their
   * mint within the same video/routing scope, so a transport failure on an
   * older paginated receipt does not drop previously verified newer rows.
   */
  verifiedProofKeys?: Set<string>;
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
    verifiedProofKeys,
    signal,
    allowInsecureLocal,
    nowSec = Math.floor(Date.now() / 1000),
  } = params;

  const targetCoordinate = zapTargetCoordinate(target);

  // Process chronologically (oldest-first) so payment-hash and proof-secret
  // deduplication are deterministic across loaded pages.
  const uniqueEvents = Array.from(new Map(events.map((event) => [event.id, event])).values())
    .sort((a, b) => (a.created_at - b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const seenPaymentHashes = new Set<string>();
  const seenProofSecrets = new Set<string>();
  const failedMints = new Set<string>();
  const failedKeysets = new Set<string>();
  const mintBudgets = new Map<string, { deadline: AbortSignal; signal: AbortSignal }>();
  const recipientLockXOnly = recipientNutzapInfo ? toXOnly(recipientNutzapInfo.lockPubkey) : null;
  const entries: VerifiedZapEntry[] = [];
  const cashuCandidates: Array<{
    order: number;
    event: NostrEvent;
    mint: string;
    proofs: WireProof[];
  }> = [];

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
    // When verifying against an authentically signed NIP-40 expired kind 10019,
    // accept only historical receipts created before the routing expiration.
    if (recipientNutzapInfo.expiresAt !== undefined && event.created_at >= recipientNutzapInfo.expiresAt) {
      continue;
    }
    if (isNostrEventExpired(event, nowSec)) continue;
    if (!verifyNostrEventSignature(event)) continue;
    if (!extractStrictVideoTarget(event, target, targetCoordinate, confirmedRevisionIds)) continue;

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

    // Deduplicate proofs within the event so each proof is checked once.
    const dedupedProofs: WireProof[] = [];
    const seenInEvent = new Set<string>();
    for (const proof of nutzap.proofs) {
      const key = `${nutzap.mint}\0${proof.secret}`;
      if (seenInEvent.has(key)) continue;
      seenInEvent.add(key);
      dedupedProofs.push(proof);
    }
    if (dedupedProofs.length === 0) continue;

    cashuCandidates.push({
      order: cashuCandidates.length,
      event,
      mint: nutzap.mint,
      proofs: dedupedProofs,
    });
  }

  // Verify unverified Cashu receipts prioritizing keysets that have not recently
  // failed ahead of previously stalled keysets (round-robin across retries),
  // so multiple stalled historical keysets can never alternate and starve
  // healthy keysets on the same mint. Crediting below remains strictly
  // oldest-first for deterministic proof-secret deduplication.
  const passVerifiedProofKeys = new Set<string>(verifiedProofKeys);
  const verifiedCandidateIds = new Set<string>();

  const candidateFailurePriority = (candidate: typeof cashuCandidates[number]): number => {
    let maxSeq = 0;
    for (const proof of candidate.proofs) {
      if (passVerifiedProofKeys.has(verifiedProofCacheKey(candidate.mint, proof))) continue;
      const seq = getObserverKeysetFailureOrder(candidate.mint, proof.id);
      if (seq > maxSeq) maxSeq = seq;
    }
    return maxSeq;
  };

  const verificationOrder = [...cashuCandidates].sort((a, b) => (
    (candidateFailurePriority(a) - candidateFailurePriority(b)) || (a.order - b.order)
  ));

  for (const candidate of verificationOrder) {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    const unverifiedProofs = candidate.proofs.filter(
      (proof) => !passVerifiedProofKeys.has(verifiedProofCacheKey(candidate.mint, proof)),
    );

    if (unverifiedProofs.length > 0) {
      if (failedMints.has(candidate.mint)) continue;
      if (unverifiedProofs.some((proof) => failedKeysets.has(`${candidate.mint}\0${proof.id}`))) continue;

      let mintBudget = mintBudgets.get(candidate.mint);
      if (!mintBudget) {
        const deadline = AbortSignal.timeout(OBSERVER_MINT_PASS_BUDGET_MS);
        mintBudget = {
          deadline,
          signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        };
        mintBudgets.set(candidate.mint, mintBudget);
      }
      const { deadline: mintDeadline, signal: mintSignal } = mintBudget;
      if (mintDeadline.aborted) {
        failedMints.add(candidate.mint);
        continue;
      }

      let dleqValid = false;
      try {
        dleqValid = await verifyDleq(candidate.mint, unverifiedProofs, mintSignal);
      } catch (err) {
        if (signal?.aborted) {
          throw err;
        }
        const failedKeysetId = typeof err === 'object'
          && err !== null
          && 'keysetId' in err
          && typeof (err as { keysetId?: unknown }).keysetId === 'string'
          ? (err as { keysetId: string }).keysetId
          : null;
        if (failedKeysetId) {
          // Record the stalled/failed keyset even when the pass deadline fired so
          // subsequent retries check unseen keysets before retrying this one.
          recordObserverKeysetFailureOrder(candidate.mint, failedKeysetId);
          failedKeysets.add(`${candidate.mint}\0${failedKeysetId}`);
        }
        if (mintDeadline.aborted || !failedKeysetId) {
          // Mint-wide transport failure or shared per-mint budget expiry: skip
          // further requests to this mint for the rest of the verification pass.
          failedMints.add(candidate.mint);
        }
        dleqValid = false;
      }
      if (!dleqValid) continue;

      for (const proof of unverifiedProofs) {
        const cacheKey = verifiedProofCacheKey(candidate.mint, proof);
        passVerifiedProofKeys.add(cacheKey);
        verifiedProofKeys?.add(cacheKey);
        clearObserverKeysetFailureOrder(candidate.mint, proof.id);
      }
    }

    verifiedCandidateIds.add(candidate.event.id);
  }

  for (const candidate of cashuCandidates) {
    if (!verifiedCandidateIds.has(candidate.event.id)) continue;

    let creditedAmount = 0;
    for (const proof of candidate.proofs) {
      const key = `${candidate.mint}\0${proof.secret}`;
      if (seenProofSecrets.has(key)) continue;
      seenProofSecrets.add(key);
      creditedAmount += proof.amount;
    }
    if (creditedAmount <= 0) continue;

    // NUT-12 DLEQ establishes mint-signed sat proofs locked to the creator's
    // 10019 key, not which Nostr event first published them, so sender/comment
    // attribution is intentionally omitted on public 9321 display rows.
    entries.push({
      id: candidate.event.id,
      senderPubkey: null,
      attributionVerified: false,
      amountMsat: creditedAmount * 1000,
      amountSats: creditedAmount,
      comment: '',
      createdAt: candidate.event.created_at,
      kind: 9321,
    });
  }

  entries.sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

  let lightningTotalMsat = 0;
  let cashuTotalSats = 0;
  for (const entry of entries) {
    if (entry.kind === KIND_ZAP_RECEIPT) lightningTotalMsat += entry.amountMsat;
    else cashuTotalSats += entry.amountSats;
  }
  return {
    entries,
    lightningTotalMsat,
    lightningTotalSats: lightningTotalMsat / 1000,
    cashuTotalSats,
    count: entries.length,
    hasMintTransportFailure: failedMints.size > 0 || failedKeysets.size > 0,
  };
}
