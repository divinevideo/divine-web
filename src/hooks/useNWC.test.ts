import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdkMocks = vi.hoisted(() => ({
  loadCount: 0,
  pay: vi.fn(),
  lnConstructor: vi.fn(),
}));

vi.mock('@getalby/sdk', () => {
  sdkMocks.loadCount += 1;
  class MockLN {
    connectionString: string;
    constructor(connectionString: string) {
      sdkMocks.lnConstructor(connectionString);
      this.connectionString = connectionString;
    }
    pay = sdkMocks.pay;
  }
  return { LN: MockLN };
});

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

import { useNWCInternal } from './useNWC';

describe('useNWCInternal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it('does not load @getalby/sdk until a connection or payment is invoked', async () => {
    sdkMocks.pay.mockResolvedValue({ preimage: 'preimage-123' });

    const { result } = renderHook(() => useNWCInternal());
    expect(sdkMocks.loadCount).toBe(0);

    const uri = 'nostr+walletconnect://pubkey?relay=wss://relay.example&secret=123';
    let added = false;
    await act(async () => {
      added = await result.current.addConnection(uri, 'Test Wallet');
    });

    expect(added).toBe(true);
    expect(sdkMocks.loadCount).toBe(1);
    expect(sdkMocks.lnConstructor).toHaveBeenCalledWith(uri);

    const payment = await result.current.sendPayment(
      { connectionString: uri, isConnected: true },
      'lnbc1invoice',
    );
    expect(payment).toEqual({ preimage: 'preimage-123' });
    expect(sdkMocks.pay).toHaveBeenCalledWith('lnbc1invoice');
  });
});
