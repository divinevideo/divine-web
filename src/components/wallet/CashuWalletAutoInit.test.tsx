import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CashuWalletAutoInit } from './CashuWalletAutoInit';

const mocks = vi.hoisted(() => ({
  restricted: false,
  walletOptions: [] as Array<{ autoLoad?: boolean; active?: boolean } | undefined>,
  retraction: [] as Array<{ restricted: boolean; onFinishedLate?: () => void }>,
  resume: vi.fn(async () => {}),
  openWallet: vi.fn(),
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

beforeEach(() => {
  mocks.restricted = false;
  mocks.walletOptions.length = 0;
  mocks.retraction.length = 0;
  mocks.resume.mockClear();
  mocks.openWallet.mockReset();
  mocks.openWallet.mockResolvedValue({ resume: mocks.resume });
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
});
