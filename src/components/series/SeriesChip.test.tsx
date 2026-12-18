// ABOUTME: Component tests for the feed and fullscreen SeriesChip

import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { nip19 } from 'nostr-tools';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18nSync } from '@/lib/i18n';
import { SeriesChip } from './SeriesChip';

const i18n = initializeI18nSync({ languages: ['en'] })!;

const mockUseSeriesLookup = vi.fn();
const mockGetSubdomainUser = vi.fn();
const mockExitFullscreen = vi.fn();
const mockFullscreenState = vi.fn();

vi.mock('@/hooks/useSubdomainUser', () => ({
  getSubdomainUser: () => mockGetSubdomainUser(),
}));

vi.mock('@/hooks/useSeriesLookup', () => ({
  useSeriesLookup: (...args: unknown[]) => mockUseSeriesLookup(...args),
}));

vi.mock('@/contexts/FullscreenFeedContext', () => ({
  useFullscreenFeed: () => ({
    state: mockFullscreenState(),
    exitFullscreen: mockExitFullscreen,
  }),
}));

const CREATOR = 'a'.repeat(64);
const SERIES_COORD = `30005:${CREATOR}:midnight-kitchen`;

describe('SeriesChip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSubdomainUser.mockReturnValue(null);
    mockFullscreenState.mockReturnValue({ isOpen: false, requestId: 0 });
  });

  it('leaves another creator\'s profile subdomain for the series player, like the card\'s other links', () => {
    const resolved = {
      data: {
        series: {
          id: 'midnight-kitchen',
          name: 'Midnight Kitchen',
          pubkey: CREATOR,
          createdAt: 100,
          members: [],
          memberCount: 3,
          videoCoordinates: [],
          public: true,
          sourceTags: [['d', 'midnight-kitchen'], ['series', 'true']],
        },
        episodeNumber: 2,
        totalEpisodes: 3,
        listIndex: 1,
      },
      isLoading: false,
    };
    mockUseSeriesLookup.mockReturnValue(resolved);
    const chip = () => (
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SeriesChip video={{ pubkey: CREATOR, vineId: 'ep-2', seriesCoordinate: SERIES_COORD }} />
        </MemoryRouter>
      </I18nextProvider>
    );
    const subdomainOf = (pubkey: string) => ({ pubkey, npub: nip19.npubEncode(pubkey), apexDomain: 'divine.video' });

    // A repost of this episode seen on someone else's subdomain.
    mockGetSubdomainUser.mockReturnValue(subdomainOf('b'.repeat(64)));
    const { unmount } = render(chip());
    expect(screen.getByRole('link')).toHaveAttribute('href', `https://divine.video/list/${CREATOR}/midnight-kitchen?play=1`);
    unmount();

    // On the creator's own subdomain the series player stays local.
    mockGetSubdomainUser.mockReturnValue(subdomainOf(CREATOR));
    render(chip());
    expect(screen.getByRole('link')).toHaveAttribute('href', `/list/${CREATOR}/midnight-kitchen?play=1`);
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

  it('carries the exact episode across same-tab navigation if the series order changed', () => {
    mockUseSeriesLookup.mockReturnValue({ data: {
      series: { id: 'midnight-kitchen', name: 'Midnight Kitchen', pubkey: CREATOR },
      episodeNumber: 2, totalEpisodes: 3, listIndex: 1,
    } });
    function LocationState() {
      const location = useLocation();
      return <p>{location.state?.seriesEpisodeCoordinate}</p>;
    }
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SeriesChip video={{ pubkey: CREATOR, vineId: 'ep-2', seriesCoordinate: SERIES_COORD }} />
          <LocationState />
        </MemoryRouter>
      </I18nextProvider>,
    );
    fireEvent.click(screen.getByRole('link'));
    expect(screen.getByText(`34236:${CREATOR}:ep-2`)).toBeInTheDocument();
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

  it('closes the originating fullscreen overlay on a same-tab click', () => {
    mockFullscreenState.mockReturnValue({ isOpen: true, requestId: 42 });
    mockUseSeriesLookup.mockReturnValue({
      data: {
        series: {
          id: 'Midnight-Kitchen',
          name: 'Midnight Kitchen',
          pubkey: CREATOR,
          createdAt: 100,
          members: [],
          memberCount: 5,
          videoCoordinates: [],
          public: true,
          sourceTags: [['d', 'Midnight-Kitchen'], ['series', 'true']],
        },
        episodeNumber: 2,
        totalEpisodes: 5,
        listIndex: 1,
      },
      isLoading: false,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SeriesChip
            video={{ pubkey: CREATOR, vineId: 'ep-2', seriesCoordinate: `30005:${CREATOR}:Midnight-Kitchen` }}
            activeSeriesCoordinate={`30005:${CREATOR}:midnight-kitchen`}
          />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const link = screen.getByRole('link', { name: /Midnight Kitchen · Ep 2 of 5/i });
    fireEvent.click(link);
    expect(mockExitFullscreen).toHaveBeenCalledWith(42);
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
