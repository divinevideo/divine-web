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

  it('fails a payment with a load message the zap toast can show as is', async () => {
    vi.doMock('@getalby/sdk', failingSdkImport);
    const result = await loadHook();

    await expect(
      result.current.sendPayment({ connectionString: URI, isConnected: true }, 'lnbc1invoice'),
    ).rejects.toThrow(/^Couldn't load the wallet tools$/);
  });
});
