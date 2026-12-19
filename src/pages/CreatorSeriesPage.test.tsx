// ABOUTME: Tests the public page listing every series one creator made

import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nip19 } from 'nostr-tools';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { buildListPath } from '@/lib/eventRouting';
import CreatorSeriesPage from './CreatorSeriesPage';

const CREATOR = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const mockUseVideoLists = vi.fn();
const mockRefetch = vi.fn();
const mockCurrentUser = vi.fn();

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: mockCurrentUser() }),
}));

vi.mock('@/components/series/CreateSeriesDialog', () => ({
  CreateSeriesDialog: ({ open }: { open: boolean }) => open ? <div role="dialog" aria-label="Create series" /> : null,
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useVideoLists: (...args: unknown[]) => mockUseVideoLists(...args),
}));

function videoList(id: string, name: string, createdAt: number, sourceTags: string[][]): VideoList {
  // Three videos, but another creator's is not an episode, so a series card says 2.
  const videoCoordinates = [
    `34236:${CREATOR}:${id}-1`,
    `34236:${OTHER}:guest-video`,
    `34236:${CREATOR}:${id}-2`,
  ];
  return {
    id,
    name,
    pubkey: CREATOR,
    createdAt,
    members: videoCoordinates.map((value) => ({ type: 'a' as const, value })),
    memberCount: videoCoordinates.length,
    videoCoordinates,
    public: true,
    sourceTags: [['d', id], ...sourceTags],
  };
}

function mockLists(data: VideoList[], overrides: Record<string, unknown> = {}) {
  mockUseVideoLists.mockReturnValue({
    data,
    isPending: false,
    isError: false,
    refetch: mockRefetch,
    ...overrides,
  });
}

function renderPage(identifier: string = CREATOR) {
  return render(
    <MemoryRouter initialEntries={[`/series/${identifier}`]}>
      <Routes>
        <Route path="/series/:pubkey" element={<CreatorSeriesPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('CreatorSeriesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCurrentUser.mockReturnValue(undefined);
    mockLists([
      videoList('first-season', 'First season', 10, [['series', 'true']]),
      videoList('favorites', 'Favorites', 30, []),
      videoList('second-season', 'Second season', 20, [['series', 'true']]),
    ]);
  });

  it("lists only the creator's series, newest first, each linking to its list page", () => {
    renderPage();

    expect(mockUseVideoLists).toHaveBeenCalledWith(CREATOR);
    expect(screen.queryByText('Favorites')).not.toBeInTheDocument();

    const links = screen.getAllByRole('link', { name: /season/ });
    expect(links.map((link) => link.textContent)).toEqual([
      expect.stringContaining('Second season'),
      expect.stringContaining('First season'),
    ]);
    expect(links[0]).toHaveAttribute('href', buildListPath(CREATOR, 'second-season'));
    expect(links[1]).toHaveAttribute('href', buildListPath(CREATOR, 'first-season'));
    expect(screen.getAllByText('2 episodes')).toHaveLength(2);
  });

  it('shows empty series and creation on the owner gallery only', () => {
    const empty = { ...videoList('new-series', 'New series', 40, [['series', 'true']]), members: [], memberCount: 0, videoCoordinates: [] };
    mockLists([empty]);
    mockCurrentUser.mockReturnValue({ pubkey: CREATOR });
    const { unmount } = renderPage();
    expect(screen.getByRole('link', { name: /New series/ })).toHaveAttribute('href', buildListPath(CREATOR, 'new-series'));
    fireEvent.click(screen.getByRole('button', { name: 'Create series' }));
    expect(screen.getByRole('dialog', { name: 'Create series' })).toBeInTheDocument();
    unmount();
    mockCurrentUser.mockReturnValue({ pubkey: OTHER });
    renderPage();
    expect(screen.queryByRole('link', { name: /New series/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create series' })).not.toBeInTheDocument();
  });

  it('accepts the creator as an npub', () => {
    renderPage(nip19.npubEncode(CREATOR));

    expect(mockUseVideoLists).toHaveBeenCalledWith(CREATOR);
    expect(screen.getByText('Second season')).toBeInTheDocument();
  });

  it('says so when the link does not name a creator', () => {
    renderPage('not-a-key');

    expect(screen.getByText('That series link is not valid.')).toBeInTheDocument();
    expect(mockUseVideoLists).not.toHaveBeenCalled();
  });

  it('says so when the creator has no series', () => {
    mockLists([videoList('favorites', 'Favorites', 30, [])]);
    renderPage();

    expect(screen.getByText('No series here yet.')).toBeInTheDocument();
  });

  it('offers a retry when the lists did not load', () => {
    mockLists([], { isError: true });
    renderPage();

    expect(screen.getByText('Series did not load.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });
});
