// ABOUTME: Tests chosen covers, the series' own image held behind its episode, content warnings, age restrictions and image failures

import type { ReactNode } from 'react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedVideoData } from '@/types/video';
import { SeriesCoverImage } from './SeriesCoverImage';

const { mockFetchSeriesCoverEpisode, mockQuery } = vi.hoisted(() => ({
  mockFetchSeriesCoverEpisode: vi.fn(),
  mockQuery: vi.fn(),
}));

vi.mock('@/lib/seriesCover', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/seriesCover')>(),
  fetchSeriesCoverEpisode: mockFetchSeriesCoverEpisode,
}));
vi.mock('@nostrify/react', () => ({
  useNostr: () => ({ nostr: { query: mockQuery } }),
}));
vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({ config: { relayUrl: 'wss://relay.divine.video' } }),
}));

const CREATOR = 'a'.repeat(64);
const COVER = `34236:${CREATOR}:episode-2`;
const THUMBNAIL = 'https://media.divine.video/episode-2.jpg';

function episode(overrides: Partial<ParsedVideoData> = {}): ParsedVideoData {
  return {
    id: '1'.repeat(64),
    pubkey: CREATOR,
    kind: 34236,
    createdAt: 100,
    content: '',
    videoUrl: 'https://media.divine.video/episode-2.mp4',
    thumbnailUrl: THUMBNAIL,
    hashtags: [],
    vineId: 'episode-2',
    isVineMigrated: false,
    reposts: [],
    ...overrides,
  };
}

let queryClient: QueryClient;

/** Resolves once the cover episode has loaded, so a still-loading cover cannot pass for a covered one. */
async function coverLoaded() {
  await waitFor(() => {
    const [query] = queryClient.getQueryCache().findAll({ queryKey: ['series-cover'] });
    expect(query?.state.status).toBe('success');
  });
}

function newQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** Renders with a cache of its own, unless given one to reopen a series already looked up. */
function renderCover(listImage?: string, client = newQueryClient()) {
  queryClient = client;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return render(
    <SeriesCoverImage coordinate={COVER} listImage={listImage} fallback={<span>no cover</span>} />,
    { wrapper },
  );
}

describe('SeriesCoverImage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('draws the chosen episode\'s thumbnail', async () => {
    mockFetchSeriesCoverEpisode.mockResolvedValue(episode());
    renderCover();

    expect(screen.getByText('no cover')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('series-cover-image')).toHaveAttribute('src', THUMBNAIL));
    expect(mockFetchSeriesCoverEpisode.mock.calls[0][2]).toBe(COVER);
    expect(screen.queryByText('no cover')).not.toBeInTheDocument();
  });

  it('keeps the cover of an episode with a content warning hidden', async () => {
    mockFetchSeriesCoverEpisode.mockResolvedValue(episode({ contentWarnings: ['nudity'] }));
    renderCover();

    await coverLoaded();
    expect(screen.queryByTestId('series-cover-image')).not.toBeInTheDocument();
    expect(screen.getByText('no cover')).toBeInTheDocument();
  });

  it('keeps the cover of an age-restricted episode hidden', async () => {
    mockFetchSeriesCoverEpisode.mockResolvedValue(episode({ ageRestricted: true }));
    renderCover();

    await coverLoaded();
    expect(screen.queryByTestId('series-cover-image')).not.toBeInTheDocument();
  });

  it('covers an episode found age-restricted on this device', async () => {
    const found = episode();
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify([found.id]));
    mockFetchSeriesCoverEpisode.mockResolvedValue(found);
    renderCover();

    await coverLoaded();
    expect(screen.queryByTestId('series-cover-image')).not.toBeInTheDocument();
  });

  it('draws the series\' own image once its episode clears, and holds it back while it loads or is covered', async () => {
    const image = 'https://media.divine.video/series.jpg';
    mockFetchSeriesCoverEpisode.mockResolvedValue(episode());
    const cleared = renderCover(image);
    expect(screen.getByText('no cover')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('series-cover-image')).toHaveAttribute('src', image));
    cleared.unmount();

    mockFetchSeriesCoverEpisode.mockResolvedValue(episode({ contentWarnings: ['nudity'] }));
    renderCover(image);
    await coverLoaded();
    expect(screen.queryByTestId('series-cover-image')).not.toBeInTheDocument();
    expect(screen.getByText('no cover')).toBeInTheDocument();
  });

  it('holds back the series\' own image when its episode cannot be found', async () => {
    mockFetchSeriesCoverEpisode.mockResolvedValue(null);
    renderCover('https://media.divine.video/series.jpg');
    await coverLoaded();
    expect(screen.queryByTestId('series-cover-image')).not.toBeInTheDocument();
  });

  describe('reopened after its episode went stale', () => {
    const image = 'https://media.divine.video/series.jpg';

    /** Looks a public episode up, closes the series, and lets the cached answer go stale. */
    async function openThenGoStale(listImage?: string) {
      mockFetchSeriesCoverEpisode.mockResolvedValue(episode());
      const opened = renderCover(listImage);
      expect(await screen.findByTestId('series-cover-image')).toBeInTheDocument();
      opened.unmount();
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    }

    afterEach(() => vi.restoreAllMocks());

    it.each([
      ['its episode\'s thumbnail', undefined],
      ['the series\' own image', image],
    ])('holds back %s while the refresh runs and after it fails', async (_name, listImage) => {
      await openThenGoStale(listImage);

      let failRefresh!: (error: Error) => void;
      mockFetchSeriesCoverEpisode.mockReturnValue(new Promise((_resolve, reject) => { failRefresh = reject; }));
      renderCover(listImage, queryClient);
      expect(mockFetchSeriesCoverEpisode).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('series-cover-image')).not.toBeInTheDocument();

      failRefresh(new Error('moderation check timed out'));
      await waitFor(() => {
        const [query] = queryClient.getQueryCache().findAll({ queryKey: ['series-cover'] });
        expect(query.state.status).toBe('error');
        expect(query.state.data).toBeDefined();
      });
      expect(screen.queryByTestId('series-cover-image')).not.toBeInTheDocument();
      expect(screen.getByText('no cover')).toBeInTheDocument();
    });

    it('holds the cover back while the refresh waits for a connection', async () => {
      await openThenGoStale(image);

      onlineManager.setOnline(false);
      try {
        renderCover(image, queryClient);
        expect(mockFetchSeriesCoverEpisode).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('series-cover-image')).not.toBeInTheDocument();
      } finally {
        onlineManager.setOnline(true);
      }
    });

    it('draws the cover again once the refresh clears the episode', async () => {
      await openThenGoStale(image);

      renderCover(image, queryClient);
      expect(screen.queryByTestId('series-cover-image')).not.toBeInTheDocument();
      expect(await screen.findByTestId('series-cover-image')).toHaveAttribute('src', image);
      expect(mockFetchSeriesCoverEpisode).toHaveBeenCalledTimes(2);
    });
  });

  it('draws a cover looked up moments ago right away when its series is reopened', async () => {
    mockFetchSeriesCoverEpisode.mockResolvedValue(episode());
    const opened = renderCover();
    await screen.findByTestId('series-cover-image');
    opened.unmount();

    renderCover(undefined, queryClient);
    expect(screen.getByTestId('series-cover-image')).toHaveAttribute('src', THUMBNAIL);
    expect(mockFetchSeriesCoverEpisode).toHaveBeenCalledTimes(1);
  });

  it('shows the fallback when the episode cannot be found or its image breaks', async () => {
    mockFetchSeriesCoverEpisode.mockResolvedValue(null);
    const { unmount } = renderCover();
    await coverLoaded();
    expect(screen.getByText('no cover')).toBeInTheDocument();
    unmount();

    mockFetchSeriesCoverEpisode.mockResolvedValue(episode());
    renderCover();
    fireEvent.error(await screen.findByTestId('series-cover-image'));
    expect(screen.getByText('no cover')).toBeInTheDocument();
  });
});
