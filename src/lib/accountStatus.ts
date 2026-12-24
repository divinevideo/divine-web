// ABOUTME: Asks Funnelcake whether the signed-in account is suspended, banned or closed
// ABOUTME: Only a well-formed answer counts; anything else throws, so callers can fail closed

import type { NostrSigner } from '@nostrify/nostrify';

import { createNip98AuthHeader } from '@/lib/nip98Auth';

/**
 * What is known about restrictions on an account.
 *
 * `clear`: the server confirmed there are none. `enforced`: the account is
 * suspended, banned, closed after an age review, or deactivated. `unknown`:
 * not checked yet, or the check failed. Unknown is not clear.
 */
export type AccountEnforcement = 'clear' | 'enforced' | 'unknown';

const TIMEOUT_MS = 8000;
/**
 * How long the signer is given to sign the request. An extension that never
 * answers would otherwise leave the check, and every zap waiting on it, hanging.
 */
const SIGNING_TIMEOUT_MS = 30_000;

/**
 * The account's enforcement status, from `GET /api/users/{pubkey}/status`.
 *
 * The route answers only for the account that signed the request (NIP-98).
 * Throws when the request cannot be signed, fails, or returns anything other
 * than a well-formed answer for this account: a status this client does not
 * know is a failed read, not a restriction and not a clearance.
 */
export async function fetchAccountEnforcement(
  apiUrl: string,
  pubkey: string,
  signer: NostrSigner,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<'clear' | 'enforced'> {
  const url = new URL(`/api/users/${pubkey}/status`, apiUrl).toString();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const authorization = await Promise.race([
    createNip98AuthHeader(signer, url, 'GET', undefined, undefined, signal),
    new Promise<null>((resolve) => {
      deadline = setTimeout(() => resolve(null), SIGNING_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(deadline));
  if (!authorization) throw new Error('Account status request could not be signed');

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', Authorization: authorization },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`Account status is unavailable (${response.status})`);

  const body = (await response.json()) as unknown;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error('Account status answer is malformed');
  }
  const { pubkey: answeredFor, status } = body as { pubkey?: unknown; status?: unknown };
  if (typeof answeredFor !== 'string' || answeredFor.toLowerCase() !== pubkey.toLowerCase()) {
    throw new Error('Account status answer is for another account');
  }
  if (status === 'active') return 'clear';
  if (status === 'suspended' || status === 'banned') return 'enforced';
  throw new Error('Account status answer is malformed');
}
