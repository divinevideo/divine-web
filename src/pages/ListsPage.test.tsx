import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ListsPage from './ListsPage';

const mockUseCurrentUser = vi.fn();
const mockUseVideoLists = vi.fn();
const mockUseTrendingVideoLists = vi.fn();
const mockUseFollowedUsersLists = vi.fn();
const mockUseFollowList = vi.fn();
const mockUseSeriesCoverImage = vi.fn();

vi.mock('@/hooks/useSeriesCoverImage', () => ({
  useSeriesCoverImage: (coordinate: string, listImage?: string) => mockUseSeriesCoverImage(coordinate, listImage),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const translations: Record<string, string> = {
        'listsPage.createList': 'Create List',
        'listsPage.createFirstList': 'Create Your First List',
        'listsPage.createVideoList': 'Video list',
        'listsPage.createPeopleList': 'People list',
      };
      return translations[key] ?? key;
    },
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => mockUseCurrentUser(),
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useVideoLists: () => mockUseVideoLists(),
  useTrendingVideoLists: () => mockUseTrendingVideoLists(),
  useFollowedUsersLists: () => mockUseFollowedUsersLists(),
}));

vi.mock('@/hooks/useFollowList', () => ({
  useFollowList: () => mockUseFollowList(),
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({
    data: { metadata: { name: 'Liz' } },
  }),
}));

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children: ReactNode;
    onClick?: () => void;
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}));

vi.mock('@/components/CreateListDialog', () => ({
  CreateListDialog: ({ open }: { open: boolean }) => (
    open ? <div role="dialog" aria-label="Create video list" /> : null
  ),
}));

vi.mock('@/components/CreatePeopleListDialog', () => ({
  CreatePeopleListDialog: ({ open }: { open: boolean }) => (
    open ? <div role="dialog" aria-label="Create people list" /> : null
  ),
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <ListsPage />
    </MemoryRouter>,
  );
}

describe('ListsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    mockUseVideoLists.mockReturnValue({ data: [], isLoading: false });
    mockUseTrendingVideoLists.mockReturnValue({ data: [], isLoading: false });
    mockUseFollowedUsersLists.mockReturnValue({ data: [], isLoading: false });
    mockUseFollowList.mockReturnValue({ data: [] });
  });

  it('keeps video-list creation reachable from the create chooser', () => {
    renderPage();

    fireEvent.click(screen.getAllByRole('button', { name: /Video list/ })[0]);

    expect(screen.getByRole('dialog', { name: 'Create video list' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Create people list' })).not.toBeInTheDocument();
  });

  it('offers people-list creation from the same create chooser', () => {
    renderPage();

    fireEvent.click(screen.getAllByRole('button', { name: /People list/ })[0]);

    expect(screen.getByRole('dialog', { name: 'Create people list' })).toBeInTheDocument();
  });

  it('keeps the empty-state create chooser wired to video-list creation', () => {
    renderPage();

    expect(screen.getByRole('button', { name: /Create Your First List/ })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Video list/ })[1]);

    expect(screen.getByRole('dialog', { name: 'Create video list' })).toBeInTheDocument();
  });

  it('draws a series\' chosen cover from its episode instead of a stale image', () => {
    const owner = 'a'.repeat(64);
    const chosen = `34236:${owner}:ep-2`;
    mockUseSeriesCoverImage.mockReturnValue('https://media.divine.video/ep-2.jpg');
    mockUseVideoLists.mockReturnValue({
      isLoading: false,
      data: [{
        id: 'midnight-kitchen',
        name: 'Midnight Kitchen',
        image: 'https://media.divine.video/stale.jpg',
        pubkey: owner,
        createdAt: 100,
        members: [{ type: 'a', value: chosen }],
        memberCount: 1,
        videoCoordinates: [chosen],
        public: true,
        thumbnailEventId: chosen,
        sourceTags: [['d', 'midnight-kitchen'], ['series', 'true'], ['thumbnail', chosen], ['a', chosen]],
      }],
    });

    renderPage();

    expect(mockUseSeriesCoverImage).toHaveBeenCalledWith(chosen, undefined);
    expect(screen.getByRole('img', { name: 'Midnight Kitchen' })).toHaveAttribute('src', 'https://media.divine.video/ep-2.jpg');
  });

  it('shows no image, not even a stale one, while a series\' chosen cover is covered', () => {
    const owner = 'a'.repeat(64);
    const chosen = `34236:${owner}:ep-2`;
    mockUseSeriesCoverImage.mockReturnValue(undefined);
    mockUseVideoLists.mockReturnValue({
      isLoading: false,
      data: [{
        id: 'midnight-kitchen',
        name: 'Midnight Kitchen',
        image: 'https://media.divine.video/stale.jpg',
        pubkey: owner,
        createdAt: 100,
        members: [{ type: 'a', value: chosen }],
        memberCount: 1,
        videoCoordinates: [chosen],
        public: true,
        thumbnailEventId: chosen,
        sourceTags: [['d', 'midnight-kitchen'], ['series', 'true'], ['thumbnail', chosen], ['a', chosen]],
      }],
    });

    renderPage();

    expect(screen.getByText('Midnight Kitchen')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Midnight Kitchen' })).not.toBeInTheDocument();
  });

  it('passes a series\' own image to its first episode\'s cover when none is chosen', () => {
    const owner = 'a'.repeat(64);
    const first = `34236:${owner}:ep-1`;
    const second = `34236:${owner}:ep-2`;
    const ownImage = 'https://media.divine.video/series-art.jpg';
    mockUseSeriesCoverImage.mockImplementation((_coordinate: string, listImage?: string) => listImage);
    mockUseVideoLists.mockReturnValue({
      isLoading: false,
      data: [{
        id: 'midnight-kitchen',
        name: 'Midnight Kitchen',
        image: ownImage,
        pubkey: owner,
        createdAt: 100,
        members: [{ type: 'a', value: first }, { type: 'a', value: second }],
        memberCount: 2,
        videoCoordinates: [first, second],
        public: true,
        sourceTags: [['d', 'midnight-kitchen'], ['series', 'true'], ['image', ownImage], ['a', first], ['a', second]],
      }],
    });

    renderPage();

    expect(mockUseSeriesCoverImage).toHaveBeenCalledWith(first, ownImage);
    expect(screen.getByRole('img', { name: 'Midnight Kitchen' })).toHaveAttribute('src', ownImage);
  });
});
