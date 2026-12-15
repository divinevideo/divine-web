import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NPool, NSecSigner, type NostrEvent, type NostrFilter, type NostrSigner } from '@nostrify/nostrify';
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';
import { ConstantBackoff } from 'websocket-ts';

import { AuthOnRefusalRelay } from '@/lib/authOnRefusalRelay';

const RELAY_URL = 'wss://relay.example';
const FIRST_CHALLENGE = 'challenge-from-connect';

type Frame = [string, ...unknown[]];

interface FakeRelayBehavior {
  /** Send a challenge as soon as the connection opens. */
  challengeOnConnect: boolean;
  /** Refuse reads from a connection that has not signed in. */
  protectedReads: boolean;
  /** The reason sent with a refusal. */
  refusal: string;
  /** Keep refusing even after a sign-in the relay accepted. */
  refuseAfterSignIn: boolean;
  /** Answer an AUTH with OK true; false answers OK false. */
  acceptSignIn: boolean;
  /** Answer an AUTH at all. */
  answerSignIn: boolean;
  /** Drop the first connection as soon as it receives an AUTH, before answering. */
  dropOnFirstSignIn: boolean;
  /** Send the same challenge string on every connection. */
  reuseChallenge: boolean;
  /** Wait this long before answering an AUTH, as a slow relay would. */
  signInAnswerDelayMs: number;
  events: NostrEvent[];
}

/**
 * A relay behind a fake WebSocket. Like the Divine relay with NIP-42 on, it
 * sends a challenge as soon as the connection opens, then answers each frame
 * the client sends. The real NRelay1 drives it, so these tests exercise the
 * relay library's actual frame handling rather than a stub of it.
 */
class FakeRelaySocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  static instances: FakeRelaySocket[] = [];
  static behavior: FakeRelayBehavior;

  readyState = 0;
  binaryType = 'blob';
  readonly sent: Frame[] = [];
  private signedIn = false;
  private challenge: string;

  constructor(readonly url: string) {
    super();
    FakeRelaySocket.instances.push(this);
    // Each connection gets its own challenge, as on the real relay.
    const connection = FakeRelaySocket.instances.length;
    this.challenge = connection === 1 || FakeRelaySocket.behavior.reuseChallenge
      ? FIRST_CHALLENGE
      : `challenge-from-connect-${connection}`;
    setTimeout(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
      if (FakeRelaySocket.behavior.challengeOnConnect) this.deliver(['AUTH', this.challenge]);
    }, 0);
  }

  send(data: string): void {
    const frame = JSON.parse(data) as Frame;
    this.sent.push(frame);
    setTimeout(() => this.respond(frame), 0);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.dispatchEvent(new Event('close')), 0);
  }

  /** Drop the connection from the relay's side, as a network failure would. */
  drop(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }

  /** Issue a new challenge on this connection. */
  rechallenge(challenge: string): void {
    this.signedIn = false;
    this.challenge = challenge;
    this.deliver(['AUTH', challenge]);
  }

  frames(type: string): Frame[] {
    return this.sent.filter((frame) => frame[0] === type);
  }

  private deliver(frame: Frame): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
  }

  private respond(frame: Frame): void {
    const behavior = FakeRelaySocket.behavior;
    if (frame[0] === 'REQ') {
      const [, subscriptionId] = frame as [string, string, ...NostrFilter[]];
      const refused = behavior.protectedReads && (!this.signedIn || behavior.refuseAfterSignIn);
      if (refused) {
        this.deliver(['CLOSED', subscriptionId, behavior.refusal]);
        return;
      }
      for (const event of behavior.events) this.deliver(['EVENT', subscriptionId, event]);
      this.deliver(['EOSE', subscriptionId]);
    }
    if (frame[0] === 'COUNT') {
      const [, subscriptionId] = frame as [string, string, ...NostrFilter[]];
      if (behavior.protectedReads && !this.signedIn) {
        this.deliver(['CLOSED', subscriptionId, behavior.refusal]);
        return;
      }
      this.deliver(['COUNT', subscriptionId, { count: behavior.events.length }]);
    }
    if (frame[0] === 'AUTH' && behavior.dropOnFirstSignIn && this === FakeRelaySocket.instances[0]) {
      this.drop();
      return;
    }
    if (frame[0] === 'AUTH' && behavior.answerSignIn) {
      const event = frame[1] as NostrEvent;
      const challengeTag = event.tags.find(([name]) => name === 'challenge')?.[1];
      const accepted = behavior.acceptSignIn && challengeTag === this.challenge;
      const answer = () => {
        if (accepted) this.signedIn = true;
        this.deliver(['OK', event.id, accepted, accepted ? '' : 'auth-required: sign-in refused']);
      };
      if (behavior.signInAnswerDelayMs) setTimeout(answer, behavior.signInAnswerDelayMs);
      else answer();
    }
  }
}

function createReader() {
  const secretKey = generateSecretKey();
  const inner = new NSecSigner(secretKey);
  const signEvent = vi.fn((template: Parameters<NostrSigner['signEvent']>[0]) => inner.signEvent(template));
  const signer: NostrSigner = { getPublicKey: () => inner.getPublicKey(), signEvent };
  return { pubkey: getPublicKey(secretKey), signer, signEvent };
}

function createInboxEvent(recipient: string): NostrEvent {
  return finalizeEvent(
    { kind: 1059, created_at: Math.floor(Date.now() / 1000), tags: [['p', recipient]], content: 'sealed' },
    generateSecretKey(),
  );
}

function inboxFilter(recipient: string): NostrFilter[] {
  return [{ kinds: [1059], '#p': [recipient], limit: 10 }];
}

function behave(overrides: Partial<FakeRelayBehavior>): void {
  FakeRelaySocket.behavior = {
    challengeOnConnect: true,
    protectedReads: true,
    refusal: 'auth-required: authentication required to read this event kind',
    refuseAfterSignIn: false,
    acceptSignIn: true,
    answerSignIn: true,
    dropOnFirstSignIn: false,
    reuseChallenge: false,
    signInAnswerDelayMs: 0,
    events: [],
    ...overrides,
  };
}

const opened: AuthOnRefusalRelay[] = [];

function openRelay(signer: NostrSigner | undefined, authTimeoutMs?: number): AuthOnRefusalRelay {
  const relay = new AuthOnRefusalRelay(RELAY_URL, { signer, authTimeoutMs, backoff: false, idleTimeout: false });
  opened.push(relay);
  return relay;
}

function socket(): FakeRelaySocket {
  return FakeRelaySocket.instances[0];
}

/**
 * How many sign-ins are still waiting for the relay's answer. A sign-in left
 * here after it ended changes nothing a caller would normally see; it only
 * swallows a later OK with the same id. So this reads the private field.
 */
function waitingSignIns(relay: AuthOnRefusalRelay): number {
  return (relay as unknown as { sentSignIns: Map<string, unknown> }).sentSignIns.size;
}

/** A signed event whose id reads as a different valid id each time. */
function withShiftingId(event: NostrEvent): NostrEvent {
  let reads = 0;
  return {
    ...event,
    get id() {
      reads += 1;
      return String(((reads - 1) % 9) + 1).repeat(64);
    },
  };
}

beforeEach(() => {
  FakeRelaySocket.instances = [];
  vi.stubGlobal('WebSocket', FakeRelaySocket);
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((relay) => relay.close()));
  vi.unstubAllGlobals();
});

describe('AuthOnRefusalRelay', () => {
  it('leaves the challenge unsigned while the relay serves the read', async () => {
    // With NIP-42 on and no protected kinds, the relay challenges every
    // connection but serves the inbox read anyway. Signing then costs a
    // signer round trip, or a prompt, for nothing.
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ protectedReads: false, events: [inboxEvent] });

    const events = await openRelay(reader.signer).query(inboxFilter(reader.pubkey));

    expect(events.map((event) => event.id)).toEqual([inboxEvent.id]);
    expect(reader.signEvent).not.toHaveBeenCalled();
    expect(socket().frames('AUTH')).toHaveLength(0);
  });

  it('signs the challenge after an auth-required refusal and sends the read again', async () => {
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ events: [inboxEvent] });

    const events = await openRelay(reader.signer).query(inboxFilter(reader.pubkey));

    expect(events.map((event) => event.id)).toEqual([inboxEvent.id]);
    const [[, authEvent]] = socket().frames('AUTH') as [[string, NostrEvent]];
    expect(socket().frames('AUTH')).toHaveLength(1);
    expect(authEvent.kind).toBe(22242);
    expect(authEvent.pubkey).toBe(reader.pubkey);
    expect(authEvent.tags).toEqual(
      expect.arrayContaining([
        ['relay', RELAY_URL],
        ['challenge', FIRST_CHALLENGE],
      ]),
    );
    expect(verifyEvent(authEvent)).toBe(true);
    const reads = socket().frames('REQ');
    expect(reads).toHaveLength(2);
    expect(reads[1][1]).toBe(reads[0][1]);
  });

  it('serves a pool read after signing in', async () => {
    // The DM inbox reads through an NPool, which listens on the relay's
    // subscription rather than calling its query.
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ events: [inboxEvent] });
    const pool = new NPool({
      open: () => openRelay(reader.signer),
      reqRouter: (filters) => new Map([[RELAY_URL, filters]]),
      eventRouter: () => [RELAY_URL],
    });

    const events = await pool.query(inboxFilter(reader.pubkey), {
      relays: [RELAY_URL],
      signal: AbortSignal.timeout(2000),
    });

    expect(events.map((event) => event.id)).toEqual([inboxEvent.id]);
  });

  it('sends the read again only once when the relay keeps refusing it', async () => {
    const reader = createReader();
    behave({ refuseAfterSignIn: true });

    const events = await openRelay(reader.signer).query(inboxFilter(reader.pubkey));

    expect(events).toEqual([]);
    expect(socket().frames('AUTH')).toHaveLength(1);
    expect(socket().frames('REQ')).toHaveLength(2);
  });

  it('ends a refused read without signing when there is no signer', async () => {
    behave({});

    const events = await openRelay(undefined).query(inboxFilter('a'.repeat(64)));

    expect(events).toEqual([]);
    expect(socket().frames('AUTH')).toHaveLength(0);
    expect(socket().frames('REQ')).toHaveLength(1);
  });

  it('ends a refused read without signing when the relay sent no challenge', async () => {
    const reader = createReader();
    behave({ challengeOnConnect: false });

    const events = await openRelay(reader.signer).query(inboxFilter(reader.pubkey));

    expect(events).toEqual([]);
    expect(reader.signEvent).not.toHaveBeenCalled();
    expect(socket().frames('REQ')).toHaveLength(1);
  });

  it('does not sign for a refusal other than auth-required', async () => {
    const reader = createReader();
    behave({ refusal: 'restricted: not authorized to read events for another pubkey' });

    const events = await openRelay(reader.signer).query(inboxFilter(reader.pubkey));

    expect(events).toEqual([]);
    expect(reader.signEvent).not.toHaveBeenCalled();
    expect(socket().frames('REQ')).toHaveLength(1);
  });

  it('ends the read when the signer refuses to sign', async () => {
    const reader = createReader();
    reader.signEvent.mockRejectedValueOnce(new Error('User rejected'));
    behave({});

    const events = await openRelay(reader.signer).query(inboxFilter(reader.pubkey));

    expect(events).toEqual([]);
    expect(socket().frames('AUTH')).toHaveLength(0);
    expect(socket().frames('REQ')).toHaveLength(1);
  });

  it('ends the read when the relay rejects the sign-in', async () => {
    const reader = createReader();
    behave({ acceptSignIn: false });

    const events = await openRelay(reader.signer).query(inboxFilter(reader.pubkey));

    expect(events).toEqual([]);
    expect(socket().frames('AUTH')).toHaveLength(1);
    expect(socket().frames('REQ')).toHaveLength(1);
  });

  it('stops waiting when the relay never answers the sign-in', async () => {
    const reader = createReader();
    behave({ answerSignIn: false });

    const events = await openRelay(reader.signer, 50).query(inboxFilter(reader.pubkey));

    expect(events).toEqual([]);
    expect(socket().frames('AUTH')).toHaveLength(1);
    expect(socket().frames('REQ')).toHaveLength(1);
  });

  it('stops waiting when the signer never answers', async () => {
    // A remote signer that never replies must not hold a refused read open
    // longer than the sign-in time limit.
    const reader = createReader();
    reader.signEvent.mockImplementationOnce(() => new Promise<NostrEvent>(() => {}));
    behave({});

    const events = await openRelay(reader.signer, 50).query(inboxFilter(reader.pubkey));

    expect(events).toEqual([]);
    expect(socket().frames('AUTH')).toHaveLength(0);
  });

  it('ends the read when the signer throws instead of rejecting', async () => {
    // A signer that throws synchronously must count as a refused sign-in,
    // not leave the read open with an unhandled rejection.
    const reader = createReader();
    reader.signEvent.mockImplementationOnce(() => {
      throw new Error('signer unavailable');
    });
    behave({});
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    try {
      const events = await openRelay(reader.signer, 5000).query(inboxFilter(reader.pubkey));
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(events).toEqual([]);
      expect(socket().frames('AUTH')).toHaveLength(0);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it.each([
    ['nothing', undefined],
    ['an object without an id', {}],
    ['an empty id', { id: '' }],
    ['a malformed id', { id: 'abc' }],
    ['an uppercase id', { id: 'A'.repeat(64) }],
  ])('ends the read at once when the signer resolves with %s instead of an event', async (_label, signed) => {
    // A broken remote signer can resolve with something that is not a signed
    // event, or with an id that is not 64 lowercase hex. That must count as a
    // refused sign-in at once: no AUTH whose answer NRelay1 could never pass
    // on, no wait for the time limit, and no unhandled rejection.
    const reader = createReader();
    reader.signEvent.mockResolvedValueOnce(signed as unknown as NostrEvent);
    behave({ answerSignIn: false });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    try {
      const started = Date.now();
      const events = await openRelay(reader.signer, 1000).query(inboxFilter(reader.pubkey));
      const elapsed = Date.now() - started;
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(events).toEqual([]);
      expect(elapsed).toBeLessThan(500);
      expect(socket().frames('AUTH')).toHaveLength(0);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('sends the AUTH with the id it checked, and waits for the answer to that id', async () => {
    // The relay answers an AUTH by its id. If the signer's event reads a
    // different id each time, the sign-in must still send one id and wait for
    // the answer to that same id, not time out waiting on another.
    const reader = createReader();
    const signEvent = reader.signEvent.getMockImplementation()!;
    reader.signEvent.mockImplementationOnce(async (template) => withShiftingId(await signEvent(template)));
    const inbox = createInboxEvent(reader.pubkey);
    behave({ events: [inbox] });

    const relay = openRelay(reader.signer, 1000);
    const started = Date.now();
    const events = await relay.query(inboxFilter(reader.pubkey));
    const elapsed = Date.now() - started;

    expect(events).toEqual([inbox]);
    expect(elapsed).toBeLessThan(500);
    const auths = socket().frames('AUTH');
    expect(auths).toHaveLength(1);
    expect((auths[0][1] as NostrEvent).id).toBe('1'.repeat(64));
    expect(waitingSignIns(relay)).toBe(0);
  });

  it('sends the id it checked even when the signer result serializes to another one', async () => {
    // A toJSON on the signer's result decides what JSON.stringify writes. The
    // AUTH must still carry the id the sign-in waits for, so the relay's
    // answer reaches it.
    const reader = createReader();
    const signEvent = reader.signEvent.getMockImplementation()!;
    let signed!: NostrEvent;
    reader.signEvent.mockImplementationOnce(async (template) => {
      signed = await signEvent(template);
      return { ...signed, toJSON: () => ({ ...signed, id: 'f'.repeat(64) }) };
    });
    const inbox = createInboxEvent(reader.pubkey);
    behave({ events: [inbox] });

    const relay = openRelay(reader.signer, 1000);
    const started = Date.now();
    const events = await relay.query(inboxFilter(reader.pubkey));
    const elapsed = Date.now() - started;

    expect(events).toEqual([inbox]);
    expect(elapsed).toBeLessThan(500);
    const auths = socket().frames('AUTH');
    expect(auths).toHaveLength(1);
    expect((auths[0][1] as NostrEvent).id).toBe(signed.id);
    expect(waitingSignIns(relay)).toBe(0);
  });

  it.each([
    ['reading its id throws', (_event: NostrEvent) => ({
      get id(): string {
        throw new Error('broken signer');
      },
    })],
    // Object.assign keeps the id getter, which a spread would read once. The
    // throwing toJSON sits on the tags, which the AUTH sends as they are.
    ['serializing it throws', (event: NostrEvent) => Object.assign(withShiftingId(event), {
      tags: Object.assign([...event.tags], {
        toJSON(): never {
          throw new Error('broken signer');
        },
      }),
    })],
  ])('ends the read at once and forgets the sign-in when %s', async (_label, breakEvent) => {
    // A broken remote signer's result can fail while the sign-in reads its id
    // or sends it. The read must end at once, and the sign-in must not stay
    // registered under any id once it has ended.
    const reader = createReader();
    const signEvent = reader.signEvent.getMockImplementation()!;
    reader.signEvent.mockImplementationOnce(
      async (template) => breakEvent(await signEvent(template)) as unknown as NostrEvent,
    );
    behave({ answerSignIn: false });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    try {
      const relay = openRelay(reader.signer, 1000);
      const started = Date.now();
      const events = await relay.query(inboxFilter(reader.pubkey));
      const elapsed = Date.now() - started;
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(events).toEqual([]);
      expect(elapsed).toBeLessThan(500);
      expect(socket().frames('AUTH')).toHaveLength(0);
      expect(waitingSignIns(relay)).toBe(0);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('forgets the sign-in when reading the signer result closes the relay', async () => {
    // Every field of the signer's result is read before the connection check,
    // so a getter that closes the relay while it is read leaves nothing
    // waiting for an answer that can never come.
    const reader = createReader();
    const signEvent = reader.signEvent.getMockImplementation()!;
    behave({ answerSignIn: false });
    const relay = openRelay(reader.signer, 1000);
    reader.signEvent.mockImplementationOnce(async (template) => {
      const signed = await signEvent(template);
      return Object.defineProperty({ ...signed }, 'kind', {
        enumerable: true,
        get() {
          void relay.close();
          return signed.kind;
        },
      });
    });

    // Closing the relay aborts the read in progress.
    await expect(relay.query(inboxFilter(reader.pubkey))).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(socket().frames('AUTH')).toHaveLength(0);
    expect(waitingSignIns(relay)).toBe(0);
  });

  it('does not send a signature that arrives after the time limit', async () => {
    const reader = createReader();
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const signEvent = reader.signEvent.getMockImplementation()!;
    reader.signEvent.mockImplementationOnce(async (template) => {
      await released;
      return signEvent(template);
    });
    behave({});

    const events = await openRelay(reader.signer, 30).query(inboxFilter(reader.pubkey));
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(events).toEqual([]);
    expect(socket().frames('AUTH')).toHaveLength(0);
  });

  it('does not sign for a refused count, which it cannot send again', async () => {
    const reader = createReader();
    behave({});

    await expect(openRelay(reader.signer).count(inboxFilter(reader.pubkey))).rejects.toThrow();

    expect(reader.signEvent).not.toHaveBeenCalled();
    expect(socket().frames('AUTH')).toHaveLength(0);
  });

  it('stops its sign-in timer when the connection closes', async () => {
    vi.useFakeTimers();
    try {
      const reader = createReader();
      reader.signEvent.mockImplementationOnce(() => new Promise<NostrEvent>(() => {}));
      behave({});
      const relay = new AuthOnRefusalRelay(RELAY_URL, {
        signer: reader.signer,
        backoff: false,
        idleTimeout: false,
      });
      const read = relay.query(inboxFilter(reader.pubkey)).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(10);
      expect(reader.signEvent).toHaveBeenCalled();

      const closing = relay.close();
      await vi.advanceTimersByTimeAsync(10);
      await closing;
      await read;

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('signs once for reads refused together', async () => {
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ events: [inboxEvent] });
    const relay = openRelay(reader.signer);

    const [first, second] = await Promise.all([
      relay.query(inboxFilter(reader.pubkey)),
      relay.query(inboxFilter(reader.pubkey)),
    ]);

    expect(first.map((event) => event.id)).toEqual([inboxEvent.id]);
    expect(second.map((event) => event.id)).toEqual([inboxEvent.id]);
    expect(reader.signEvent).toHaveBeenCalledTimes(1);
    expect(socket().frames('REQ')).toHaveLength(4);
  });

  it('signs a new challenge the relay sends on the same connection', async () => {
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ events: [inboxEvent] });
    const relay = openRelay(reader.signer);
    await relay.query(inboxFilter(reader.pubkey));

    socket().rechallenge('challenge-after-reconnect');
    const events = await relay.query(inboxFilter(reader.pubkey));

    expect(events.map((event) => event.id)).toEqual([inboxEvent.id]);
    const challenges = socket().frames('AUTH').map(
      ([, event]) => (event as NostrEvent).tags.find(([name]) => name === 'challenge')?.[1],
    );
    expect(challenges).toEqual([FIRST_CHALLENGE, 'challenge-after-reconnect']);
  });

  it('signs in again after a reconnect and keeps a live read going', async () => {
    // NRelay1 sends every open subscription again when it reconnects. The
    // relay refuses each one until the new connection signs in, so a read
    // already retried on the old connection must get another try.
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ events: [inboxEvent] });
    const relay = new AuthOnRefusalRelay(RELAY_URL, {
      signer: reader.signer,
      backoff: new ConstantBackoff(1),
      idleTimeout: false,
    });
    opened.push(relay);
    const received: string[] = [];
    const controller = new AbortController();
    const live = (async () => {
      for await (const msg of relay.req(inboxFilter(reader.pubkey), { signal: controller.signal })) {
        if (msg[0] === 'EVENT') received.push(msg[2].id);
      }
    })().catch(() => undefined);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    FakeRelaySocket.instances[0].drop();

    await vi.waitFor(() => expect(received).toEqual([inboxEvent.id, inboxEvent.id]));
    const [[, authEvent]] = FakeRelaySocket.instances[1].frames('AUTH') as [[string, NostrEvent]];
    expect(authEvent.tags).toContainEqual(['challenge', 'challenge-from-connect-2']);
    controller.abort();
    await live;
  });

  it('keeps a live read going when a reconnect overtakes a sign-in', async () => {
    // A sign-in started on the old connection finishes after the reconnect.
    // Its answer belongs to a dead connection and must not end the read the
    // new connection is already serving.
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const signEvent = reader.signEvent.getMockImplementation()!;
    reader.signEvent.mockImplementationOnce(async (template) => {
      await released;
      return signEvent(template);
    });
    behave({ events: [inboxEvent] });
    const relay = new AuthOnRefusalRelay(RELAY_URL, {
      signer: reader.signer,
      backoff: new ConstantBackoff(1),
      idleTimeout: false,
    });
    opened.push(relay);
    const received: string[] = [];
    let ended = false;
    const controller = new AbortController();
    const live = (async () => {
      for await (const msg of relay.req(inboxFilter(reader.pubkey), { signal: controller.signal })) {
        if (msg[0] === 'EVENT') received.push(msg[2].id);
      }
      ended = true;
    })().catch(() => undefined);
    await vi.waitFor(() => expect(reader.signEvent).toHaveBeenCalledTimes(1));

    FakeRelaySocket.instances[0].drop();
    await vi.waitFor(() => expect(received).toEqual([inboxEvent.id]));
    release();
    await vi.waitFor(() => expect(reader.signEvent).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(ended).toBe(false);
    // Only the new connection's own sign-in goes out on it.
    const challenges = FakeRelaySocket.instances[1].frames('AUTH').map(
      ([, event]) => (event as NostrEvent).tags.find(([name]) => name === 'challenge')?.[1],
    );
    expect(challenges).toEqual(['challenge-from-connect-2']);
    controller.abort();
    await live;
  });

  it('signs in on the new connection when the old one drops before answering the sign-in', async () => {
    // The connection drops after the AUTH is sent and before the relay's OK.
    // NRelay1 sends the read again on the new connection, which refuses it
    // until it signs in with its own challenge. The old sign-in later times
    // out and must neither end the read nor send it a third time.
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ events: [inboxEvent], dropOnFirstSignIn: true });
    const relay = new AuthOnRefusalRelay(RELAY_URL, {
      signer: reader.signer,
      authTimeoutMs: 100,
      backoff: new ConstantBackoff(1),
      idleTimeout: false,
    });
    opened.push(relay);
    const received: string[] = [];
    let ended = false;
    const controller = new AbortController();
    const live = (async () => {
      for await (const msg of relay.req(inboxFilter(reader.pubkey), { signal: controller.signal })) {
        if (msg[0] === 'EVENT') received.push(msg[2].id);
      }
      ended = true;
    })().catch(() => undefined);

    await vi.waitFor(() => expect(received).toEqual([inboxEvent.id]));
    const [[, authEvent]] = FakeRelaySocket.instances[1].frames('AUTH') as [[string, NostrEvent]];
    expect(authEvent.tags).toContainEqual(['challenge', 'challenge-from-connect-2']);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(ended).toBe(false);
    expect(FakeRelaySocket.instances[1].frames('REQ')).toHaveLength(2);
    controller.abort();
    await live;
  });

  it('signs in again after a reconnect even when the relay reuses its challenge', async () => {
    // A sign-in proves the identity to one connection. A relay that sends the
    // same challenge string on the next connection still needs a new AUTH.
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ events: [inboxEvent], reuseChallenge: true });
    const relay = new AuthOnRefusalRelay(RELAY_URL, {
      signer: reader.signer,
      backoff: new ConstantBackoff(1),
      idleTimeout: false,
    });
    opened.push(relay);
    const received: string[] = [];
    const controller = new AbortController();
    const live = (async () => {
      for await (const msg of relay.req(inboxFilter(reader.pubkey), { signal: controller.signal })) {
        if (msg[0] === 'EVENT') received.push(msg[2].id);
      }
    })().catch(() => undefined);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    FakeRelaySocket.instances[0].drop();

    await vi.waitFor(() => expect(received).toEqual([inboxEvent.id, inboxEvent.id]));
    expect(FakeRelaySocket.instances[1].frames('AUTH')).toHaveLength(1);
    controller.abort();
    await live;
  });

  it('keeps a refused read for the reconnect when its sign-in times out while the connection is down', async () => {
    // The connection drops after the AUTH is sent, and the sign-in times out
    // before the reconnect. The read belongs to the next connection now, so the
    // dead connection's failed sign-in must not end it.
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ events: [inboxEvent], dropOnFirstSignIn: true });
    const relay = new AuthOnRefusalRelay(RELAY_URL, {
      signer: reader.signer,
      authTimeoutMs: 100,
      backoff: new ConstantBackoff(250),
      idleTimeout: false,
    });
    opened.push(relay);
    const received: string[] = [];
    let ended = false;
    const controller = new AbortController();
    const live = (async () => {
      for await (const msg of relay.req(inboxFilter(reader.pubkey), { signal: controller.signal })) {
        if (msg[0] === 'EVENT') received.push(msg[2].id);
      }
      ended = true;
    })().catch(() => undefined);

    await vi.waitFor(() => expect(received).toEqual([inboxEvent.id]), { timeout: 2000 });

    expect(ended).toBe(false);
    const [[, authEvent]] = FakeRelaySocket.instances[1].frames('AUTH') as [[string, NostrEvent]];
    expect(authEvent.tags).toContainEqual(['challenge', 'challenge-from-connect-2']);
    controller.abort();
    await live;
  });

  it('keeps a refused read for the reconnect when its signature arrives while the connection is down', async () => {
    // The signer finishes after the connection drops and before the reconnect.
    // There is no connection to send the AUTH on, so the read must wait for
    // the next connection rather than end when the sign-in times out.
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const signEvent = reader.signEvent.getMockImplementation()!;
    reader.signEvent.mockImplementationOnce(async (template) => {
      await released;
      return signEvent(template);
    });
    behave({ events: [inboxEvent] });
    const relay = new AuthOnRefusalRelay(RELAY_URL, {
      signer: reader.signer,
      authTimeoutMs: 100,
      backoff: new ConstantBackoff(250),
      idleTimeout: false,
    });
    opened.push(relay);
    const received: string[] = [];
    let ended = false;
    const controller = new AbortController();
    const live = (async () => {
      for await (const msg of relay.req(inboxFilter(reader.pubkey), { signal: controller.signal })) {
        if (msg[0] === 'EVENT') received.push(msg[2].id);
      }
      ended = true;
    })().catch(() => undefined);
    await vi.waitFor(() => expect(reader.signEvent).toHaveBeenCalledTimes(1));

    FakeRelaySocket.instances[0].drop();
    release();

    await vi.waitFor(() => expect(received).toEqual([inboxEvent.id]), { timeout: 2000 });
    expect(ended).toBe(false);
    expect(FakeRelaySocket.instances[0].frames('AUTH')).toHaveLength(0);
    const [[, authEvent]] = FakeRelaySocket.instances[1].frames('AUTH') as [[string, NostrEvent]];
    expect(authEvent.tags).toContainEqual(['challenge', 'challenge-from-connect-2']);
    controller.abort();
    await live;
  });

  it('ends a sign-in at once when its signature arrives after the connection closed', async () => {
    // With no connection to send the AUTH on, the sign-in must end now rather
    // than leave its timer running to the time limit.
    vi.useFakeTimers();
    try {
      const reader = createReader();
      let release!: () => void;
      const released = new Promise<void>((resolve) => { release = resolve; });
      const signEvent = reader.signEvent.getMockImplementation()!;
      reader.signEvent.mockImplementationOnce(async (template) => {
        await released;
        return signEvent(template);
      });
      behave({});
      const relay = new AuthOnRefusalRelay(RELAY_URL, {
        signer: reader.signer,
        backoff: false,
        idleTimeout: false,
      });
      opened.push(relay);
      const controller = new AbortController();
      const read = relay.query(inboxFilter(reader.pubkey), { signal: controller.signal }).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(10);
      expect(reader.signEvent).toHaveBeenCalled();

      FakeRelaySocket.instances[0].drop();
      release();
      await vi.advanceTimersByTimeAsync(10);

      expect(vi.getTimerCount()).toBe(0);
      controller.abort();
      await read;
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets the new connection hear its sign-in answer when both sign-ins have the same event id', async () => {
    // A relay that reuses its challenge, signed within the same second, gives
    // the old and new connections' AUTH events the same id. The old
    // connection's sign-in must not take the new one's answer when its time
    // limit would have passed.
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    const signEvent = reader.signEvent.getMockImplementation()!;
    reader.signEvent.mockImplementation((template) => signEvent({ ...template, created_at: 1_700_000_000 }));
    behave({
      events: [inboxEvent],
      reuseChallenge: true,
      dropOnFirstSignIn: true,
      // Answer the new connection after the old sign-in's time limit would
      // have passed, and before the new one's.
      signInAnswerDelayMs: 250,
    });
    const relay = new AuthOnRefusalRelay(RELAY_URL, {
      signer: reader.signer,
      authTimeoutMs: 300,
      backoff: new ConstantBackoff(100),
      idleTimeout: false,
    });
    opened.push(relay);
    const received: string[] = [];
    let ended = false;
    const controller = new AbortController();
    const live = (async () => {
      for await (const msg of relay.req(inboxFilter(reader.pubkey), { signal: controller.signal })) {
        if (msg[0] === 'EVENT') received.push(msg[2].id);
      }
      ended = true;
    })().catch(() => undefined);

    await vi.waitFor(() => expect(received).toEqual([inboxEvent.id]), { timeout: 2000 });

    expect(ended).toBe(false);
    const [[, oldAuth]] = FakeRelaySocket.instances[0].frames('AUTH') as [[string, NostrEvent]];
    const [[, newAuth]] = FakeRelaySocket.instances[1].frames('AUTH') as [[string, NostrEvent]];
    expect(newAuth.id).toBe(oldAuth.id);
    controller.abort();
    await live;
  });

  it('does not sign the old connection challenge after a reconnect', async () => {
    const reader = createReader();
    const inboxEvent = createInboxEvent(reader.pubkey);
    behave({ events: [inboxEvent] });
    const relay = new AuthOnRefusalRelay(RELAY_URL, {
      signer: reader.signer,
      backoff: new ConstantBackoff(1),
      idleTimeout: false,
    });
    opened.push(relay);
    const received: string[] = [];
    let ended = false;
    const controller = new AbortController();
    const live = (async () => {
      for await (const msg of relay.req(inboxFilter(reader.pubkey), { signal: controller.signal })) {
        if (msg[0] === 'EVENT') received.push(msg[2].id);
      }
      ended = true;
    })().catch(() => undefined);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    FakeRelaySocket.behavior.challengeOnConnect = false;
    FakeRelaySocket.instances[0].drop();

    await vi.waitFor(() => expect(ended).toBe(true));
    expect(FakeRelaySocket.instances[1].frames('AUTH')).toHaveLength(0);
    expect(FakeRelaySocket.instances[1].frames('REQ')).toHaveLength(1);
    expect(reader.signEvent).toHaveBeenCalledTimes(1);
    controller.abort();
    await live;
  });

  it('does not send a read again after the caller abandons it during sign-in', async () => {
    const reader = createReader();
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const signEvent = reader.signEvent.getMockImplementation()!;
    reader.signEvent.mockImplementationOnce(async (template) => {
      await released;
      return signEvent(template);
    });
    behave({});
    const controller = new AbortController();

    const read = openRelay(reader.signer).query(inboxFilter(reader.pubkey), { signal: controller.signal });
    await vi.waitFor(() => expect(reader.signEvent).toHaveBeenCalled());
    controller.abort();
    await read.catch(() => undefined);
    release();
    await vi.waitFor(() => expect(socket().frames('AUTH')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(socket().frames('REQ')).toHaveLength(1);
  });
});
