import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useNutzapRetraction } from './useNutzapRetraction';

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32) as string | null,
  method: 'nsec' as string,
  signer: { signEvent: async () => ({}) } as object | null,
  retract: vi.fn(async (_deps: { pubkey: string; relayUrl: string; stillWanted?: () => boolean }): Promise<string> => 'retracted'),
  NotSigned: class NotSigned extends Error {},
}));

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: mocks.pubkey ? { pubkey: mocks.pubkey, method: mocks.method } : undefined, signer: mocks.signer }),
}));
vi.mock('@/lib/cashu/nutzapRetraction', () => ({
  retractNutzapInfo: (deps: { pubkey: string; relayUrl: string; stillWanted?: () => boolean }) => mocks.retract(deps),
  RetractionNotSignedError: mocks.NotSigned,
}));
vi.mock('@/lib/cashu/walletStore', () => ({ createIndexedDbWalletStore: (pubkey: string) => ({ forPubkey: pubkey }) }));
vi.mock('@/lib/cashu/relayRead', () => ({ readUntilEose: vi.fn() }));

beforeEach(() => {
  mocks.pubkey = 'aa'.repeat(32);
  mocks.method = 'nsec';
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

describe('useNutzapRetraction with a signer that asks the person for approval', () => {
  it.each(['extension', 'bunker'])('asks a %s signer once, and does not ask again every two minutes after a refusal', async (method) => {
    vi.useFakeTimers();
    mocks.method = method;
    mocks.retract.mockRejectedValue(new mocks.NotSigned('User rejected'));
    renderHook(() => useNutzapRetraction(true));
    await vi.waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(600_000);
    expect(mocks.retract).toHaveBeenCalledTimes(1);
  });

  it('still retries for such a signer when the failure was the relay, not a refusal', async () => {
    vi.useFakeTimers();
    mocks.method = 'extension';
    mocks.retract.mockRejectedValueOnce(new Error('blocked'));
    renderHook(() => useNutzapRetraction(true));
    await vi.waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(121_000);
    expect(mocks.retract).toHaveBeenCalledTimes(2);
  });

  it('keeps retrying a signer that does not prompt when signing fails, since that is an outage and not a refusal', async () => {
    vi.useFakeTimers();
    mocks.retract.mockRejectedValueOnce(new mocks.NotSigned('signing service unavailable'));
    renderHook(() => useNutzapRetraction(true));
    await vi.waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(121_000);
    expect(mocks.retract).toHaveBeenCalledTimes(2);
  });
});

describe('useNutzapRetraction when the restriction is lifted while a withdrawal is under way', () => {
  it('tells the withdrawal it is no longer wanted', async () => {
    let finish!: (outcome: string) => void;
    mocks.retract.mockReturnValue(new Promise((resolve) => {
      finish = resolve;
    }));
    const { rerender } = renderHook(({ restricted }) => useNutzapRetraction(restricted), { initialProps: { restricted: true } });
    await waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(1));
    const { stillWanted } = mocks.retract.mock.calls[0][0];
    expect(stillWanted!()).toBe(true);

    rerender({ restricted: false });
    expect(stillWanted!()).toBe(false);
    finish('no-longer-wanted');
  });

  it('says so when a withdrawal went out anyway, so the wallet can put the record back', async () => {
    let finish!: (outcome: string) => void;
    mocks.retract.mockReturnValue(new Promise((resolve) => {
      finish = resolve;
    }));
    const finishedLate = vi.fn();
    const { rerender } = renderHook(({ restricted }) => useNutzapRetraction(restricted, finishedLate), { initialProps: { restricted: true } });
    await waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(1));

    rerender({ restricted: false });
    finish('retracted'); // it had passed its last check and the relay took it
    await waitFor(() => expect(finishedLate).toHaveBeenCalledTimes(1));
  });

  it('says nothing of the kind for a withdrawal that finished while still wanted, or that stopped in time', async () => {
    const finishedLate = vi.fn();
    const wanted = renderHook(() => useNutzapRetraction(true, finishedLate));
    await waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finishedLate).not.toHaveBeenCalled();
    wanted.unmount();

    let finish!: (outcome: string) => void;
    mocks.retract.mockReturnValue(new Promise((resolve) => {
      finish = resolve;
    }));
    const { rerender } = renderHook(({ restricted }) => useNutzapRetraction(restricted, finishedLate), { initialProps: { restricted: true } });
    await waitFor(() => expect(mocks.retract).toHaveBeenCalledTimes(2));
    rerender({ restricted: false });
    finish('no-longer-wanted');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finishedLate).not.toHaveBeenCalled();
  });
});
