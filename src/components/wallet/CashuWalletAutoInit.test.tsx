import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CashuWalletAutoInit } from './CashuWalletAutoInit';

const mocks = vi.hoisted(() => ({
  restricted: false,
  walletOptions: [] as Array<{ autoLoad?: boolean; active?: boolean } | undefined>,
  retraction: [] as Array<{ restricted: boolean; onFinishedLate?: () => void }>,
  resume: vi.fn(async () => {}),
  openWallet: vi.fn(),
  minor: { isKnown: true, state: 'not_protected' } as { isKnown: boolean; state: string },
  addressRetraction: [] as Array<{ markedMinor: boolean; onFinishedLate?: () => void }>,
  syncLightningAddress: vi.fn(async () => 0),
}));

vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: (options?: { autoLoad?: boolean; active?: boolean }) => {
    mocks.walletOptions.push(options);
    return { restricted: mocks.restricted, openWallet: mocks.openWallet };
  },
}));
vi.mock('@/hooks/useNutzapRetraction', () => ({
  useNutzapRetraction: (restricted: boolean, onFinishedLate?: () => void) => {
    mocks.retraction.push({ restricted, onFinishedLate });
  },
}));

vi.mock('@/hooks/useProtectedMinorStatus', () => ({ useProtectedMinorStatus: () => mocks.minor }));
vi.mock('@/hooks/useLightningAddressRetraction', () => ({
  useLightningAddressRetraction: (markedMinor: boolean, onFinishedLate?: () => void) => {
    mocks.addressRetraction.push({ markedMinor, onFinishedLate });
  },
}));

beforeEach(() => {
  mocks.minor = { isKnown: true, state: 'not_protected' };
  mocks.addressRetraction.length = 0;
  mocks.restricted = false;
  mocks.walletOptions.length = 0;
  mocks.retraction.length = 0;
  mocks.resume.mockClear();
  mocks.openWallet.mockReset();
  mocks.syncLightningAddress.mockClear();
  mocks.openWallet.mockResolvedValue({ resume: mocks.resume, syncLightningAddress: mocks.syncLightningAddress });
});

describe('CashuWalletAutoInit', () => {
  it('loads the wallet from the app root and leaves the receive record alone for an account that may receive', () => {
    render(<CashuWalletAutoInit />);
    expect(mocks.walletOptions).toEqual([{ autoLoad: true }]);
    expect(mocks.retraction.map((call) => call.restricted)).toEqual([false]);
  });

  it('withdraws the receive record of an account that may not receive', () => {
    mocks.restricted = true;
    render(<CashuWalletAutoInit />);
    expect(mocks.retraction.map((call) => call.restricted)).toEqual([true]);
  });

  it('has the wallet put the record back when a withdrawal went out after the restriction was lifted', async () => {
    render(<CashuWalletAutoInit />);
    mocks.retraction[0].onFinishedLate!();
    await waitFor(() => expect(mocks.resume).toHaveBeenCalledTimes(1));
  });

  it('puts nothing back for an account that may not have a wallet', async () => {
    mocks.openWallet.mockResolvedValue(null);
    render(<CashuWalletAutoInit />);
    mocks.retraction[0].onFinishedLate!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.resume).not.toHaveBeenCalled();
  });

  it('removes the Lightning address registration of an account marked as a minor', () => {
    mocks.minor = { isKnown: true, state: 'protected' };
    render(<CashuWalletAutoInit />);
    expect(mocks.addressRetraction.map((call) => call.markedMinor)).toEqual([true]);
  });

  it('has the wallet register again when a removal went through after the mark was lifted', async () => {
    render(<CashuWalletAutoInit />);
    mocks.addressRetraction[0].onFinishedLate!();
    await waitFor(() => expect(mocks.syncLightningAddress).toHaveBeenCalledWith({ afterCurrent: true }));
  });

  it('registers nothing after a late removal for an account that may not have a wallet', async () => {
    mocks.openWallet.mockResolvedValue(null);
    render(<CashuWalletAutoInit />);
    mocks.addressRetraction[0].onFinishedLate!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.syncLightningAddress).not.toHaveBeenCalled();
  });

  it.each([
    ['is not marked', { isKnown: true, state: 'not_protected' }, false],
    ['has a mark that could not be checked', { isKnown: false, state: 'unknown' }, false],
    ['has a mark that is not confirmed', { isKnown: false, state: 'protected' }, false],
    ['is restricted for another reason', { isKnown: true, state: 'not_protected' }, true],
  ])('keeps the registration of an account that %s', (_label, minor, restricted) => {
    mocks.minor = minor;
    mocks.restricted = restricted;
    render(<CashuWalletAutoInit />);
    expect(mocks.addressRetraction.map((call) => call.markedMinor)).toEqual([false]);
  });
});
