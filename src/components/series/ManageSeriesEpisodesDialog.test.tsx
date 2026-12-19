// ABOUTME: Component tests for ManageSeriesEpisodesDialog accessible reordering, removal confirmation, unsaved guard, and single-revision save

import { I18nextProvider } from 'react-i18next';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18nSync } from '@/lib/i18n';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import type { ParsedVideoData } from '@/types/video';
import { ManageSeriesEpisodesDialog } from './ManageSeriesEpisodesDialog';

const mockSaveOrder = vi.fn();
const mockToast = vi.fn();

vi.mock('@/hooks/useSeriesMutations', () => ({
  useSaveSeriesEpisodeOrder: () => ({
    mutateAsync: mockSaveOrder,
    isPending: false,
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('./AddSeriesEpisodesDialog', () => ({
  AddSeriesEpisodesDialog: ({ open }: { open: boolean }) => (
    open ? <div role="dialog" aria-label="Add episodes picker" /> : null
  ),
}));

const i18n = initializeI18nSync({ languages: ['en'] })!;
const OWNER = 'a'.repeat(64);

function makeEpisode(num: number): { video: ParsedVideoData; episodeNumber: number; coordinate: string } {
  return {
    episodeNumber: num,
    coordinate: `34236:${OWNER}:ep-${num}`,
    video: {
      id: `event-${num}`,
      pubkey: OWNER,
      kind: 34236,
      createdAt: 1_700_000_000 + num * 100,
      content: `Episode ${num}`,
      videoUrl: `https://media.divine.video/ep-${num}.mp4`,
      title: `Chapter ${num}`,
      hashtags: [],
      vineId: `ep-${num}`,
      isVineMigrated: false,
      reposts: [],
    },
  };
}

const series: VideoList = {
  id: 'midnight-kitchen',
  name: 'Midnight Kitchen',
  pubkey: OWNER,
  createdAt: 100,
  members: [
    { type: 'a', value: `34236:${OWNER}:ep-1` },
    { type: 'a', value: `34236:${OWNER}:ep-2` },
    { type: 'a', value: `34236:${OWNER}:ep-3` },
  ],
  memberCount: 3,
  videoCoordinates: [
    `34236:${OWNER}:ep-1`,
    `34236:${OWNER}:ep-2`,
    `34236:${OWNER}:ep-3`,
  ],
  public: true,
  sourceTags: [['d', 'midnight-kitchen'], ['series', 'true']],
};

describe('ManageSeriesEpisodesDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSaveOrder.mockResolvedValue(series);
  });

  it('reorders episodes via accessible controls, asks before removing an episode, and saves in one revision', async () => {
    const onClose = vi.fn();

    render(
      <I18nextProvider i18n={i18n}>
        <ManageSeriesEpisodesDialog
          open
          onClose={onClose}
          series={series}
          episodes={[makeEpisode(1), makeEpisode(2), makeEpisode(3)]}
        />
      </I18nextProvider>,
    );

    // Move Chapter 3 up ahead of Chapter 2.
    fireEvent.click(screen.getByRole('button', { name: /Move Chapter 3 up/i }));

    // Remove Chapter 1 -> asks confirmation without deleting the video.
    fireEvent.click(screen.getByRole('button', { name: /Remove Chapter 1/i }));
    expect(screen.getByText(/This does not delete the video/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Remove$/i }));

    // Save emits single revision with [ep-3, ep-2] and removed [ep-1].
    fireEvent.click(screen.getByRole('button', { name: /Save order/i }));

    await waitFor(() => expect(mockSaveOrder).toHaveBeenCalledTimes(1));
    expect(mockSaveOrder).toHaveBeenCalledWith(expect.objectContaining({
      ownerPubkey: OWNER,
      listId: 'midnight-kitchen',
      orderedEpisodeCoordinates: [`34236:${OWNER}:ep-3`, `34236:${OWNER}:ep-2`],
      removedCoordinates: [`34236:${OWNER}:ep-1`],
      reordered: true,
      initialSeriesEpisodeCoordinates: [
        `34236:${OWNER}:ep-1`,
        `34236:${OWNER}:ep-2`,
        `34236:${OWNER}:ep-3`,
      ],
    }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('masks restricted and content-warned episode thumbnails in the management dialog', () => {
    const first = makeEpisode(1);
    const second = makeEpisode(2);
    const third = makeEpisode(3);
    render(
      <I18nextProvider i18n={i18n}>
        <ManageSeriesEpisodesDialog
          open
          onClose={vi.fn()}
          series={series}
          episodes={[
            { ...first, video: { ...first.video, thumbnailUrl: 'https://example.com/safe.jpg' } },
            { ...second, video: { ...second.video, thumbnailUrl: 'https://example.com/restricted.jpg', ageRestricted: true } },
            { ...third, video: { ...third.video, thumbnailUrl: 'https://example.com/warning.jpg', contentWarnings: ['nudity'] } },
          ]}
        />
      </I18nextProvider>,
    );
    // Radix portals the dialog to document.body.
    expect(document.querySelector('img[src="https://example.com/safe.jpg"]')).toBeInTheDocument();
    expect(document.querySelector('img[src="https://example.com/restricted.jpg"]')).not.toBeInTheDocument();
    expect(document.querySelector('img[src="https://example.com/warning.jpg"]')).not.toBeInTheDocument();
  });

  it('opens the Add episodes picker even when the series is empty', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <ManageSeriesEpisodesDialog
          open
          onClose={vi.fn()}
          series={{ ...series, members: [], memberCount: 0, videoCoordinates: [] }}
          episodes={[]}
        />
      </I18nextProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Add episodes/i }));
    expect(screen.getByRole('dialog', { name: 'Add episodes picker' })).toBeInTheDocument();
  });

  it('keeps the series page episode numbers until the creator reorders', () => {
    // Episode 2 did not load (hidden or slow), so the loaded rows are episodes 1 and 3.
    render(
      <I18nextProvider i18n={i18n}>
        <ManageSeriesEpisodesDialog
          open
          onClose={vi.fn()}
          series={series}
          episodes={[makeEpisode(1), makeEpisode(3)]}
        />
      </I18nextProvider>,
    );

    expect(screen.getByText('Ep 3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Chapter 3' }));
    expect(screen.getByText('Remove episode 3?')).toBeInTheDocument();
  });
});
