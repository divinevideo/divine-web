vi.mock('@/components/AccountSupporterStatus', () => ({ AccountSupporterStatus: () => null }));
import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initializeI18n } from '@/lib/i18n';

const {
  mockClearJwtCookie,
  mockClearLoginCookie,
  mockClearSession,
  mockNavigate,
  mockRemoveLogin,
  mockRelaySelector,
  mockSetLogin,
  mockUseLoggedInAccounts,
  mockUseNostrLogin,
  mockUseProtectedMinorStatus,
} = vi.hoisted(() => ({
  mockClearJwtCookie: vi.fn(),
  mockClearLoginCookie: vi.fn(),
  mockClearSession: vi.fn(),
  mockNavigate: vi.fn(),
  mockRemoveLogin: vi.fn(),
  mockRelaySelector: vi.fn(),
  mockSetLogin: vi.fn(),
  mockUseLoggedInAccounts: vi.fn(),
  mockUseNostrLogin: vi.fn(),
  mockUseProtectedMinorStatus: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('@nostrify/react/login', () => ({
  useNostrLogin: () => mockUseNostrLogin(),
}));

vi.mock('@/hooks/useProtectedMinorStatus', () => ({
  useProtectedMinorStatus: () => mockUseProtectedMinorStatus(),
}));

vi.mock('@/hooks/useLoggedInAccounts', () => ({
  useLoggedInAccounts: () => mockUseLoggedInAccounts(),
}));

vi.mock('@/hooks/useDivineSession', () => ({
  useDivineSession: () => ({
    clearSession: mockClearSession,
  }),
}));

vi.mock('@/lib/crossSubdomainAuth', () => ({
  clearLoginCookie: mockClearLoginCookie,
  clearJwtCookie: mockClearJwtCookie,
}));

vi.mock('@/components/ui/dropdown-menu.tsx', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: (
    {
      children,
      onClick,
      onSelect,
      'aria-busy': ariaBusy,
    }: {
      children: React.ReactNode;
      onClick?: () => void;
      onSelect?: (event: Event) => void;
      'aria-busy'?: boolean;
    },
  ) => (
    <button
      aria-busy={ariaBusy}
      onClick={(event) => {
        onSelect?.(event.nativeEvent);
        onClick?.();
      }}
    >
      {children}
    </button>
  ),
  DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/components/ui/avatar.tsx', () => ({
  Avatar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AvatarFallback: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AvatarImage: () => null,
}));

vi.mock('@/components/RelaySelector', () => ({
  RelaySelector: (props: { className?: string; contentClassName?: string }) => {
    mockRelaySelector(props);
    return <div>Relay Selector</div>;
  },
}));

vi.mock('./LocalNsecBanner', () => ({
  LocalNsecBanner: () => <div data-testid="local-nsec-banner" />,
}));

const walletMocks = vi.hoisted(() => {
  const mocks = {
    /** How many times the wallet panel's module has been evaluated. */
    walletModalLoads: 0,
    /** The panel's code arrives once this settles. */
    moduleGate: Promise.resolve() as Promise<void>,
    /** The panel's code fails as it does after a deploy replaced its chunk: the import rejects. */
    chunkFails: false,
    prefetchWhenIdle: vi.fn(),
    reloadAfterModuleLoadFailure: vi.fn(),
    async walletModalModule() {
      mocks.walletModalLoads += 1;
      await mocks.moduleGate;
      if (mocks.chunkFails) {
        throw new TypeError('Failed to fetch dynamically imported module: https://divine.video/assets/WalletModal-abc123.js');
      }
      return {
        WalletModal: ({ children, defaultOpen }: { children?: React.ReactNode; defaultOpen?: boolean }) => (
          <div data-testid="wallet-modal" data-default-open={String(Boolean(defaultOpen))}>{children}</div>
        ),
      };
    },
  };
  return mocks;
});

vi.mock('@/lib/prefetchWhenIdle', () => ({
  prefetchWhenIdle: walletMocks.prefetchWhenIdle,
}));

vi.mock('@/lib/moduleLoadRecovery', () => ({
  reloadAfterModuleLoadFailure: walletMocks.reloadAfterModuleLoadFailure,
}));

vi.mock('@/components/WalletModal', () => walletMocks.walletModalModule());

import { AccountSwitcher } from './AccountSwitcher';

// Read before any test renders: importing the account menu must not evaluate the wallet panel.
const walletPanelLoadedWithMenu = walletMocks.walletModalLoads > 0;
import { OVERLAY_LAYERS } from '@/lib/overlayLayers';
import {
  NOT_PROTECTED,
  type ProtectedMinorStatus,
} from '@/lib/protectedMinor';

const PROTECTED_STATUS: ProtectedMinorStatus = Object.freeze({
  state: 'protected',
  isKnown: true,
  verifiedMinorAt: null,
});

const LOCAL_NSEC_LOGIN = {
  id: 'nsec-login',
  type: 'nsec',
  pubkey: 'a'.repeat(64),
  data: { nsec: 'nsec1localsecret' },
};

describe('AccountSwitcher', () => {
  beforeEach(async () => {
    const storage = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      } satisfies Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'>,
    });
    await initializeI18n({ force: true, languages: ['en-US'] });

    mockClearJwtCookie.mockClear();
    mockClearLoginCookie.mockClear();
    mockClearSession.mockClear();
    mockNavigate.mockClear();
    mockRemoveLogin.mockClear();
    mockRelaySelector.mockClear();
    mockSetLogin.mockClear();
    mockUseNostrLogin.mockReset();
    mockUseNostrLogin.mockReturnValue({ logins: [] });
    mockUseProtectedMinorStatus.mockReset();
    mockUseProtectedMinorStatus.mockReturnValue(NOT_PROTECTED);
    mockUseLoggedInAccounts.mockReturnValue({
      currentUser: {
        id: `jwt:${'a'.repeat(64)}`,
        metadata: { name: 'JWT User' },
        pubkey: 'a'.repeat(64),
      },
      otherUsers: [],
      removeLogin: mockRemoveLogin,
      setLogin: mockSetLogin,
    });
  });

  it('clears the JWT-backed web session on logout', async () => {
    const user = userEvent.setup();

    render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /Log out/i }));

    expect(mockClearSession).toHaveBeenCalled();
    expect(mockClearJwtCookie).toHaveBeenCalled();
    expect(mockClearLoginCookie).toHaveBeenCalled();
    expect(mockRemoveLogin).not.toHaveBeenCalled();
  });

  it('keeps the relay selector layer override scoped to account menu usage', () => {
    render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

    expect(mockRelaySelector).toHaveBeenCalledWith(
      expect.objectContaining({
        className: 'w-full',
        contentClassName: OVERLAY_LAYERS.nestedOverlayFloating,
      }),
    );
  });

  it('links account settings to the account portability entry point', async () => {
    const user = userEvent.setup();

    render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /Move your account/i }));

    expect(mockNavigate).toHaveBeenCalledWith('/exit');
  });

  it('shows display_name when an account name is empty', () => {
    mockUseLoggedInAccounts.mockReturnValue({
      currentUser: {
        id: 'nsec-account',
        metadata: { name: '', display_name: 'Visible Account' },
        pubkey: 'a'.repeat(64),
      },
      otherUsers: [{
        id: 'other-account',
        metadata: { name: '', display_name: 'Other Account' },
        pubkey: 'b'.repeat(64),
      }],
      removeLogin: mockRemoveLogin,
      setLogin: mockSetLogin,
    });

    render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

    expect(screen.getAllByText('Visible Account')).not.toHaveLength(0);
    expect(screen.getByText('Other Account')).toBeInTheDocument();
  });

  describe('nsec backup banner mounting (#182)', () => {
    beforeEach(() => {
      mockUseNostrLogin.mockReturnValue({ logins: [LOCAL_NSEC_LOGIN] });
    });

    it('renders the backup banner when the local nsec belongs to the current account', () => {
      render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

      expect(screen.getByTestId('local-nsec-banner')).toBeInTheDocument();
    });

    // The banner gates itself for protected minors (LocalNsecBanner.test.tsx;
    // real-parent flip coverage in LoginDialog.test.tsx). This parent must NOT
    // gate it: unmounting on a restricted flip would freeze the banner's
    // command-boundary re-checks at their pre-flip verdict (dcadenas review on
    // #476), so the banner stays mounted here even while restricted.
    it('keeps the banner mounted while restricted so its own gate stays live', () => {
      mockUseProtectedMinorStatus.mockReturnValue(PROTECTED_STATUS);

      render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

      expect(screen.getByTestId('local-nsec-banner')).toBeInTheDocument();
    });

    it('renders no banner without a local nsec login', () => {
      mockUseNostrLogin.mockReturnValue({ logins: [] });

      render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

      expect(screen.queryByTestId('local-nsec-banner')).not.toBeInTheDocument();
    });

    it('does not expose a local nsec belonging to another account', () => {
      mockUseNostrLogin.mockReturnValue({
        logins: [{ ...LOCAL_NSEC_LOGIN, pubkey: 'b'.repeat(64) }],
      });

      render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

      expect(screen.queryByTestId('local-nsec-banner')).not.toBeInTheDocument();
    });
  });

  describe('wallet entry', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
      walletMocks.moduleGate = Promise.resolve();
      walletMocks.chunkFails = false;
      walletMocks.prefetchWhenIdle.mockClear();
      walletMocks.reloadAfterModuleLoadFailure.mockClear();
    });

    /** A fresh copy of the menu, whose lazy panel has not loaded, or failed to, in an earlier test. */
    const renderFreshMenu = async () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      vi.resetModules();
      // vi.mock keeps the module its factory first produced; doMock makes this import run it again.
      vi.doMock('@/components/WalletModal', () => walletMocks.walletModalModule());
      const { AccountSwitcher: FreshAccountSwitcher } = await import('./AccountSwitcher');
      return render(<FreshAccountSwitcher onAddAccountClick={vi.fn()} />);
    };

    it('keeps the wallet panel out of the code the account menu loads with', () => {
      expect(walletPanelLoadedWithMenu).toBe(false);
    });

    it('shows no wallet item, and prefetches nothing, with the wallet switched off', () => {
      render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

      expect(screen.queryByRole('button', { name: 'Wallet Settings' })).not.toBeInTheDocument();
      expect(walletMocks.prefetchWhenIdle).not.toHaveBeenCalled();
    });

    it('prefetches nothing while no one is signed in', () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      mockUseLoggedInAccounts.mockReturnValue({
        currentUser: undefined,
        otherUsers: [],
        removeLogin: mockRemoveLogin,
        setLogin: mockSetLogin,
      });

      const { container } = render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

      expect(container).toBeEmptyDOMElement();
      expect(walletMocks.prefetchWhenIdle).not.toHaveBeenCalled();
    });

    it('shows the wallet item at once and opens the panel from it once the panel has loaded', async () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');

      render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

      expect(screen.getByRole('button', { name: 'Wallet Settings' })).toBeInTheDocument();
      const panel = await screen.findByTestId('wallet-modal');
      expect(panel).toContainElement(screen.getByRole('button', { name: 'Wallet Settings' }));
      expect(panel).toHaveAttribute('data-default-open', 'false');
    });

    it('asks for the wallet panel to be fetched once the page is idle', async () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');

      render(<AccountSwitcher onAddAccountClick={vi.fn()} />);

      expect(walletMocks.prefetchWhenIdle).toHaveBeenCalledTimes(1);
      const [loaders] = walletMocks.prefetchWhenIdle.mock.calls[0] as [Array<() => Promise<object>>];
      expect(loaders).toHaveLength(1);
      expect(Object.keys(await loaders[0]())).toContain('WalletModal');
    });

    it('shows a tap made while the panel loads that it is loading, then opens the panel as it arrives', async () => {
      let release = () => {};
      walletMocks.moduleGate = new Promise<void>((resolve) => { release = resolve; });
      const user = userEvent.setup();
      await renderFreshMenu();

      const item = screen.getByRole('button', { name: 'Wallet Settings' });
      expect(item).toHaveAttribute('aria-busy', 'true');
      await user.click(item);
      expect(await screen.findByText('Loading…')).toBeInTheDocument();

      await act(async () => { release(); });
      expect(await screen.findByTestId('wallet-modal')).toHaveAttribute('data-default-open', 'true');
      expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    });

    it('keeps the account menu up when the panel cannot load, and offers a reload when the item is tapped', async () => {
      walletMocks.chunkFails = true;
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const user = userEvent.setup();
        await renderFreshMenu();

        await waitFor(() => expect(walletMocks.reloadAfterModuleLoadFailure).toHaveBeenCalled());
        expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
        const item = screen.getByRole('button', { name: 'Wallet Settings' });
        expect(item).toHaveAttribute('aria-busy', 'false');

        await user.click(item);
        expect(await screen.findByText("This didn't load.")).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Reload page' })).toBeVisible();

        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(screen.queryByText("This didn't load.")).not.toBeInTheDocument());
        await user.click(screen.getByRole('button', { name: /Log out/i }));
        expect(mockClearSession).toHaveBeenCalled();
      } finally {
        consoleError.mockRestore();
      }
    });
  });
});
