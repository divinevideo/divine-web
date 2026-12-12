// ABOUTME: Decides whether a failed Nostr Wallet Connect payment is known not to have paid
// ABOUTME: Goes by the NIP-47 error code and where the failure happened, never by an error's wording

/**
 * A failed Nostr Wallet Connect payment.
 *
 * `failed`: the invoice was not paid, so paying it another way is safe.
 * `unknown`: it may have been paid, or may still be.
 */
export class NwcPaymentError extends Error {
  constructor(
    message: string,
    readonly outcome: 'failed' | 'unknown',
    /** The NIP-47 error code, when the failure carried one. */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'NwcPaymentError';
  }
}

/**
 * NIP-47 error codes a wallet answers with instead of attempting the payment.
 *
 * `PAYMENT_FAILED` is left out on purpose: NIP-47 allows it for a timeout,
 * after which a Lightning payment can still settle. `INTERNAL` and `OTHER`
 * say nothing either way.
 */
const REFUSED_BEFORE_PAYING = new Set([
  'INSUFFICIENT_BALANCE',
  'QUOTA_EXCEEDED',
  'RATE_LIMITED',
  'NOT_IMPLEMENTED',
  'RESTRICTED',
  'UNAUTHORIZED',
  'UNSUPPORTED_ENCRYPTION',
]);

type ErrorClass = abstract new (...args: never[]) => Error;

/** The wallet SDK's error classes that tell where a failure happened. */
export interface Nip47ErrorClasses {
  /** No connection to the wallet's relay: thrown before a request is built. */
  Nip47NetworkError?: ErrorClass;
  /** No encryption both sides support: thrown before a request is built. */
  Nip47UnsupportedEncryptionError?: ErrorClass;
  /** The wallet answered the request with an error. */
  Nip47WalletError?: ErrorClass;
}

/**
 * Classify an error thrown while paying over Nostr Wallet Connect.
 *
 * The request travels over a relay, so a dropped connection, a publish that
 * failed or timed out, a reply that never came or could not be read all leave
 * the outcome open. Only a failure before the request was sent, or a wallet's
 * answer that it did not attempt the payment, is a definite failure. Anything
 * not recognised is `unknown`.
 */
export function classifyNwcError(
  error: unknown,
  classes: Nip47ErrorClasses = {},
): { outcome: 'failed' | 'unknown'; code?: string } {
  const is = (errorClass: ErrorClass | undefined) => !!errorClass && error instanceof errorClass;
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;

  if (is(classes.Nip47NetworkError) || is(classes.Nip47UnsupportedEncryptionError)) {
    return { outcome: 'failed', code };
  }
  if (is(classes.Nip47WalletError) && code !== undefined && REFUSED_BEFORE_PAYING.has(code)) {
    return { outcome: 'failed', code };
  }
  return { outcome: 'unknown', code };
}
