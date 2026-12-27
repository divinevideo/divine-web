import { Outlet } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createHead, UnheadProvider } from '@unhead/react/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getProductAnalyticsUtm } from '@/lib/analyticsClient';
import { viewEventPublishQueue } from '@/lib/viewEventQueue';
import { initializeI18n } from '@/lib/i18n';
import { consumeRegistrationDialogRequest } from '@/lib/registrationDialogRequest';
import AppRouter from './AppRouter';
import communityFixture from '../test-fixtures/concord/community-interop.json';

interface CurrentUserMock {
  user: { pubkey: string } | undefined;
  isAuthPending: boolean;
  isRenewingSession?: boolean;
}

const { mockUseCurrentUser, homePageMounts } = vi.hoisted(() => ({
  mockUseCurrentUser: vi.fn<() => CurrentUserMock>(() => ({
    user: undefined,
    isAuthPending: true,
  })),
  homePageMounts: { count: 0 },
}));

vi.mock('./hooks/useCurrentUser', () => ({
  useCurrentUser: () => mockUseCurrentUser(),
}));

vi.mock('./hooks/useNostrPublish', () => ({ useNostrPublishEvent: () => vi.fn() }));

vi.mock('./hooks/useSubdomainUser', () => ({
  getSubdomainUser: () => null,
}));

vi.mock('./components/ScrollToTop', () => ({
  ScrollToTop: () => null,
}));

vi.mock('./components/AnalyticsPageTracker', () => ({
  AnalyticsPageTracker: () => null,
}));

vi.mock('./components/AnalyticsUserTracker', () => ({
  AnalyticsUserTracker: () => null,
}));

vi.mock('@/components/AppLayout', () => ({
  AppLayout: () => <Outlet />,
}));

vi.mock('./components/auth/LoginDialog', () => ({
  default: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) =>
    isOpen ? <div role="dialog"><button onClick={onClose}>Cancel</button></div> : null,
}));

vi.mock('./pages/LinkedAccountsSettingsPage', () => ({
  default: () => <div data-testid="private-linked-accounts" />,
}));

vi.mock('./pages/AnalyticsPage', () => ({
  default: () => <div data-testid="analytics-page" />,
}));

vi.mock('./pages/NIP19Page', () => ({
  NIP19Page: () => <div data-testid="nip19-page" />,
}));

vi.mock('./pages/PrivacyPage', () => ({
  default: () => <div>Privacy destination</div>,
}));

vi.mock('./pages/ArchivePage', () => ({
  default: () => <h1>Vine archive</h1>,
}));

vi.mock('./pages/VideoPage', () => {
  return {
    default: function VideoPage() {
      return <h1>Classic video</h1>;
    },
    VideoPage: () => <h1>Classic video</h1>,
  };
});

vi.mock('@/hooks/useVideoByIdFunnelcake', () => ({
  useVideoByIdFunnelcake: () => ({ video: { id: 'b'.repeat(64) }, isLookupPending: false }),
}));

vi.mock('./pages/DiscoveryPage', () => ({
  default: () => <div data-testid="discovery-page" />,
}));

vi.mock('./pages/RecentRestorationsPage', () => ({
  default: () => <h1>Popular restorations</h1>,
}));

vi.mock('./pages/HashtagPage', async () => {
  const { useParams } = await import('react-router-dom');
  return {
    default: function HashtagPage() {
      const { tag } = useParams();
      return <h1>#{tag}</h1>;
    },
  };
});

vi.mock('./pages/ExitStartPage', () => ({
  ExitStartPage: () => <div data-testid="exit-start-page" />,
}));

vi.mock('./pages/Index', () => ({
  default: () => <div data-testid="index-page" />,
}));

vi.mock('./pages/HomePage', async () => {
  const { useEffect } = await import('react');
  return {
    default: function HomePage() {
      useEffect(() => {
        homePageMounts.count += 1;
      }, []);
      return <div data-testid="home-page" />;
    },
  };
});

vi.mock('./pages/CollabsPage', () => ({
  default: () => <div data-testid="collabs-page" />,
}));

vi.mock('./pages/chat/ChatPage', () => ({
  default: () => <div data-testid="chat-page" />,
}));

vi.mock('@/components/MarketingLayout', () => ({
  MarketingLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

function renderRouter() {
  const head = createHead();
  return render(
    <UnheadProvider head={head}>
      <AppRouter />
    </UnheadProvider>,
  );
}

describe('AppRouter', () => {
  beforeEach(async () => {
    mockUseCurrentUser.mockReset();
    mockUseCurrentUser.mockReturnValue({
      user: undefined,
      isAuthPending: true,
    });
    sessionStorage.clear();
    window.history.pushState({}, '', '/');
    await initializeI18n({ force: true, languages: ['en-US'] });
  });

  it('keeps a connected accounts deep link through loading, login and sign-out', async () => {
    const path = '/settings/linked-accounts';
    window.history.pushState({}, '', path);
    const view = renderRouter();
    const setAccount = (user: CurrentUserMock['user']) => {
      mockUseCurrentUser.mockReturnValue({ user, isAuthPending: false });
      view.rerender(<UnheadProvider head={createHead()}><AppRouter /></UnheadProvider>);
    };

    expect(screen.getByRole('status', { name: 'Verifying...' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Log in' })).not.toBeInTheDocument();
    setAccount(undefined);
    expect(await screen.findByRole('heading', { name: 'Connected accounts' })).toBeInTheDocument();
    expect(screen.queryByTestId('private-linked-accounts')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(window.location.pathname).toBe(path);
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

    setAccount({ pubkey: 'a'.repeat(64) });
    expect(await screen.findByTestId('private-linked-accounts')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(window.location.pathname).toBe(path);
    setAccount(undefined);
    expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument();
    expect(screen.queryByTestId('private-linked-accounts')).not.toBeInTheDocument();
  });

  it('keeps a shared home compilation URL available while signing in', async () => {
    mockUseCurrentUser.mockReturnValue({ user: undefined, isAuthPending: false });
    window.history.pushState({}, '', '/home/play?sort=top#3');

    renderRouter();

    expect(await screen.findByTestId('home-page')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/home/play');
    expect(window.location.search).toBe('?sort=top');
    expect(window.location.hash).toBe('#3');
  });

  it('opens the privacy page from the privacy-policy URL', async () => {
    window.history.pushState({}, '', '/privacy-policy?utm_source=store#retention');

    renderRouter();

    expect(await screen.findByText('Privacy destination')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/privacy');
    expect(window.location.search).toBe('?utm_source=store');
    expect(window.location.hash).toBe('#retention');
  });

  it('serves a classic video at its original path without redirecting', async () => {
    window.history.pushState({}, '', '/v/legacy12345?source=search&q=loops#comments');

    renderRouter();

    expect(await screen.findByRole('heading', { name: 'Classic video' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/v/legacy12345');
    expect(window.location.search).toBe('?source=search&q=loops');
    expect(window.location.hash).toBe('#comments');
  });

  it('routes the public archive page at /archive', async () => {
    window.history.pushState({}, '', '/archive');

    renderRouter();

    expect(await screen.findByRole('heading', { name: 'Vine archive' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/archive');
  });

  it('returns a disabled restorations deep link to Classics', async () => {
    vi.stubEnv('VITE_POPULAR_RESTORATIONS_ENABLED', '');
    try {
      window.history.pushState({}, '', '/discovery/classics/restored');
      renderRouter();

      expect(await screen.findByTestId('discovery-page')).toBeInTheDocument();
      expect(window.location.pathname).toBe('/discovery/classics');
      expect(screen.queryByRole('heading', { name: 'Popular restorations' })).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('opens a restorations deep link when enabled', async () => {
    vi.stubEnv('VITE_POPULAR_RESTORATIONS_ENABLED', 'true');
    try {
      window.history.pushState({}, '', '/discovery/classics/restored');
      renderRouter();

      expect(await screen.findByRole('heading', { name: 'Popular restorations' })).toBeInTheDocument();
      expect(window.location.pathname).toBe('/discovery/classics/restored');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // A reload of a logged-in page has a moment before the saved sign-in
  // finishes loading (divine-web#266). That moment must not show the
  // not-found page, or the page's own signed-out fallback.
  it('shows a loading state on a logged-in page while sign-in is still loading', async () => {
    window.history.pushState({}, '', '/analytics');

    const view = renderRouter();

    expect(screen.getByRole('status', { name: 'Verifying...' })).toBeInTheDocument();
    expect(screen.queryByTestId('analytics-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('nip19-page')).not.toBeInTheDocument();

    mockUseCurrentUser.mockReturnValue({
      user: { pubkey: 'a'.repeat(64) },
      isAuthPending: false,
    });
    view.rerender(
      <UnheadProvider head={createHead()}>
        <AppRouter />
      </UnheadProvider>,
    );

    expect(await screen.findByTestId('analytics-page')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/analytics');
  });

  // A hosted session renews its token while the reader is on the page, and
  // has no user until the new token resolves. Unmounting the page then would
  // throw away what it holds, such as a half-written message.
  it('keeps a logged-in page mounted while a hosted session renews its token', async () => {
    const signedIn = { user: { pubkey: 'a'.repeat(64) }, isAuthPending: false };
    const rerenderRouter = (view: ReturnType<typeof renderRouter>) =>
      view.rerender(
        <UnheadProvider head={createHead()}>
          <AppRouter />
        </UnheadProvider>,
      );
    homePageMounts.count = 0;
    mockUseCurrentUser.mockReturnValue(signedIn);
    window.history.pushState({}, '', '/home');

    const view = renderRouter();
    expect(await screen.findByTestId('home-page')).toBeInTheDocument();
    mockUseCurrentUser.mockReturnValue({
      user: undefined,
      isAuthPending: true,
      isRenewingSession: true,
    });
    rerenderRouter(view);

    expect(screen.getByTestId('home-page')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Verifying...' })).not.toBeInTheDocument();

    mockUseCurrentUser.mockReturnValue(signedIn);
    rerenderRouter(view);

    expect(screen.getByTestId('home-page')).toBeInTheDocument();
    expect(homePageMounts.count).toBe(1);
  });

  // Signing out into a saved login that is still loading, or switching to
  // one, is a new sign-in rather than a renewal. Keeping the page mounted
  // would show its signed-out fallback until the next account loads.
  it('shows the loading state again when a later sign-in is still loading', async () => {
    const rerenderRouter = (view: ReturnType<typeof renderRouter>) =>
      view.rerender(
        <UnheadProvider head={createHead()}>
          <AppRouter />
        </UnheadProvider>,
      );
    mockUseCurrentUser.mockReturnValue({
      user: { pubkey: 'a'.repeat(64) },
      isAuthPending: false,
    });
    window.history.pushState({}, '', '/home');

    const view = renderRouter();
    expect(await screen.findByTestId('home-page')).toBeInTheDocument();
    mockUseCurrentUser.mockReturnValue({ user: undefined, isAuthPending: true });
    rerenderRouter(view);

    expect(screen.getByRole('status', { name: 'Verifying...' })).toBeInTheDocument();
    expect(screen.queryByTestId('home-page')).not.toBeInTheDocument();
    const send = vi.fn();
    await expect(viewEventPublishQueue.enqueue(send, 'a'.repeat(64))).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();

    mockUseCurrentUser.mockReturnValue({
      user: { pubkey: 'b'.repeat(64) },
      isAuthPending: false,
    });
    rerenderRouter(view);

    expect(await screen.findByTestId('home-page')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/home');
  });

  it('keeps logged-in pages unavailable once sign-in has finished without a user', async () => {
    mockUseCurrentUser.mockReturnValue({
      user: undefined,
      isAuthPending: false,
    });
    window.history.pushState({}, '', '/home');

    renderRouter();

    expect(screen.queryByTestId('home-page')).not.toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Verifying...' })).not.toBeInTheDocument();
    expect(await screen.findByTestId('nip19-page')).toBeInTheDocument();
  });

  it('redirects the retired new-video feed to hot', async () => {
    window.history.pushState({}, '', '/discovery/new');

    renderRouter();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/discovery/hot');
    });
    expect(screen.getByTestId('discovery-page')).toBeInTheDocument();
  });

  it('shows the 404 page without reporting an application error', async () => {
    window.history.pushState({}, '', '/missing/page');
    // Sentry captures both levels as issues (src/lib/sentry.ts).
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      renderRouter();

      expect(await screen.findByRole('heading', { name: '404' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Get Me Outta Here!' })).toHaveAttribute('href', '/');
      expect(consoleError).not.toHaveBeenCalled();
      // BrowserRouter logs its one-time v7 future-flag notices in development
      // only; which test triggers them depends on run order, so skip them.
      const warnings = consoleWarn.mock.calls.filter(
        ([message]) => !String(message).includes('React Router Future Flag Warning'),
      );
      expect(warnings).toEqual([]);
    } finally {
      consoleError.mockRestore();
      consoleWarn.mockRestore();
    }
  });

  it('redirects retired invite URLs to ordinary signup with sanitized campaign attribution', async () => {
    mockUseCurrentUser.mockReturnValue({
      user: undefined,
      isAuthPending: false,
    });
    window.history.pushState(
      {},
      '',
      '/invite/ABCD-1234?utm_source=Old-Invite&utm_campaign=launch-1&utm_term=secret&next=/admin',
    );

    renderRouter();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/');
    });
    expect(window.location.search).toBe('');
    expect(sessionStorage.getItem('openSignup')).toBe('1');
    expect(getProductAnalyticsUtm()).toEqual({
      utm_source: 'old-invite',
      utm_campaign: 'launch-1',
    });
    expect(screen.getByTestId('index-page')).toBeInTheDocument();
  });

  it('redirects retired invite URLs away from signup while a session is active', async () => {
    mockUseCurrentUser.mockReturnValue({
      user: { pubkey: 'a'.repeat(64) },
      isAuthPending: false,
    });
    window.history.pushState({}, '', '/invite/ABCD-1234');

    renderRouter();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
    });
    expect(sessionStorage.getItem('openSignup')).toBeNull();
    expect(screen.getByTestId('home-page')).toBeInTheDocument();
  });

  it('redirects a retired invite to signup when the browser blocks session storage', async () => {
    mockUseCurrentUser.mockReturnValue({ user: undefined, isAuthPending: false });
    window.history.pushState({}, '', '/invite/ABCD-1234');
    const blockedStorage = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage access is denied', 'SecurityError');
    });

    try {
      renderRouter();

      expect(await screen.findByTestId('index-page')).toBeInTheDocument();
      expect(window.location.pathname).toBe('/');
      expect(consumeRegistrationDialogRequest()).toBe(true);
    } finally {
      blockedStorage.mockRestore();
    }
  });

  it('waits for session restoration before redirecting a stale session to signup', async () => {
    window.history.pushState({}, '', '/invite/ABCD-1234');

    const view = renderRouter();

    expect(window.location.pathname).toBe('/invite/ABCD-1234');
    expect(sessionStorage.getItem('openSignup')).toBeNull();
    expect(screen.getByRole('status', { name: 'Verifying...' })).toBeInTheDocument();

    mockUseCurrentUser.mockReturnValue({
      user: undefined,
      isAuthPending: false,
    });
    view.rerender(
      <UnheadProvider head={createHead()}>
        <AppRouter />
      </UnheadProvider>,
    );

    await waitFor(() => {
      expect(window.location.pathname).toBe('/');
    });
    expect(sessionStorage.getItem('openSignup')).toBe('1');
  });

  it('routes chat invite links (naddr in the path) to the chat page instead of the retired invite redirect', async () => {
    mockUseCurrentUser.mockReturnValue({
      user: undefined,
      isAuthPending: false,
    });
    window.history.pushState({}, '', '/invite/naddr1xyz#AAEAESIzRFVmd4iZqrvM3e7_');

    renderRouter();

    expect(await screen.findByTestId('chat-page')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/invite/naddr1xyz');
    expect(sessionStorage.getItem('openSignup')).toBeNull();
  });

  it('keeps collaborator invitations routed separately', async () => {
    mockUseCurrentUser.mockReturnValue({
      user: { pubkey: 'a'.repeat(64) },
      isAuthPending: false,
    });
    window.history.pushState({}, '', '/collabs/invite');

    renderRouter();

    expect(await screen.findByTestId('collabs-page')).toBeInTheDocument();
  });

  it('routes the account portability entry point at /exit', async () => {
    window.history.pushState({}, '', '/exit');

    renderRouter();

    expect(
      await screen.findByRole('heading', { name: 'Move your Divine account' }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('nip19-page')).not.toBeInTheDocument();
  });

  it.each(['/tag', '/%74ag'])('opens the hashtag from an RSS channel link at %s', async (prefix) => {
    window.history.pushState({}, '', `${prefix}/caf%C3%A9%3Fmusic%23live?sort=recent#videos`);

    renderRouter();

    expect(await screen.findByRole('heading', { name: '#café?music#live' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/hashtag/caf%C3%A9%3Fmusic%23live');
    expect(window.location.search).toBe('?sort=recent');
    expect(window.location.hash).toBe('#videos');
  });

  it('routes the public download page outside the app shell', async () => {
    window.history.pushState({}, '', '/download');

    renderRouter();

    expect(await screen.findByRole('heading', { name: 'Get Divine' })).toBeInTheDocument();
    expect(screen.queryByTestId('nip19-page')).not.toBeInTheDocument();
  });

  it('redirects the legacy account portability docs path to /exit', async () => {
    window.history.pushState({}, '', '/account-portability');

    renderRouter();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/exit');
    });
  });

  it('routes the account export tool at /exit/start', async () => {
    window.history.pushState({}, '', '/exit/start');

    renderRouter();

    expect(await screen.findByTestId('exit-start-page')).toBeInTheDocument();
  });

  it('routes the delete account guide', async () => {
    window.history.pushState({}, '', '/delete-account');

    renderRouter();

    expect(
      await screen.findByRole('heading', { name: 'Delete your Divine account' }),
    ).toBeInTheDocument();
  });
});

describe('production community route entry', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it.each([
    { name: 'configured community', invite: communityFixture.inviteUrl, preview: false, path: '/chat' },
    { name: 'configured community invite deep link', invite: communityFixture.inviteUrl, preview: false, path: '/invite/naddr1synthetic' },
    { name: 'capability invite without a configured default', invite: '', preview: false, path: new URL(communityFixture.inviteUrl).pathname },
    { name: 'real-only entry without configuration', invite: '', preview: false, path: '/chat' },
    { name: 'invalid configured community', invite: 'invalid configured invite', preview: false, path: '/chat' },
    { name: 'existing preview POC', invite: '', preview: true, path: '/chat' },
  ])('mounts the chat page for $name in a production build', async ({ invite, preview, path }) => {
    vi.stubEnv('DEV', false); vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_CHAT_POC_ENABLED', preview ? 'true' : 'false');
    vi.stubEnv('VITE_CONCORD_INVITE_URL', invite);
    vi.resetModules();
    const { default: ProductionRouter } = await import('./AppRouter');
    mockUseCurrentUser.mockReturnValue({ user: undefined, isAuthPending: false });
    window.history.replaceState({}, '', path);
    render(<UnheadProvider head={createHead()}><ProductionRouter /></UnheadProvider>);
    expect(await screen.findByTestId('chat-page')).toBeInTheDocument();
  });
});
