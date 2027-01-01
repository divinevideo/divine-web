import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { PagePerformanceContext } from '@/contexts/PagePerformanceContext';
import { useBatchedAuthors } from '@/hooks/useBatchedAuthors';
import { initializeI18n } from '@/lib/i18n';
import { markVideoWatched } from '@/lib/watchHistory';
import { VideoFeed } from './VideoFeed';

const {
  mockNavigate,
  mockUseVideoProvider,
  mockEnterFullscreen,
  mockSetVideosForFullscreen,
  mockUpdateVideos,
  mockUseVideoPrefetch,
  mockInfiniteScroll,
  mockTrackEvent,
  mockVideoCardWithMetrics,
  mockVideoGrid,
} = vi.hoisted(() => ({
  mockTrackEvent: vi.fn(),
  mockNavigate: vi.fn(),
  mockUseVideoProvider: vi.fn(),
  mockEnterFullscreen: vi.fn(),
  mockSetVideosForFullscreen: vi.fn(),
  mockUpdateVideos: vi.fn(),
  mockUseVideoPrefetch: vi.fn(),
  mockInfiniteScroll: vi.fn(),
  mockVideoCardWithMetrics: vi.fn(),
  mockVideoGrid: vi.fn(),
}));

vi.mock('@/hooks/useVideoProvider', () => ({
  useVideoProvider: mockUseVideoProvider,
}));

vi.mock('@/lib/analytics', () => ({
  trackEvent: mockTrackEvent,
}));

vi.mock('@/hooks/useBatchedAuthors', () => ({
  useBatchedAuthors: vi.fn(),
}));

vi.mock('@/hooks/useModeration', () => ({
  useContentModeration: () => ({
    checkContent: () => ({ shouldFilter: false }),
  }),
}));

vi.mock('@/hooks/useFeedPerformanceInstrumentation', () => ({
  useFeedPerformanceInstrumentation: () => ({
    feedRootRef: vi.fn(),
    trackInitialRender: vi.fn(),
    trackFirstPlayback: vi.fn(),
  }),
}));

vi.mock('@/hooks/useProofModeEnrichment', () => ({
  useProofModeEnrichment: <T,>(videos: T) => videos,
}));

vi.mock('@/hooks/useSubdomainNavigate', () => ({
  useSubdomainNavigate: () => mockNavigate,
}));

vi.mock('@/contexts/FullscreenFeedContext', () => ({
  useFullscreenFeed: () => ({
    setVideosForFullscreen: mockSetVideosForFullscreen,
    enterFullscreen: mockEnterFullscreen,
    updateVideos: mockUpdateVideos,
  }),
}));

vi.mock('@/hooks/useVideoPlayback', () => ({
  useVideoPlayback: () => ({
    activeVideoId: null,
  }),
}));

vi.mock('@/hooks/useVideoPrefetch', () => ({
  useVideoPrefetch: mockUseVideoPrefetch,
}));

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
  debugWarn: vi.fn(),
}));

vi.mock('@/lib/performanceMonitoring', () => ({
  performanceMonitor: {
    recordMetric: vi.fn(),
  },
}));

vi.mock('@/components/VideoCardWithMetrics', () => ({
  VideoCardWithMetrics: (props: { onPlaybackStarted?: () => void }) => {
    mockVideoCardWithMetrics(props);
    return <div data-testid="video-card"><button onClick={props.onPlaybackStarted}>Start video</button></div>;
  },
}));

vi.mock('@/components/MobileAppLink', () => ({ MobileAppLink: () => <a href="/download">Get Divine</a> }));

vi.mock('@/components/VideoGrid', () => ({
  VideoGrid: (props: unknown) => {
    mockVideoGrid(props);
    return <div data-testid="video-grid" />;
  },
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));

vi.mock('@/components/ui/card', () => ({
  Card: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  CardContent: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
}));

vi.mock('react-infinite-scroll-component', () => ({
  default: ({ children, dataLength, loader }: { children: ReactNode; dataLength: number; loader: ReactNode }) => {
    mockInfiniteScroll({ dataLength });
    return <div data-testid="infinite-scroll" data-loader={loader ? 'shown' : 'none'}>{children}</div>;
  },
}));

describe('VideoFeed', () => {
  beforeEach(async () => {
    const storage = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      } satisfies Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'>,
    });
    await initializeI18n({ force: true, languages: ['en-US'] });
    vi.clearAllMocks();
    mockUseVideoProvider.mockReturnValue({
      data: {
        pages: [{
          videos: [{
            id: 'video-1',
            pubkey: 'a'.repeat(64),
            videoUrl: 'https://example.com/video-1.mp4',
          }],
        }],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      fetchedCount: 1,
      dataSource: 'funnelcake',
    });
  });

  it('stays on an empty Home feed until the viewer chooses to explore', () => {
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [] }] }, fetchedCount: 0 });
    render(<MemoryRouter><VideoFeed feedType="home" /></MemoryRouter>);

    expect(mockNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Explore Videos' }));
    expect(mockNavigate).toHaveBeenCalledWith('/discovery');
  });

  it('keeps a failed Home request on the page for retry', () => {
    const refetch = vi.fn();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: undefined, error: new Error('offline'), refetch });
    render(<MemoryRouter><VideoFeed feedType="home" /></MemoryRouter>);

    expect(mockNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps popularity order while excluding watched logical identities', () => {
    const base = { pubkey: 'a'.repeat(64), kind: 34236, videoUrl: 'https://example.com/video.mp4' };
    const videos = [
      { ...base, id: 'replacement', vineId: 'watched' },
      { ...base, id: 'unseen-popular', vineId: 'popular' },
      { ...base, id: 'unseen-next', vineId: 'next' },
    ];
    markVideoWatched({ ...videos[0], id: 'old-event' }, 'viewer');
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos }] }, fetchedCount: 3 });
    const { rerender } = render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly watchHistoryScope="viewer" /></MemoryRouter>);
    expect(mockVideoCardWithMetrics.mock.calls.map(([props]) => props.video.id)).toEqual(['unseen-popular', 'unseen-next']);
    markVideoWatched(videos[1], 'viewer');
    mockVideoCardWithMetrics.mockClear();
    rerender(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly watchHistoryScope="viewer" /></MemoryRouter>);
    expect(screen.getAllByRole('button', { name: 'Start video' })).toHaveLength(2);
    rerender(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly watchHistoryScope="other" /></MemoryRouter>);
    expect(screen.getAllByRole('button', { name: 'Start video' })).toHaveLength(3);
  });

  it('continues past an entirely watched first page', () => {
    const video = { ...mockUseVideoProvider().data.pages[0].videos[0], kind: 34236, vineId: 'watched' };
    markVideoWatched(video);
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [video] }] }, hasNextPage: true, fetchNextPage });
    render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Looking for more classics you haven't watched yet…", { exact: false })).toBeDefined();
  });

  it('does not page automatically when another filter empties a page with nothing watched', () => {
    const video = { ...mockUseVideoProvider().data.pages[0].videos[0], kind: 34236, vineId: 'unverified' };
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [video] }] }, hasNextPage: true, fetchNextPage });
    render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly verifiedOnly /></MemoryRouter>);
    expect(fetchNextPage).not.toHaveBeenCalled();
    expect(screen.getByText('All videos filtered')).toBeDefined();
    expect(screen.queryByText("Looking for more classics you haven't watched yet…", { exact: false })).toBeNull();
  });

  it('does not page automatically when the only watched video was already hidden by another filter', () => {
    const base = { ...mockUseVideoProvider().data.pages[0].videos[0], kind: 34236 };
    const watched = { ...base, id: 'watched-unverified', vineId: 'watched-unverified' };
    const unseen = { ...base, id: 'unseen-unverified', vineId: 'unseen-unverified' };
    markVideoWatched(watched);
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [watched, unseen] }] }, hasNextPage: true, fetchNextPage });
    render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly verifiedOnly /></MemoryRouter>);
    expect(fetchNextPage).not.toHaveBeenCalled();
  });

  it('keeps visible cards when an automatic skip past watched videos fails', () => {
    const base = { pubkey: 'a'.repeat(64), kind: 34236, videoUrl: 'https://example.com/video.mp4' };
    const first = { ...base, id: 'first', vineId: 'first' };
    const watched = { ...base, id: 'watched', vineId: 'watched' };
    markVideoWatched(watched);
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [first] }, { videos: [watched] }] }, hasNextPage: true, fetchNextPage, fetchedCount: 2, error: new Error('next page failed') });
    render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(screen.queryByText('Failed to load videos')).toBeNull();
    expect(mockVideoCardWithMetrics.mock.calls.map(([props]) => props.video.id)).toContain('first');
    // Retrying is the viewer's call; an automatic retry would loop against a failing API.
    expect(fetchNextPage).not.toHaveBeenCalled();
  });

  it('offers a retry when a scroll fetch fails with every loaded video visible', async () => {
    const base = { pubkey: 'a'.repeat(64), kind: 34236, videoUrl: 'https://example.com/video.mp4' };
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [{ ...base, id: 'first', vineId: 'first' }] }] }, hasNextPage: true, fetchNextPage, fetchedCount: 1, error: new Error('next page failed') });
    render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(screen.queryByText('Failed to load videos')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Go to next page' }));
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('drops the scroll loader while the retry control is shown, in feed and grid', () => {
    const base = { pubkey: 'a'.repeat(64), kind: 34236, videoUrl: 'https://example.com/video.mp4' };
    const query = { ...mockUseVideoProvider(), data: { pages: [{ videos: [{ ...base, id: 'first', vineId: 'first' }] }] }, hasNextPage: true, fetchedCount: 1 };
    mockUseVideoProvider.mockReturnValue(query);
    const { rerender } = render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(screen.getByTestId('infinite-scroll')).toHaveAttribute('data-loader', 'shown');
    // A failed scroll fetch leaves the library's loader up until dataLength
    // changes, so it would spin beside the retry control forever.
    mockUseVideoProvider.mockReturnValue({ ...query, error: new Error('next page failed') });
    rerender(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Go to next page' })).toBeDefined();
    expect(screen.getByTestId('infinite-scroll')).toHaveAttribute('data-loader', 'none');
    rerender(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly viewMode="grid" /></MemoryRouter>);
    expect(screen.getByTestId('infinite-scroll')).toHaveAttribute('data-loader', 'none');
  });

  it('reports the page ready, not failed, when cards stay up through a next-page error', () => {
    const base = { pubkey: 'a'.repeat(64), kind: 34236, videoUrl: 'https://example.com/video.mp4' };
    const report = vi.fn();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [{ ...base, id: 'first', vineId: 'first' }] }] }, hasNextPage: true, fetchedCount: 1, error: new Error('next page failed') });
    const { rerender } = render(<PagePerformanceContext.Provider value={report}><MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter></PagePerformanceContext.Provider>);
    expect(report).toHaveBeenLastCalledWith('ready');
    // Without the switch the same error replaces the cards, so it is a failure.
    rerender(<PagePerformanceContext.Provider value={report}><MemoryRouter><VideoFeed feedType="classics" /></MemoryRouter></PagePerformanceContext.Provider>);
    expect(screen.getByText('Failed to load videos')).toBeDefined();
    expect(report).toHaveBeenLastCalledWith('error');
  });

  it('does not prefetch authors of videos hidden by watch history', () => {
    const shown = { id: 'shown', pubkey: 'a'.repeat(64), kind: 34236, vineId: 'shown', videoUrl: 'https://example.com/video.mp4' };
    const watched = { id: 'watched', pubkey: 'b'.repeat(64), kind: 34236, vineId: 'watched', videoUrl: 'https://example.com/video.mp4' };
    markVideoWatched(watched);
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [shown, watched] }] }, fetchedCount: 2 });
    const { rerender } = render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(vi.mocked(useBatchedAuthors)).toHaveBeenLastCalledWith([shown.pubkey]);
    rerender(<MemoryRouter><VideoFeed feedType="classics" /></MemoryRouter>);
    expect(vi.mocked(useBatchedAuthors)).toHaveBeenLastCalledWith([shown.pubkey, watched.pubkey]);
  });

  it('keeps compilation moving past a watched-only page after earlier visible videos', () => {
    const base = { pubkey: 'a'.repeat(64), kind: 34236, videoUrl: 'https://example.com/video.mp4' };
    const first = { ...base, id: 'first', vineId: 'first' };
    const watched = { ...base, id: 'watched', vineId: 'watched' };
    const next = { ...base, id: 'next', vineId: 'next' };
    markVideoWatched(watched);
    const fetchNextPage = vi.fn();
    const query = { ...mockUseVideoProvider(), data: { pages: [{ videos: [first] }, { videos: [watched] }] }, hasNextPage: true, fetchNextPage, fetchedCount: 2 };
    mockUseVideoProvider.mockReturnValue(query);
    const { rerender } = render(<MemoryRouter initialEntries={['/discovery/classics?play=compilation']}><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
    mockUseVideoProvider.mockReturnValue({ ...query, data: { pages: [...query.data.pages, { videos: [next] }] }, hasNextPage: false, fetchedCount: 3 });
    mockSetVideosForFullscreen.mockClear();
    rerender(<MemoryRouter initialEntries={['/discovery/classics?play=compilation']}><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(mockSetVideosForFullscreen).toHaveBeenLastCalledWith([first, next], fetchNextPage, false, undefined);
    expect(mockInfiniteScroll).toHaveBeenLastCalledWith({ dataLength: 3 });
  });

  it('continues past a page that only repeats an earlier visible video besides watched ones', () => {
    const base = { pubkey: 'a'.repeat(64), kind: 34236, videoUrl: 'https://example.com/video.mp4' };
    const first = { ...base, id: 'first', vineId: 'first' };
    const watched = { ...base, id: 'watched', vineId: 'watched' };
    markVideoWatched(watched);
    const fetchNextPage = vi.fn();
    // Offset paging can repeat a video across pages when the sort order shifts.
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [first] }, { videos: [first, watched] }] }, hasNextPage: true, fetchNextPage, fetchedCount: 3 });
    render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('waits for the next-page control when a page is only partly watched', () => {
    const base = { pubkey: 'a'.repeat(64), kind: 34236, videoUrl: 'https://example.com/video.mp4' };
    const unseen = { ...base, id: 'unseen', vineId: 'unseen' };
    const watched = { ...base, id: 'watched', vineId: 'watched' };
    markVideoWatched(watched);
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [unseen, watched] }] }, hasNextPage: true, fetchNextPage, fetchedCount: 2 });
    render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(fetchNextPage).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Go to next page' })).toBeDefined();
  });

  it('says the viewer is caught up when the last page is all watched and nothing follows', () => {
    const video = { pubkey: 'a'.repeat(64), kind: 34236, id: 'watched', vineId: 'watched', videoUrl: 'https://example.com/video.mp4' };
    markVideoWatched(video);
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [video] }] }, hasNextPage: false, fetchNextPage, fetchedCount: 1 });
    render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(fetchNextPage).not.toHaveBeenCalled();
    expect(screen.getByText("You're caught up", { exact: false })).toBeDefined();
  });

  it('keeps the usual empty state when nothing loaded, since history hid nothing', () => {
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), data: { pages: [{ videos: [] }] }, hasNextPage: true, fetchedCount: 0 });
    const { rerender } = render(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(screen.queryByText("Looking for more classics you haven't watched yet…", { exact: false })).toBeNull();
    expect(screen.getByText('Divine needs a rest')).toBeDefined();
    mockUseVideoProvider.mockReturnValue({ ...mockUseVideoProvider(), hasNextPage: false });
    rerender(<MemoryRouter><VideoFeed feedType="classics" unwatchedOnly /></MemoryRouter>);
    expect(screen.queryByText("You're caught up", { exact: false })).toBeNull();
    expect(screen.getByText('Divine needs a rest')).toBeDefined();
  });

  it('offers the app inline after playback, without an entry prompt', () => {
    render(<MemoryRouter><VideoFeed feedType="discovery" /></MemoryRouter>);
    expect(screen.queryByRole('link', { name: 'Get Divine' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start video' }));
    expect(screen.getByRole('link', { name: 'Get Divine' })).toBeInTheDocument();
  });

  it('offers the app after the next playback when filtering removes the first watched video', () => {
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: [
        { id: 'unverified', pubkey: 'a'.repeat(64), videoUrl: 'https://example.com/unverified.mp4' },
        { id: 'verified', pubkey: 'b'.repeat(64), videoUrl: 'https://example.com/verified.mp4', proofMode: { level: 'verified_mobile' } },
      ] }] },
      fetchNextPage: vi.fn(), hasNextPage: false, isLoading: false,
      error: null, refetch: vi.fn(), fetchedCount: 2, dataSource: 'funnelcake',
    });

    const { rerender } = render(<MemoryRouter><VideoFeed feedType="discovery" /></MemoryRouter>);
    fireEvent.click(screen.getAllByRole('button', { name: 'Start video' })[0]);
    expect(screen.getByRole('link', { name: 'Get Divine' })).toBeInTheDocument();

    rerender(<MemoryRouter><VideoFeed feedType="discovery" verifiedOnly /></MemoryRouter>);
    expect(screen.queryByRole('link', { name: 'Get Divine' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start video' }));
    expect(screen.getByRole('link', { name: 'Get Divine' })).toBeInTheDocument();
  });

  it('shows only videos whose proof counts when limited to Human Made', () => {
    const tagProof = { level: 'verified_mobile' };
    const videos = [
      { id: 'no-answer', proofMode: tagProof },
      { id: 'undecided', proofMode: tagProof, proofVerdict: 'undecided' },
      { id: 'verified', proofMode: { level: 'basic_proof' }, proofVerdict: 'verified' },
      { id: 'rejected', proofVerdict: 'rejected' },
      { id: 'rejected-with-tags', proofMode: tagProof, proofVerdict: 'rejected' },
      { id: 'no-level', proofMode: { level: 'unverified' } },
      { id: 'no-proof' },
      { id: 'archived-vine', isVineMigrated: true },
    ].map((video) => ({ pubkey: 'a'.repeat(64), kind: 34236, hashtags: [], videoUrl: `https://example.com/${video.id}.mp4`, ...video }));
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos }] },
      fetchNextPage: vi.fn(), hasNextPage: false, isLoading: false,
      error: null, refetch: vi.fn(), fetchedCount: videos.length, dataSource: 'funnelcake',
    });
    mockVideoCardWithMetrics.mockClear();

    render(<MemoryRouter><VideoFeed feedType="discovery" verifiedOnly /></MemoryRouter>);

    const shown = new Set(mockVideoCardWithMetrics.mock.calls.map(([props]) => props.video.id));
    expect([...shown]).toEqual(['no-answer', 'undecided', 'verified']);
  });

  it('drops a video under Human Made when a later page rejects the same event', () => {
    const base = {
      id: 'same',
      vineId: 'same-d',
      pubkey: 'a'.repeat(64),
      kind: 34236,
      hashtags: [],
      videoUrl: 'https://example.com/same.mp4',
    };
    mockUseVideoProvider.mockReturnValue({
      data: {
        pages: [
          { videos: [{ ...base, proofMode: { level: 'verified_mobile' } }] },
          { videos: [{ ...base, proofVerdict: 'rejected' }] },
        ],
      },
      fetchNextPage: vi.fn(), hasNextPage: false, isLoading: false,
      error: null, refetch: vi.fn(), fetchedCount: 2, dataSource: 'funnelcake',
    });
    mockVideoCardWithMetrics.mockClear();

    render(<MemoryRouter><VideoFeed feedType="discovery" verifiedOnly /></MemoryRouter>);

    expect(mockVideoCardWithMetrics).not.toHaveBeenCalled();
  });

  it('renders a compilation launcher for eligible feed-backed sources', async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/discovery/classics']}>
        <VideoFeed feedType="classics" viewMode="grid" mode="thumbnail" />
      </MemoryRouter>
    );

    const button = await screen.findByRole('button', { name: /play all/i });
    await user.click(button);

    expect(mockNavigate).toHaveBeenCalledWith('/discovery/classics/play#1');
  });

  it('preserves the explicitly selected New order when launching Play all', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trending?sort=recent']}>
        <VideoFeed feedType="trending" />
      </MemoryRouter>
    );

    await user.click(await screen.findByRole('button', { name: /play all/i }));

    expect(mockNavigate).toHaveBeenCalledWith('/trending/play?sort=recent#1');
  });

  it.each(['home', 'popular', 'discovery'] as const)('omits age-restricted videos from the %s feed when hidden', (feedType) => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: [
        { id: 'restricted', pubkey: 'a'.repeat(64), videoUrl: 'https://example.com/restricted.mp4', ageRestricted: true },
        { id: 'public', pubkey: 'b'.repeat(64), videoUrl: 'https://example.com/public.mp4', ageRestricted: false },
      ] }] },
      fetchNextPage: vi.fn(), hasNextPage: false, isLoading: false, error: null,
      refetch: vi.fn(), fetchedCount: 2, dataSource: 'funnelcake',
    });

    render(<MemoryRouter><VideoFeed feedType={feedType} /></MemoryRouter>);

    expect(mockVideoCardWithMetrics).toHaveBeenCalledWith(expect.objectContaining({ video: expect.objectContaining({ id: 'public' }) }));
    expect(mockVideoCardWithMetrics).not.toHaveBeenCalledWith(expect.objectContaining({ video: expect.objectContaining({ id: 'restricted' }) }));
  });

  it('omits a video whose age restriction was discovered from a media rejection', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify(['video-1']));
    render(<MemoryRouter><VideoFeed feedType="popular" /></MemoryRouter>);
    expect(mockVideoCardWithMetrics).not.toHaveBeenCalled();
    expect(screen.getByText(/adjust your viewing preferences/i)).toBeInTheDocument();
  });

  it('lets a viewer restore hidden age-restricted videos directly from the feed', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: [{
        id: 'restricted', pubkey: 'a'.repeat(64), videoUrl: 'https://example.com/restricted.mp4', ageRestricted: true,
      }] }] },
      fetchNextPage: vi.fn(), hasNextPage: false, isLoading: false, error: null,
      refetch: vi.fn(), fetchedCount: 1, dataSource: 'funnelcake',
    });

    render(<MemoryRouter><VideoFeed feedType="popular" /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /show age-restricted videos/i }));

    expect(localStorage.getItem('hide-age-restricted-videos')).toBe('false');
    expect(mockVideoCardWithMetrics).toHaveBeenCalledWith(expect.objectContaining({ video: expect.objectContaining({ id: 'restricted' }) }));
  });

  it('can fetch beyond an all-hidden page without unhiding', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: [{ id: 'hidden', pubkey: 'a'.repeat(64), ageRestricted: true }] }] },
      fetchNextPage, hasNextPage: true, isLoading: false, isFetchingNextPage: false,
      error: null, refetch: vi.fn(), fetchedCount: 1, dataSource: 'funnelcake',
    });
    render(<MemoryRouter><VideoFeed feedType="popular" /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /go to next page/i }));
    expect(fetchNextPage).toHaveBeenCalledOnce();
    expect(localStorage.getItem('hide-age-restricted-videos')).toBe('true');
  });

  it('lets a short partially hidden feed page without changing the default feed controls', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: [
        { id: 'hidden', pubkey: 'a'.repeat(64), ageRestricted: true },
        { id: 'public', pubkey: 'b'.repeat(64) },
      ] }] }, fetchNextPage, hasNextPage: true, isLoading: false, error: null,
      refetch: vi.fn(), fetchedCount: 2, dataSource: 'funnelcake',
    });
    const { unmount } = render(<MemoryRouter><VideoFeed feedType="popular" /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /go to next page/i }));
    expect(fetchNextPage).toHaveBeenCalledOnce();
    unmount();
    localStorage.setItem('hide-age-restricted-videos', 'false');
    render(<MemoryRouter><VideoFeed feedType="popular" /></MemoryRouter>);
    expect(screen.queryByRole('button', { name: /go to next page/i })).not.toBeInTheDocument();
  });

  it('disables next-page recovery and shows progress while that page is loading', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    const fetchNextPage = vi.fn();
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: [{ id: 'hidden', ageRestricted: true }] }] },
      fetchNextPage, hasNextPage: true, isLoading: false, isFetchingNextPage: true,
      error: null, refetch: vi.fn(), fetchedCount: 1, dataSource: 'funnelcake',
    });
    render(<MemoryRouter><VideoFeed feedType="popular" /></MemoryRouter>);
    const button = screen.getByRole('button', { name: /loading more videos/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(fetchNextPage).not.toHaveBeenCalled();
  });

  it('keeps navigation source indices separate from visible feed positions', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: Array.from({ length: 11 }, (_, index) => ({
        id: `video-${index}`, pubkey: `${index}`.padStart(64, '0'), ageRestricted: index < 10,
      })) }] },
      fetchNextPage: vi.fn(), hasNextPage: false, isLoading: false,
      error: null, refetch: vi.fn(), fetchedCount: 11, dataSource: 'funnelcake',
    });
    render(<MemoryRouter><VideoFeed feedType="popular" /></MemoryRouter>);
    expect(mockVideoCardWithMetrics).toHaveBeenCalledWith(expect.objectContaining({
      video: expect.objectContaining({ id: 'video-10' }), index: 0, navigationIndex: 10,
    }));
  });

  it('preserves discovery tab context in the compilation url', async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/discovery/hot']}>
        <VideoFeed feedType="trending" sortMode="hot" viewMode="grid" mode="thumbnail" />
      </MemoryRouter>
    );

    const button = await screen.findByRole('button', { name: /play all/i });
    await user.click(button);

    expect(mockNavigate).toHaveBeenCalledWith('/discovery/hot/play?sort=hot#1');
  });

  it('auto-opens the existing fullscreen feed when compilation mode is present in the source url', () => {
    render(
      <MemoryRouter initialEntries={['/discovery/classics?play=compilation&start=0']}>
        <VideoFeed feedType="classics" viewMode="grid" mode="thumbnail" />
      </MemoryRouter>
    );

    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'video-1' })],
      0,
      undefined, // no series context: a feed is not a series
    );
  });

  it('reports one featured impression per mount, not one per appended page', () => {
    const makeVideos = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `video-${index + 1}`,
        pubkey: 'a'.repeat(64),
        videoUrl: `https://example.com/video-${index + 1}.mp4`,
      }));

    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: makeVideos(1) }] },
      fetchNextPage: vi.fn(),
      hasNextPage: true,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      fetchedCount: 1,
      dataSource: 'funnelcake',
    });

    const { rerender } = render(
      <MemoryRouter initialEntries={['/discovery/seasonal-theme']}>
        <VideoFeed feedType="featured" featuredTabId="ft_1234abcd" />
      </MemoryRouter>
    );

    expect(mockTrackEvent).toHaveBeenCalledExactlyOnceWith('featured_tab_video_impression', {
      featured_tab_id: 'ft_1234abcd',
      rendered_videos: 1,
    });

    // Second page arrives; the impression must not be counted again.
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: makeVideos(1) }, { videos: makeVideos(3).slice(1) }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      fetchedCount: 3,
      dataSource: 'funnelcake',
    });

    rerender(
      <MemoryRouter initialEntries={['/discovery/seasonal-theme']}>
        <VideoFeed feedType="featured" featuredTabId="ft_1234abcd" />
      </MemoryRouter>
    );

    expect(mockTrackEvent).toHaveBeenCalledTimes(1);
  });

  it('passes no active video to the prefetcher before feed activation', () => {
    render(
      <MemoryRouter initialEntries={['/popular']}>
        <VideoFeed feedType="popular" />
      </MemoryRouter>
    );

    expect(mockUseVideoPrefetch).toHaveBeenCalledWith(
      null,
      [expect.objectContaining({ id: 'video-1' })],
    );
  });

  it('keeps every feed card inside the feed column however wide its content is', () => {
    render(<MemoryRouter><VideoFeed feedType="classics" /></MemoryRouter>);

    // An implicit grid column grows to the widest card's longest unbreakable
    // string, which pushes card controls past the feed's clipping edge.
    expect(screen.getByTestId('video-card').closest('.grid')).toHaveClass('grid-cols-1');
  });

  it('lays out the loading skeletons in the same bounded column', () => {
    mockUseVideoProvider.mockReturnValue({
      data: undefined,
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: true,
      error: null,
      refetch: vi.fn(),
      fetchedCount: 0,
      dataSource: 'funnelcake',
    });
    render(<MemoryRouter><VideoFeed feedType="classics" /></MemoryRouter>);

    const skeletons = screen.getAllByTestId('video-skeleton');
    expect(skeletons).toHaveLength(3);
    for (const skeleton of skeletons) {
      expect(skeleton.closest('.grid')).toHaveClass('grid-cols-1');
    }
  });

  it('passes featured tab context to feed cards', () => {
    render(
      <MemoryRouter initialEntries={['/discovery/seasonal-theme']}>
        <VideoFeed feedType="featured" featuredTabId="ft_1234abcd" />
      </MemoryRouter>
    );

    expect(mockVideoCardWithMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        navigationContext: expect.objectContaining({
          source: 'featured',
          featuredTabId: 'ft_1234abcd',
        }),
      })
    );
  });

  it.each(['featured', 'foryou'] as const)('keeps source page positions in %s grid and feed links', feedType => {
    const rows = [0, 12, 24, 26].map(navigationIndex => ({
      id: String(navigationIndex), pubkey: 'a'.repeat(64), vineId: String(navigationIndex), navigationIndex,
    }));
    mockUseVideoProvider.mockReturnValue({
      data: { pages: [{ videos: rows }] }, fetchedCount: 4, dataSource: 'funnelcake',
      fetchNextPage: vi.fn(), hasNextPage: false, isLoading: false, error: null, refetch: vi.fn(),
    });
    const { rerender } = render(<MemoryRouter><VideoFeed feedType={feedType} viewMode="grid" /></MemoryRouter>);
    expect(mockVideoGrid.mock.calls.at(-1)?.[0].navigationIndices.get('26')).toBe(26);
    rerender(<MemoryRouter><VideoFeed feedType={feedType} /></MemoryRouter>);
    expect(mockVideoCardWithMetrics).toHaveBeenCalledWith(expect.objectContaining({
      video: expect.objectContaining({ id: '26' }), index: 3, navigationIndex: 26,
    }));
  });

  it('passes featured tab context to grid cards', () => {
    render(
      <MemoryRouter initialEntries={['/discovery/seasonal-theme']}>
        <VideoFeed feedType="featured" featuredTabId="ft_1234abcd" viewMode="grid" />
      </MemoryRouter>
    );

    expect(mockVideoGrid).toHaveBeenCalledWith(
      expect.objectContaining({
        navigationContext: expect.objectContaining({
          source: 'featured',
          featuredTabId: 'ft_1234abcd',
        }),
      })
    );
  });

  it('keys infinite scroll from fetched count instead of filtered rendered count', () => {
    mockUseVideoProvider.mockReturnValue({
      data: {
        pages: [{
          videos: [
            {
              id: 'video-1',
              pubkey: 'a'.repeat(64),
              kind: 34236,
              vineId: 'same-address',
              videoUrl: 'https://example.com/video-1.mp4',
            },
            {
              id: 'video-2',
              pubkey: 'a'.repeat(64),
              kind: 34236,
              vineId: 'same-address',
              videoUrl: 'https://example.com/video-2.mp4',
            },
          ],
        }],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: true,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      fetchedCount: 2,
      dataSource: 'funnelcake',
    });

    render(
      <MemoryRouter initialEntries={['/discovery']}>
        <VideoFeed feedType="discovery" />
      </MemoryRouter>
    );

    expect(screen.getAllByTestId('video-card')).toHaveLength(1);
    expect(mockInfiniteScroll).toHaveBeenCalledWith({ dataLength: 2 });
  });

  it('grants isPriority to the first immediately playable card when index 0 has a content warning', () => {
    mockUseVideoProvider.mockReturnValue({
      data: {
        pages: [{
          videos: [
            {
              id: 'warned-first',
              pubkey: 'a'.repeat(64),
              kind: 34236,
              vineId: 'warned-first',
              videoUrl: 'https://media.divine.video/warned.mp4',
              contentWarnings: ['flashing-lights'],
            },
            {
              id: 'playable-second',
              pubkey: 'b'.repeat(64),
              kind: 34236,
              vineId: 'playable-second',
              videoUrl: 'https://media.divine.video/playable.mp4',
            },
          ],
        }],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      fetchedCount: 2,
      dataSource: 'funnelcake',
    });

    render(
      <MemoryRouter initialEntries={['/discovery/hot']}>
        <VideoFeed feedType="trending" />
      </MemoryRouter>
    );

    const calls = mockVideoCardWithMetrics.mock.calls.map(([props]) => props);
    const firstCard = calls.find((p) => p.video.id === 'warned-first');
    const secondCard = calls.find((p) => p.video.id === 'playable-second');
    expect(firstCard?.isPriority).toBe(false);
    expect(secondCard?.isPriority).toBe(true);
  });
});
