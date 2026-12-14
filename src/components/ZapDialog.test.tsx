import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ZapDialog } from './ZapDialog';

const mocks = vi.hoisted(() => ({
  loadMore: vi.fn(),
  zap: vi.fn(),
  payInvoiceWithWebLN: vi.fn(),
  setInvoice: vi.fn(),
  canReceive: true,
  hasWebLN: false,
  invoice: null as string | null,
  useVideoZaps: vi.fn(),
  useBatchedAuthors: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (
      opts ? `${key}:${JSON.stringify(opts)}` : key
    ),
  }),
}));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({ webln: null, hasWebLN: mocks.hasWebLN, detectWebLN: vi.fn() }),
}));
vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: () => ({ load: vi.fn(), available: true }),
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
    isZapping: false,
    invoice: mocks.invoice,
    setInvoice: mocks.setInvoice,
    canReceive: mocks.canReceive,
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
  mocks.canReceive = true;
  mocks.hasWebLN = false;
  mocks.invoice = null;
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
    isFetchingMore: false,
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
      isFetchingMore: false,
      isLoadMoreError: false,
      loadMore: mocks.loadMore,
    });

    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    expect(screen.getByTestId('zap-cannot-receive')).toBeInTheDocument();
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
    mocks.invoice = 'lnbc210n1issuedinvoice';

    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    expect(screen.queryByTestId('zap-cannot-receive')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('lnbc210n1issuedinvoice')).toBeInTheDocument();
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
      isFetchingMore: false,
      isLoadMoreError: false,
      loadMore: mocks.loadMore,
    });

    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    expect(screen.getByText('zapDialog.recentZapsSummary:{"total":"2"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.satsAmount:{"amount":"0.5"}')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.satsAmount:{"amount":"1.5"}')).toBeInTheDocument();
  });
});
