import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CashuWalletSection } from '@/components/wallet/CashuWalletSection';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  dismissDeposit: vi.fn(),
  standing: { available: true, restricted: false, checkFailed: false },
  confirmStanding: vi.fn(async () => 'allowed'),
  heldNutzaps: { count: 0, total: 0 },
  claimNutzaps: vi.fn(async (_options?: { includeBlocked?: boolean }) => 0),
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
    checkFailed: mocks.standing.checkFailed,
    confirmStanding: mocks.confirmStanding,
    wallet: { dismissDeposit: mocks.dismissDeposit, checkDeposit: async () => false, claimNutzaps: mocks.claimNutzaps },
    snapshot: {
      status: 'ready',
      total: 0,
      pendingTotal: 0,
      mints: ['https://mint.example.com'],
      balances: {},
      deposits: [{ quote: 'q1', mint: 'https://mint.example.com', request: 'lnbc1', amount: 1000 }],
      heldNutzaps: mocks.heldNutzaps,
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
    mocks.standing = { available: false, restricted: true, checkFailed: false };
    try {
      render(<CashuWalletSection />);
      expect(screen.getByTestId('cashu-wallet-paused')).toHaveTextContent('walletModal.walletPaused');
      expect(screen.queryByTestId('cashu-wallet-section')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'walletModal.deposit' })).not.toBeInTheDocument();
    } finally {
      mocks.standing = { available: true, restricted: false, checkFailed: false };
    }
  });

  it('shows nothing while the account\'s standing is not known', () => {
    mocks.standing = { available: false, restricted: false, checkFailed: false };
    try {
      expect(render(<CashuWalletSection />).container).toBeEmptyDOMElement();
    } finally {
      mocks.standing = { available: true, restricted: false, checkFailed: false };
    }
  });

  it('counts as the person asking, so the standing of an account with a prompting signer is checked', () => {
    mocks.hookOptions.length = 0;
    render(<CashuWalletSection />);
    expect(mocks.hookOptions.every((options) => options?.active === true)).toBe(true);
  });
});

describe('CashuWalletSection when the account could not be checked', () => {
  it('says so, without calling it a pause, and lets the person try again', async () => {
    mocks.standing = { available: false, restricted: false, checkFailed: true };
    mocks.confirmStanding.mockClear();
    try {
      render(<CashuWalletSection />);
      const section = screen.getByTestId('cashu-wallet-check-failed');
      expect(section).toHaveTextContent('walletModal.walletCheckFailed');
      expect(screen.queryByTestId('cashu-wallet-paused')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'walletModal.retry' }));
      await waitFor(() => expect(mocks.confirmStanding).toHaveBeenCalledTimes(1));
    } finally {
      mocks.standing = { available: true, restricted: false, checkFailed: false };
    }
  });
});

describe('CashuWalletSection with zaps from blocked accounts waiting', () => {
  it('says nothing about them when there are none', () => {
    render(<CashuWalletSection />);
    expect(screen.queryByTestId('cashu-wallet-held-nutzaps')).not.toBeInTheDocument();
  });

  it('says how much is waiting and collects it only when the person asks', async () => {
    mocks.heldNutzaps = { count: 2, total: 1042 };
    mocks.claimNutzaps.mockClear();
    try {
      render(<CashuWalletSection />);
      expect(screen.getByTestId('cashu-wallet-held-nutzaps')).toHaveTextContent('walletModal.blockedNutzapsNote');
      expect(mocks.claimNutzaps).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'walletModal.collectBlockedNutzaps' }));
      await waitFor(() => expect(mocks.claimNutzaps).toHaveBeenCalledWith({ includeBlocked: true }));
    } finally {
      mocks.heldNutzaps = { count: 0, total: 0 };
    }
  });

  it.each(['restricted', 'unknown'] as const)(
    'does not collect held nutzaps when confirmStanding returns %s',
    async (standing) => {
      mocks.heldNutzaps = { count: 1, total: 21 };
      mocks.claimNutzaps.mockClear();
      mocks.confirmStanding.mockResolvedValueOnce(standing);
      try {
        render(<CashuWalletSection />);
        fireEvent.click(screen.getByRole('button', { name: 'walletModal.collectBlockedNutzaps' }));
        await waitFor(() => expect(mocks.confirmStanding).toHaveBeenCalled());
        expect(mocks.claimNutzaps).not.toHaveBeenCalled();
      } finally {
        mocks.heldNutzaps = { count: 0, total: 0 };
      }
    },
  );
});
