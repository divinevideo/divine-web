import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CashuWalletAutoInit } from './CashuWalletAutoInit';

const mocks = vi.hoisted(() => ({
  restricted: false,
  walletOptions: [] as Array<{ autoLoad?: boolean; active?: boolean } | undefined>,
  retraction: [] as boolean[],
}));

vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: (options?: { autoLoad?: boolean; active?: boolean }) => {
    mocks.walletOptions.push(options);
    return { restricted: mocks.restricted };
  },
}));
vi.mock('@/hooks/useNutzapRetraction', () => ({
  useNutzapRetraction: (restricted: boolean) => {
    mocks.retraction.push(restricted);
  },
}));

beforeEach(() => {
  mocks.restricted = false;
  mocks.walletOptions.length = 0;
  mocks.retraction.length = 0;
});

describe('CashuWalletAutoInit', () => {
  it('loads the wallet from the app root and leaves the receive record alone for an account that may receive', () => {
    render(<CashuWalletAutoInit />);
    expect(mocks.walletOptions).toEqual([{ autoLoad: true }]);
    expect(mocks.retraction).toEqual([false]);
  });

  it('withdraws the receive record of an account that may not receive', () => {
    mocks.restricted = true;
    render(<CashuWalletAutoInit />);
    expect(mocks.retraction).toEqual([true]);
  });
});
