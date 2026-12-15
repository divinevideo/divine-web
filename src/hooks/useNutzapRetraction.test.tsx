import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useNutzapRetraction } from './useNutzapRetraction';

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32) as string | null,
  signer: { signEvent: async () => ({}) } as object | null,
  retract: vi.fn(async (_deps: { pubkey: string; relayUrl: string }) => 'retracted'),
}));

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: mocks.pubkey ? { pubkey: mocks.pubkey } : undefined, signer: mocks.signer }),
}));
vi.mock('@/lib/cashu/nutzapRetraction', () => ({ retractNutzapInfo: (deps: { pubkey: string; relayUrl: string }) => mocks.retract(deps) }));
vi.mock('@/lib/cashu/walletStore', () => ({ createIndexedDbWalletStore: (pubkey: string) => ({ forPubkey: pubkey }) }));
vi.mock('@/lib/cashu/relayRead', () => ({ readUntilEose: vi.fn() }));

beforeEach(() => {
  mocks.pubkey = 'aa'.repeat(32);
  mocks.signer = { signEvent: async () => ({}) };
  mocks.retract.mockReset();
  mocks.retract.mockResolvedValue('retracted');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useNutzapRetraction', () => {
  it('does nothing for an account that may receive', async () => {
    renderHook(() => useNutzapRetraction(false));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.retract).not.toHaveBeenCalled();
  });

  it('withdraws the receive record of a restricted account, on the account\'s relay and with its own store', async () => {
    renderHook(() => useNutzapRetraction(true));
    await waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(1));
    expect(mocks.retract.mock.calls[0][0]).toMatchObject({
      pubkey: mocks.pubkey,
      relayUrl: 'wss://relay.divine.video',
      store: { forPubkey: mocks.pubkey },
    });
  });

  it('does not run without an account or a signer', async () => {
    mocks.signer = null;
    renderHook(() => useNutzapRetraction(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.retract).not.toHaveBeenCalled();
  });

  it('tries again every two minutes until it works, then stops', async () => {
    vi.useFakeTimers();
    mocks.retract.mockRejectedValueOnce(new Error('blocked')).mockRejectedValueOnce(new Error('blocked'));
    renderHook(() => useNutzapRetraction(true));
    await vi.waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(119_000);
    expect(mocks.retract).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.retract).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mocks.retract).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(mocks.retract).toHaveBeenCalledTimes(3);
  });

  it('stops trying when the restriction is lifted or the account changes', async () => {
    vi.useFakeTimers();
    mocks.retract.mockRejectedValue(new Error('blocked'));
    const { rerender } = renderHook(({ restricted }) => useNutzapRetraction(restricted), { initialProps: { restricted: true } });
    await vi.waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(1));

    rerender({ restricted: false });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(mocks.retract).toHaveBeenCalledTimes(1);
  });
});
