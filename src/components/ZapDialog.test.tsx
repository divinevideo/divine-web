import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ZapDialog } from './ZapDialog';

const mocks = vi.hoisted(() => ({
  walletOptions: [] as Array<{ active?: boolean } | undefined>,
  load: vi.fn(async () => {}),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('qrcode', () => ({ default: { toDataURL: async () => '' } }));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => ({ webln: null, hasWebLN: false, detectWebLN: vi.fn() }) }));
vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: (options?: { active?: boolean }) => {
    mocks.walletOptions.push(options);
    return { load: mocks.load, available: true };
  },
}));
vi.mock('@/hooks/useZaps', () => ({
  useZaps: () => ({
    zap: vi.fn(),
    isZapping: false,
    invoice: null,
    setInvoice: vi.fn(),
    canReceive: true,
    isResolvingRecipient: false,
    walletBalance: null,
  }),
}));

const TARGET = { pubkey: 'aa'.repeat(32) };

beforeEach(() => {
  mocks.walletOptions.length = 0;
  mocks.load.mockClear();
});

describe('ZapDialog and the account check', () => {
  it('asks for the account\'s standing only while it is open: a closed dialog stays mounted and must ask a prompting signer for nothing', () => {
    const { rerender } = render(<ZapDialog target={TARGET} open={false} onOpenChange={() => {}} />);
    expect(mocks.walletOptions.length).toBeGreaterThan(0);
    expect(mocks.walletOptions.every((options) => options?.active === false)).toBe(true);
    expect(mocks.load).not.toHaveBeenCalled();

    mocks.walletOptions.length = 0;
    rerender(<ZapDialog target={TARGET} open onOpenChange={() => {}} />);
    expect(mocks.walletOptions.at(-1)).toEqual({ active: true });

    mocks.walletOptions.length = 0;
    rerender(<ZapDialog target={TARGET} open={false} onOpenChange={() => {}} />);
    expect(mocks.walletOptions.at(-1)).toEqual({ active: false });
  });
});
