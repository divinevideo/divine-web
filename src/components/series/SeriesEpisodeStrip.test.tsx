// ABOUTME: Component tests for the in-player SeriesEpisodeStrip, All Episodes drawer, Ep-1 nudge, and Notify bell

import { I18nextProvider } from 'react-i18next';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markAgeRestricted } from '@/hooks/useAgeRestrictedPreference';
import { initializeI18nSync } from '@/lib/i18n';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import type { ParsedVideoData } from '@/types/video';
import { SeriesEpisodeStrip } from './SeriesEpisodeStrip';

const mockToggleBell = vi.fn();
const mockNotifyState = vi.fn();
const mockOpenLoginDialog = vi.fn();
const mockWatchHistoryScope = vi.fn();
const mockCurrentUser = vi.fn();

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => mockCurrentUser(),
}));

vi.mock('@/hooks/useSeriesNotifyBell', () => ({
  useSeriesNotifyBell: () => mockNotifyState(),
}));

vi.mock('@/hooks/useWatchHistoryScope', () => ({
  useWatchHistoryScope: () => mockWatchHistoryScope(),
}));

vi.mock('@/contexts/LoginDialogContext', () => ({
  useLoginDialog: () => ({ openLoginDialog: mockOpenLoginDialog }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

const i18n = initializeI18nSync({ languages: ['en'] })!;
const CREATOR = 'a'.repeat(64);
const SERIES_COORD = `30005:${CREATOR}:midnight-kitchen`;

function makeVideo(ep: number, createdAt = ep * 100): ParsedVideoData {
  return {
    id: `event-${ep}`,
    pubkey: CREATOR,
    kind: 34236,
    createdAt,
    content: `Episode ${ep}`,
    videoUrl: `https://media.divine.video/ep-${ep}.mp4`,
    title: `Chapter ${ep}`,
    thumbnailUrl: `https://media.divine.video/ep-${ep}.jpg`,
    hashtags: [],
    vineId: `ep-${ep}`,
    isVineMigrated: false,
    reposts: [],
  };
}

const series: VideoList = {
  id: 'midnight-kitchen',
  name: 'Midnight Kitchen',
  pubkey: CREATOR,
  createdAt: 300,
  members: [
    { type: 'a', value: `34236:${CREATOR}:ep-1` },
    { type: 'a', value: `34236:${CREATOR}:ep-2` },
    { type: 'a', value: `34236:${CREATOR}:ep-3` },
  ],
  memberCount: 3,
  videoCoordinates: [
    `34236:${CREATOR}:ep-1`,
    `34236:${CREATOR}:ep-2`,
    `34236:${CREATOR}:ep-3`,
  ],
  public: true,
  sourceTags: [['d', 'midnight-kitchen'], ['series', 'true']],
};

describe('SeriesEpisodeStrip', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mockWatchHistoryScope.mockReturnValue({ scope: 'viewer-1', isPending: false });
    mockCurrentUser.mockReturnValue({ user: { pubkey: 'viewer-1' } });
    mockNotifyState.mockReturnValue({
      status: 'ready',
      isSubscribed: false,
      isPending: false,
      toggle: mockToggleBell,
    });
  });

  it('renders episode tiles, lets viewers jump to another episode, and toggles the notify bell', () => {
    const onSelectEpisode = vi.fn();
    const videos = [makeVideo(1), makeVideo(2), makeVideo(3)];

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={videos}
          currentIndex={0}
          onSelectEpisode={onSelectEpisode}
        />
      </I18nextProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Episode 2/i }));
    expect(onSelectEpisode).toHaveBeenCalledWith(1);

    fireEvent.click(screen.getByRole('button', { name: /Notify me when Episode 4 drops/i }));
    expect(mockToggleBell).toHaveBeenCalledTimes(1);
  });

  it('shows the Start from Ep 1 nudge when landing mid-series with earlier episodes unwatched', () => {
    const onSelectEpisode = vi.fn();
    const videos = [makeVideo(1), makeVideo(2), makeVideo(3)];

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={videos}
          currentIndex={2}
          onSelectEpisode={onSelectEpisode}
        />
      </I18nextProvider>,
    );

    expect(screen.getByText(/Jumping in at Ep 3/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Start from Ep 1/i }));
    expect(onSelectEpisode).toHaveBeenCalledWith(0);
    expect(screen.queryByText(/Jumping in at Ep 3/i)).not.toBeInTheDocument();
  });

  it('dismisses the Start from Ep 1 nudge once the viewer moves to another episode', () => {
    const videos = [makeVideo(1), makeVideo(2), makeVideo(3)];
    const strip = (currentIndex: number) => (
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={videos}
          currentIndex={currentIndex}
          onSelectEpisode={vi.fn()}
        />
      </I18nextProvider>
    );

    const { rerender } = render(strip(2));
    expect(screen.getByText(/Jumping in at Ep 3/i)).toBeInTheDocument();

    // A swipe or arrow key moves the player without going through the strip.
    rerender(strip(1));

    expect(screen.queryByText(/Jumping in at Ep 3/i)).not.toBeInTheDocument();
  });

  it('waits for a resolving sign-in before deciding the Start from Ep 1 nudge', () => {
    // Until the sign-in resolves, the history in reach is the signed-out one, which
    // knows nothing of the episodes this account already watched.
    mockWatchHistoryScope.mockReturnValue({ scope: undefined, isPending: true });
    const videos = [makeVideo(1), makeVideo(2), makeVideo(3)];
    const strip = () => (
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={videos}
          currentIndex={2}
          onSelectEpisode={vi.fn()}
        />
      </I18nextProvider>
    );

    const { rerender } = render(strip());

    expect(screen.queryByText(/Jumping in at Ep 3/i)).not.toBeInTheDocument();
    expect(localStorage.getItem('divine-series-start-nudge-v1:anonymous')).toBeNull();

    mockWatchHistoryScope.mockReturnValue({ scope: 'viewer-1', isPending: false });
    rerender(strip());

    expect(screen.getByText(/Jumping in at Ep 3/i)).toBeInTheDocument();
  });

  it('scrolls the playing episode into view in the strip', () => {
    const scrollIntoView = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      const videos = [makeVideo(1), makeVideo(2), makeVideo(3)];
      const strip = (currentIndex: number) => (
        <I18nextProvider i18n={i18n}>
          <SeriesEpisodeStrip
            series={series}
            seriesCoordinate={SERIES_COORD}
            videos={videos}
            currentIndex={currentIndex}
            onSelectEpisode={vi.fn()}
          />
        </I18nextProvider>
      );

      const { rerender } = render(strip(2));
      expect(scrollIntoView).toHaveBeenLastCalledWith(expect.objectContaining({ inline: 'nearest', block: 'nearest' }));
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByRole('button', { name: /^Episode 3/i }));

      rerender(strip(0));
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByRole('button', { name: /^Episode 1/i }));
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it('names each episode with the watched and New state it shows', () => {
    const episode1 = `${CREATOR}:34236:ep-1`;
    localStorage.setItem('divine-watched-videos:viewer-1', JSON.stringify([episode1]));
    // Ep 1 was watched before Ep 2 was published (Ep 2 is created at 200s), so Ep 2 is New.
    localStorage.setItem('divine-watched-timestamps:viewer-1', JSON.stringify([[episode1, 150_000]]));

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={[makeVideo(1), makeVideo(2), makeVideo(3)]}
          currentIndex={2}
          onSelectEpisode={vi.fn()}
        />
      </I18nextProvider>,
    );

    expect(screen.getByRole('button', { name: 'Episode 1 Watched' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Episode 2 New' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Episode 3' })).toHaveAttribute('aria-current', 'true');

    fireEvent.click(screen.getByRole('button', { name: /All episodes/i }));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByRole('button', { name: /^Ep 1 Chapter 1 Watched$/ })).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: /^Ep 2 Chapter 2 New$/ })).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: /^Ep 3 Chapter 3 Playing$/ })).toBeInTheDocument();
  });

  it('loads episode thumbnails lazily so they do not compete with the playing episode', () => {
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={[makeVideo(1), makeVideo(2), makeVideo(3)]}
          currentIndex={0}
          onSelectEpisode={vi.fn()}
        />
      </I18nextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /All episodes/i }));

    const thumbnails = [
      ...container.querySelectorAll('img'),
      ...screen.getByRole('dialog').querySelectorAll('img'),
    ];
    expect(thumbnails).toHaveLength(6);
    for (const thumbnail of thumbnails) {
      expect(thumbnail).toHaveAttribute('loading', 'lazy');
      expect(thumbnail).toHaveAttribute('decoding', 'async');
    }
  });

  it('renders a series that repeats an episode without colliding React keys', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const repeated = `34236:${CREATOR}:ep-1`;
      render(
        <I18nextProvider i18n={i18n}>
          <SeriesEpisodeStrip
            series={{
              ...series,
              members: [...series.members, { type: 'a', value: repeated }],
              memberCount: 4,
              videoCoordinates: [...series.videoCoordinates, repeated],
            }}
            seriesCoordinate={SERIES_COORD}
            videos={[makeVideo(1), makeVideo(2), makeVideo(3)]}
            currentIndex={1}
            onSelectEpisode={vi.fn()}
          />
        </I18nextProvider>,
      );
      // Like the app, the repeat keeps its own place (Ep 4) in the strip and drawer.
      expect(screen.getByRole('button', { name: /^Episode 4/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /All episodes/i }));
      expect(within(screen.getByRole('dialog')).getByRole('button', { name: /^Ep 4 / })).toBeInTheDocument();
      const keyWarnings = consoleError.mock.calls.filter((call) => String(call[0]).includes('same key'));
      expect(keyWarnings).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('keeps the notify bell\'s name and reports its state through aria-pressed', () => {
    mockNotifyState.mockReturnValue({ status: 'ready', isSubscribed: true, isPending: false, toggle: mockToggleBell });

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={[makeVideo(1), makeVideo(2), makeVideo(3)]}
          currentIndex={0}
          onSelectEpisode={vi.fn()}
        />
      </I18nextProvider>,
    );

    expect(screen.getByRole('button', { name: 'Notify me when Episode 4 drops' }))
      .toHaveAttribute('aria-pressed', 'true');
  });

  it('offers no notify bell to the creator of the series', () => {
    mockCurrentUser.mockReturnValue({ user: { pubkey: CREATOR } });

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={[makeVideo(1), makeVideo(2), makeVideo(3)]}
          currentIndex={0}
          onSelectEpisode={vi.fn()}
        />
      </I18nextProvider>,
    );

    expect(screen.getByRole('button', { name: /^Episode 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Notify me when Episode 4 drops/i })).not.toBeInTheDocument();
  });

  it('suppresses the Start from Ep 1 nudge when Episode 1 is in legacy watched history without a timestamp', () => {
    localStorage.setItem(
      'divine-watched-videos:viewer-1',
      JSON.stringify([`${CREATOR}:34236:ep-1`, `${CREATOR}:34236:ep-2`]),
    );
    const onSelectEpisode = vi.fn();
    const videos = [makeVideo(1), makeVideo(2), makeVideo(3)];

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={videos}
          currentIndex={2}
          onSelectEpisode={onSelectEpisode}
        />
      </I18nextProvider>,
    );

    expect(screen.queryByText(/Jumping in at Ep 3/i)).not.toBeInTheDocument();
  });

  it('opens the all-episodes drawer above its backdrop and jumps when an episode row is clicked', () => {
    const onSelectEpisode = vi.fn();
    const videos = [makeVideo(1), makeVideo(2), makeVideo(3)];

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={videos}
          currentIndex={0}
          onSelectEpisode={onSelectEpisode}
        />
      </I18nextProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /All episodes/i }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('z-[200]');
    expect(dialog.className).not.toContain('z-[120]');
    expect(screen.getByText('Chapter 3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ep 3.*Chapter 3/i }));
    expect(onSelectEpisode).toHaveBeenCalledWith(2);
  });

  it('masks thumbnails in both the strip and drawer for age-restricted, content-warned, and runtime-discovered gated episodes', () => {
    const fourEpisodeSeries: VideoList = {
      ...series,
      members: [
        ...series.members,
        { type: 'a', value: `34236:${CREATOR}:ep-4` },
      ],
      memberCount: 4,
      videoCoordinates: [
        ...series.videoCoordinates,
        `34236:${CREATOR}:ep-4`,
      ],
    };
    const safeEp1 = makeVideo(1);
    const ageRestrictedEp2: ParsedVideoData = { ...makeVideo(2), ageRestricted: true };
    const contentWarnedEp3: ParsedVideoData = { ...makeVideo(3), contentWarnings: ['nudity'] };
    const discoveredEp4 = makeVideo(4);
    localStorage.setItem(
      'discovered-age-restricted-video-ids',
      JSON.stringify([`${CREATOR}:34236:ep-4`]),
    );

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={fourEpisodeSeries}
          seriesCoordinate={SERIES_COORD}
          videos={[safeEp1, ageRestrictedEp2, contentWarnedEp3, discoveredEp4]}
          currentIndex={0}
          onSelectEpisode={vi.fn()}
        />
      </I18nextProvider>,
    );

    const stripEp1 = screen.getByRole('button', { name: /^Episode 1/ });
    const stripEp2 = screen.getByRole('button', { name: /^Episode 2/ });
    const stripEp3 = screen.getByRole('button', { name: /^Episode 3/ });
    const stripEp4 = screen.getByRole('button', { name: /^Episode 4/ });

    expect(stripEp1.querySelector('img')).toHaveAttribute('src', safeEp1.thumbnailUrl);
    expect(stripEp2.querySelector('img')).toBeNull();
    expect(stripEp3.querySelector('img')).toBeNull();
    expect(stripEp4.querySelector('img')).toBeNull();

    // Open all-episodes drawer and verify the same masking applies there too.
    fireEvent.click(screen.getByRole('button', { name: /All episodes/i }));
    const drawerEp1 = screen.getByRole('button', { name: /Ep 1.*Chapter 1/i });
    const drawerEp2 = screen.getByRole('button', { name: /Ep 2.*Chapter 2/i });
    const drawerEp3 = screen.getByRole('button', { name: /Ep 3.*Chapter 3/i });
    const drawerEp4 = screen.getByRole('button', { name: /Ep 4.*Chapter 4/i });

    expect(drawerEp1.querySelector('img')).toHaveAttribute('src', safeEp1.thumbnailUrl);
    expect(drawerEp2.querySelector('img')).toBeNull();
    expect(drawerEp3.querySelector('img')).toBeNull();
    expect(drawerEp4.querySelector('img')).toBeNull();
  });

  it('reactively masks thumbnails in the mounted strip and open drawer when age restrictions are discovered later', () => {
    const ep1 = makeVideo(1);
    const ep2 = makeVideo(2);
    const ep3 = makeVideo(3);

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={[ep1, ep2, ep3]}
          currentIndex={0}
          onSelectEpisode={vi.fn()}
        />
      </I18nextProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /All episodes/i }));
    expect(screen.getByRole('button', { name: /^Episode 2/, hidden: true }).querySelector('img')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Ep 2.*Chapter 2/i }).querySelector('img')).not.toBeNull();
    expect(screen.getByRole('button', { name: /^Episode 3/, hidden: true }).querySelector('img')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Ep 3.*Chapter 3/i }).querySelector('img')).not.toBeNull();

    // Mark ep2 by event id and ep3 by logical address after mount while the drawer is open.
    act(() => {
      markAgeRestricted(ep2.id);
      markAgeRestricted(`${CREATOR}:34236:ep-3`);
    });

    expect(screen.getByRole('button', { name: /^Episode 2/, hidden: true }).querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: /Ep 2.*Chapter 2/i }).querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: /^Episode 3/, hidden: true }).querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: /Ep 3.*Chapter 3/i }).querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: /^Episode 1/, hidden: true }).querySelector('img')).toHaveAttribute('src', ep1.thumbnailUrl);
  });

  it('renders a placeholder instead of an img when thumbnailUrl points to a video file', () => {
    const mp4ThumbEp1: ParsedVideoData = {
      ...makeVideo(1),
      thumbnailUrl: 'https://media.divine.video/ep-1.mp4',
    };
    const ep2 = makeVideo(2);

    render(
      <I18nextProvider i18n={i18n}>
        <SeriesEpisodeStrip
          series={series}
          seriesCoordinate={SERIES_COORD}
          videos={[mp4ThumbEp1, ep2]}
          currentIndex={0}
          onSelectEpisode={vi.fn()}
        />
      </I18nextProvider>,
    );

    expect(screen.getByRole('button', { name: /^Episode 1/ }).querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: /^Episode 2/ }).querySelector('img')).toHaveAttribute('src', ep2.thumbnailUrl);

    fireEvent.click(screen.getByRole('button', { name: /All episodes/i }));
    expect(screen.getByRole('button', { name: /Ep 1.*Chapter 1/i }).querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: /Ep 2.*Chapter 2/i }).querySelector('img')).toHaveAttribute('src', ep2.thumbnailUrl);
  });
});
