import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ZapDialog } from './ZapDialog';

const mocks = vi.hoisted(() => ({
  loadMore: vi.fn(),
  zap: vi.fn(),
  payInvoiceWithWebLN: vi.fn(),
  resetInvoice: vi.fn(),
  retryEligibility: vi.fn(),
  canReceive: true,
  canRetryEligibility: true,
  hasWebLN: false,
  isZapping: false,
  issuedInvoice: null as { bolt11: string; amount: number } | null,
  language: 'en',
  useVideoZaps: vi.fn(),
  useBatchedAuthors: vi.fn(),
  walletOptions: [] as Array<{ active?: boolean } | undefined>,
  load: vi.fn(async () => {}),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (
      opts ? `${key}:${JSON.stringify(opts)}` : key
    ),
    i18n: {
      language: mocks.language,
      resolvedLanguage: mocks.language,
    },
  }),
}));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({ webln: null, hasWebLN: mocks.hasWebLN, detectWebLN: vi.fn() }),
}));
vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: (options?: { active?: boolean }) => {
    mocks.walletOptions.push(options);
    return { load: mocks.load, available: true };
  },
}));
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: (pubkey?: string) => ({
    data: pubkey ? { metadata: { display_name: `Zapper ${pubkey.slice(0, 4)}` } } : undefined,
    isLoading: false,
  }),
}));
vi.mock('@/hooks/useBatchedAuthors', () => ({
  useBatchedAuthors: mocks.useBatchedAuthors,
}));
vi.mock('@/hooks/useZaps', () => ({
  useZaps: () => ({
    zap: mocks.zap,
    payInvoiceWithWebLN: mocks.payInvoiceWithWebLN,
    isZapping: mocks.isZapping,
    issuedInvoice: mocks.issuedInvoice,
    invoice: mocks.issuedInvoice?.bolt11 ?? null,
    resetInvoice: mocks.resetInvoice,
    canReceive: mocks.canReceive,
    canRetryEligibility: mocks.canRetryEligibility,
    retryEligibility: mocks.retryEligibility,
    isResolvingRecipient: false,
    walletBalance: 500,
  }),
}));
vi.mock('@/hooks/useVideoZaps', () => ({
  useVideoZaps: mocks.useVideoZaps,
}));

const TARGET = {
  pubkey: 'aa'.repeat(32),
  event: { id: 'cc'.repeat(32), kind: 34236, dTag: 'loop-1' },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.walletOptions.length = 0;
  mocks.load.mockClear();
  mocks.canReceive = true;
  mocks.canRetryEligibility = true;
  mocks.hasWebLN = false;
  mocks.isZapping = false;
  mocks.issuedInvoice = null;
  mocks.language = 'en';
  mocks.useVideoZaps.mockReturnValue({
    entries: [
      {
        id: '11'.repeat(32),
        senderPubkey: 'bb'.repeat(32),
        attributionVerified: true,
        amountMsat: 21000,
        amountSats: 21,
        comment: 'Fire clip!',
        createdAt: 1765500200,
        kind: 9735,
      },
      {
        id: '22'.repeat(32),
        senderPubkey: null,
        attributionVerified: false,
        amountMsat: 8000,
        amountSats: 8,
        comment: '',
        createdAt: 1765500100,
        kind: 9321,
      },
    ],
    lightningTotalMsat: 21000,
    lightningTotalSats: 21,
    cashuTotalSats: 8,
    count: 2,
    isLoading: false,
    hasMore: true,
    isFetching: false,
    isLoadMoreError: false,
    loadMore: mocks.loadMore,
  });
});

describe('ZapDialog', () => {
  it('displays verified Lightning attribution, neutral Cashu nutzap rows, and Load more pagination', () => {
    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    expect(screen.getByTestId('zap-recent-list')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.recentZapsSummary:{"total":"21"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.cashuProofsSummary:{"total":"8"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.cashuProofsNote')).toBeInTheDocument();
    expect(screen.getByText('Zapper bbbb')).toBeInTheDocument();
    expect(screen.getByText('Fire clip!')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.cashuNutzapLabel')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'zapDialog.loadMoreZaps' }));
    expect(mocks.loadMore).toHaveBeenCalledTimes(1);
    expect(mocks.useBatchedAuthors).toHaveBeenCalledWith(['bb'.repeat(32)]);
  });

  it('keeps verified zap history and Load more reachable when the creator cannot currently receive zaps', () => {
    mocks.canReceive = false;
    mocks.useVideoZaps.mockReturnValue({
      entries: [
        {
          id: 'cc'.repeat(32),
          kind: 9321,
          amountMsat: 8000,
          amountSats: 8,
          senderPubkey: null,
          attributionVerified: false,
          comment: '',
          createdAt: 1765500100,
        },
      ],
      lightningTotalMsat: 0,
      lightningTotalSats: 0,
      cashuTotalSats: 8,
      count: 1,
      isLoading: false,
      hasMore: true,
      isFetching: false,
      isLoadMoreError: false,
      loadMore: mocks.loadMore,
    });

    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    expect(screen.getByTestId('zap-cannot-receive')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'walletModal.retry' }));
    expect(mocks.retryEligibility).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('zap-recent-list')).toBeInTheDocument();
    expect(screen.queryByText(/zapDialog\.recentZapsSummary/)).not.toBeInTheDocument();
    expect(screen.getByText('zapDialog.cashuProofsSummary:{"total":"8"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.cashuNutzapLabel')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.cashuProofsNote')).toBeInTheDocument();
    const loadMoreBtn = screen.getByRole('button', { name: 'zapDialog.loadMoreZaps' });
    fireEvent.click(loadMoreBtn);
    expect(mocks.loadMore).toHaveBeenCalledTimes(1);
  });

  it('keeps an already-issued Lightning invoice payable via WebLN directly even if recipient eligibility later becomes unavailable', () => {
    mocks.canReceive = false;
    mocks.hasWebLN = true;
    mocks.issuedInvoice = { bolt11: 'lnbc210n1issuedinvoice', amount: 21 };

    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    expect(screen.queryByTestId('zap-cannot-receive')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('lnbc210n1issuedinvoice')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.satsAmount:{"amount":"21"}')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'zapDialog.openInLightningWallet' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'zapDialog.payWithWebLN' }));
    expect(mocks.payInvoiceWithWebLN).toHaveBeenCalledTimes(1);
    expect(mocks.zap).not.toHaveBeenCalled();
  });

  it('formats fractional sub-satoshi Lightning amounts and exact totals', () => {
    mocks.useVideoZaps.mockReturnValue({
      entries: [
        {
          id: '33'.repeat(32),
          kind: 9735,
          amountMsat: 500,
          amountSats: 0.5,
          senderPubkey: 'bb'.repeat(32),
          attributionVerified: true,
          comment: 'Tiny zap',
          createdAt: 1765500300,
        },
        {
          id: '44'.repeat(32),
          kind: 9735,
          amountMsat: 1500,
          amountSats: 1.5,
          senderPubkey: 'bb'.repeat(32),
          attributionVerified: true,
          comment: '',
          createdAt: 1765500301,
        },
      ],
      lightningTotalMsat: 2000,
      lightningTotalSats: 2,
      cashuTotalSats: 0,
      count: 2,
      isLoading: false,
      hasMore: false,
      isFetching: false,
      isLoadMoreError: false,
      loadMore: mocks.loadMore,
    });

    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    expect(screen.getByText('zapDialog.recentZapsSummary:{"total":"2"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.satsAmount:{"amount":"0.5"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.satsAmount:{"amount":"1.5"}')).toBeInTheDocument();
  });

  it('disables amount controls while creating an invoice and displays the issued invoice amount even if the draft field changed', () => {
    const { rerender } = render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    // Choose 21 sats and submit, then mutate draft field to 1 sat while simulating an in-flight invoice creation.
    const amountInput = screen.getByPlaceholderText('zapDialog.customAmountPlaceholder') as HTMLInputElement;
    const commentInput = screen.getByPlaceholderText('zapDialog.commentPlaceholder') as HTMLTextAreaElement;
    fireEvent.change(amountInput, { target: { value: '21' } });
    expect(amountInput.value).toBe('21');

    fireEvent.click(screen.getByRole('button', { name: 'zapDialog.zapSats:{"amount":"21"}' }));
    expect(mocks.zap).toHaveBeenCalledWith(21, '');

    // Even if the draft field changed to 1 before isZapping disabled it,
    // the payment screen binds to the issued invoice's amount (21), never the draft (1).
    fireEvent.change(amountInput, { target: { value: '1' } });
    expect(amountInput.value).toBe('1');

    mocks.isZapping = true;
    rerender(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);
    expect(amountInput).toBeDisabled();
    expect(commentInput).toBeDisabled();
    for (const preset of screen.getAllByRole('radio')) {
      expect(preset).toBeDisabled();
    }

    mocks.isZapping = false;
    mocks.issuedInvoice = { bolt11: 'lnbc210n1issuedinvoice', amount: 21 };
    rerender(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    expect(screen.getByDisplayValue('lnbc210n1issuedinvoice')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.satsAmount:{"amount":"21"}')).toBeInTheDocument();
    expect(screen.queryByText('zapDialog.satsAmount:{"amount":"1"}')).not.toBeInTheDocument();
  });

  it('formats zap history rows and totals using the active app i18n language', () => {
    mocks.language = 'de';
    mocks.useVideoZaps.mockReturnValue({
      entries: [
        {
          id: '55'.repeat(32),
          kind: 9735,
          amountMsat: 1234,
          amountSats: 1.234,
          senderPubkey: 'bb'.repeat(32),
          attributionVerified: true,
          comment: 'Präzise',
          createdAt: 1765500400,
        },
        {
          id: '66'.repeat(32),
          kind: 9321,
          amountMsat: 1500000,
          amountSats: 1500,
          senderPubkey: null,
          attributionVerified: false,
          comment: '',
          createdAt: 1765500399,
        },
      ],
      lightningTotalMsat: 1234,
      lightningTotalSats: 1.234,
      cashuTotalSats: 1500,
      count: 2,
      isLoading: false,
      hasMore: false,
      isFetching: false,
      isLoadMoreError: false,
      loadMore: mocks.loadMore,
    });

    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    // German uses comma as decimal separator and dot as thousands separator.
    expect(screen.getByText('zapDialog.recentZapsSummary:{"total":"1,234"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.satsAmount:{"amount":"1,234"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.cashuProofsSummary:{"total":"1.500"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.satsAmount:{"amount":"1.500"}')).toBeInTheDocument();
  });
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
