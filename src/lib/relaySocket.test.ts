// ABOUTME: Tests waiting for a relay connection, with the real relay client on a fake WebSocket
// ABOUTME: Pins that an event cancelled while disconnected is not sent once the connection is back

import type { NostrEvent } from '@nostrify/nostrify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebsocketEvent } from 'websocket-ts';

import { AwaitableRelay } from './relaySocket';

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static all: FakeWebSocket[] = [];
  readonly OPEN = 1;
  readyState = FakeWebSocket.CONNECTING;
  sent: unknown[][] = [];

  constructor() {
    super();
    FakeWebSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event('open'));
  }
  drop() {
    this.close();
    this.dispatchEvent(new Event('close'));
  }
}

const latest = () => FakeWebSocket.all[FakeWebSocket.all.length - 1];
const sentIds = () => FakeWebSocket.all.flatMap(({ sent }) => sent.map(([, event]) => (event as NostrEvent).id));

describe('AwaitableRelay', () => {
  let relay: AwaitableRelay;

  beforeEach(() => {
    FakeWebSocket.all = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    relay = new AwaitableRelay('wss://relay.example', { idleTimeout: false });
  });
  afterEach(() => {
    void relay.close();
    vi.unstubAllGlobals();
  });

  async function publish(id: string, signal: AbortSignal) {
    const event = { id, kind: 22236, pubkey: 'p', content: '', tags: [], created_at: 1, sig: 's' };
    await relay.waitUntilOpen(signal);
    void relay.event(event, { signal }).catch(() => {});
  }

  it('sends only what is still wanted when the connection opens', async () => {
    const cancelled = new AbortController();
    const given = ['a', 'b', 'c'].map((id) => publish(id, cancelled.signal));
    const wanted = publish('d', new AbortController().signal);
    const reason = new Error('too late');
    cancelled.abort(reason);
    for (const result of given) await expect(result).rejects.toBe(reason);
    expect(sentIds()).toEqual([]);

    latest().open();
    await wanted;
    expect(sentIds()).toEqual(['d']);
  });

  it('does not send when cancelled at the moment the connection opens', async () => {
    const controller = new AbortController();
    const result = publish('a', controller.signal);
    latest().open();
    controller.abort();
    await expect(result).rejects.toThrow();
    expect(sentIds()).toEqual([]);
  });

  it('reconnects when the connection was dropped while nothing used it', async () => {
    latest().open();
    latest().drop(); // with no subscription, the client leaves it closed
    expect(FakeWebSocket.all).toHaveLength(1);

    const result = publish('a', new AbortController().signal);
    expect(FakeWebSocket.all).toHaveLength(2);
    latest().open();
    await result;
    expect(sentIds()).toEqual(['a']);
  });

  it('keeps waiting on the replacement if the opening socket drops', async () => {
    const controller = new AbortController();
    const result = publish('a', controller.signal);
    void result.catch(() => {});

    latest().drop();
    const like = relay.event({
      id: 'like', kind: 7, pubkey: 'p', content: '+', tags: [], created_at: 1, sig: 's',
    }, { signal: controller.signal });
    void like.catch(() => {});
    latest().open();

    try {
      await vi.waitFor(() => expect(sentIds()).toContain('a'));
      await result;
    } finally {
      controller.abort();
    }
  });

  it('does not wake new sockets on repeated opening failures', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const result = relay.waitUntilOpen(controller.signal);
    void result.catch(() => {});
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        latest().drop();
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(FakeWebSocket.all).toHaveLength(1);
    } finally {
      controller.abort();
      vi.useRealTimers();
    }
  });

  it('registers a one-shot open listener and removes the same registration on abort', async () => {
    const controller = new AbortController();
    const on = vi.spyOn(relay.socket, 'addEventListener');
    const off = vi.spyOn(relay.socket, 'removeEventListener');
    const waiting = relay.waitUntilOpen(controller.signal);

    controller.abort();
    await expect(waiting).rejects.toThrow();
    expect(on).toHaveBeenCalledWith(WebsocketEvent.open, expect.any(Function), { once: true });
    const [event, listener, options] = on.mock.calls[0];
    expect(off).toHaveBeenCalledWith(event, listener, options);
  });

  it('rejects immediately when waiting on a relay that is already closed', async () => {
    expect(relay.isClosed).toBe(false);
    await relay.close();
    expect(relay.isClosed).toBe(true);
    const beforeCount = FakeWebSocket.all.length;

    await expect(relay.waitUntilOpen(new AbortController().signal)).rejects.toThrow(/closed/i);
    expect(FakeWebSocket.all).toHaveLength(beforeCount);
  });

  it('rejects immediately if the relay is closed while waiting for the socket to open', async () => {
    const waiting = expect(relay.waitUntilOpen(new AbortController().signal)).rejects.toThrow(/closed/i);
    const closing = relay.close();
    latest().dispatchEvent(new Event('close'));
    await closing;
    await waiting;
  });
});
