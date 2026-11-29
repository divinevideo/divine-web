import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initializeI18n } from '@/lib/i18n';
import { LegacyInviteRedirectPage } from '@/pages/LegacyInviteRedirectPage';
import { LoginArea } from './LoginArea';

const mockCloseLoginDialog = vi.fn();
const mockLoginDialog = vi.fn(
  ({ isOpen }: { isOpen: boolean; initialTab?: 'register' | 'signin' }) =>
    isOpen ? <div>Login Dialog</div> : null,
);

vi.mock('@/hooks/useLoggedInAccounts', () => ({
  useLoggedInAccounts: () => ({
    currentUser: null,
  }),
}));

vi.mock('@/contexts/LoginDialogContext', () => ({
  useLoginDialog: () => ({
    closeLoginDialog: mockCloseLoginDialog,
    isOpen: false,
  }),
}));

vi.mock('./LoginDialog', () => ({
  default: (props: { isOpen: boolean; initialTab?: 'register' | 'signin' }) =>
    mockLoginDialog(props),
}));

describe('LoginArea', () => {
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
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('opens the sign-in dialog from the public entry point', async () => {
    const user = userEvent.setup();

    render(<LoginArea />);

    expect(screen.queryByRole('button', { name: /Join Waitlist/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Get Early Access/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Log in/i }));

    expect(screen.getByText('Login Dialog')).toBeInTheDocument();
    expect(mockLoginDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ initialTab: 'signin', isOpen: true }),
    );
  });

  it('opens the registration tab for an explicit signup deep link', async () => {
    sessionStorage.setItem('openSignup', 'true');

    render(<LoginArea />);

    expect(await screen.findByText('Login Dialog')).toBeInTheDocument();
    expect(mockLoginDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ initialTab: 'register', isOpen: true }),
    );
  });

  function denySessionStorage() {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Access is denied for this document.', 'SecurityError');
    });
  }

  it('keeps the log-in button usable when the browser denies session storage', async () => {
    denySessionStorage();
    const user = userEvent.setup();

    render(<LoginArea />);
    await user.click(screen.getByRole('button', { name: /Log in/i }));

    expect(screen.getByText('Login Dialog')).toBeInTheDocument();
    expect(mockLoginDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ initialTab: 'signin', isOpen: true }),
    );
  });

  it('opens signup once after a retired invite when session storage is denied', async () => {
    denySessionStorage();

    const view = render(
      <MemoryRouter initialEntries={['/invite/retired-code']}>
        <Routes>
          <Route path="/invite/:code" element={
            <LegacyInviteRedirectPage hasUser={false} isSessionResolving={false} />
          } />
          <Route path="/" element={<LoginArea />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Login Dialog')).toBeInTheDocument();
    expect(mockLoginDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ initialTab: 'register', isOpen: true }),
    );

    view.unmount();
    render(<LoginArea />);
    expect(screen.queryByText('Login Dialog')).not.toBeInTheDocument();
  });
});
