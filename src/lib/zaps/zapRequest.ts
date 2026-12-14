// ABOUTME: NIP-57 zap requests and LNURL invoices for a video or profile target
// ABOUTME: Works from profile metadata alone, so it does not need the creator's raw kind 0 event

import { decode as decodeBolt11 } from 'light-bolt11-decoder';
import type { EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';

import { isValidXOnlyPubkey } from '@/lib/cashu/keys';
import { zapTargetCoordinate, type ZapTarget } from '@/lib/zaps/zapTarget';

export interface LightningAddress {
  lud16?: string;
  lud06?: string;
}

export interface ZapProviderInfo {
  callback: string;
  nostrPubkey: string;
}

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function bech32Polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i += 1) {
      if ((top >>> i) & 1) chk ^= BECH32_GENERATORS[i];
    }
  }
  return chk;
}

function bech32HrpExpand(hrp: string): number[] {
  const expanded: number[] = [];
  for (let i = 0; i < hrp.length; i += 1) expanded.push(hrp.charCodeAt(i) >>> 5);
  expanded.push(0);
  for (let i = 0; i < hrp.length; i += 1) expanded.push(hrp.charCodeAt(i) & 31);
  return expanded;
}

function decodeLnurlBech32(lud06: string): string | null {
  const trimmed = lud06.trim();
  if (trimmed.length < 8 || trimmed.length > 2048) return null;
  const hasLower = /[a-z]/.test(trimmed);
  const hasUpper = /[A-Z]/.test(trimmed);
  if (hasLower && hasUpper) return null;

  const lower = trimmed.toLowerCase();
  const sep = lower.lastIndexOf('1');
  if (sep < 1 || sep + 7 > lower.length) return null;

  const hrp = lower.slice(0, sep);
  if (hrp !== 'lnurl') return null;

  const data: number[] = [];
  for (let i = sep + 1; i < lower.length; i += 1) {
    const idx = BECH32_CHARSET.indexOf(lower[i]);
    if (idx === -1) return null;
    data.push(idx);
  }
  if (bech32Polymod([...bech32HrpExpand(hrp), ...data]) !== 1) return null;

  const words = data.slice(0, -6);
  let acc = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const word of words) {
    acc = (acc << 5) | word;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      bytes.push((acc >>> bits) & 0xff);
    }
  }
  if (bits >= 5 || ((acc << (8 - bits)) & 0xff) !== 0) return null;

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

function resolveLnurlPayUrl(address: LightningAddress): string | null {
  const lud16 = address.lud16?.trim();
  if (lud16) {
    const parts = lud16.split('@');
    if (parts.length === 2 && parts[0] && parts[1] && !parts[0].includes('/') && !parts[1].includes('/')) {
      try {
        const url = new URL(`/.well-known/lnurlp/${encodeURIComponent(parts[0])}`, `https://${parts[1]}`);
        if (url.protocol === 'https:') return url.toString();
      } catch {
        // Fall through to lud06 if present.
      }
    }
  }

  const lud06 = address.lud06?.trim();
  if (lud06) {
    const decoded = decodeLnurlBech32(lud06);
    if (decoded) {
      try {
        const url = new URL(decoded);
        if (url.protocol === 'https:') return url.toString();
      } catch {
        return null;
      }
    }
  }

  return null;
}

const LNURL_TIMEOUT_MS = 8000;

interface LnurlPayMetadata {
  allowsNostr?: unknown;
  nostrPubkey?: unknown;
  callback?: unknown;
}

async function fetchLnurlPayMetadata(
  address: LightningAddress,
  signal?: AbortSignal,
): Promise<LnurlPayMetadata | null> {
  const lnurl = resolveLnurlPayUrl(address);
  if (!lnurl) return null;

  const timeoutSignal = AbortSignal.timeout(LNURL_TIMEOUT_MS);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  try {
    const response = await fetch(lnurl, {
      signal: combinedSignal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    return await response.json() as LnurlPayMetadata;
  } catch (err) {
    if (signal?.aborted && err instanceof DOMException && err.name === 'AbortError') throw err;
    return null;
  }
}

/**
 * Resolve the creator's NIP-57 LNURL-pay callback URL and authorized receipt
 * signing key (`nostrPubkey`), or null when they cannot receive NIP-57 zaps.
 */
export async function resolveZapProviderInfo(
  address: LightningAddress,
  signal?: AbortSignal,
): Promise<ZapProviderInfo | null> {
  const body = await fetchLnurlPayMetadata(address, signal);
  if (body?.allowsNostr !== true) return null;
  if (typeof body.callback !== 'string' || typeof body.nostrPubkey !== 'string') return null;

  const nostrPubkey = body.nostrPubkey.trim().toLowerCase();
  if (!isValidXOnlyPubkey(nostrPubkey)) return null;

  let callbackUrl: URL;
  try {
    callbackUrl = new URL(body.callback);
  } catch {
    return null;
  }
  if (callbackUrl.protocol !== 'https:') return null;

  return {
    callback: callbackUrl.toString(),
    nostrPubkey,
  };
}

/**
 * Resolve the creator's LNURL `nostrPubkey` for verifying historical NIP-57
 * receipts even when the endpoint no longer accepts new zaps (`allowsNostr`
 * disabled or callback removed).
 */
export async function resolveZapReceiptAuthorizer(
  address: LightningAddress,
  signal?: AbortSignal,
): Promise<string | null> {
  const body = await fetchLnurlPayMetadata(address, signal);
  if (typeof body?.nostrPubkey !== 'string') return null;
  const nostrPubkey = body.nostrPubkey.trim().toLowerCase();
  return isValidXOnlyPubkey(nostrPubkey) ? nostrPubkey : null;
}

/**
 * The creator's zap callback URL, or null when they cannot receive NIP-57 zaps.
 */
export async function resolveZapEndpoint(
  address: LightningAddress,
  signal?: AbortSignal,
): Promise<string | null> {
  const info = await resolveZapProviderInfo(address, signal);
  return info?.callback ?? null;
}

export function buildZapRequest(params: {
  target: ZapTarget;
  amountMsat: number;
  relays: string[];
  comment: string;
  createdAt?: number;
}): EventTemplate {
  const { target } = params;
  const tags: string[][] = [
    ['p', target.pubkey],
    ['amount', String(params.amountMsat)],
    ['relays', ...Array.from(new Set(params.relays))],
  ];
  if (target.event) {
    tags.push(['e', target.event.id]);
    const coordinate = zapTargetCoordinate(target);
    if (coordinate) tags.push(['a', coordinate]);
    tags.push(['k', String(target.event.kind)]);
  }
  return {
    kind: 9734,
    created_at: params.createdAt ?? Math.floor(Date.now() / 1000),
    content: params.comment,
    tags,
  };
}

/** Millisats an invoice asks for, or null when it names no amount or cannot be decoded. */
export function invoiceAmountMsat(invoice: string): number | null {
  try {
    const sections = decodeBolt11(invoice.trim()).sections as Array<{ name: string; value?: unknown }>;
    const amount = Number(sections.find((section) => section.name === 'amount')?.value);
    return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
  } catch {
    return null;
  }
}

/**
 * Ask the creator's Lightning service for an invoice carrying the signed zap request.
 *
 * The service is chosen by the creator, so its answer is not trusted: an
 * invoice for any amount other than the one asked for is refused here, before
 * any wallet can be asked to pay it.
 */
export async function fetchZapInvoice(
  endpoint: string,
  amountMsat: number,
  zapRequest: NostrEvent,
  signal?: AbortSignal,
): Promise<string> {
  const url = new URL(endpoint);
  url.searchParams.set('amount', String(amountMsat));
  url.searchParams.set('nostr', JSON.stringify(zapRequest));

  const response = await fetch(url, { signal });
  const data = await response.json().catch(() => ({})) as { pr?: unknown; reason?: unknown };
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${typeof data.reason === 'string' ? data.reason : 'Unknown error'}`);
  }
  if (typeof data.pr !== 'string' || !data.pr) {
    throw new Error(typeof data.reason === 'string' ? data.reason : 'Lightning service did not return a valid invoice');
  }
  if (invoiceAmountMsat(data.pr) !== amountMsat) {
    throw new Error('Lightning service returned an invoice for a different amount');
  }
  return data.pr;
}
