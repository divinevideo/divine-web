// ABOUTME: NIP-61 nutzap receive info (10019) and nutzap events (9321)
// ABOUTME: Pure tag builders and parsers; mint calls and DLEQ checks live in mint.ts

import type { NostrEvent } from '@nostrify/nostrify';

import { isHex64, lockedXOnlyKey, normalizeLockPubkey, toXOnly } from './keys';
import { tryNormalizeMintUrl, type NormalizeMintUrlOptions } from './mintUrl';
import { KIND_NUTZAP, KIND_NUTZAP_INFO, WALLET_UNIT, parseWireProof, sumProofs, type WireProof } from './nip60';

export interface NutzapMint {
  /** The string exactly as the recipient published it; goes verbatim into a nutzap's `u` tag. */
  url: string;
  /** Normalized form, used only to compare and to call the mint. */
  normalized: string;
  /** Units the recipient listed; empty means sat. */
  units: string[];
}

export interface NutzapInfo {
  mints: NutzapMint[];
  relays: string[];
  /** 66-char compressed key to lock proofs to. */
  lockPubkey: string;
}

export interface NutzapTarget {
  /** Recipient's Nostr identity pubkey. */
  pubkey: string;
  /** The zapped event, when zapping a video rather than a profile. */
  event?: { id: string; kind: number; dTag?: string };
}

export function buildNutzapInfoTags(params: {
  relays: string[];
  mints: Array<Pick<NutzapMint, 'url' | 'units'>>;
  pubkeyXOnly: string;
}): string[][] {
  return [
    ...params.relays.map((relay) => ['relay', relay]),
    ...params.mints.map(({ url, units }) => ['mint', url, ...units]),
    ['pubkey', params.pubkeyXOnly],
  ];
}

/** Null when the event cannot be used to send a nutzap (no usable mint or lock key). */
export function parseNutzapInfo(
  event: Pick<NostrEvent, 'kind' | 'tags'>,
  options?: NormalizeMintUrlOptions,
): NutzapInfo | null {
  if (event.kind !== KIND_NUTZAP_INFO) return null;

  const mints: NutzapMint[] = [];
  const relays: string[] = [];
  let lockPubkey: string | null = null;

  for (const tag of event.tags) {
    const [name, value, ...rest] = tag;
    if (typeof value !== 'string') continue;
    if (name === 'mint') {
      const normalized = tryNormalizeMintUrl(value, options);
      if (normalized && !mints.some((mint) => mint.normalized === normalized)) {
        mints.push({ url: value, normalized, units: rest.filter((unit) => typeof unit === 'string') });
      }
    } else if (name === 'relay') {
      if (/^wss?:\/\//.test(value)) relays.push(value);
    } else if (name === 'pubkey' && lockPubkey === null) {
      try {
        lockPubkey = normalizeLockPubkey(value);
      } catch {
        return null;
      }
    }
  }

  if (!lockPubkey || mints.length === 0) return null;
  return { mints, relays, lockPubkey };
}

/** The recipient mint that accepts sats and matches one of ours, if any. */
export function findSharedMint(info: NutzapInfo, ourMints: string[]): NutzapMint | null {
  return info.mints.find((mint) => (
    ourMints.includes(mint.normalized) &&
    (mint.units.length === 0 || mint.units.includes(WALLET_UNIT))
  )) ?? null;
}

export function buildNutzapTags(params: {
  /** One JSON string per proof, as produced by the Cashu library's serializer. */
  proofs: string[];
  /** Mint URL exactly as written in the recipient's 10019. */
  mintUrl: string;
  target: NutzapTarget;
  relayHint: string;
}): string[][] {
  const { target, relayHint } = params;
  const tags: string[][] = [
    ...params.proofs.map((proof) => ['proof', proof]),
    ['unit', WALLET_UNIT],
    ['u', params.mintUrl],
  ];
  if (target.event) {
    tags.push(['e', target.event.id, relayHint]);
    if (target.event.kind >= 30000 && target.event.kind < 40000 && target.event.dTag !== undefined) {
      tags.push(['a', `${target.event.kind}:${target.pubkey}:${target.event.dTag}`, relayHint]);
    }
    tags.push(['k', String(target.event.kind)]);
  }
  tags.push(['p', target.pubkey]);
  return tags;
}

export interface ParsedNutzap {
  id: string;
  sender: string;
  recipient: string;
  /** Normalized mint URL. */
  mint: string;
  unit: string;
  proofs: WireProof[];
  amount: number;
  /** x-only key every proof is locked to; null when they disagree or are not P2PK locks. */
  lockedTo: string | null;
}

/** Null when the event is not a well-formed nutzap on a keyset we support. */
export function parseNutzap(event: NostrEvent, options?: NormalizeMintUrlOptions): ParsedNutzap | null {
  if (event.kind !== KIND_NUTZAP) return null;

  const tagValue = (name: string) => event.tags.find((tag) => tag[0] === name)?.[1];
  const recipient = tagValue('p');
  const mint = tryNormalizeMintUrl(tagValue('u') ?? '', options);
  if (!isHex64(recipient) || !mint) return null;

  const proofTags = event.tags.filter((tag) => tag[0] === 'proof' && typeof tag[1] === 'string');
  if (proofTags.length === 0) return null;

  const proofs: WireProof[] = [];
  for (const tag of proofTags) {
    let raw: unknown;
    try {
      raw = JSON.parse(tag[1]);
    } catch {
      return null;
    }
    const proof = parseWireProof(raw);
    if (!proof) return null;
    proofs.push(proof);
  }

  const locks = new Set(proofs.map((proof) => lockedXOnlyKey(proof.secret)));
  const [onlyLock] = locks;
  const lockedTo = locks.size === 1 && onlyLock ? onlyLock : null;

  return {
    id: event.id,
    sender: event.pubkey,
    recipient,
    mint,
    unit: tagValue('unit') || WALLET_UNIT,
    proofs,
    amount: sumProofs(proofs),
    lockedTo,
  };
}

/**
 * Whether a nutzap is one we may redeem: on a mint we listed, in sats,
 * addressed to us, every proof locked to our wallet key and carrying a DLEQ.
 * The DLEQ itself still has to be verified against the mint's keys.
 */
export function isRedeemableNutzap(
  nutzap: ParsedNutzap,
  wallet: { pubkey: string; mints: string[]; walletPubkeyXOnly: string },
): boolean {
  return (
    nutzap.recipient === wallet.pubkey &&
    nutzap.unit === WALLET_UNIT &&
    wallet.mints.includes(nutzap.mint) &&
    nutzap.lockedTo !== null &&
    nutzap.lockedTo === toXOnly(wallet.walletPubkeyXOnly) &&
    nutzap.proofs.every((proof) => typeof proof.dleq?.r === 'string')
  );
}
