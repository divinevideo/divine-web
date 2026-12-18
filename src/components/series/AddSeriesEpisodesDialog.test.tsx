// ABOUTME: Component tests for AddSeriesEpisodesDialog tap-order numbering, cross-series move prompt, and retry retention

import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { initializeI18nSync } from '@/lib/i18n';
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
});
