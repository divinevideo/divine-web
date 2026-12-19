import { act, renderHook, waitFor } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { noteLightningRegistrationSettled } from '@/lib/cashu/lightningRegistrationSignal';

import { useLightningAddressRetraction } from './useLightningAddressRetraction';

const PUBKEY = 'aa'.repeat(32);

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32) as string | null,
  method: 'nsec' as string,
  hosted: true,
  authPending: false,
  signerPubkey: 'aa'.repeat(32),
  signer: null as { getPublicKey: () => Promise<string> } | null,
  apiUrl: 'https://names.example' as string | null,
  created: [] as Array<{ baseUrl: string; signer: unknown }>,
  unregister: vi.fn(async (_pubkey: string, _stillWanted: () => boolean): Promise<boolean> => true),
}));

vi.mock('@/config/wallet', () => ({ getLightningAddressApiUrl: () => mocks.apiUrl }));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: mocks.pubkey ? { pubkey: mocks.pubkey, method: mocks.method } : undefined,
    signer: mocks.signer,
    isHostedAccount: mocks.hosted,
    isAuthPending: mocks.authPending,
  }),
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
  mocks.hosted = true;
  mocks.authPending = false;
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
    expect(mocks.unregister).toHaveBeenCalledWith(PUBKEY, expect.any(Function));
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

  it('sends nothing when the current account is not the hosted account the mark belongs to', async () => {
    // The hosted session expired and the app fell back to another login kept in
    // this browser. The mark is still remembered, but it was never this account's.
    mocks.hosted = false;
    renderHook(() => useLightningAddressRetraction(true));
    await settle();
    expect(mocks.created).toEqual([]);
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

  it('does not report a failed removal as a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.unregister.mockRejectedValue(new Error('refused'));
    renderHook(() => useLightningAddressRetraction(true));

    await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));
    await settle();

    expect(warn).not.toHaveBeenCalled();
  });

  describe('when a registration request for the account is answered after the removal', () => {
    /** The account is marked and the server has answered that it had nothing to remove. */
    async function removedNothing(onFinishedLate?: () => void) {
      mocks.unregister.mockResolvedValue(false);
      const view = renderHook(({ marked }) => useLightningAddressRetraction(marked, onFinishedLate), { initialProps: { marked: true } });
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));
      await settle();
      expect(mocks.unregister).toHaveBeenCalledTimes(1);
      mocks.unregister.mockResolvedValue(true);
      return view;
    }
    const registrationLands = (pubkey = PUBKEY) => act(() => noteLightningRegistrationSettled(pubkey));

    it('removes again, since that registration may have landed behind the first removal', async () => {
      await removedNothing();

      registrationLands();

      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(2));
      expect(mocks.unregister).toHaveBeenLastCalledWith(PUBKEY, expect.any(Function));
    });

    it('keeps trying every two minutes while that removal fails', async () => {
      await removedNothing();
      mocks.unregister.mockRejectedValueOnce(new Error('refused'));
      vi.useFakeTimers({ shouldAdvanceTime: true });

      registrationLands();
      await vi.waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(2));
      await vi.advanceTimersByTimeAsync(119_000);
      expect(mocks.unregister).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2_000);

      await vi.waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(3));
    });

    it('stops trying once the mark is lifted', async () => {
      const { rerender } = await removedNothing();
      mocks.unregister.mockRejectedValue(new Error('refused'));
      vi.useFakeTimers({ shouldAdvanceTime: true });
      registrationLands();
      await vi.waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(2));

      rerender({ marked: false });
      await vi.advanceTimersByTimeAsync(5 * 60_000);

      expect(mocks.unregister).toHaveBeenCalledTimes(2);
    });

    it('stops trying once another account is signed in', async () => {
      const { rerender } = await removedNothing();
      mocks.unregister.mockRejectedValue(new Error('refused'));
      vi.useFakeTimers({ shouldAdvanceTime: true });
      registrationLands();
      await vi.waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(2));

      mocks.pubkey = 'bb'.repeat(32);
      mocks.hosted = false;
      rerender({ marked: true });
      await vi.advanceTimersByTimeAsync(5 * 60_000);

      expect(mocks.unregister).toHaveBeenCalledTimes(2);
    });

    it('says so if the mark is lifted before that removal goes through, so the address is registered again', async () => {
      const finishedLate = vi.fn();
      const { rerender } = await removedNothing(finishedLate);
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      mocks.unregister.mockImplementation(async () => {
        await held;
        return true;
      });
      registrationLands();
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(2));

      rerender({ marked: false });
      release();

      await waitFor(() => expect(finishedLate).toHaveBeenCalledTimes(1));
    });

    it('does nothing for a registration of some other account', async () => {
      await removedNothing();

      registrationLands('bb'.repeat(32));
      await settle();

      expect(mocks.unregister).toHaveBeenCalledTimes(1);
    });

    it('does nothing for an account that is not marked', async () => {
      renderHook(() => useLightningAddressRetraction(false));

      registrationLands();
      await settle();

      expect(mocks.unregister).not.toHaveBeenCalled();
    });

    it('hears about the account that is signed in now, not the one at mount', async () => {
      mocks.pubkey = null;
      mocks.signer = null;
      mocks.unregister.mockResolvedValue(false);
      const { rerender } = renderHook(() => useLightningAddressRetraction(true));
      mocks.pubkey = PUBKEY;
      mocks.signer = { getPublicKey: async () => mocks.signerPubkey };
      rerender();
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));
      await settle();

      registrationLands();

      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(2));
    });

    it('removes with the renewed signer when the hosted session was renewed meanwhile', async () => {
      const { rerender } = await removedNothing();

      // The session is being renewed: for a moment there is no account at all.
      mocks.pubkey = null;
      mocks.signer = null;
      rerender({ marked: true });
      registrationLands();
      await settle();
      expect(mocks.unregister).toHaveBeenCalledTimes(1);

      // Renewed, and still marked. The registration landed during the gap.
      mocks.pubkey = PUBKEY;
      mocks.signer = { getPublicKey: async () => mocks.signerPubkey };
      rerender({ marked: true });
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(2));
      expect(mocks.created.at(-1)).toEqual({ baseUrl: 'https://names.example', signer: mocks.signer });

      // One answered only now is removed as well.
      registrationLands();
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(3));
    });
  });

  describe('when the mark is lifted while a removal is under way', () => {
    /** A removal held at the server until `release` is called. */
    function heldRemoval(answer: boolean) {
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      mocks.unregister.mockImplementation(async () => {
        await held;
        return answer;
      });
      return () => release();
    }

    it('says so when the removal then goes through, so the address can be registered again', async () => {
      const release = heldRemoval(true);
      const finishedLate = vi.fn();
      const { rerender } = renderHook(({ marked }) => useLightningAddressRetraction(marked, finishedLate), { initialProps: { marked: true } });
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

      rerender({ marked: false });
      release();

      await waitFor(() => expect(finishedLate).toHaveBeenCalledTimes(1));
    });

    it('tells whoever is listening now, not whoever was listening when the removal started', async () => {
      const release = heldRemoval(true);
      const first = vi.fn();
      const latest = vi.fn();
      const { rerender } = renderHook(
        ({ marked, listener }) => useLightningAddressRetraction(marked, listener),
        { initialProps: { marked: true, listener: first } },
      );
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

      // The callback is replaced on a later render, as it is whenever the
      // account's standing changes, and only then is the mark lifted.
      rerender({ marked: true, listener: latest });
      rerender({ marked: false, listener: latest });
      release();

      await waitFor(() => expect(latest).toHaveBeenCalledTimes(1));
      expect(first).not.toHaveBeenCalled();
    });

    it.each(['nsec', 'extension', 'bunker'])('does not reopen a different account with a %s signer', async (method) => {
      const release = heldRemoval(true);
      const finishedLate = vi.fn();
      const { rerender } = renderHook(({ marked }) => useLightningAddressRetraction(marked, finishedLate), { initialProps: { marked: true } });
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

      mocks.pubkey = 'bb'.repeat(32);
      mocks.signerPubkey = mocks.pubkey;
      mocks.hosted = false;
      mocks.method = method;
      rerender({ marked: false });
      release();
      await settle();

      expect(finishedLate).not.toHaveBeenCalled();
    });

    it('does not reopen a different hosted account', async () => {
      const release = heldRemoval(true);
      const finishedLate = vi.fn();
      const { rerender } = renderHook(({ marked }) => useLightningAddressRetraction(marked, finishedLate), { initialProps: { marked: true } });
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

      mocks.pubkey = 'bb'.repeat(32);
      mocks.signerPubkey = mocks.pubkey;
      rerender({ marked: false });
      release();
      await settle();

      expect(finishedLate).not.toHaveBeenCalled();
    });

    it('says nothing for a removal that outlives a renewed session while the account is still marked', async () => {
      const release = heldRemoval(true);
      const finishedLate = vi.fn();
      const { rerender } = renderHook(() => useLightningAddressRetraction(true, finishedLate));
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

      // Same account, new signer: the first removal is abandoned and a second starts.
      mocks.signer = { getPublicKey: async () => mocks.signerPubkey };
      rerender();
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(2));
      release();
      await settle();

      expect(finishedLate).not.toHaveBeenCalled();
    });

    it('says nothing when there was no registration to remove', async () => {
      const release = heldRemoval(false);
      const finishedLate = vi.fn();
      const { rerender } = renderHook(({ marked }) => useLightningAddressRetraction(marked, finishedLate), { initialProps: { marked: true } });
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

      rerender({ marked: false });
      release();
      await settle();

      expect(finishedLate).not.toHaveBeenCalled();
    });

    it.each([true, false])('recovers after renewal only for the same hosted account (%s)', async (sameAccount) => {
      const release = heldRemoval(true);
      const recover = vi.fn();
      const { rerender } = renderHook(({ marked }) => useLightningAddressRetraction(marked, recover), { initialProps: { marked: true } });
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

      rerender({ marked: false });
      mocks.pubkey = null;
      mocks.signer = null;
      mocks.hosted = false;
      mocks.authPending = true;
      rerender({ marked: false });
      release();
      await settle();
      expect(recover).not.toHaveBeenCalled();

      mocks.pubkey = sameAccount ? PUBKEY : 'bb'.repeat(32);
      mocks.hosted = true;
      mocks.authPending = false;
      mocks.signer = { getPublicKey: async () => mocks.pubkey! };
      rerender({ marked: false });
      expect(recover).toHaveBeenCalledTimes(sameAccount ? 1 : 0);
    });

    it('says nothing for a removal that finishes while the account is still marked', async () => {
      const finishedLate = vi.fn();
      renderHook(() => useLightningAddressRetraction(true, finishedLate));
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));
      await settle();
      expect(finishedLate).not.toHaveBeenCalled();
    });

    it('does not send a removal that was still being prepared', async () => {
      // Lifted before the signer has answered which account it is for.
      let answer = (_key: string) => {};
      mocks.signer = { getPublicKey: () => new Promise<string>((resolve) => { answer = resolve; }) };
      const { rerender } = renderHook(({ marked }) => useLightningAddressRetraction(marked), { initialProps: { marked: true } });
      await settle();

      rerender({ marked: false });
      answer(PUBKEY);
      await settle();

      expect(mocks.unregister).not.toHaveBeenCalled();
    });

    it('cancels a prepared removal by the time the lifted mark is committed', async () => {
      let stillWanted: (() => boolean) | undefined;
      mocks.unregister.mockImplementation(async (_pubkey, guard) => {
        stillWanted = guard;
        return false;
      });
      const atCommit = vi.fn();
      const { rerender } = renderHook(({ marked }) => {
        useLightningAddressRetraction(marked);
        useLayoutEffect(() => {
          if (!marked) atCommit(stillWanted?.());
        }, [marked]);
      }, { initialProps: { marked: true } });
      await waitFor(() => expect(stillWanted).toBeDefined());

      rerender({ marked: false });

      expect(atCommit).toHaveBeenCalledWith(false);
    });

    it.each([true, false])('recovers after a lost answer only if dispatched (%s)', async (dispatched) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let fail = (_error: Error) => {};
      mocks.unregister.mockImplementation((_pubkey, stillWanted) => new Promise<boolean>((_resolve, reject) => {
        if (dispatched) expect(stillWanted()).toBe(true);
        fail = reject;
      }));
      const recover = vi.fn();
      const { rerender } = renderHook(({ marked }) => useLightningAddressRetraction(marked, recover), { initialProps: { marked: true } });
      await waitFor(() => expect(mocks.unregister).toHaveBeenCalledTimes(1));

      rerender({ marked: false });
      fail(new Error('server could not be reached'));
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect(mocks.unregister).toHaveBeenCalledTimes(1);
      expect(recover).toHaveBeenCalledTimes(dispatched ? 1 : 0);
    });
  });
});
