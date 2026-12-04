// ABOUTME: Tests the series page with its real list read while the browser is offline
// ABOUTME: TanStack Query pauses that read, so the page must not claim the creator has no series

import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CreatorSeriesPage from './CreatorSeriesPage';

const CREATOR = 'a'.repeat(64);
const mockNostrQuery = vi.fn();

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({ nostr: { query: mockNostrQuery } }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: undefined }),
}));

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/series/${CREATOR}`]}>
        <Routes>
          <Route path="/series/:pubkey" element={<CreatorSeriesPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CreatorSeriesPage while offline', () => {
  afterEach(() => {
    onlineManager.setOnline(true);
    vi.clearAllMocks();
  });

  it('keeps loading until the browser is back online, then reads the series', async () => {
    mockNostrQuery.mockResolvedValue([]);
    onlineManager.setOnline(false);

    const { container } = renderPage();

    expect(container.querySelectorAll('.animate-pulse')).toHaveLength(6);
    expect(screen.queryByText('No series here yet.')).not.toBeInTheDocument();
    expect(mockNostrQuery).not.toHaveBeenCalled();

    onlineManager.setOnline(true);

    expect(await screen.findByText('No series here yet.')).toBeInTheDocument();
    expect(mockNostrQuery).toHaveBeenCalledTimes(1);
  });
});
