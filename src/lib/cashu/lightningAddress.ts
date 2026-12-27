// ABOUTME: Client for the name server's Lightning address API (register a wallet key, list and report paid quotes)
// ABOUTME: Every request is NIP-98 signed; everything the server returns is validated as data before use

import type { NostrSigner } from '@nostrify/nostrify';

import { createNip98AuthHeader } from '@/lib/nip98Auth';

import { isHex64 } from './keys';

const REQUEST_TIMEOUT_MS = 8000;

/** The server could not be asked, or gave an answer this client will not act on. */
export class LightningAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LightningAddressError';
  }
}

/**
 * A request was signed and then not sent, because the caller stopped wanting
 * it while the signer answered. Nothing went wrong, and nothing reached the server.
 */
export class LightningRequestNotWanted extends LightningAddressError {
  constructor() {
    super('The request is no longer wanted');
    this.name = 'LightningRequestNotWanted';
  }
}

export interface LightningRegistration {
  /** Mint that issues the invoices, as the server wrote it. */
  mintUrl: string;
  /** x-only wallet key the invoices are locked to. */
  walletPubkey: string;
  /** The address payers use, or null while the account has none that resolves. */
  address: string | null;
}

export type RegisterOutcome =
  | { status: 'registered'; registration: LightningRegistration }
  /** The server does not issue invoices on this mint. */
  | { status: 'mint-not-allowed' }
  /** The account has no username, so there is no address to register. */
  | { status: 'no-username' }
  /** Lightning addresses are switched off on the server. */
  | { status: 'unavailable' };

/**
 * An invoice the server handed out for this account, as the server describes it.
 *
 * It carries no amount on purpose: what was paid is the mint's to say.
 */
export interface LightningQuote {
  mintUrl: string;
  quoteId: string;
  /** x-only wallet key the server asked the mint to lock the quote to. */
  walletPubkey: string;
  /** Unix time after which the invoice can no longer be paid, or null when the server does not say. */
  expiresAt: number | null;
}

export interface LightningQuoteRef {
  mintUrl: string;
  quoteId: string;
}

interface LightningRequestGuard {
  pubkey: string;
  stillWanted: () => boolean;
}

export interface LightningAddressApi {
  /** The account's registration, or null when it has none. Throws when unsure. */
  getRegistration(): Promise<LightningRegistration | null>;
  register(mintUrl: string, walletPubkey: string, guard?: LightningRequestGuard): Promise<RegisterOutcome>;
  /**
   * Remove the account's registration, so its address stops resolving.
   * Resolves true when there was one. Quotes already handed out stay listed.
   */
  unregister(pubkey: string, stillWanted?: () => boolean): Promise<boolean>;
  /** One page of quotes the account has not reported yet, oldest first. */
  listQuotes(cursor?: string): Promise<{ quotes: LightningQuote[]; nextCursor: string | null }>;
  /** Tell the server these quotes need no more attention. At most 200 per call. */
  reportCollected(quotes: LightningQuoteRef[]): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRegistration(body: Record<string, unknown>): LightningRegistration {
  const wallet = body.wallet;
  if (!isRecord(wallet) || typeof wallet.mint_url !== 'string' || !isHex64(wallet.wallet_pubkey)) {
    throw new LightningAddressError('Unreadable Lightning address registration');
  }
  return {
    mintUrl: wallet.mint_url,
    walletPubkey: wallet.wallet_pubkey,
    address: typeof body.lightning_address === 'string' && body.lightning_address ? body.lightning_address : null,
  };
}

/**
 * Printable non-whitespace ASCII quote ID, matching the name server's validation.
 * The mint client percent-encodes the quote ID into a single path segment so
 * special characters such as `/` cannot alter the mint request path.
 */
const QUOTE_ID_PATTERN = /^[\x21-\x7e]{1,255}$/;

function isUsableQuoteId(value: unknown): value is string {
  return typeof value === 'string' && QUOTE_ID_PATTERN.test(value);
}

function parseQuote(row: unknown): LightningQuote | null {
  if (!isRecord(row)) return null;
  if (typeof row.mint_url !== 'string' || !row.mint_url) return null;
  if (!isUsableQuoteId(row.quote_id)) return null;
  if (!isHex64(row.wallet_pubkey)) return null;
  // An expiry the client cannot read is no expiry: the quote can still be
  // collected when paid, and is never reported as unpaid.
  const expiresAt = typeof row.expires_at === 'number' && Number.isFinite(row.expires_at) ? row.expires_at : null;
  return { mintUrl: row.mint_url, quoteId: row.quote_id, walletPubkey: row.wallet_pubkey, expiresAt };
}

export function createLightningAddressApi(options: {
  /** Origin of the name server, without a trailing slash. */
  baseUrl: string;
  signer: NostrSigner;
  fetch?: typeof fetch;
}): LightningAddressApi {
  const { baseUrl, signer } = options;
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init));

  async function request(
    method: string,
    path: string,
    body?: unknown,
    guard?: LightningRequestGuard,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const url = `${baseUrl}${path}`;
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    // The server checks the signature against the full URL and the exact body.
    const authorization = await createNip98AuthHeader(signer, url, method, serialized, guard?.pubkey);
    if (!authorization) throw new LightningAddressError('The request could not be signed');
    if (guard && !guard.stillWanted()) throw new LightningRequestNotWanted();

    let response: Response;
    try {
      response = await fetchFn(url, {
        method,
        headers: { Authorization: authorization, ...(serialized === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: serialized,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new LightningAddressError('The Lightning address server could not be reached');
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new LightningAddressError(`Unreadable answer from the Lightning address server (${response.status})`);
    }
    if (!isRecord(parsed)) throw new LightningAddressError('Unreadable answer from the Lightning address server');
    return { status: response.status, body: parsed };
  }

  return {
    async getRegistration() {
      const { status, body } = await request('GET', '/api/lightning/wallet');
      if (status === 404 && body.ok === false && body.error === 'No wallet registered') return null;
      if (status !== 200) throw new LightningAddressError(`Registration could not be read (${status})`);
      return parseRegistration(body);
    },

    async register(mintUrl, walletPubkey, guard) {
      const { status, body } = await request('PUT', '/api/lightning/wallet', { mint_url: mintUrl, wallet_pubkey: walletPubkey }, guard);
      if (status === 200) return { status: 'registered', registration: parseRegistration(body) };
      if (status === 400 && body.code === 'mint_not_allowed') return { status: 'mint-not-allowed' };
      if (status === 409 && body.ok === false && body.code === 'no_active_username') return { status: 'no-username' };
      if (status === 503) return { status: 'unavailable' };
      throw new LightningAddressError(`Registration was refused (${status})`);
    },

    async listQuotes(cursor) {
      const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
      const { status, body } = await request('GET', `/api/lightning/quotes${query}`);
      if (status !== 200 || !Array.isArray(body.quotes)) {
        throw new LightningAddressError(`Quotes could not be listed (${status})`);
      }
      return {
        quotes: body.quotes.map(parseQuote).filter((quote): quote is LightningQuote => quote !== null),
        nextCursor: typeof body.next_cursor === 'string' && body.next_cursor ? body.next_cursor : null,
      };
    },

    async unregister(pubkey, stillWanted = () => true) {
      const { status, body } = await request('DELETE', '/api/lightning/wallet', undefined, { pubkey, stillWanted });
      if (status !== 200 || body.ok !== true || typeof body.removed !== 'boolean') {
        throw new LightningAddressError(`Registration could not be removed (${status})`);
      }
      return body.removed;
    },

    async reportCollected(quotes) {
      if (quotes.length === 0) return;
      const { status } = await request('POST', '/api/lightning/quotes/collected', {
        quotes: quotes.map((quote) => ({ mint_url: quote.mintUrl, quote_id: quote.quoteId })),
      });
      if (status !== 200) throw new LightningAddressError(`Collected quotes could not be reported (${status})`);
    },
  };
}
