// ABOUTME: A relay connection that answers a NIP-42 challenge only after the relay refuses a read
// ABOUTME: It keeps the challenge, signs it on an auth-required refusal, and sends the refused read again once

import {
  NRelay1,
  NSchema,
  type NRelay1Opts,
  type NostrClientREQ,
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
  /** How long a sign-in may take, signing and the relay's answer together, before it counts as failed. */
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
 * signer, signing fails, the relay rejects the sign-in, the sign-in takes
 * longer than `authTimeoutMs`, or the caller has already closed the read, the
 * refusal reaches the caller as before. A refused COUNT is passed on without
 * signing, since there is no held subscription to send again.
 *
 * The challenge, the sign-in, and the one retry each read gets all belong to
 * one connection. When NRelay1 reconnects, it sends every open read again,
 * the relay challenges the new connection, and each read can sign in once
 * more. A sign-in that ends after its connection has closed, even while
 * NRelay1 is still waiting to reconnect, leaves the read for the next one.
 */
export class AuthOnRefusalRelay extends NRelay1 {
  private readonly relayUrl: string;
  private readonly signer?: NostrSigner;
  private readonly authTimeoutMs: number;
  private connection?: WebSocket;
  private challenge?: string;
  private signIn?: { challenge: string; accepted: Promise<boolean> };
  /** Sign-ins still running, so close() or a new connection can end them. */
  private readonly openSignIns = new Set<(accepted: boolean) => void>();
  /** Sign-ins waiting for the relay's OK, by AUTH event id. */
  private readonly sentSignIns = new Map<string, (accepted: boolean) => void>();
  /**
   * Reads already sent again after a sign-in, keyed by the REQ NRelay1 holds
   * while the read is open, so a closed read drops out on its own.
   */
  private retriedReads = new WeakSet<NostrClientREQ>();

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
        const settle = this.sentSignIns.get(msg[1]);
        if (settle) {
          settle(msg[2]);
          return;
        }
        break;
      }
      case 'CLOSED': {
        const read = this.retryableRead(msg);
        if (read) {
          void this.retryAfterSignIn(msg, read);
          return;
        }
        break;
      }
    }
    super.receive(msg);
  }

  override async close(): Promise<void> {
    for (const settle of [...this.openSignIns]) settle(false);
    await super.close();
  }

  private noticeNewConnection(): void {
    const current = this.socket.underlyingWebsocket;
    if (current === this.connection) return;
    // End the old connection's sign-ins before this one can start its own.
    // Their timers would otherwise keep running, and with a reused challenge
    // signed in the same second, an AUTH here has the same id as an old one.
    for (const settle of [...this.openSignIns]) settle(false);
    this.connection = current;
    this.challenge = undefined;
    this.signIn = undefined;
    this.retriedReads = new WeakSet();
  }

  /**
   * Whether a connection is still the one in use, and still open. While
   * NRelay1 waits out its reconnect delay, the closed connection is still the
   * one in use.
   */
  private isOpen(connection: WebSocket | undefined): boolean {
    return connection === this.socket.underlyingWebsocket && connection.readyState === WebSocket.OPEN;
  }

  /**
   * The open read a refusal can be retried for: an `auth-required` refusal of
   * a subscription the caller still holds and that has not been retried on
   * this connection. A refused COUNT is not a held subscription, so it is
   * never retried and costs no signature.
   */
  private retryableRead([, subscriptionId, reason]: NostrRelayCLOSED): NostrClientREQ | undefined {
    if (!reason.startsWith('auth-required:')) return undefined;
    const read = this.subscriptions.find(([, id]) => id === subscriptionId);
    return read && !this.retriedReads.has(read) ? read : undefined;
  }

  private async retryAfterSignIn(closed: NostrRelayCLOSED, read: NostrClientREQ): Promise<void> {
    const connection = this.connection;
    this.retriedReads.add(read);
    const accepted = await this.signInOnce();
    // The connection is gone. NRelay1 sends the read again on the next one, or
    // has already, so the dead connection's sign-in must not end it.
    if (!this.isOpen(connection)) return;
    if (accepted && this.subscriptions.includes(read)) {
      this.send(read);
      return;
    }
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

  private signInWith(signer: NostrSigner, challenge: string): Promise<boolean> {
    const connection = this.socket.underlyingWebsocket;
    return new Promise<boolean>((resolve) => {
      let authEventId: string | undefined;
      const settle = (accepted: boolean) => {
        clearTimeout(timeout);
        this.openSignIns.delete(settle);
        if (authEventId) this.sentSignIns.delete(authEventId);
        resolve(accepted);
      };
      const timeout = setTimeout(() => settle(false), this.authTimeoutMs);
      this.openSignIns.add(settle);
      // Started inside then(), and caught after the send, so a signer that
      // throws or rejects, or a result that fails to read or to send, counts
      // as a refusal.
      Promise.resolve()
        .then(() => signer.signEvent(nip42.makeAuthEvent(this.relayUrl, challenge)))
        .then((event: NostrEvent | undefined) => {
          // Timed out or closed while the signer was busy.
          if (!this.openSignIns.has(settle)) return;
          // The relay answers an AUTH by its id, and NRelay1 drops any OK whose
          // id is not 64 lowercase hex. Without such an id the sign-in could
          // only wait out its time limit. The id is read once, so the AUTH
          // sent, the answer waited for, and the cleanup all use the same one.
          const id = NSchema.id().safeParse(event?.id);
          if (!event || !id.success) {
            settle(false);
            return;
          }
          // Built field by field, not copied, so nothing else on the signer's
          // result, such as its own toJSON, can put another id on the wire.
          const { kind, created_at, tags, content, pubkey, sig } = event;
          const auth: NostrEvent = { kind, created_at, tags, content, pubkey, id: id.data, sig };
          // Signed for a connection that has since closed or been replaced.
          // Checked after the result's fields are read, since a read can run
          // code that closes it. Reads while the AUTH is serialized come after
          // registration, so settle still cleans them up.
          if (!this.isOpen(connection)) {
            settle(false);
            return;
          }
          authEventId = id.data;
          this.sentSignIns.set(id.data, settle);
          this.send(['AUTH', auth]);
        })
        .catch(() => settle(false));
    });
  }
}
