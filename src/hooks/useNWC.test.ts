import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const toast = vi.fn();
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast }) }));

const URI = 'nostr+walletconnect://0000000000000000000000000000000000000000000000000000000000000001?relay=wss%3A%2F%2Frelay.example&secret=0000000000000000000000000000000000000000000000000000000000000002';

/** What a stale tab sees when a deploy has replaced the hashed SDK chunk it was built against. */
function failingSdkImport(): never {
  throw new TypeError('Failed to fetch dynamically imported module: https://divine.video/assets/index.modern-abc123.js');
}

async function loadHook() {
  const { useNWCInternal } = await import('./useNWC');
  return renderHook(() => useNWCInternal()).result;
}

function mockPendingSdk() {
  let finishLoad!: () => void;
  const pending = new Promise((resolve) => {
    finishLoad = () => resolve({ LN: class {} });
  });
  vi.doMock('@getalby/sdk', () => pending);
  return finishLoad;
}

describe('useNWC wallet SDK loading', () => {
  beforeEach(() => {
    vi.resetModules();
    toast.mockClear();
    localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.doUnmock('@getalby/sdk');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does not load @getalby/sdk until a connection or payment is invoked', async () => {
    let loadCount = 0;
    const pay = vi.fn().mockResolvedValue({ preimage: 'preimage-123' });
    const lnConstructor = vi.fn();

    vi.doMock('@getalby/sdk', () => {
      loadCount += 1;
      class MockLN {
        connectionString: string;
        constructor(connectionString: string) {
          lnConstructor(connectionString);
          this.connectionString = connectionString;
        }
        pay = pay;
      }
      return { LN: MockLN };
    });

    const result = await loadHook();
    expect(loadCount).toBe(0);

    let added = false;
    await act(async () => {
      added = await result.current.addConnection(URI, 'Test Wallet');
    });

    expect(added).toBe(true);
    expect(loadCount).toBe(1);
    expect(lnConstructor).toHaveBeenCalledWith(URI);

    const payment = await result.current.sendPayment(
      { connectionString: URI, isConnected: true },
      'lnbc1invoice',
    );
    expect(payment).toEqual({ preimage: 'preimage-123' });
    expect(pay).toHaveBeenCalledWith('lnbc1invoice');
  });

  it('connects a wallet once the SDK loads', async () => {
    vi.doMock('@getalby/sdk', () => ({ LN: class { constructor(public uri: string) {} } }));
    const result = await loadHook();

    let connected = false;
    await act(async () => { connected = await result.current.addConnection(URI, 'Test wallet'); });

    expect(connected).toBe(true);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Wallet connected.' }));
  });

  it('says the wallet tools failed to load, not that the wallet is unreachable', async () => {
    vi.doMock('@getalby/sdk', failingSdkImport);
    const result = await loadHook();

    let connected = true;
    await act(async () => { connected = await result.current.addConnection(URI); });

    expect(connected).toBe(false);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith({
      title: 'Wallet tools didn\'t load.',
      description: 'Check your connection and try again.',
      variant: 'destructive',
    });
  });

  it('gives up on an SDK load that never finishes', async () => {
    vi.useFakeTimers();
    vi.doMock('@getalby/sdk', () => new Promise(() => {}));
    const result = await loadHook();

    let connected: boolean | undefined;
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.addConnection(URI).then((value) => { connected = value; });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    await pending;

    expect(connected).toBe(false);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Wallet tools didn\'t load.' }));
  });

  it('keeps a wallet removed during SDK loading out of the persisted list', async () => {
    const existingUri = URI.replace(/2$/, '3');
    localStorage.setItem('nwc-connections', JSON.stringify([
      { connectionString: existingUri, isConnected: true },
    ]));
    localStorage.setItem('nwc-active-connection', JSON.stringify(existingUri));
    const finishLoad = mockPendingSdk();
    const result = await loadHook();

    let pending!: Promise<boolean>;
    act(() => { pending = result.current.addConnection(URI); });
    act(() => result.current.removeConnection(existingUri));

    await act(async () => {
      finishLoad();
      expect(await pending).toBe(true);
    });

    expect(result.current.connections.map((wallet) => wallet.connectionString)).toEqual([URI]);
    expect(JSON.parse(localStorage.getItem('nwc-connections') ?? '[]')).toEqual(result.current.connections);
    expect(result.current.activeConnection).toBe(URI);
  });

  it('preserves concurrent additions and only connects a given wallet once', async () => {
    const secondUri = URI.replace(/2$/, '3');
    const finishLoad = mockPendingSdk();
    const result = await loadHook();

    await act(async () => {
      const first = result.current.addConnection(URI);
      const second = result.current.addConnection(secondUri);
      const duplicate = result.current.addConnection(URI);
      finishLoad();
      expect(await Promise.all([first, second, duplicate])).toEqual([true, true, false]);
    });

    expect(result.current.connections.map((wallet) => wallet.connectionString)).toEqual([URI, secondUri]);
    expect(result.current.activeConnection).toBe(URI);
  });

  it('fails a payment with a load message the zap toast can show as is', async () => {
    vi.doMock('@getalby/sdk', failingSdkImport);
    const result = await loadHook();

    await expect(
      result.current.sendPayment({ connectionString: URI, isConnected: true }, 'lnbc1invoice'),
    ).rejects.toThrow(/^Couldn't load the wallet tools$/);
  });
});
