// ABOUTME: Tests the labeled mixed-list card used on profiles

import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoverableList } from '@/lib/profileLists';
import { buildListPath, buildPeopleListPath } from '@/lib/eventRouting';
import { ProfileListCard } from './ProfileListCard';

const OWNER = 'a'.repeat(64);
const COVER = `34236:${OWNER}:episode-2`;
const STALE_IMAGE = 'https://media.divine.video/stale.jpg';
const EPISODE_THUMBNAIL = 'https://media.divine.video/episode-2.jpg';

const { mockUseSeriesCoverImage } = vi.hoisted(() => ({ mockUseSeriesCoverImage: vi.fn() }));
vi.mock('@/hooks/useSeriesCoverImage', () => ({ useSeriesCoverImage: mockUseSeriesCoverImage }));

function renderCard(type: DiscoverableList['type'], overrides: Partial<DiscoverableList> = {}) {
  const list: DiscoverableList = {
    key: `${type}:${OWNER}:friends`,
    type,
    id: 'friends',
    name: type === 'people' ? 'Friends' : 'Favorites',
    description: 'A very good list',
    ownerPubkey: OWNER,
    createdAt: 10,
    itemCount: type === 'people' ? 2 : 3,
    href: type === 'people'
      ? buildPeopleListPath(OWNER, 'friends')
      : buildListPath(OWNER, 'friends'),
    ...overrides,
  };

  return render(<ProfileListCard list={list} />, { wrapper: MemoryRouter });
}

describe('ProfileListCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('labels and links a people list', () => {
    renderCard('people');
    expect(screen.getByText('People list')).toBeInTheDocument();
    expect(screen.getByText('2 people')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Friends/ })).toHaveAttribute(
      'href',
      buildPeopleListPath(OWNER, 'friends'),
    );
  });

  it('labels and links a video list', () => {
    renderCard('videos');
    expect(screen.getByText('Video list')).toBeInTheDocument();
    expect(screen.getByText('3 videos')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Favorites/ })).toHaveAttribute(
      'href',
      buildListPath(OWNER, 'friends'),
    );
  });

  it('labels a series by its episodes', () => {
    renderCard('series');
    expect(screen.getByText('Series')).toBeInTheDocument();
    expect(screen.getByText('3 episodes')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Favorites/ })).toHaveAttribute(
      'href',
      buildListPath(OWNER, 'friends'),
    );
  });

  it('draws a list\'s image without looking up a cover episode', () => {
    const { container } = renderCard('videos', { image: STALE_IMAGE });
    expect(container.querySelector('img')).toHaveAttribute('src', STALE_IMAGE);
    expect(mockUseSeriesCoverImage).not.toHaveBeenCalled();
  });

  it('draws a series\' chosen cover from its episode, over a stale image', () => {
    mockUseSeriesCoverImage.mockReturnValue(EPISODE_THUMBNAIL);
    const { container } = renderCard('series', { image: STALE_IMAGE, coverCoordinate: COVER });

    expect(mockUseSeriesCoverImage).toHaveBeenCalledWith(COVER, undefined);
    const images = container.querySelectorAll('img');
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute('src', EPISODE_THUMBNAIL);
  });

  it('hands a series\' own image to its cover, which holds it back until the episode clears', () => {
    mockUseSeriesCoverImage.mockReturnValue(undefined);
    const { container } = renderCard('series', { image: STALE_IMAGE, coverCoordinate: COVER, coverListImage: STALE_IMAGE });

    expect(mockUseSeriesCoverImage).toHaveBeenCalledWith(COVER, STALE_IMAGE);
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows no image, not even a stale one, while a chosen cover is covered', () => {
    mockUseSeriesCoverImage.mockReturnValue(undefined);
    const { container } = renderCard('series', { image: STALE_IMAGE, coverCoordinate: COVER });

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });
});
