import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { WalletModal } from './WalletModal';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useNWCContext', () => ({
  useNWC: () => ({
    connections: [],
    activeConnection: null,
    connectionInfo: {},
    addConnection: vi.fn(),
    removeConnection: vi.fn(),
    setActiveConnection: vi.fn(),
  }),
}));
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => ({ hasWebLN: false, isDetecting: false }) }));
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@/components/wallet/CashuWalletSection', () => ({ CashuWalletSection: () => null }));

describe('WalletModal', () => {
  it('starts closed and opens from its trigger', () => {
    render(<WalletModal><button type="button">Open wallet</button></WalletModal>);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open wallet' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('starts open when asked to, for a tap that arrived while its code was loading', () => {
    render(<WalletModal defaultOpen><button type="button">Open wallet</button></WalletModal>);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
