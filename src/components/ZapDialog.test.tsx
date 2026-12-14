import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ZapDialog } from './ZapDialog';

const mocks = vi.hoisted(() => ({
  loadMore: vi.fn(),
  zap: vi.fn(),
  setInvoice: vi.fn(),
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
  useWallet: () => ({ webln: null, hasWebLN: false, detectWebLN: vi.fn() }),
}));
vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: () => ({ load: vi.fn(), available: true }),
}));
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: (pubkey: string) => ({
    data: { metadata: { display_name: `Zapper ${pubkey.slice(0, 4)}` } },
    isLoading: false,
  }),
}));
vi.mock('@/hooks/useBatchedAuthors', () => ({
  useBatchedAuthors: mocks.useBatchedAuthors,
}));
vi.mock('@/hooks/useZaps', () => ({
  useZaps: () => ({
    zap: mocks.zap,
    isZapping: false,
    invoice: null,
    setInvoice: mocks.setInvoice,
    canReceive: true,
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
  mocks.useVideoZaps.mockReturnValue({
    entries: [
      {
        id: '11'.repeat(32),
        senderPubkey: 'bb'.repeat(32),
        amountSats: 21,
        comment: 'Fire clip!',
        createdAt: 1765500100,
        kind: 9321,
      },
    ],
    totalSats: 21,
    count: 1,
    isLoading: false,
    hasMore: true,
    isFetchingMore: false,
    isLoadMoreError: false,
    loadMore: mocks.loadMore,
  });
});

describe('ZapDialog', () => {
  it('displays verified recent zaps and wires Load more pagination', () => {
    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    expect(screen.getByTestId('zap-recent-list')).toBeInTheDocument();
    expect(screen.getByText('zapDialog.recentZapsSummary:{"total":"21"}')).toBeInTheDocument();
    expect(screen.getByText('Zapper bbbb')).toBeInTheDocument();
    expect(screen.getByText('Fire clip!')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'zapDialog.loadMoreZaps' }));
    expect(mocks.loadMore).toHaveBeenCalledTimes(1);
    expect(mocks.useBatchedAuthors).toHaveBeenCalledWith(['bb'.repeat(32)]);
  });

  it('keeps Load more reachable when the first page has zero verified entries but more pages exist', () => {
    mocks.useVideoZaps.mockReturnValue({
      entries: [],
      totalSats: 0,
      count: 0,
      isLoading: false,
      hasMore: true,
      isFetchingMore: false,
      isLoadMoreError: false,
      loadMore: mocks.loadMore,
    });

    render(<ZapDialog target={TARGET} open onOpenChange={vi.fn()} />);

    const loadMoreBtn = screen.getByRole('button', { name: 'zapDialog.loadMoreZaps' });
    fireEvent.click(loadMoreBtn);
    expect(mocks.loadMore).toHaveBeenCalledTimes(1);
  });
});
