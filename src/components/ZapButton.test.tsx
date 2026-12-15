import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ZapButton } from './ZapButton';

const VIEWER = 'bb'.repeat(32);
const CREATOR = 'aa'.repeat(32);

const mocks = vi.hoisted(() => ({
  user: null as null | { pubkey: string; method?: string },
  minor: { isKnown: true, state: 'not_protected' },
  enforcement: 'clear' as 'clear' | 'enforced' | 'unknown',
  enforcementEnabled: [] as boolean[],
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: mocks.user }) }));
vi.mock('@/hooks/useProtectedMinorStatus', () => ({ useProtectedMinorStatus: () => mocks.minor }));
vi.mock('@/hooks/useAccountEnforcement', () => ({
  useAccountEnforcement: (options: { enabled?: boolean } = {}) => {
    mocks.enforcementEnabled.push(options.enabled ?? true);
    return { state: mocks.enforcement, confirm: async () => mocks.enforcement };
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  mocks.user = null;
  mocks.minor = { isKnown: true, state: 'not_protected' };
  mocks.enforcement = 'clear';
  mocks.enforcementEnabled.length = 0;
});

describe('ZapButton', () => {
  it('renders nothing unless the wallet and zaps feature is switched on', () => {
    mocks.user = { pubkey: VIEWER };
    const { container } = render(<ZapButton target={{ pubkey: CREATOR }} />);
    expect(container).toBeEmptyDOMElement();
  });

  describe('with the feature on', () => {
    const renderEnabled = (target = { pubkey: CREATOR }) => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      return render(<ZapButton target={target} />);
    };

    it('shows a zap button to a signed-in viewer on someone else\'s content', () => {
      mocks.user = { pubkey: VIEWER };
      renderEnabled();
      expect(screen.getByRole('button', { name: 'zapDialog.zapButtonLabel' })).toBeInTheDocument();
      // The dialog and everything it loads stay out until the first tap.
      expect(screen.queryByTestId('zap-modal')).not.toBeInTheDocument();
    });

    it('is hidden for signed-out viewers and on your own content', () => {
      expect(renderEnabled().container).toBeEmptyDOMElement();
      mocks.user = { pubkey: CREATOR };
      expect(renderEnabled().container).toBeEmptyDOMElement();
    });

    it('is hidden for a protected minor, and while that status is unknown', () => {
      mocks.user = { pubkey: VIEWER };
      mocks.minor = { isKnown: true, state: 'protected' };
      expect(renderEnabled().container).toBeEmptyDOMElement();
      mocks.minor = { isKnown: false, state: 'unknown' };
      expect(renderEnabled().container).toBeEmptyDOMElement();
    });

    it('is hidden for a suspended, banned or closed account, and until the account\'s standing is known', () => {
      mocks.user = { pubkey: VIEWER, method: 'nsec' };
      mocks.enforcement = 'enforced';
      expect(renderEnabled().container).toBeEmptyDOMElement();
      mocks.enforcement = 'unknown';
      expect(renderEnabled().container).toBeEmptyDOMElement();
    });

    it.each(['extension', 'bunker'])('stays visible for a %s account whose standing has not been checked, and asks for no signature to check it', (method) => {
      mocks.user = { pubkey: VIEWER, method };
      mocks.enforcement = 'unknown';
      renderEnabled();
      expect(screen.getByRole('button', { name: 'zapDialog.zapButtonLabel' })).toBeInTheDocument();
      expect(mocks.enforcementEnabled.every((enabled) => enabled === false)).toBe(true);
    });

    it.each(['extension', 'bunker'])('is hidden for a %s account once it is known to be restricted', (method) => {
      mocks.user = { pubkey: VIEWER, method };
      mocks.enforcement = 'enforced';
      expect(renderEnabled().container).toBeEmptyDOMElement();
    });
  });
});
