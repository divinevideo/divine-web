// ABOUTME: A relay connection that answers a NIP-42 challenge only after the relay refuses a read
// ABOUTME: It keeps the challenge, signs it on an auth-required refusal, and sends the refused read again once

import {
  NRelay1,
  type NRelay1Opts,
  type NostrEvent,
  type NostrRelayCLOSED,
  type NostrRelayMsg,
  type NostrSigner,
} from '@nostrify/nostrify';
import { nip42 } from 'nostr-tools';

const DEFAULT_AUTH_TIMEOUT_MS = 10_000;

export interface AuthOnRefusalRelayOpts extends Omit<NRelay1Opts, 'auth'> {
  /** Signs the relay's challenge when a read is refused. Without one, a refused read just ends. */
  signer?: NostrSigner;
  /** How long to wait for the relay to accept a sign-in before giving up on it. */
  authTimeoutMs?: number;
}

/**
 * An {@link NRelay1} that signs in with NIP-42 only when the relay asks for it.
 *
 * NRelay1 given an `auth` callback signs every challenge the moment it
 * arrives. A relay that challenges every connection, as the Divine relay does
 * with NIP-42 on, then costs one signature per connection even when every
 * read is served without it: a remote-signer round trip, or a browser
 * extension prompt. It is also too late to help a read the relay refuses,
 * because NRelay1 sends its subscriptions as the socket opens, before the
 * challenge arrives, and never sends a refused one again.
 *
 * This connection keeps the challenge unanswered. When the relay closes a
 * read with `auth-required:`, it signs the challenge, waits for the relay to
 * accept the sign-in, and sends the same subscription again, once. One
 * sign-in serves every read refused under the same challenge. If there is no
 * signer, signing fails, the relay rejects the sign-in, or the caller has
 * already closed the read, the refusal reaches the caller as before.
 *
 * The challenge, the sign-in, and the one retry each read gets all belong to
 * one connection. When NRelay1 reconnects, it sends every open read again,
 * the relay challenges the new connection, and each read can sign in once
 * more. A sign-in still pending from the old connection is ignored.
 */
export class AuthOnRefusalRelay extends NRelay1 {
  private readonly relayUrl: string;
  private readonly signer?: NostrSigner;
  private readonly authTimeoutMs: number;
  private connection?: WebSocket;
  private challenge?: string;
  private signIn?: { challenge: string; accepted: Promise<boolean> };
  private readonly pendingSignIns = new Map<string, (accepted: boolean) => void>();
  private readonly retriedReads = new Set<string>();

  constructor(
    url: string,
    { signer, authTimeoutMs = DEFAULT_AUTH_TIMEOUT_MS, ...opts }: AuthOnRefusalRelayOpts = {},
  ) {
    super(url, opts);
    this.relayUrl = url;
    this.signer = signer;
    this.authTimeoutMs = authTimeoutMs;
  }

  protected override receive(msg: NostrRelayMsg): void {
    this.noticeNewConnection();
    switch (msg[0]) {
      case 'AUTH':
        this.challenge = msg[1];
        return;
      case 'OK': {
        const settle = this.pendingSignIns.get(msg[1]);
        if (settle) {
          settle(msg[2]);
          return;
        }
        break;
      }
      case 'CLOSED':
        if (this.canRetry(msg)) {
          void this.retryAfterSignIn(msg);
          return;
        }
        this.retriedReads.delete(msg[1]);
        break;
    }
    super.receive(msg);
  }

  private noticeNewConnection(): void {
    const current = this.socket.underlyingWebsocket;
    if (current === this.connection) return;
    this.connection = current;
    this.challenge = undefined;
    this.retriedReads.clear();
  }

  private canRetry([, subscriptionId, reason]: NostrRelayCLOSED): boolean {
    return reason.startsWith('auth-required:') && !this.retriedReads.has(subscriptionId);
  }

  private async retryAfterSignIn(closed: NostrRelayCLOSED): Promise<void> {
    const [, subscriptionId] = closed;
    const connection = this.connection;
    this.retriedReads.add(subscriptionId);
    const accepted = await this.signInOnce();
    // A reconnect has already sent the read again on the new connection.
    if (this.socket.underlyingWebsocket !== connection) return;
    const read = this.subscriptions.find(([, id]) => id === subscriptionId);
    if (accepted && read) {
      this.send(read);
      return;
    }
    this.retriedReads.delete(subscriptionId);
    super.receive(closed);
  }

  private signInOnce(): Promise<boolean> {
    const { challenge, signer } = this;
    if (!challenge || !signer) return Promise.resolve(false);
    if (this.signIn?.challenge !== challenge) {
      this.signIn = { challenge, accepted: this.signInWith(signer, challenge) };
    }
    return this.signIn.accepted;
  }

  private async signInWith(signer: NostrSigner, challenge: string): Promise<boolean> {
    let event: NostrEvent;
    try {
      event = await signer.signEvent(nip42.makeAuthEvent(this.relayUrl, challenge));
    } catch {
      return false;
    }
    return new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => settle(false), this.authTimeoutMs);
      const settle = (accepted: boolean) => {
        clearTimeout(timeout);
        this.pendingSignIns.delete(event.id);
        resolve(accepted);
      };
      this.pendingSignIns.set(event.id, settle);
      this.send(['AUTH', event]);
    });
  }
}
