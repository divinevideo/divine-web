import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CashuWalletSection } from '@/components/wallet/CashuWalletSection';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  dismissDeposit: vi.fn(),
  standing: { available: true, restricted: false },
  hookOptions: [] as Array<{ active?: boolean } | undefined>,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/config/wallet', () => ({ getDefaultCashuMints: () => [] }));
vi.mock('qrcode', () => ({ default: { toDataURL: async () => '' } }));
vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: (options?: { active?: boolean }) => (mocks.hookOptions.push(options), {
    available: mocks.standing.available,
    restricted: mocks.standing.restricted,
    wallet: { dismissDeposit: mocks.dismissDeposit, checkDeposit: async () => false },
    snapshot: {
      status: 'ready',
      total: 0,
      pendingTotal: 0,
      mints: ['https://mint.example.com'],
      balances: {},
      deposits: [{ quote: 'q1', mint: 'https://mint.example.com', request: 'lnbc1', amount: 1000 }],
    },
    load: async () => {},
  }),
}));

describe('CashuWalletSection', () => {
  it('says so when cancelling a deposit fails', async () => {
    mocks.dismissDeposit.mockRejectedValueOnce(new Error('QuotaExceededError'));
    render(<CashuWalletSection />);

    fireEvent.click(screen.getByRole('button', { name: 'walletModal.cancelDeposit' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'walletModal.walletError', variant: 'destructive' }),
    ));
    expect(mocks.dismissDeposit).toHaveBeenCalledWith('q1', 'https://mint.example.com');
  });
});

describe('CashuWalletSection for an account that may not send or receive', () => {
  it('says the wallet is paused, and offers no top-up or mint form', () => {
    mocks.standing = { available: false, restricted: true };
    try {
      render(<CashuWalletSection />);
      expect(screen.getByTestId('cashu-wallet-paused')).toHaveTextContent('walletModal.walletPaused');
      expect(screen.queryByTestId('cashu-wallet-section')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'walletModal.deposit' })).not.toBeInTheDocument();
    } finally {
      mocks.standing = { available: true, restricted: false };
    }
  });

  it('shows nothing while the account\'s standing is not known', () => {
    mocks.standing = { available: false, restricted: false };
    try {
      expect(render(<CashuWalletSection />).container).toBeEmptyDOMElement();
    } finally {
      mocks.standing = { available: true, restricted: false };
    }
  });

  it('counts as the person asking, so the standing of an account with a prompting signer is checked', () => {
    mocks.hookOptions.length = 0;
    render(<CashuWalletSection />);
    expect(mocks.hookOptions.every((options) => options?.active === true)).toBe(true);
  });
});
