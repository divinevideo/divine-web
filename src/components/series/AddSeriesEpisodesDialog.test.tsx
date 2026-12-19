// ABOUTME: Component tests for AddSeriesEpisodesDialog tap-order numbering, cross-series move prompt, and retry retention

import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { initializeI18nSync } from '@/lib/i18n';
import plCommon from '@/lib/i18n/locales/pl/common.json';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { AddSeriesEpisodesDialog } from './AddSeriesEpisodesDialog';

const mockQuery = vi.fn();
const mockAddPublished = vi.fn();
const mockToast = vi.fn();

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({ nostr: { query: mockQuery } }),
}));

vi.mock('@/hooks/useSeriesMutations', () => ({
  useAddPublishedVideosToSeries: () => ({
    mutateAsync: mockAddPublished,
    isPending: false,
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

const i18n = initializeI18nSync({ languages: ['en'] })!;
const OWNER = 'a'.repeat(64);

const targetSeries: VideoList = {
  id: 'target-series',
  name: 'Midnight Kitchen',
  pubkey: OWNER,
  createdAt: 100,
  members: [{ type: 'a', value: `34236:${OWNER}:ep-1` }],
  memberCount: 1,
  videoCoordinates: [`34236:${OWNER}:ep-1`],
  public: true,
  sourceTags: [['d', 'target-series'], ['series', 'true']],
};

function makeVideoEvent(dTag: string, title: string, extraTags: string[][] = []): NostrEvent {
  return {
    id: `${dTag.padEnd(64, '0')}`.slice(0, 64),
    pubkey: OWNER,
    kind: 34236,
    created_at: 200,
    content: title,
    sig: '1'.repeat(128),
    tags: [
      ['d', dTag],
      ['title', title],
      ['imeta', 'url https://media.divine.video/clip.mp4', 'm video/mp4'],
      ...extraTags,
    ],
  };
}

describe('AddSeriesEpisodesDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mockQuery.mockResolvedValue([
      makeVideoEvent('ep-1', 'Already In Series'),
      makeVideoEvent('ep-2', 'Standalone Clip'),
      makeVideoEvent('ep-3', 'From Another Series', [['a', `30005:${OWNER}:other-series`, '', 'series']]),
    ]);
  });

  it('numbers selected videos in tap order, asks confirmation before moving from another series, and retains failed picks', async () => {
    mockAddPublished.mockResolvedValueOnce({
      succeeded: [`34236:${OWNER}:ep-2`],
      failed: [{ coordinate: `34236:${OWNER}:ep-3`, error: 'relay error' }],
      targetAppendFailed: false,
      cleanupFailed: [],
      pendingListUpdates: null,
      updatedSeries: null,
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onClose = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <AddSeriesEpisodesDialog open onClose={onClose} series={targetSeries} />
        </I18nextProvider>
      </QueryClientProvider>,
    );

    // Already-included ep-1 is excluded from the picker.
    expect(await screen.findByText('Standalone Clip')).toBeInTheDocument();
    expect(screen.queryByText('Already In Series')).not.toBeInTheDocument();

    // Tap ep-2 then ep-3 -> numbered Ep 2 and Ep 3 (since series already has 1 episode).
    fireEvent.click(screen.getByRole('button', { name: /Standalone Clip/i }));
    fireEvent.click(screen.getByRole('button', { name: /From Another Series/i }));
    expect(screen.getByText('Ep 2')).toBeInTheDocument();
    expect(screen.getByText('Ep 3')).toBeInTheDocument();

    // Clicking Add asks before moving ep-3 from another series.
    fireEvent.click(screen.getByRole('button', { name: /Add 2 episodes/i }));
    expect(screen.getByText(/Move from another series/i)).toBeInTheDocument();
    expect(mockAddPublished).not.toHaveBeenCalled();

    // Confirm move.
    fireEvent.click(screen.getByRole('button', { name: /Move and add/i }));
    await waitFor(() => expect(mockAddPublished).toHaveBeenCalledTimes(1));

    // Partial failure keeps dialog open with only the failed video still selected.
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Add 1 episode/i })).toBeInTheDocument();
  });

  it('offers unfinished old-series cleanup again after closing and reopening the picker', async () => {
    const succeeded = [`34236:${OWNER}:ep-3`];
    const priorCoordinate = `30005:${OWNER}:other-series`;
    const pendingListUpdates = { succeeded, movedFromSeries: { [priorCoordinate]: succeeded }, targetNeedsAppend: false };
    mockAddPublished
      .mockResolvedValueOnce({ succeeded, failed: [], targetAppendFailed: false, cleanupFailed: [priorCoordinate], pendingListUpdates, updatedSeries: null })
      .mockResolvedValueOnce({ succeeded, failed: [], targetAppendFailed: false, cleanupFailed: [], pendingListUpdates: null, updatedSeries: null });
    const onClose = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderPicker = (series: VideoList) => render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <AddSeriesEpisodesDialog open onClose={onClose} series={series} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
    const first = renderPicker(targetSeries);
    fireEvent.click(await screen.findByRole('button', { name: 'From Another Series' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 episode' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move and add' }));
    await screen.findByRole('button', { name: 'Retry attaching' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done for now' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    first.unmount();

    renderPicker({ ...targetSeries, videoCoordinates: [...targetSeries.videoCoordinates, ...succeeded] });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry attaching' }));
    await waitFor(() => expect(mockAddPublished).toHaveBeenCalledTimes(2));
    expect(mockAddPublished.mock.calls[1][0]).toMatchObject({ videos: [], retryListUpdates: pendingListUpdates });
  });

  it('can select older published videos even when the first page is already in the series', async () => {
    const page = Array.from({ length: 100 }, (_, index) => ({
      ...makeVideoEvent(`current-${index}`, `Current ${index}`), created_at: 200 - index,
    }));
    mockQuery.mockResolvedValueOnce(page).mockResolvedValueOnce([
      page.at(-1)!,
      { ...makeVideoEvent('older', 'Older episode'), created_at: 101 },
    ]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const series = { ...targetSeries, videoCoordinates: page.map((event) => `34236:${OWNER}:${event.tags[0][1]}`) };
    render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <AddSeriesEpisodesDialog open onClose={vi.fn()} series={series} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
    const loadMore = await screen.findByRole('button', { name: 'Load more' });
    expect(screen.queryByText(/All of your published videos/)).not.toBeInTheDocument();
    fireEvent.click(loadMore);
    expect(await screen.findByRole('button', { name: 'Older episode' })).toBeInTheDocument();
    expect(mockQuery.mock.calls[1][0][0]).toMatchObject({ until: 101 });
    expect(mockQuery.mock.calls[1][1]).toMatchObject({ requireComplete: true });
  });

  it('masks content-warned thumbnails in the published video picker', async () => {
    mockQuery.mockResolvedValue([
      makeVideoEvent('safe', 'Safe', [['image', 'https://example.com/safe.jpg']]),
      makeVideoEvent('warned', 'Warned', [['image', 'https://example.com/warned.jpg'], ['content-warning', 'nudity']]),
    ]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <AddSeriesEpisodesDialog open onClose={vi.fn()} series={targetSeries} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('button', { name: 'Warned' });
    expect(document.querySelector('img[src="https://example.com/safe.jpg"]')).toBeInTheDocument();
    expect(document.querySelector('img[src="https://example.com/warned.jpg"]')).not.toBeInTheDocument();
  });

  it('resolves locale-specific plural forms through i18next count resolution (e.g., Polish few)', async () => {
    const plI18n = i18next.createInstance();
    await plI18n.use(initReactI18next).init({
      lng: 'pl',
      fallbackLng: 'pl',
      defaultNS: 'common',
      resources: { pl: { common: plCommon } },
      interpolation: { escapeValue: false },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockQuery.mockResolvedValue([
      makeVideoEvent('ep-2', 'Second'),
      makeVideoEvent('ep-3', 'Third'),
    ]);

    render(
      <I18nextProvider i18n={plI18n}>
        <QueryClientProvider client={queryClient}>
          <AddSeriesEpisodesDialog open onClose={vi.fn()} series={targetSeries} />
        </QueryClientProvider>
      </I18nextProvider>,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Second' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Second' }));
    fireEvent.click(screen.getByRole('button', { name: 'Third' }));

    // Polish count=2 uses the `_few` plural form ("Dodaj 2 odcinki"), not `_other`.
    expect(screen.getByRole('button', { name: 'Dodaj 2 odcinki' })).toBeInTheDocument();
  });

  it('keeps failed video picks selected across a pending list-update retry and warns before discarding pending repairs', async () => {
    mockAddPublished
      // Attempt 1: ep-2 republished but target append failed, while ep-3 republish failed.
      .mockResolvedValueOnce({
        succeeded: [`34236:${OWNER}:ep-2`],
        failed: [{ coordinate: `34236:${OWNER}:ep-3`, error: 'video publish failed' }],
        targetAppendFailed: true,
        cleanupFailed: [],
        pendingListUpdates: {
          succeeded: [`34236:${OWNER}:ep-2`],
          movedFromSeries: {},
          targetNeedsAppend: true,
        },
        updatedSeries: null,
      })
      // Attempt 2 (Retry attaching): target append succeeds for ep-2.
      .mockResolvedValueOnce({
        succeeded: [`34236:${OWNER}:ep-2`],
        failed: [],
        targetAppendFailed: false,
        cleanupFailed: [],
        pendingListUpdates: null,
        updatedSeries: targetSeries,
      });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onClose = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <AddSeriesEpisodesDialog open onClose={onClose} series={targetSeries} />
        </I18nextProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Standalone Clip')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Standalone Clip/i }));
    fireEvent.click(screen.getByRole('button', { name: /From Another Series/i }));
    fireEvent.click(screen.getByRole('button', { name: /Add 2 episodes/i }));
    fireEvent.click(screen.getByRole('button', { name: /Move and add/i }));

    // Pending list update appears -> Cancel warns before discarding!
    expect(await screen.findByRole('button', { name: /Retry attaching/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(screen.getByText(/Save changes before closing/i)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Keep editing and retry attaching.
    fireEvent.click(screen.getByRole('button', { name: /Keep editing/i }));
    fireEvent.click(screen.getByRole('button', { name: /Retry attaching/i }));

    await waitFor(() => expect(mockAddPublished).toHaveBeenCalledTimes(2));
    // Dialog stays open because ep-3 still failed to publish, and ep-3 remains selected for retry!
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Add 1 episode/i })).toBeInTheDocument();
  });

  it('shows a retryable load error instead of claiming every video is already in the series', async () => {
    mockQuery.mockReset();
    mockQuery
      .mockRejectedValueOnce(new Error('relay timeout'))
      .mockResolvedValue([makeVideoEvent('ep-2', 'Standalone Clip')]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <AddSeriesEpisodesDialog open onClose={vi.fn()} series={targetSeries} />
        </I18nextProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Failed to load videos')).toBeInTheDocument();
    expect(screen.queryByText(/All of your published videos/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Standalone Clip' })).toBeInTheDocument();
  });

  it('numbers and adds picked videos in tap order, not picker order', async () => {
    mockQuery.mockResolvedValue([
      makeVideoEvent('ep-2', 'Second Pick'),
      makeVideoEvent('ep-3', 'First Pick'),
    ]);
    mockAddPublished.mockResolvedValueOnce({
      succeeded: [`34236:${OWNER}:ep-3`, `34236:${OWNER}:ep-2`],
      failed: [],
      targetAppendFailed: false,
      cleanupFailed: [],
      pendingListUpdates: null,
      updatedSeries: targetSeries,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <AddSeriesEpisodesDialog open onClose={vi.fn()} series={targetSeries} />
        </I18nextProvider>
      </QueryClientProvider>,
    );

    const firstPick = await screen.findByRole('button', { name: 'First Pick' });
    const secondPick = screen.getByRole('button', { name: 'Second Pick' });
    fireEvent.click(firstPick);
    fireEvent.click(secondPick);
    // The series already has one episode, so the first tap becomes Ep 2.
    expect(firstPick).toHaveTextContent('Ep 2');
    expect(secondPick).toHaveTextContent('Ep 3');

    fireEvent.click(screen.getByRole('button', { name: /Add 2 episodes/i }));
    await waitFor(() => expect(mockAddPublished).toHaveBeenCalledTimes(1));
    expect(mockAddPublished.mock.calls[0][0].videos.map((video: { vineId?: string }) => video.vineId))
      .toEqual(['ep-3', 'ep-2']);
  });
});
