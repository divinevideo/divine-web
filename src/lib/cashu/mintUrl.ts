// ABOUTME: Mint URL normalization shared with divine-mobile (coordination doc Section 2.1, Vector 8)
// ABOUTME: Pure and dependency-free so it can run before the Cashu library chunk is loaded

export class MintUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MintUrlError';
  }
}

export interface NormalizeMintUrlOptions {
  /** Accept `http://localhost` and `http://127.0.0.1`. Off outside dev builds. */
  allowInsecureLocal?: boolean;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * Canonical form of a mint URL, used to compare mints and to store our own.
 *
 * Rejects rather than strips a query, fragment, credentials or percent-encoded
 * path: both clients must agree on which mint a pasted URL names, and a client
 * that silently drops part of it would disagree with one that refuses it.
 *
 * Never use the result to rewrite someone else's value. NIP-61 requires the
 * `u` tag of a nutzap to repeat the recipient's mint string verbatim.
 */
export function normalizeMintUrl(input: string, options: NormalizeMintUrlOptions = {}): string {
  const trimmed = input.trim();

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new MintUrlError('Mint URL is not a valid URL');
  }

  if (url.protocol === 'http:') {
    if (!options.allowInsecureLocal || !LOCAL_HOSTS.has(url.hostname)) {
      throw new MintUrlError('Mint URL must use https');
    }
  } else if (url.protocol !== 'https:') {
    throw new MintUrlError('Mint URL must use https');
  }

  if (url.username || url.password) {
    throw new MintUrlError('Mint URL must not contain credentials');
  }
  // `new URL('https://x/?')` has an empty `search`, so look at the raw text too.
  if (url.search || trimmed.includes('?')) {
    throw new MintUrlError('Mint URL must not contain a query');
  }
  if (url.hash || trimmed.includes('#')) {
    throw new MintUrlError('Mint URL must not contain a fragment');
  }
  if (url.pathname.includes('%')) {
    throw new MintUrlError('Mint URL path must not contain percent-encoded characters');
  }

  // `host` is already lowercased, punycoded, and stripped of a default port.
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${path}`;
}

/** Normalized form, or null when the URL is not an acceptable mint URL. */
export function tryNormalizeMintUrl(input: string, options?: NormalizeMintUrlOptions): string | null {
  try {
    return normalizeMintUrl(input, options);
  } catch {
    return null;
  }
}

/** Whether two mint URLs name the same mint. Unparseable URLs never match. */
export function isSameMint(a: string, b: string, options?: NormalizeMintUrlOptions): boolean {
  const left = tryNormalizeMintUrl(a, options);
  return left !== null && left === tryNormalizeMintUrl(b, options);
}
