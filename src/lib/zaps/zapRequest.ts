// ABOUTME: NIP-57 zap requests and LNURL invoices for a video or profile target
// ABOUTME: Works from profile metadata alone, so it does not need the creator's raw kind 0 event

import { bech32 } from '@scure/base';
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

function decodeLnurlBech32(lud06: string): string | null {
  try {
    const decoded = bech32.decodeUnsafe(lud06, 2048);
    if (!decoded || decoded.prefix !== 'lnurl') return null;
    return new TextDecoder('utf-8', { fatal: true }).decode(bech32.fromWords(decoded.words));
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

  const response = await fetch(lnurl, {
    signal: combinedSignal,
    headers: { Accept: 'application/json' },
  });
  if (response.status >= 500 || response.status === 408 || response.status === 429) {
    throw new Error(`LNURL provider unavailable (HTTP ${response.status})`);
  }
  if (!response.ok) return null;
  return await response.json() as LnurlPayMetadata;
}

/**
 * Resolve the creator's NIP-57 LNURL-pay callback URL and authorized receipt
 * signing key (`nostrPubkey`), or null when they cannot receive NIP-57 zaps.
 */
export async function resolveZapProviderInfo(
  address: LightningAddress,
  signal?: AbortSignal,
): Promise<ZapProviderInfo | null> {
  const body = await fetchLnurlPayMetadata(address, signal).catch(() => {
    signal?.throwIfAborted();
    return null;
  });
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
