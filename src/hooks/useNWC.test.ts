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
      return { LN: MockLN, nwc: {} };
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

  describe('a payment that fails', () => {
    const connection = { connectionString: URI, isConnected: true };

    /** An SDK whose payment rejects with an error built from the SDK's own error classes. */
    async function sdkRejectingWith(build: (errors: typeof import('@getalby/sdk').nwc) => unknown) {
      const { nwc } = await vi.importActual<typeof import('@getalby/sdk')>('@getalby/sdk');
      const pay = vi.fn().mockRejectedValue(build(nwc));
      vi.doMock('@getalby/sdk', () => ({ nwc, LN: class { pay = pay; } }));
      return (await loadHook()).current.sendPayment(connection, 'lnbc1invoice');
    }

    it('is a definite failure when the wallet answers that it has too little', async () => {
      const payment = sdkRejectingWith((nwc) => new nwc.Nip47WalletError('not enough sats', 'INSUFFICIENT_BALANCE'));
      await expect(payment).rejects.toMatchObject({
        name: 'NwcPaymentError',
        outcome: 'failed',
        code: 'INSUFFICIENT_BALANCE',
        message: 'Insufficient balance in connected wallet.',
      });
    });

    it('is a definite failure when the wallet relay could not be reached at all', async () => {
      const payment = sdkRejectingWith((nwc) => new nwc.Nip47NetworkError('Failed to connect to wss://relay.example', 'OTHER'));
      await expect(payment).rejects.toMatchObject({ outcome: 'failed' });
    });

    it('leaves the outcome open when the wallet says the payment failed', async () => {
      const payment = sdkRejectingWith((nwc) => new nwc.Nip47WalletError('no route', 'PAYMENT_FAILED'));
      await expect(payment).rejects.toMatchObject({ outcome: 'unknown', code: 'PAYMENT_FAILED', message: 'Payment failed: no route' });
    });

    it('leaves the outcome open when no reply comes back', async () => {
      const payment = sdkRejectingWith((nwc) => new nwc.Nip47ReplyTimeoutError('reply timeout: event abc', 'INTERNAL'));
      await expect(payment).rejects.toMatchObject({ outcome: 'unknown', message: 'Payment timed out. Please try again.' });
    });

    it('leaves the outcome open for an error worded like a refusal', async () => {
      const payment = sdkRejectingWith(() => new Error('insufficient balance'));
      await expect(payment).rejects.toMatchObject({ outcome: 'unknown' });
    });

    it('leaves the outcome open when it gives up waiting, because the wallet may still pay', async () => {
      vi.useFakeTimers();
      vi.doMock('@getalby/sdk', () => ({ nwc: {}, LN: class { pay = () => new Promise(() => {}); } }));
      const result = await loadHook();
      const payment = result.current.sendPayment(connection, 'lnbc1invoice');
      const expectation = expect(payment).rejects.toMatchObject({ outcome: 'unknown', message: 'Payment timed out. Please try again.' });
      await vi.advanceTimersByTimeAsync(15000);
      await expectation;
    });

    it('is a definite failure when nothing could be sent: no usable connection string, or no wallet tools', async () => {
      const { nwc } = await vi.importActual<typeof import('@getalby/sdk')>('@getalby/sdk');
      const pay = vi.fn().mockResolvedValue({ preimage: '00' });
      vi.doMock('@getalby/sdk', () => ({ nwc, LN: class { pay = pay; } }));
      const result = await loadHook();
      for (const connectionString of ['', URI.replace(/&secret=.*/, ''), URI.replace(/relay=[^&]*&/, '')]) {
        await expect(result.current.sendPayment({ connectionString, isConnected: true }, 'lnbc1invoice'))
          .rejects.toMatchObject({ outcome: 'failed' });
      }
      expect(pay).not.toHaveBeenCalled();

      // Forms the SDK itself accepts are not turned away: no slashes, and a relay address with its own query.
      for (const connectionString of [
        URI.replace('nostr+walletconnect://', 'nostr+walletconnect:'),
        URI.replace('relay=wss%3A%2F%2Frelay.example', 'relay=wss://relay.example/?token=1'),
      ]) {
        await expect(result.current.sendPayment({ connectionString, isConnected: true }, 'lnbc1invoice'))
          .resolves.toEqual({ preimage: '00' });
      }

      vi.resetModules();
      vi.doMock('@getalby/sdk', failingSdkImport);
      const second = await loadHook();
      await expect(second.current.sendPayment(connection, 'lnbc1invoice'))
        .rejects.toMatchObject({ outcome: 'failed', message: 'Couldn\'t load the wallet tools' });
    });
  });

  describe('a payment its caller may still stop', () => {
    const connection = { connectionString: URI, isConnected: true };

    /** An SDK that loads only when the test says so, and records each payment request. */
    function mockSlowSdk() {
      const pay = vi.fn().mockResolvedValue({ preimage: 'preimage-123' });
      let finishLoad!: () => void;
      const loaded = new Promise((resolve) => {
        finishLoad = () => resolve({ nwc: {}, LN: class { pay = pay; } });
      });
      vi.doMock('@getalby/sdk', () => loaded);
      return { pay, finishLoad };
    }

    it('asks once the wallet tools have loaded, right before the request goes out', async () => {
      const { pay, finishLoad } = mockSlowSdk();
      const mayPay = vi.fn().mockResolvedValue(true);
      const result = await loadHook();

      const payment = result.current.sendPayment(connection, 'lnbc1invoice', { mayPay });
      await new Promise((resolve) => setTimeout(resolve, 0));
      // Still loading: an answer given now could be stale by the time it is sent.
      expect(mayPay).not.toHaveBeenCalled();
      finishLoad();

      await expect(payment).resolves.toEqual({ preimage: 'preimage-123' });
      expect(mayPay).toHaveBeenCalledTimes(1);
      expect(mayPay.mock.invocationCallOrder[0]).toBeLessThan(pay.mock.invocationCallOrder[0]);
    });

    it.each([
      ['answers no', () => Promise.resolve(false)],
      ['cannot answer', () => Promise.reject(new Error('check failed'))],
    ])('sends nothing when the caller %s, and fails as known not paid', async (_label, answer) => {
      const { pay, finishLoad } = mockSlowSdk();
      const result = await loadHook();
      finishLoad();

      await expect(result.current.sendPayment(connection, 'lnbc1invoice', { mayPay: answer }))
        .rejects.toMatchObject({ name: 'NwcPaymentError', outcome: 'failed' });
      expect(pay).not.toHaveBeenCalled();
    });
  });
});
