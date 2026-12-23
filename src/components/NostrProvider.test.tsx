import { useContext } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { NostrContext } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import * as relayHealth from '@/lib/relayHealth';
import { AwaitableRelay } from '@/lib/relaySocket';
import NostrProvider from './NostrProvider';

const mocks = vi.hoisted(() => {
  const resetQueries = vi.fn();
  const relayInstances = new Map<string, { close: ReturnType<typeof vi.fn> }>();
  const openCounts = new Map<string, number>();
  // Messages the mocked NRelay1.req generator yields, in order.
  const reqScript: unknown[][] = [['EOSE']];
  const published: number[] = [];
  const publishedByUrl: Array<{ url: string; kind: number }> = [];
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

  return { appContext, relayInstances, openCounts, resetQueries, reqScript, published, publishedByUrl };
});

vi.mock('@nostrify/nostrify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nostrify/nostrify')>();

  class NRelay1 {
    close = vi.fn();
    send = vi.fn();
    socket = { readyState: 0, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    constructor(public url: string) {
      mocks.relayInstances.set(url, this);
      mocks.openCounts.set(url, (mocks.openCounts.get(url) ?? 0) + 1);
    }

    async *req() {
      for (const msg of mocks.reqScript) {
        yield msg;
      }
    }

    async event({ kind }: { kind: number }, _opts?: { signal?: AbortSignal }) {
      if (this.close.mock.calls.length) throw new Error('Relay is closed');
      mocks.published.push(kind);
      mocks.publishedByUrl.push({ url: this.url, kind });
    }
  }

  class NPool {
    relays = new Map<string, NRelay1>();

    constructor(
      private opts: {
        open: (url: string) => NRelay1;
        eventRouter?: (event: NostrEvent) => Promise<string[]> | string[];
      },
    ) {}

    relay(url: string) {
      let relay = this.relays.get(url);
      if (!relay) {
        relay = this.opts.open(url);
        this.relays.set(url, relay);
      }
      return relay;
    }

    async event(event: NostrEvent, opts?: { signal?: AbortSignal }) {
      const urls = (await this.opts.eventRouter?.(event)) ?? [];
      if (urls.length === 0) return;
      await Promise.any(urls.map((url) => this.relay(url).event(event, opts)));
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
    mocks.openCounts.clear();
    mocks.resetQueries.mockClear();
    mocks.published.length = 0;
    mocks.publishedByUrl.length = 0;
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
    vi.restoreAllMocks();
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

  it('keeps a disabled primary relay closed on non-list publishes and reopens it fresh when re-enabled', async () => {
    vi.useFakeTimers();
    let capturedNostr: { event: (event: NostrEvent) => Promise<void> } | undefined;
    function CaptureNostr() {
      const ctx = useContext(NostrContext);
      capturedNostr = ctx?.nostr as unknown as { event: (event: NostrEvent) => Promise<void> } | undefined;
      return null;
    }

    const { rerender } = render(
      <NostrProvider>
        <CaptureNostr />
      </NostrProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const firstRelay = mocks.relayInstances.get('wss://relay.divine.video');
    expect(firstRelay).toBeDefined();
    expect(mocks.openCounts.get('wss://relay.divine.video')).toBe(1);

    // Disable the primary preset relay
    mocks.appContext.config = {
      ...mocks.appContext.config,
      disabledPresetUrls: ['wss://relay.divine.video'],
    };
    rerender(
      <NostrProvider>
        <CaptureNostr />
      </NostrProvider>,
    );
    expect(firstRelay?.close).toHaveBeenCalledTimes(1);

    // Publishing a non-list event (kind 7 like) while disabled must NOT reopen
    // or publish to the disabled primary relay, while still reaching enabled relays.
    const likeEvent: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: 'b'.repeat(64),
      created_at: 1_700_000_000,
      kind: 7,
      tags: [],
      content: '+',
      sig: 'c'.repeat(128),
    };
    await capturedNostr!.event(likeEvent);
    expect(mocks.openCounts.get('wss://relay.divine.video')).toBe(1);
    expect(mocks.relayInstances.get('wss://relay.divine.video')).toBe(firstRelay);
    expect(mocks.publishedByUrl.some((p) => p.url === 'wss://relay.divine.video')).toBe(false);
    expect(mocks.publishedByUrl.some((p) => p.url === 'wss://relay.damus.io' && p.kind === 7)).toBe(true);

    // Re-enable the primary relay without reloading: opens a fresh connection
    mocks.appContext.config = {
      ...mocks.appContext.config,
      disabledPresetUrls: [],
    };
    rerender(
      <NostrProvider>
        <CaptureNostr />
      </NostrProvider>,
    );

    const reopenedRelay = mocks.relayInstances.get('wss://relay.divine.video') as unknown as {
      socket: { readyState: number };
      event: (event: { kind: number }) => Promise<void>;
    };
    expect(reopenedRelay).toBeDefined();
    expect(reopenedRelay).not.toBe(firstRelay);
    expect(mocks.openCounts.get('wss://relay.divine.video')).toBe(2);

    reopenedRelay.socket.readyState = WebSocket.OPEN;
    await reopenedRelay.event({ kind: 22236 });
    expect(mocks.publishedByUrl).toContainEqual({ url: 'wss://relay.divine.video', kind: 22236 });
  });

  it('reopens the selected view relay after re-enabling it outside the prewarm list', async () => {
    vi.spyOn(AwaitableRelay.prototype, 'waitUntilOpen').mockResolvedValue();
    const divineRelay = 'wss://relay.divine.video';
    const selectedRelay = 'wss://relay.damus.io';
    mocks.appContext.config = {
      ...mocks.appContext.config,
      relayUrl: selectedRelay,
      relayUrls: [divineRelay],
      disabledPresetUrls: [divineRelay],
    };
    let capturedNostr: { event: (event: NostrEvent) => Promise<void> } | undefined;
    function CaptureNostr() {
      const ctx = useContext(NostrContext);
      capturedNostr = ctx?.nostr as unknown as typeof capturedNostr;
      return null;
    }
    const element = () => <NostrProvider><CaptureNostr /></NostrProvider>;
    const { rerender } = render(element());
    const viewEvent: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: 'b'.repeat(64),
      created_at: 1_700_000_000,
      kind: 22236,
      tags: [],
      content: '',
      sig: 'c'.repeat(128),
    };
    await capturedNostr!.event(viewEvent);
    const firstRelay = mocks.relayInstances.get(selectedRelay);
    expect(firstRelay).toBeDefined();
    expect(mocks.openCounts.get(selectedRelay)).toBe(1);

    mocks.appContext.config = {
      ...mocks.appContext.config,
      disabledPresetUrls: [divineRelay, selectedRelay],
    };
    rerender(element());
    expect(firstRelay?.close).toHaveBeenCalledTimes(1);

    mocks.appContext.config = {
      ...mocks.appContext.config,
      disabledPresetUrls: [divineRelay],
    };
    rerender(element());
    expect(mocks.openCounts.get(selectedRelay)).toBe(1);
    await capturedNostr!.event(viewEvent);

    expect(mocks.relayInstances.get(selectedRelay)).not.toBe(firstRelay);
    expect(mocks.publishedByUrl.filter((event) => event.url === selectedRelay)).toHaveLength(2);
  });

  it('keeps routing publishes to a preset after it leaves the custom relay list', async () => {
    const primary = 'wss://relay.divine.video';
    const preset = 'wss://relay.damus.io';
    mocks.appContext.config = {
      ...mocks.appContext.config,
      relayUrls: [primary],
      customRelayUrls: [preset],
    };
    let nostr: { event: (event: NostrEvent) => Promise<void> } | undefined;
    function CaptureNostr() {
      nostr = useContext(NostrContext)?.nostr;
      return null;
    }
    const element = () => <NostrProvider><CaptureNostr /></NostrProvider>;
    const { rerender } = render(element());
    const reaction: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: 'b'.repeat(64),
      created_at: 1_700_000_000,
      kind: 7,
      tags: [],
      content: '+',
      sig: 'c'.repeat(128),
    };
    await nostr!.event(reaction);
    expect(mocks.publishedByUrl).toContainEqual({ url: preset, kind: 7 });
    mocks.publishedByUrl.length = 0;

    mocks.appContext.config = { ...mocks.appContext.config, customRelayUrls: [] };
    rerender(element());
    await nostr!.event(reaction);

    expect(mocks.publishedByUrl).toContainEqual({ url: preset, kind: 7 });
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

  it('drops a waiting view when an equivalent preset URL is disabled', async () => {
    vi.useFakeTimers();
    const relayUrl = 'wss://relay.divine.video/';
    mocks.appContext.config = { ...mocks.appContext.config, relayUrl, relayUrls: [relayUrl] };
    const nodes = <NostrProvider><div /></NostrProvider>;
    const { rerender } = render(nodes);
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const relay = mocks.relayInstances.get(relayUrl) as unknown as AwaitableRelay;
    let finishConnecting!: () => void;
    vi.spyOn(relay, 'waitUntilOpen').mockReturnValueOnce(new Promise<void>((resolve) => {
      finishConnecting = resolve;
    }));

    const view = relay.event({ kind: 22236 } as NostrEvent);
    mocks.appContext.config = {
      ...mocks.appContext.config,
      disabledPresetUrls: ['wss://relay.divine.video'],
    };
    rerender(<NostrProvider><div /></NostrProvider>);
    finishConnecting();

    await expect(view).rejects.toThrow(/disabled|closed/i);
    expect(relay.close).toHaveBeenCalledOnce();
    expect(mocks.published).toEqual([]);
  });

  it('does not send a view cancelled while yielding for an already open socket', async () => {
    vi.useFakeTimers();
    render(<NostrProvider><div /></NostrProvider>);
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const relay = mocks.relayInstances.get('wss://relay.divine.video') as unknown as {
      socket: { readyState: number };
      event: (event: { kind: number }, opts?: { signal?: AbortSignal }) => Promise<void>;
    };
    relay.socket.readyState = WebSocket.OPEN;
    const controller = new AbortController();

    const view = relay.event({ kind: 22236 }, { signal: controller.signal });
    controller.abort(new Error('cancelled before send'));

    await expect(view).rejects.toThrow('cancelled before send');
    expect(mocks.published).toEqual([]);
  });

});
