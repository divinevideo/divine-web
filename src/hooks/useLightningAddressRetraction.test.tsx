import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLightningAddressRetraction } from './useLightningAddressRetraction';

const PUBKEY = 'aa'.repeat(32);

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32) as string | null,
  method: 'nsec' as string,
  signerPubkey: 'aa'.repeat(32),
  signer: null as { getPublicKey: () => Promise<string> } | null,
  apiUrl: 'https://names.example' as string | null,
  created: [] as Array<{ baseUrl: string; signer: unknown }>,
  unregister: vi.fn(async (): Promise<boolean> => true),
}));

vi.mock('@/config/wallet', () => ({ getLightningAddressApiUrl: () => mocks.apiUrl }));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: mocks.pubkey ? { pubkey: mocks.pubkey, method: mocks.method } : undefined, signer: mocks.signer }),
}));
vi.mock('@/lib/cashu/lightningAddress', () => ({
  createLightningAddressApi: (options: { baseUrl: string; signer: unknown }) => {
    mocks.created.push(options);
    return { unregister: mocks.unregister };
  },
}));

/** Let the hook's dynamic import and its awaits run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

beforeEach(() => {
  mocks.pubkey = PUBKEY;
  mocks.method = 'nsec';
  mocks.signerPubkey = PUBKEY;
  mocks.signer = { getPublicKey: async () => mocks.signerPubkey };
  mocks.apiUrl = 'https://names.example';
  mocks.created.length = 0;
  mocks.unregister.mockReset();
  mocks.unregister.mockResolvedValue(true);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useLightningAddressRetraction', () => {
  it('removes the registration of an account marked as a minor, signed by that account', async () => {
    renderHook(() => useLightningAddressRetraction(true));

    await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));
    expect(mocks.created).toEqual([{ baseUrl: 'https://names.example', signer: mocks.signer }]);
  });

  it('leaves every other account alone', async () => {
    renderHook(() => useLightningAddressRetraction(false));
    await settle();
    expect(mocks.unregister).not.toHaveBeenCalled();
  });

  it('does nothing when no Lightning address server is configured', async () => {
    mocks.apiUrl = null;
    renderHook(() => useLightningAddressRetraction(true));
    await settle();
    expect(mocks.created).toEqual([]);
  });

  it('does not run without an account or a signer', async () => {
    mocks.signer = null;
    renderHook(() => useLightningAddressRetraction(true));
    await settle();
    expect(mocks.created).toEqual([]);
  });

  it.each(['extension', 'bunker'])('never asks a %s signer, which would prompt the person', async (method) => {
    mocks.method = method;
    renderHook(() => useLightningAddressRetraction(true));
    await settle();
    expect(mocks.unregister).not.toHaveBeenCalled();
  });

  it('sends nothing when the signer is for a different account', async () => {
    mocks.signerPubkey = 'bb'.repeat(32);
    renderHook(() => useLightningAddressRetraction(true));
    await settle();
    expect(mocks.unregister).not.toHaveBeenCalled();
  });

  it('asks once: an answer from the server is not followed by another request', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.unregister.mockResolvedValue(false);
    renderHook(() => useLightningAddressRetraction(true));
    await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(mocks.unregister).toHaveBeenCalledTimes(1);
  });

  it('tries again two minutes after a failure, until the server has taken it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.unregister.mockRejectedValueOnce(new Error('server could not be reached'));
    renderHook(() => useLightningAddressRetraction(true));
    await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(119_000);
    expect(mocks.unregister).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(2));

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(mocks.unregister).toHaveBeenCalledTimes(2);
  });

  it('stops trying once the account is no longer marked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.unregister.mockRejectedValue(new Error('server could not be reached'));
    const { rerender } = renderHook(({ marked }) => useLightningAddressRetraction(marked), { initialProps: { marked: true } });
    await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

    rerender({ marked: false });
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(mocks.unregister).toHaveBeenCalledTimes(1);
  });
});
