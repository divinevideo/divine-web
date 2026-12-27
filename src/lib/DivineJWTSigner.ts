// ABOUTME: JWT-based Nostr signer backed by the hosted Divine login RPC API
// ABOUTME: Implements the NostrSigner interface on top of the Divine login RPC API

import { DivineRpc, RpcError } from '@divinevideo/login';
import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';

import { DIVINE_LOGIN_ORIGIN } from './divineLoginOrigin';
import { getJWTExpiration } from './jwtDecode';

type DivineRpcUnsignedEvent = Parameters<DivineRpc['signEvent']>[0];

export interface DivineJWTSignerOptions {
  /** JWT token for authentication */
  token: string;
  /** Optional custom login server URL */
  serverUrl?: string;
  /** Optional timeout for requests in milliseconds (default: 10000) */
  timeout?: number;
}

export class DivineJWTSigner implements NostrSigner {
  private static readonly sharedPubkeys = new Map<string, string>();
  private static readonly inflightPubkeys = new Map<string, Promise<string>>();
  private token: string;
  private readonly serverUrl: string;
  private readonly timeout: number;
  private cachedPubkey: string | null = null;

  constructor(options: DivineJWTSignerOptions) {
    this.token = options.token;
    this.serverUrl = options.serverUrl || DIVINE_LOGIN_ORIGIN;
    this.timeout = options.timeout || 10000;
  }

  private async run<T>(operation: (rpc: DivineRpc) => Promise<T>, timeoutMessage: string): Promise<T> {
    const token = this.token;
    const expiresAt = getJWTExpiration(token);
    const deadline = Date.now() + this.timeout;
    const controller = new AbortController();
    const rpc = new DivineRpc({
      nostrApi: `${this.serverUrl}/api/nostr`,
      accessToken: token,
      fetch: async (input, init) => {
        // The SDK can wake up after the caller timed out or the token expired.
        if (controller.signal.aborted || Date.now() >= deadline) throw new Error(timeoutMessage);
        if (token !== this.token || (expiresAt !== null && Date.now() >= expiresAt)) {
          throw new Error('Divine session expired');
        }
        const response = await fetch(input, { ...init, signal: controller.signal });
        if (!response.ok && response.status !== 429) {
          // The SDK reports a refused call by its status alone; the login server says why in the body.
          // Its 401 text starts with "Invalid", which the wallet would take for a permanent relay refusal.
          if (response.status === 401) throw new Error('Your Divine session expired. Sign in again.');
          // A 500 describes the server's internals, so only its status is passed on.
          const body = response.status === 500 ? null : await response.clone().json().catch(() => null);
          if (typeof body?.error === 'string' && body.error) throw new Error(body.error);
        }
        const retryAfter = response.status === 429 && response.headers.get('Retry-After');
        if (!retryAfter) return response;

        // The SDK accepts delay seconds only. Translate HTTP dates before
        // retrying and surface a rate limit that outlasts this operation.
        const now = Date.now();
        const delay = /^\d+$/.test(retryAfter)
          ? Number(retryAfter) * 1000
          : Math.max(0, Date.parse(retryAfter) - now);
        if (!Number.isFinite(delay) || now + delay >= deadline) throw new RpcError(429);
        return new Response(null, { status: 429, headers: { 'Retry-After': String(delay / 1000) } });
      },
    });

    // Bound the full RPC, including SDK backoff and response body reads.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(timeoutMessage));
      }, this.timeout);
    });
    try {
      const result = await Promise.race([operation(rpc), timeout]);
      if (token !== this.token) throw new Error('Divine session expired');
      if (Date.now() >= deadline) throw new Error(timeoutMessage);
      return result;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw new Error(timeoutMessage);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private get pubkeyCacheKey(): string {
    return `${this.serverUrl}::${this.token}`;
  }

  async getPublicKey(): Promise<string> {
    if (this.cachedPubkey) {
      return this.cachedPubkey;
    }

    const cacheKey = this.pubkeyCacheKey;
    const sharedPubkey = DivineJWTSigner.sharedPubkeys.get(cacheKey);
    if (sharedPubkey) {
      this.cachedPubkey = sharedPubkey;
      return sharedPubkey;
    }

    const inflightPubkey = DivineJWTSigner.inflightPubkeys.get(cacheKey);
    if (inflightPubkey) {
      const pubkey = await inflightPubkey;
      if (cacheKey !== this.pubkeyCacheKey) throw new Error('Divine session expired');
      this.cachedPubkey = pubkey;
      return pubkey;
    }

    console.log('[DivineJWTSigner] Fetching public key...');

    const pubkeyPromise = this.run<string>(
      (rpc) => rpc.getPublicKey(),
      'Request timeout: Failed to get public key',
    );
    DivineJWTSigner.inflightPubkeys.set(cacheKey, pubkeyPromise);

    const pubkey = await pubkeyPromise.finally(() => {
      DivineJWTSigner.inflightPubkeys.delete(cacheKey);
    });

    if (cacheKey !== this.pubkeyCacheKey) throw new Error('Divine session expired');
    if (!pubkey || typeof pubkey !== 'string') {
      throw new Error('Invalid response: missing pubkey');
    }

    this.cachedPubkey = pubkey;
    DivineJWTSigner.sharedPubkeys.set(this.pubkeyCacheKey, pubkey);
    console.log('[DivineJWTSigner] ✅ Got public key:', pubkey);
    return pubkey;
  }

  async signEvent(
    event: Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>
  ): Promise<NostrEvent> {
    console.log('[DivineJWTSigner] Signing event kind', event.kind, '...');

    const pubkey = await this.getPublicKey();
    const unsignedEvent = {
      ...event,
      pubkey,
    } as DivineRpcUnsignedEvent;

    const signedEvent = await this.run<NostrEvent>(
      (rpc) => rpc.signEvent(unsignedEvent),
      'Request timeout: Failed to sign event',
    );

    if (!signedEvent?.id || !signedEvent.sig) {
      throw new Error('Invalid response: missing signed event');
    }

    // Self-heal a stale pubkey cache. If the remote signer signed with a key
    // whose pubkey differs from what we cached and put on the unsigned event,
    // the returned event is internally consistent (signed against its own
    // `pubkey` field) but our cache is wrong. Trust the returned event and
    // update the cache so subsequent signEvent calls put the correct pubkey
    // on the unsigned event. Without this, every subsequent NIP-98 / Blossom
    // auth event would carry a pubkey that doesn't match its signature, and
    // every viewer auth check downstream (divine-blossom, NIP-98 consumers)
    // would 401 with "Invalid signature" until the signer is recreated.
    if (signedEvent.pubkey && signedEvent.pubkey !== this.cachedPubkey) {
      console.warn('[DivineJWTSigner] Signed event used a different pubkey, updating the cache');
      this.cachedPubkey = signedEvent.pubkey;
      DivineJWTSigner.sharedPubkeys.set(this.pubkeyCacheKey, signedEvent.pubkey);
    }

    console.log('[DivineJWTSigner] ✅ Event signed:', signedEvent.id);
    return signedEvent;
  }

  async getRelays(): Promise<Record<string, { read: boolean; write: boolean }>> {
    console.log('[DivineJWTSigner] getRelays() called, returning empty object');
    return {};
  }

  readonly nip04 = {
    encrypt: async (pubkey: string, plaintext: string): Promise<string> => {
      console.log('[DivineJWTSigner] nip04.encrypt() called...');

      return this.run<string>(
        (rpc) => rpc.nip04Encrypt(pubkey, plaintext),
        'Request timeout: NIP-04 encryption failed',
      );
    },

    decrypt: async (pubkey: string, ciphertext: string): Promise<string> => {
      console.log('[DivineJWTSigner] nip04.decrypt() called...');

      return this.run<string>(
        (rpc) => rpc.nip04Decrypt(pubkey, ciphertext),
        'Request timeout: NIP-04 decryption failed',
      );
    },
  };

  readonly nip44 = {
    encrypt: async (pubkey: string, plaintext: string): Promise<string> => {
      console.log('[DivineJWTSigner] nip44.encrypt() called...');

      return this.run<string>(
        (rpc) => rpc.nip44Encrypt(pubkey, plaintext),
        'Request timeout: NIP-44 encryption failed',
      );
    },

    decrypt: async (pubkey: string, ciphertext: string): Promise<string> => {
      console.log('[DivineJWTSigner] nip44.decrypt() called...');

      return this.run<string>(
        (rpc) => rpc.nip44Decrypt(pubkey, ciphertext),
        'Request timeout: NIP-44 decryption failed',
      );
    },
  };

  updateToken(newToken: string): void {
    this.token = newToken;
    this.cachedPubkey = null;
    console.log('[DivineJWTSigner] Token updated');
  }
}
