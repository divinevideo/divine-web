import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CashuWalletSection } from '@/components/wallet/CashuWalletSection';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  dismissDeposit: vi.fn(),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/config/wallet', () => ({ getDefaultCashuMints: () => [] }));
vi.mock('qrcode', () => ({ default: { toDataURL: async () => '' } }));
vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: () => ({
    available: true,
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
