// ABOUTME: Component tests for Discovery's Series tab rows, episode previews, watched progress, and error/empty states

import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18nSync } from '@/lib/i18n';
import type { DiscoveredSeriesItem } from '@/hooks/useSeriesDiscovery';
import { SeriesDiscoveryTab } from './SeriesDiscoveryTab';

const mockUseSeriesDiscovery = vi.fn();

vi.mock('@/hooks/useSeriesDiscovery', () => ({
  useSeriesDiscovery: () => mockUseSeriesDiscovery(),
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({
    data: {
      metadata: {
        name: 'Chef Alice',
      },
    },
  }),
}));

vi.mock('@/hooks/useWatchHistoryScope', () => ({
  useWatchHistoryScope: () => ({ scope: 'viewer-1', isPending: false }),
}));

const i18n = initializeI18nSync({ languages: ['en'] })!;
const CREATOR = 'a'.repeat(64);

const sampleSeries: DiscoveredSeriesItem = {
  coordinate: `30005:${CREATOR}:midnight-kitchen`,
  pubkey: CREATOR,
  listId: 'midnight-kitchen',
  title: 'Midnight Kitchen',
  description: 'Late night 6-second recipes',
  episodeCount: 3,
  updatedAt: 200,
  previews: [
    {
      number: 1,
      videoId: '1'.repeat(64),
      title: 'Garlic Toast',
      thumbnailUrl: 'https://media.divine.video/ep1.jpg',
      listIndex: 0,
      episodeCoordinate: `34236:${CREATOR}:ep-1`,
    },
    {
      number: 2,
      videoId: '2'.repeat(64),
      title: 'Miso Ramen',
      thumbnailUrl: 'https://media.divine.video/ep2.jpg',
      listIndex: 1,
      episodeCoordinate: `34236:${CREATOR}:ep-2`,
    },
  ],
};

function renderTab() {
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <SeriesDiscoveryTab />
      </MemoryRouter>
    </I18nextProvider>,
  );
}

describe('SeriesDiscoveryTab', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it('renders series rows with header link, episode preview links, watched bar, and next-unwatched play indicator', () => {
    // Mark ep-1 watched so ep-2 is the first unwatched episode.
    localStorage.setItem(
      'divine-watched-videos:viewer-1',
      JSON.stringify([`${CREATOR}:34236:ep-1`]),
    );
    mockUseSeriesDiscovery.mockReturnValue({
      series: [sampleSeries],
      isLoading: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    renderTab();

    const seriesLink = screen.getByRole('link', { name: /Midnight Kitchen/i });
    expect(seriesLink).toHaveAttribute('href', `/list/${CREATOR}/midnight-kitchen`);
    expect(screen.getByText('Chef Alice')).toBeInTheDocument();
    expect(screen.getByText('3 episodes')).toBeInTheDocument();

    const ep1Link = screen.getByRole('link', { name: /Ep 1.*Garlic Toast.*Watched/i });
    const ep2Link = screen.getByRole('link', { name: /Ep 2.*Miso Ramen.*Next up/i });
    expect(ep1Link).toHaveAttribute(
      'href',
      `/list/${CREATOR}/midnight-kitchen?play=0&episode=${encodeURIComponent(`34236:${CREATOR}:ep-1`)}`,
    );
    expect(ep2Link).toHaveAttribute(
      'href',
      `/list/${CREATOR}/midnight-kitchen?play=1&episode=${encodeURIComponent(`34236:${CREATOR}:ep-2`)}`,
    );
    expect(ep2Link).toHaveAttribute('data-next-unwatched', 'true');
    expect(ep1Link).not.toHaveAttribute('data-next-unwatched', 'true');
  });

  it('routes unverified previews to the series page without fabricating Ep badges or ?play= indices', () => {
    mockUseSeriesDiscovery.mockReturnValue({
      series: [{
        ...sampleSeries,
        previews: [
          {
            videoId: '9'.repeat(64),
            title: 'Unverified Clip',
            thumbnailUrl: 'https://media.divine.video/ep9.jpg',
          },
        ],
      }],
      isLoading: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    renderTab();

    const previewLink = screen.getByRole('link', { name: 'Unverified Clip' });
    expect(previewLink).toHaveAttribute('href', `/list/${CREATOR}/midnight-kitchen`);
    expect(screen.queryByText(/Ep 1/)).not.toBeInTheDocument();
  });

  it('keeps Load more reachable when the current page is entirely filtered out but more pages exist', () => {
    const fetchNextPage = vi.fn();
    mockUseSeriesDiscovery.mockReturnValue({
      series: [],
      isLoading: false,
      isError: false,
      hasNextPage: true,
      isFetchingNextPage: false,
      fetchNextPage,
      refetch: vi.fn(),
    });

    renderTab();

    expect(screen.queryByText(/No series yet/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Load more series/i }));
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('retries fetchNextPage (not refetch) when loading the next page fails after a filtered page', () => {
    const fetchNextPage = vi.fn();
    const refetch = vi.fn();
    mockUseSeriesDiscovery.mockReturnValue({
      series: [],
      isLoading: false,
      isError: true,
      isFetchNextPageError: true,
      hasNextPage: true,
      isFetchingNextPage: false,
      fetchNextPage,
      refetch,
    });

    renderTab();

    fireEvent.click(screen.getByRole('button', { name: /Try again/i }));
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
  });

  it('retries refetch (not fetchNextPage) when a background refresh fails with existing rows', () => {
    const fetchNextPage = vi.fn();
    const refetch = vi.fn();
    mockUseSeriesDiscovery.mockReturnValue({
      series: [sampleSeries],
      isLoading: false,
      isError: true,
      isFetchNextPageError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage,
      refetch,
    });

    renderTab();

    fireEvent.click(screen.getByRole('button', { name: /Try again/i }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(fetchNextPage).not.toHaveBeenCalled();
  });

  it('shows a retryable error state when discovery fails', () => {
    const refetch = vi.fn();
    mockUseSeriesDiscovery.mockReturnValue({
      series: [],
      isLoading: false,
      isError: true,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch,
    });

    renderTab();

    fireEvent.click(screen.getByRole('button', { name: /Try again/i }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('omits episode thumbnail images when maskThumbnail is true and renders them when verified safe', () => {
    mockUseSeriesDiscovery.mockReturnValue({
      series: [{
        ...sampleSeries,
        previews: [
          {
            ...sampleSeries.previews[0],
            maskThumbnail: true,
          },
          {
            ...sampleSeries.previews[1],
            maskThumbnail: false,
          },
        ],
      }],
      isLoading: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    const { container } = renderTab();
    const images = Array.from(container.querySelectorAll('img')).map((img) => img.getAttribute('src'));
    expect(images).not.toContain('https://media.divine.video/ep1.jpg');
    expect(images).toContain('https://media.divine.video/ep2.jpg');
  });

  it('shows an empty state when no series are returned', () => {
    mockUseSeriesDiscovery.mockReturnValue({
      series: [],
      isLoading: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    renderTab();

    expect(screen.getByText(/No series yet/i)).toBeInTheDocument();
  });
});
