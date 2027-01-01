import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSupportDmConversationPath } from '@/lib/dmAccessPolicy';
import { LOCALE_STORAGE_KEY } from '@/lib/i18n/config';
import { initializeI18n } from '@/lib/i18n';
import { APP_STORE_URL, PLAY_STORE_URL } from '@/lib/mobileStoreLinks';
import { AppSidebar } from './AppSidebar';
import type { CategoryWithConfig } from '@/hooks/useCategories';
import type { PlatformStats } from '@/hooks/usePlatformStats';

const RECOVERED_VINE_COUNT = 2158963;
const RECOVERED_VINES_LABEL = `${RECOVERED_VINE_COUNT.toLocaleString()} Vines recuperados`;

const { mockNavigate, mockSetTheme, mockCategories, shell, mockStats, walletPanel } = vi.hoisted(() => ({
  mockStats: { current: undefined as PlatformStats | undefined },
  walletPanel: { renders: 0 },
  mockNavigate: vi.fn(),
  mockSetTheme: vi.fn(),
  mockCategories: [] as CategoryWithConfig[],
  shell: {
    user: null as { pubkey: string } | null,
    isAuthPending: false,
    isRenewingSession: false,
    canUseDirectMessages: false,
  },
}));

vi.mock('@/hooks/useCategories', () => ({
  useCategories: () => ({ data: mockCategories }),
}));

vi.mock('@/hooks/usePlatformStats', () => ({
  usePlatformStats: () => ({ data: mockStats.current }),
}));

vi.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ displayTheme: 'light', setTheme: mockSetTheme }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: shell.user,
    isAuthPending: shell.isAuthPending,
    isRenewingSession: shell.isRenewingSession,
  }),
}));

vi.mock('@/hooks/useNotifications', () => ({
  useUnreadNotificationCount: () => ({ data: 0 }),
}));

vi.mock('@/hooks/useDirectMessages', () => ({
  useDmCapability: () => ({
    canUseDirectMessages: shell.canUseDirectMessages,
  }),
  useUnreadDmCount: () => ({ data: 0 }),
}));

vi.mock('@/hooks/useSubdomainNavigate', () => ({
  useSubdomainNavigate: () => mockNavigate,
}));

vi.mock('@/hooks/useSubdomainUser', () => ({
  getSubdomainUser: () => null,
}));

vi.mock('@/components/auth/LoginArea', () => ({
  LoginArea: () => <div data-testid="login-area" />,
}));

// Wired like the real panel: the sidebar's button becomes the dialog's trigger.
vi.mock('@/components/WalletModal', async () => {
  const { Dialog, DialogContent, DialogTitle, DialogTrigger } = await import('@/components/ui/dialog');
  return {
    WalletModal: ({ children, defaultOpen }: { children?: React.ReactNode; defaultOpen?: boolean }) => {
      walletPanel.renders += 1;
      return (
        <Dialog defaultOpen={defaultOpen}>
          <DialogTrigger asChild>{children}</DialogTrigger>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>synthetic wallet panel</DialogTitle>
          </DialogContent>
        </Dialog>
      );
    },
  };
});

describe('AppSidebar', () => {
  beforeEach(async () => {
    mockStats.current = { total_events: 0, total_videos: 0, vine_videos: RECOVERED_VINE_COUNT };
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

    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'es');

    await initializeI18n({ force: true, languages: ['en-US'] });

    mockNavigate.mockReset();
    mockSetTheme.mockReset();
    mockCategories.length = 0;
    shell.user = null;
    shell.isAuthPending = false;
    shell.isRenewingSession = false;
    shell.canUseDirectMessages = false;
    walletPanel.renders = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function setLanguages(languages: readonly string[]) {
    Object.defineProperty(window.navigator, 'languages', {
      configurable: true,
      value: languages,
    });
  }

  it.each([true, false])('offers configured community chat in production (configured: %s)', configured => {
    vi.stubEnv('DEV', false); vi.stubEnv('VITE_CHAT_POC_ENABLED', 'false');
    vi.stubEnv('VITE_CONCORD_INVITE_URL', configured ? 'https://synthetic.example/invite/naddr1synthetic#synthetic' : '');
    render(<MemoryRouter><AppSidebar /></MemoryRouter>);
    if (configured) {
      fireEvent.click(screen.getByRole('button', { name: 'Chat de la comunidad' }));
      expect(mockNavigate).toHaveBeenCalledWith('/chat');
    } else expect(screen.queryByRole('button', { name: 'Chat de la comunidad' })).not.toBeInTheDocument();
  });

  it('lets signed-out visitors return Home from Discover', () => {
    renderSidebar('/discovery/classics');
    fireEvent.click(screen.getByRole('button', { name: 'Inicio' }));
    expect(mockNavigate).toHaveBeenCalledWith('/');
  });

  it('renders translated shell labels and a translated DMCA action', () => {
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: 'Buscar' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Terminos y codigo abierto' }));

    const dmcaButton = screen.getByRole('button', { name: 'DMCA y derechos de autor' });
    expect(dmcaButton).toBeVisible();

    fireEvent.click(dmcaButton);

    expect(mockNavigate).toHaveBeenCalledWith('/dmca');
  });

  it('links account portability and deletion docs from the terms section', () => {
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Terminos y codigo abierto' }));

    fireEvent.click(screen.getByRole('button', { name: 'Account Portability' }));
    expect(mockNavigate).toHaveBeenCalledWith('/exit');

    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
    expect(mockNavigate).toHaveBeenCalledWith('/delete-account');
  });

  it.each(['false', 'true'])(
    'links the recovered Vines total to /archive and hides the retired Popular restorations link (flag=%s)',
    (flagValue) => {
      vi.stubEnv('VITE_POPULAR_RESTORATIONS_ENABLED', flagValue);
      render(
        <MemoryRouter initialEntries={['/discovery/classics']}>
          <AppSidebar />
          <Routes>
            <Route path="/discovery/classics" element={<h1>Classics feed</h1>} />
            <Route path="/archive" element={<h1>Vine archive</h1>} />
          </Routes>
        </MemoryRouter>,
      );

      expect(screen.queryByRole('link', { name: 'Restauraciones populares' })).not.toBeInTheDocument();

      const recoveredLink = screen.getByRole('link', { name: RECOVERED_VINES_LABEL });
      expect(recoveredLink).toHaveAttribute('href', '/archive');

      fireEvent.click(recoveredLink);

      expect(screen.getByRole('heading', { name: 'Vine archive' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Acerca de Divine' })).toHaveAttribute('aria-expanded', 'false');
    },
  );

  it('does not show a zero archive total', () => {
    // Funnelcake answers 200 with vine_videos: 0 when its count query fails,
    // so a zero means "unknown", not "none recovered".
    vi.stubEnv('VITE_POPULAR_RESTORATIONS_ENABLED', 'true');
    mockStats.current = { total_events: 0, total_videos: 0, vine_videos: 0 };
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/vines (recovered|recuperados)/i)).not.toBeInTheDocument();
  });

  it('shows both store badges', () => {
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'Download Divine on the App Store' })).toHaveAttribute(
      'href',
      APP_STORE_URL,
    );
    expect(screen.getByRole('link', { name: 'Get Divine on Google Play' })).toHaveAttribute(
      'href',
      PLAY_STORE_URL,
    );
  });

  it('offers RSS feeds on the first render', () => {
    render(<MemoryRouter><AppSidebar /></MemoryRouter>);

    fireEvent.click(screen.getByRole('button', { name: 'Feeds RSS' }));
    expect(screen.getByRole('link', { name: 'Videos mas recientes' })).toHaveAttribute(
      'href',
      'https://api.divine.video/feed/latest',
    );
  });

  it('shows the App Store badge regardless of browser locale', () => {
    // A bare language tag with no region used to skip the storefront lookup
    // entirely, which hid the badge. The link is static now.
    setLanguages(['en']);

    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'Download Divine on the App Store' })).toBeVisible();
  });

  it('renders the App Store badge without injecting a third-party script', () => {
    // The badge must not depend on a network call: under the Fastly edge
    // shell's CSP the lookup script was blocked and the badge disappeared.
    const scriptsBefore = document.head.getElementsByTagName('script').length;

    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'Download Divine on the App Store' })).toBeVisible();
    expect(document.head.getElementsByTagName('script')).toHaveLength(scriptsBefore);
  });

  it('renders translated category labels from category config', () => {
    mockCategories.push({
      name: 'music',
      video_count: 42,
      config: {
        label: 'Music',
        emoji: '🎵',
      },
    });

    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: /categorias/i })).toBeVisible();
    expect(screen.getByRole('button', { name: /musica/i })).toBeVisible();
  });

  it('navigates to the services directory from the top-level nav', () => {
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Services' }));
    expect(mockNavigate).toHaveBeenCalledWith('/services');
  });

  it('shows the translated leaderboard after Popular and navigates there for visitors', () => {
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    const leaderboard = screen.getByRole('button', { name: 'Tabla de líderes' });
    const popular = screen.getByRole('button', { name: 'Popular' });
    expect(screen.getByRole('navigation')).toContainElement(leaderboard);
    expect(popular.compareDocumentPosition(leaderboard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(leaderboard);
    expect(mockNavigate).toHaveBeenCalledWith('/leaderboard');
  });

  it('shows the leaderboard for signed-in visitors', () => {
    shell.user = { pubkey: 'a'.repeat(64) };
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: 'Tabla de líderes' })).toBeVisible();
  });

  it('marks the leaderboard active on its route', () => {
    render(
      <MemoryRouter initialEntries={['/leaderboard']}>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: 'Tabla de líderes' })).toHaveClass('bg-primary');
  });

  it('keeps the supporters entry inside the navigation landmark', () => {
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    const supporters = screen.getByRole('button', { name: 'Supporters de Divine' });
    expect(screen.getByRole('navigation')).toContainElement(supporters);
    fireEvent.click(supporters);
    expect(mockNavigate).toHaveBeenCalledWith('/supporters');
  });

  it('marks the services nav item active on the prerendered /services/ URL', () => {
    // Cloudflare Pages 308-redirects /services to /services/, so a direct hit,
    // reload, or shared link always lands on the trailing-slash form.
    render(
      <MemoryRouter initialEntries={['/services/']}>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: 'Services' })).toHaveClass(
      'bg-primary',
    );
  });

  it('links to the FAQ and services directory from the footer Divine links', async () => {
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /acerca de divine/i }));

    const link = await screen.findByRole('link', { name: 'Services' });
    expect(link).toHaveAttribute('href', '/services');
    expect(screen.getByRole('link', { name: 'Preguntas frecuentes' })).toHaveAttribute('href', '/faq');
  });

  it('links to Divine TV from the main navigation and the footer Divine links', async () => {
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    const navLink = screen.getByRole('link', { name: 'Divine TV' });
    expect(screen.getByRole('navigation')).toContainElement(navLink);
    expect(navLink).toHaveAttribute('href', 'https://tv.divine.video');
    expect(navLink).toHaveAttribute('target', '_blank');
    expect(navLink).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(navLink).toHaveAttribute('rel', expect.stringContaining('noreferrer'));

    fireEvent.click(screen.getByRole('button', { name: /acerca de divine/i }));

    const links = await screen.findAllByRole('link', { name: 'Divine TV' });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute('href', 'https://tv.divine.video');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
      expect(link).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
    }
  });

  it('keeps the language chooser collapsed until opened', () => {
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: /idioma: español/i })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'English' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /idioma: español/i }));

    expect(screen.getByRole('button', { name: 'English' })).toBeVisible();
  });

  function renderSidebar(path = '/') {
    const tree = () => (
      <MemoryRouter initialEntries={[path]}>
        <AppSidebar />
      </MemoryRouter>
    );
    const view = render(tree());
    return { rerender: () => view.rerender(tree()) };
  }

  function precedes(first: Element, second: Element) {
    return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  describe('account area', () => {
    it.each([
      ['signed in', { pubkey: 'a'.repeat(64) }],
      ['signed out', null],
    ])('sits under the logo, above the store badges and the navigation (%s)', (_label, user) => {
      shell.user = user;
      renderSidebar();

      const account = screen.getByTestId('login-area');
      expect(precedes(screen.getByRole('button', { name: 'Go to home' }), account)).toBe(true);
      expect(precedes(account, screen.getByRole('link', { name: 'Download Divine on the App Store' }))).toBe(true);
      expect(precedes(account, screen.getByRole('navigation'))).toBe(true);
    });

    // jsdom lays nothing out, so this pins the rule: the scroll area clips anything above its top
    // edge, and the Log in button lifts 2px on hover and draws its focus ring 4px outside itself,
    // both at once when it is focused and hovered.
    it('leaves room above it for the Log in button to lift and show its focus ring', () => {
      renderSidebar();

      expect(screen.getByTestId('login-area').parentElement).toHaveClass('pt-1.5');
    });

    it('is the same element while a session is renewed', () => {
      shell.user = { pubkey: 'a'.repeat(64) };
      const { rerender } = renderSidebar();
      const account = screen.getByTestId('login-area');

      shell.user = null;
      shell.isAuthPending = true;
      shell.isRenewingSession = true;
      rerender();

      expect(screen.getByTestId('login-area')).toBe(account);
    });
  });

  describe('wallet entry', () => {
    const walletName = 'Cartera Lightning';

    it('opens the wallet panel from the main navigation, and again after it is closed', async () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      shell.user = { pubkey: 'a'.repeat(64) };
      renderSidebar();

      const wallet = screen.getByRole('button', { name: walletName });
      expect(screen.getByRole('navigation')).toContainElement(wallet);

      fireEvent.click(wallet);
      expect(await screen.findByText('synthetic wallet panel')).toBeVisible();

      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByText('synthetic wallet panel')).not.toBeInTheDocument());

      // The second open goes through the panel's own trigger, which needs the sidebar's button.
      fireEvent.click(screen.getByRole('button', { name: walletName }));
      expect(await screen.findByText('synthetic wallet panel')).toBeVisible();
    });

    // Whether its code is fetched before then is SidebarWalletEntry.test's to check.
    it('does not render the panel until it is asked for', () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      shell.user = { pubkey: 'a'.repeat(64) };
      renderSidebar();

      expect(screen.getByRole('button', { name: walletName })).toBeVisible();
      expect(walletPanel.renders).toBe(0);
    });

    it('is not offered to a signed-out visitor', () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      renderSidebar();

      expect(screen.queryByRole('button', { name: walletName })).not.toBeInTheDocument();
    });

    it('is not offered while the wallet is switched off', () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'false');
      shell.user = { pubkey: 'a'.repeat(64) };
      renderSidebar();

      expect(screen.queryByRole('button', { name: walletName })).not.toBeInTheDocument();
    });

    it('keeps an open panel while a session is renewed, and goes once the account is signed out', async () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      shell.user = { pubkey: 'a'.repeat(64) };
      const { rerender } = renderSidebar();
      fireEvent.click(screen.getByRole('button', { name: walletName }));
      expect(await screen.findByText('synthetic wallet panel')).toBeVisible();

      shell.user = null;
      shell.isAuthPending = true;
      shell.isRenewingSession = true;
      rerender();
      expect(screen.getByText('synthetic wallet panel')).toBeVisible();

      shell.isAuthPending = false;
      shell.isRenewingSession = false;
      rerender();
      await waitFor(() => expect(screen.queryByText('synthetic wallet panel')).not.toBeInTheDocument());
      expect(screen.queryByRole('button', { name: walletName, hidden: true })).not.toBeInTheDocument();
    });

    // What the panel holds, such as a half-typed wallet connection, belongs to the account it
    // was opened for.
    it('closes an open panel when another account is signing in', async () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      shell.user = { pubkey: 'a'.repeat(64) };
      const { rerender } = renderSidebar();
      fireEvent.click(screen.getByRole('button', { name: walletName }));
      expect(await screen.findByText('synthetic wallet panel')).toBeVisible();

      // A hosted sign-in for another account, still being looked up: pending, but not a renewal.
      shell.user = null;
      shell.isAuthPending = true;
      rerender();
      await waitFor(() => expect(screen.queryByText('synthetic wallet panel')).not.toBeInTheDocument());

      shell.user = { pubkey: 'b'.repeat(64) };
      shell.isAuthPending = false;
      rerender();
      expect(screen.getByRole('button', { name: walletName })).toBeVisible();
      expect(screen.queryByText('synthetic wallet panel')).not.toBeInTheDocument();
    });

    it('closes an open panel when the account menu switches to another account', async () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      shell.user = { pubkey: 'a'.repeat(64) };
      const { rerender } = renderSidebar();
      fireEvent.click(screen.getByRole('button', { name: walletName }));
      expect(await screen.findByText('synthetic wallet panel')).toBeVisible();

      shell.user = { pubkey: 'b'.repeat(64) };
      rerender();

      await waitFor(() => expect(screen.queryByText('synthetic wallet panel')).not.toBeInTheDocument());
      expect(screen.getByRole('button', { name: walletName })).toBeVisible();
    });
  });

  describe('settings entry', () => {
    it('opens settings from the main navigation for a signed-in user', () => {
      shell.user = { pubkey: 'a'.repeat(64) };
      renderSidebar();

      const settings = screen.getByRole('button', { name: 'Ajustes' });
      expect(screen.getByRole('navigation')).toContainElement(settings);
      fireEvent.click(settings);
      expect(mockNavigate).toHaveBeenCalledWith('/settings/moderation');
    });

    it('is marked active on every settings page', () => {
      shell.user = { pubkey: 'a'.repeat(64) };
      renderSidebar('/settings/relays');

      expect(screen.getByRole('button', { name: 'Ajustes' })).toHaveClass('bg-primary');
    });

    it('is not offered to a signed-out visitor', () => {
      renderSidebar();

      expect(screen.queryByRole('button', { name: 'Ajustes' })).not.toBeInTheDocument();
    });
  });

  it('labels and opens the canonical Support conversation', () => {
    shell.user = { pubkey: 'a'.repeat(64) };
    shell.canUseDirectMessages = true;
    render(
      <MemoryRouter>
        <AppSidebar />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Mensaje al soporte' }));
    expect(mockNavigate).toHaveBeenCalledWith(getSupportDmConversationPath());
  });
});
