// ABOUTME: Component tests for the creator profile Series shelf with viewer progress and See all link

import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { nip19 } from 'nostr-tools';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18nSync } from '@/lib/i18n';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { ProfileSeriesShelf } from './ProfileSeriesShelf';

const mockUseVideoLists = vi.fn();

vi.mock('@/hooks/useVideoLists', () => ({
  useVideoLists: (...args: unknown[]) => mockUseVideoLists(...args),
}));

vi.mock('@/hooks/useWatchHistoryScope', () => ({
  useWatchHistoryScope: () => ({ scope: 'viewer-1', isPending: false }),
}));

const i18n = initializeI18nSync({ languages: ['en'] })!;
const CREATOR = 'a'.repeat(64);

function makeSeries(id: string, name: string, episodes: string[], createdAt: number): VideoList {
  const coords = episodes.map((ep) => `34236:${CREATOR}:${ep}`);
  return {
    id,
    name,
    pubkey: CREATOR,
    createdAt,
    members: coords.map((value) => ({ type: 'a' as const, value })),
    memberCount: coords.length,
    videoCoordinates: coords,
    public: true,
    sourceTags: [['d', id], ['series', 'true']],
  };
}

describe('ProfileSeriesShelf', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it('hides when the creator has no public series with episodes', () => {
    mockUseVideoLists.mockReturnValue({ data: [], isLoading: false });
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <ProfileSeriesShelf pubkey={CREATOR} />
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows up to three series with watched progress and a See all link to /series/:npub', () => {
    localStorage.setItem(
      'divine-watched-videos:viewer-1',
      JSON.stringify([`${CREATOR}:34236:ep-2`]),
    );
    mockUseVideoLists.mockReturnValue({
      data: [
        makeSeries('s1', 'Midnight Kitchen', ['ep-1', 'ep-2', 'ep-3'], 40),
        makeSeries('s2', 'Skate Diaries', ['sk-1', 'sk-2'], 30),
        makeSeries('s3', 'Cat Loops', ['c-1'], 20),
        makeSeries('s4', 'Older Series', ['o-1'], 10),
      ],
      isLoading: false,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <ProfileSeriesShelf pubkey={CREATOR} />
        </MemoryRouter>
      </I18nextProvider>,
    );

    expect(screen.getByText('Midnight Kitchen')).toBeInTheDocument();
    expect(screen.getByText('Ep 2 of 3')).toBeInTheDocument();
    expect(screen.getByText('Skate Diaries')).toBeInTheDocument();
    expect(screen.getByText('2 episodes')).toBeInTheDocument();
    expect(screen.getByText('Cat Loops')).toBeInTheDocument();
    expect(screen.queryByText('Older Series')).not.toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'See all' })).toHaveAttribute(
      'href',
      `/series/${nip19.npubEncode(CREATOR)}`,
    );
  });
});
