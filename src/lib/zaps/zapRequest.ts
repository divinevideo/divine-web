// ABOUTME: NIP-57 zap requests and LNURL invoices for a video or profile target
// ABOUTME: Works from profile metadata alone, so it does not need the creator's raw kind 0 event

import { decode as decodeBolt11 } from 'light-bolt11-decoder';
import { nip57, type Event, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';

import type { NutzapTarget } from '@/lib/cashu/nip61';
import type { ParsedVideoData } from '@/types/video';

/** What is being zapped: a creator, optionally through one of their videos. */
export type ZapTarget = NutzapTarget;

export function zapTargetFromVideo(video: Pick<ParsedVideoData, 'id' | 'pubkey' | 'kind' | 'vineId'>): ZapTarget {
  return {
    pubkey: video.pubkey,
    event: { id: video.id, kind: video.kind, ...(video.vineId ? { dTag: video.vineId } : {}) },
  };
}

/** `kind:pubkey:d` for an addressable target, otherwise null. */
export function zapTargetCoordinate(target: ZapTarget): string | null {
  const event = target.event;
  if (!event || event.kind < 30000 || event.kind >= 40000 || event.dTag === undefined) return null;
  return `${event.kind}:${target.pubkey}:${event.dTag}`;
}

export interface LightningAddress {
  lud16?: string;
  lud06?: string;
}

/**
 * The creator's zap callback URL, or null when they cannot receive NIP-57 zaps.
 *
 * `nip57.getZapEndpoint` only reads `content`, so profile metadata from the
 * REST API is enough.
 */
export async function resolveZapEndpoint(address: LightningAddress): Promise<string | null> {
  if (!address.lud16 && !address.lud06) return null;
  const metadata = { content: JSON.stringify({ lud16: address.lud16, lud06: address.lud06 }) };
  try {
    return await nip57.getZapEndpoint(metadata as Event);
  } catch {
    return null;
  }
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
