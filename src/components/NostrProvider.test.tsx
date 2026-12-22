import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import * as relayHealth from '@/lib/relayHealth';
import NostrProvider from './NostrProvider';

const mocks = vi.hoisted(() => {
  const resetQueries = vi.fn();
  const relayInstances = new Map<string, { close: ReturnType<typeof vi.fn> }>();
  // Messages the mocked NRelay1.req generator yields, in order.
  const reqScript: unknown[][] = [['EOSE']];
  const published: number[] = [];
  const appContext = {
    config: {
      theme: 'system',
      relayUrl: 'wss://relay.divine.video',
      relayUrls: ['wss://relay.divine.video', 'wss://relay.damus.io'],
      customRelayUrls: ['wss://custom.example'],
      disabledPresetUrls: [] as string[],
    },
    presetRelays: [
      { name: 'DVines', url: 'wss://relay.divine.video' },
      { name: 'Damus', url: 'wss://relay.damus.io' },
    ],
  };

  return { appContext, relayInstances, resetQueries, reqScript, published };
});

vi.mock('@nostrify/nostrify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nostrify/nostrify')>();

  class NRelay1 {
    close = vi.fn();
    send = vi.fn();
    socket = { readyState: 0, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    constructor(public url: string) {
      mocks.relayInstances.set(url, this);
    }

    async *req() {
      for (const msg of mocks.reqScript) {
        yield msg;
      }
    }

    async event({ kind }: { kind: number }) {
      mocks.published.push(kind);
    }
  }

  class NPool {
    relays = new Map<string, NRelay1>();

    constructor(private opts: { open: (url: string) => NRelay1 }) {}

    relay(url: string) {
      let relay = this.relays.get(url);
      if (!relay) {
        relay = this.opts.open(url);
        this.relays.set(url, relay);
      }
      return relay;
    }
  }

  return { ...actual, NPool, NRelay1 };
});

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => mocks.appContext,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ resetQueries: mocks.resetQueries }),
}));

describe('NostrProvider', () => {
  beforeEach(() => {
    mocks.relayInstances.clear();
    mocks.resetQueries.mockClear();
    mocks.published.length = 0;
    mocks.reqScript.length = 0;
    mocks.reqScript.push(['EOSE']);
    relayHealth.reset();
    mocks.appContext.config = {
      theme: 'system',
      relayUrl: 'wss://relay.divine.video',
      relayUrls: ['wss://relay.divine.video', 'wss://relay.damus.io'],
      customRelayUrls: ['wss://custom.example'],
      disabledPresetUrls: [],
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders without error when relayHealth is wired up', () => {
    const { getByTestId } = render(
      <NostrProvider>
        <div data-testid="child" />
      </NostrProvider>,
    );
    expect(getByTestId('child')).toBeInTheDocument();
  });

  it('defers WebSocket pre-warming until idle and cleans up on unmount', () => {
    vi.useFakeTimers();

    const { unmount } = render(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );

    // Must not open sockets synchronously during initial render
    expect(mocks.relayInstances.size).toBe(0);

    // Unmounting before idle cancels pre-warming
    unmount();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(mocks.relayInstances.size).toBe(0);

    // Mounted instance pre-warms after idle timeout
    render(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );
    expect(mocks.relayInstances.size).toBe(0);

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(mocks.relayInstances.has('wss://relay.divine.video')).toBe(true);
    expect(mocks.relayInstances.has('wss://relay.damus.io')).toBe(true);
    expect(mocks.relayInstances.has('wss://custom.example')).toBe(true);
  });

  it('uses requestIdleCallback when available and cancels it on unmount', () => {
    let scheduledCb: IdleRequestCallback | null = null;
    const requestIdleCallbackMock = vi.fn((cb: IdleRequestCallback) => {
      scheduledCb = cb;
      return 42;
    });
    const cancelIdleCallbackMock = vi.fn();
    vi.stubGlobal('requestIdleCallback', requestIdleCallbackMock);
    vi.stubGlobal('cancelIdleCallback', cancelIdleCallbackMock);

    const { unmount } = render(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );

    expect(requestIdleCallbackMock).toHaveBeenCalledTimes(1);
    expect(mocks.relayInstances.size).toBe(0);

    unmount();
    expect(cancelIdleCallbackMock).toHaveBeenCalledWith(42);

    // Now render again and run the idle callback
    render(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );
    expect(mocks.relayInstances.size).toBe(0);
    act(() => {
      scheduledCb?.({ didTimeout: false, timeRemaining: () => 50 });
    });
    expect(mocks.relayInstances.has('wss://relay.divine.video')).toBe(true);
  });

  it('closes newly disabled preset relay sockets and resets cached queries', () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const damusRelay = mocks.relayInstances.get('wss://relay.damus.io');
    expect(damusRelay).toBeDefined();

    mocks.appContext.config = {
      ...mocks.appContext.config,
      disabledPresetUrls: ['wss://relay.damus.io'],
    };
    rerender(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );

    expect(damusRelay?.close).toHaveBeenCalledTimes(1);
    expect(mocks.resetQueries).toHaveBeenCalledTimes(1);
  });

  it('evicts a closed relay from the pool so re-enabling it opens a fresh connection', async () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const firstRelay = mocks.relayInstances.get('wss://relay.divine.video');
    expect(firstRelay).toBeDefined();

    // Disable the relay
    mocks.appContext.config = {
      ...mocks.appContext.config,
      disabledPresetUrls: ['wss://relay.divine.video'],
    };
    rerender(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );
    expect(firstRelay?.close).toHaveBeenCalledTimes(1);

    // Re-enable the relay without reloading
    mocks.appContext.config = {
      ...mocks.appContext.config,
      disabledPresetUrls: [],
    };
    rerender(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );

    const reopenedRelay = mocks.relayInstances.get('wss://relay.divine.video') as unknown as {
      socket: { readyState: number };
      event: (event: { kind: number }) => Promise<void>;
    };
    expect(reopenedRelay).toBeDefined();
    expect(reopenedRelay).not.toBe(firstRelay);

    reopenedRelay.socket.readyState = WebSocket.OPEN;
    await reopenedRelay.event({ kind: 22236 });
    expect(mocks.published).toEqual([22236]);
  });

  it('exposes pickTopN with the expected arity for the integration', () => {
    // The router passes (urls, n, kind?) to pickTopN. Verify the export
    // accepts this signature by calling it directly.
    const result = relayHealth.pickTopN(
      ['wss://relay.divine.video', 'wss://relay.damus.io'],
      2,
      34236,
    );
    expect(Array.isArray(result)).toBe(true);
  });

  it('scores a first-message EOSE as a healthy empty result, not an error', async () => {
    vi.useFakeTimers();
    render(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const relay = mocks.relayInstances.get('wss://relay.divine.video');
    expect(relay).toBeDefined();

    // The provider wraps relay.req with health instrumentation at open()
    // time. The mock yields a first-message EOSE: "I have no matching
    // events" — a healthy response. Empty result ≠ failure, so this must
    // bump successCount, never errorCount.
    const instrumented = relay as unknown as {
      req: (filters: unknown[]) => AsyncGenerator<unknown[]>;
    };
    for await (const _msg of instrumented.req([{ kinds: [0] }])) {
      // drain the generator
    }

    const snap = relayHealth.snapshot().find((s) => s.url === 'wss://relay.divine.video');
    expect(snap?.successCount).toBe(1);
    expect(snap?.errorCount ?? 0).toBe(0);
  });

  it('scores a first-message CLOSED as an error', async () => {
    vi.useFakeTimers();
    mocks.reqScript.length = 0;
    mocks.reqScript.push(['CLOSED', 'sub-id', 'error: rejected']);
    render(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const relay = mocks.relayInstances.get('wss://relay.divine.video');
    const instrumented = relay as unknown as {
      req: (filters: unknown[]) => AsyncGenerator<unknown[]>;
    };
    for await (const _msg of instrumented.req([{ kinds: [0] }])) {
      // drain the generator
    }

    const snap = relayHealth.snapshot().find((s) => s.url === 'wss://relay.divine.video');
    expect(snap?.errorCount).toBe(1);
    expect(snap?.successCount ?? 0).toBe(0);
  });

  it('keeps a view event out of the send buffer while disconnected, but not a like', async () => {
    vi.useFakeTimers();
    render(
      <NostrProvider>
        <div />
      </NostrProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const relay = mocks.relayInstances.get('wss://relay.divine.video') as unknown as {
      event: (event: { kind: number }, opts?: { signal?: AbortSignal }) => Promise<void>;
    };
    const controller = new AbortController();

    const view = relay.event({ kind: 22236 }, { signal: controller.signal });
    await relay.event({ kind: 7 });
    controller.abort(new Error('too late'));

    await expect(view).rejects.toThrow('too late');
    expect(mocks.published).toEqual([7]);
  });
});
