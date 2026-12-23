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

const mockUseSeriesCoverImage = vi.fn();

vi.mock('@/hooks/useSeriesCoverImage', () => ({
  useSeriesCoverImage: (coordinate: string) => mockUseSeriesCoverImage(coordinate),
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

  it('draws each series\' first episode as its cover when the creator chose none', () => {
    mockUseSeriesCoverImage.mockImplementation((coordinate: string) => `https://media.divine.video/${coordinate.split(':')[2]}.jpg`);
    mockUseVideoLists.mockReturnValue({
      data: [videoList('cooking', 'Cooking', 10, [['d', 'cooking'], ['series', 'true']])],
      isPending: false,
      isError: false,
      refetch: mockRefetch,
    });

    const { container } = render(
      <MemoryRouter initialEntries={[`/series/${CREATOR}`]}>
        <Routes>
          <Route path="/series/:pubkey" element={<CreatorSeriesPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(mockUseSeriesCoverImage).toHaveBeenCalledWith(`34236:${CREATOR}:cooking-1`);
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://media.divine.video/cooking-1.jpg');
  });
});
