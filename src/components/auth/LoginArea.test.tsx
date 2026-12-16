import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initializeI18n } from '@/lib/i18n';
import { requestRegistrationDialog } from '@/lib/registrationDialogRequest';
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

  it('keeps manual sign-in available when the browser blocks session storage', async () => {
    const user = userEvent.setup();
    const blockedStorage = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage access is denied', 'SecurityError');
    });

    try {
      render(<LoginArea />);
      await user.click(screen.getByRole('button', { name: /Log in/i }));

      expect(screen.getByText('Login Dialog')).toBeInTheDocument();
      expect(mockLoginDialog).toHaveBeenLastCalledWith(
        expect.objectContaining({ initialTab: 'signin', isOpen: true }),
      );
    } finally {
      blockedStorage.mockRestore();
    }
  });

  it('opens a queued registration only once when the browser blocks session storage', () => {
    const blockedStorage = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage access is denied', 'SecurityError');
    });

    try {
      requestRegistrationDialog();
      const view = render(<LoginArea />);

      expect(screen.getByText('Login Dialog')).toBeInTheDocument();
      expect(mockLoginDialog).toHaveBeenLastCalledWith(
        expect.objectContaining({ initialTab: 'register', isOpen: true }),
      );

      view.unmount();
      render(<LoginArea />);
      expect(screen.queryByText('Login Dialog')).not.toBeInTheDocument();
    } finally {
      blockedStorage.mockRestore();
    }
  });
});
