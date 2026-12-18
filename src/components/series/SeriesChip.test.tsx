// ABOUTME: Component tests for the feed and fullscreen SeriesChip

import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18nSync } from '@/lib/i18n';
import { SeriesChip } from './SeriesChip';

const i18n = initializeI18nSync({ languages: ['en'] })!;

const mockUseSeriesLookup = vi.fn();

vi.mock('@/hooks/useSeriesLookup', () => ({
  useSeriesLookup: (...args: unknown[]) => mockUseSeriesLookup(...args),
}));

const CREATOR = 'a'.repeat(64);
const SERIES_COORD = `30005:${CREATOR}:midnight-kitchen`;

describe('SeriesChip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders series name, episode number, total, and links to series playback at that episode', () => {
    mockUseSeriesLookup.mockReturnValue({
      data: {
        series: {
          id: 'midnight-kitchen',
          name: 'Midnight Kitchen',
          pubkey: CREATOR,
          createdAt: 100,
          members: [],
          memberCount: 10,
          videoCoordinates: [],
          public: true,
          sourceTags: [['d', 'midnight-kitchen'], ['series', 'true']],
        },
        episodeNumber: 3,
        totalEpisodes: 10,
        listIndex: 2,
      },
      isLoading: false,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SeriesChip
            video={{ pubkey: CREATOR, vineId: 'ep-3', seriesCoordinate: SERIES_COORD }}
          />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const link = screen.getByRole('link', { name: /Midnight Kitchen · Ep 3 of 10/i });
    expect(link).toHaveAttribute('href', `/list/${CREATOR}/midnight-kitchen?play=2`);
  });

  it('hides the chip when already playing inside the same series', () => {
    mockUseSeriesLookup.mockReturnValue({
      data: {
        series: {
          id: 'midnight-kitchen',
          name: 'Midnight Kitchen',
          pubkey: CREATOR,
          createdAt: 100,
          members: [],
          memberCount: 10,
          videoCoordinates: [],
          public: true,
          sourceTags: [['d', 'midnight-kitchen'], ['series', 'true']],
        },
        episodeNumber: 3,
        totalEpisodes: 10,
        listIndex: 2,
      },
      isLoading: false,
    });

    const { container } = render(
      <MemoryRouter>
        <SeriesChip
          video={{ pubkey: CREATOR, vineId: 'ep-3', seriesCoordinate: SERIES_COORD }}
          activeSeriesCoordinate={SERIES_COORD}
        />
      </MemoryRouter>,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when lookup resolves to null', () => {
    mockUseSeriesLookup.mockReturnValue({ data: null, isLoading: false });

    const { container } = render(
      <MemoryRouter>
        <SeriesChip video={{ pubkey: CREATOR, vineId: 'ep-1' }} />
      </MemoryRouter>,
    );

    expect(container).toBeEmptyDOMElement();
  });
});
