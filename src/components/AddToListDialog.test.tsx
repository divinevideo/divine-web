// ABOUTME: Regression test ensuring generic AddToListDialog excludes video series

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AddToListDialog } from './AddToListDialog';

const OWNER = 'a'.repeat(64);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: OWNER } }),
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      relayUrl: 'wss://relay.divine.video',
      relayUrls: ['wss://relay.divine.video'],
    },
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useVideoLists: () => ({
    data: [
      {
        id: 'plain-list',
        name: 'Weekend Favorites',
        pubkey: OWNER,
        createdAt: 100,
        members: [],
        memberCount: 0,
        videoCoordinates: [],
        public: true,
        sourceTags: [['d', 'plain-list']],
      },
      {
        id: 'my-series',
        name: 'Midnight Kitchen',
        pubkey: OWNER,
        createdAt: 200,
        members: [],
        memberCount: 0,
        videoCoordinates: [],
        public: true,
        sourceTags: [['d', 'my-series'], ['series', 'true']],
      },
    ],
    isLoading: false,
  }),
  useVideosInLists: () => ({ data: [], isLoading: false }),
  useAddVideoToList: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateVideoList: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

describe('AddToListDialog', () => {
  it('excludes video series from generic list selection', () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AddToListDialog
            videoId="clip-1"
            videoPubkey={OWNER}
            open
            onClose={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText('Weekend Favorites')).toBeInTheDocument();
    expect(screen.queryByText('Midnight Kitchen')).not.toBeInTheDocument();
  });
});
