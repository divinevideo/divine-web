import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { VideoGrid } from './VideoGrid';
import type { ParsedVideoData } from '@/types/video';
import { initializeI18n } from '@/lib/i18n';

function renderGrid(ui: ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

const mockNavigate = vi.fn();
const mockOpenLoginDialog = vi.fn();
const mockUseCurrentUser = vi.fn();
const mockUseAdultVerification = vi.fn();

vi.mock('@/hooks/useSubdomainNavigate', () => ({
  useSubdomainNavigate: () => mockNavigate,
}));

vi.mock('@/contexts/LoginDialogContext', () => ({
  useLoginDialog: () => ({
    openLoginDialog: mockOpenLoginDialog,
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => mockUseCurrentUser(),
}));

vi.mock('@/hooks/useAdultVerification', () => ({
  useAdultVerification: () => mockUseAdultVerification(),
  checkMediaAuth: vi.fn().mockResolvedValue({ authorized: true, status: 200 }),
  fetchWithAuth: vi.fn(async (url: string, authHeader: string | null) => fetch(url, {
    headers: authHeader ? { Authorization: authHeader } : {},
  })),
}));

function makeVideo(overrides: Partial<ParsedVideoData> = {}): ParsedVideoData {
  return {
    id: 'video-1',
    pubkey: 'f'.repeat(64),
    kind: 34236,
    createdAt: 1700000000,
    content: 'Test video',
    videoUrl: 'https://media.divine.video/video-1',
    thumbnailUrl: 'https://media.divine.video/video-1.jpg',
    hashtags: [],
    vineId: 'vine-id-1',
    reposts: [],
    isVineMigrated: false,
    ...overrides,
  };
}

describe('VideoGrid age-restricted gating', () => {
  beforeEach(async () => {
    await initializeI18n({ force: true, languages: ['en-US'] });
    vi.clearAllMocks();
    localStorage.clear();
    mockUseCurrentUser.mockReturnValue({ user: null });
    mockUseAdultVerification.mockReturnValue({ isVerified: false, confirmAdult: vi.fn(), getAuthHeader: vi.fn() });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: async () => new Blob(['thumb'], { type: 'image/jpeg' }),
    }) as typeof fetch;
    global.URL.createObjectURL = vi.fn().mockReturnValue('blob:grid-thumb');
    global.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('badges each series episode tile with its episode number', () => {
    renderGrid(<VideoGrid
      videos={[makeVideo({ id: 'episode-3' }), makeVideo({ id: 'not-an-episode' })]}
      episodeNumbers={new Map([['episode-3', 3]])}
    />);

    expect(screen.getAllByText(/^Ep \d+$/).map((badge) => badge.textContent)).toEqual(['Ep 3']);
  });

  it('requests metadata preload for every video thumbnail', () => {
    renderGrid(<VideoGrid prioritizeFirstThumbnail videos={[
      makeVideo({ id: 'first', thumbnailUrl: undefined }),
      makeVideo({ id: 'no-image', thumbnailUrl: undefined }),
      makeVideo({ id: 'video-thumb', thumbnailUrl: 'https://media.divine.video/video-thumb.mp4' }),
    ]} />);

    expect(screen.getByTestId('video-player-first')).toHaveAttribute('preload', 'metadata');
    expect(screen.getByTestId('video-player-no-image')).toHaveAttribute('preload', 'metadata');
    expect(screen.getByTestId('video-thumbnail-video-thumb')).toHaveAttribute('preload', 'metadata');
  });

  it('prioritizes the first accessible profile thumbnail and leaves later images lazy', () => {
    renderGrid(<VideoGrid prioritizeFirstThumbnail videos={[
      makeVideo({ id: 'restricted', ageRestricted: true }),
      makeVideo({ id: 'first-visible' }),
      makeVideo({ id: 'later' }),
    ]} />);
    expect(screen.getByTestId('video-thumbnail-first-visible')).toHaveAttribute('loading', 'eager');
    expect(screen.getByTestId('video-thumbnail-first-visible')).toHaveAttribute('decoding', 'async');
    expect(screen.getByTestId('video-thumbnail-first-visible')).toHaveAttribute('fetchpriority', 'high');
    expect(screen.getByTestId('video-thumbnail-later')).toHaveAttribute('loading', 'lazy');
    expect(screen.getByTestId('video-thumbnail-later')).toHaveAttribute('decoding', 'async');
    expect(screen.getByTestId('video-thumbnail-later')).not.toHaveAttribute('fetchpriority', 'high');
    expect(screen.queryByTestId('video-thumbnail-restricted')).not.toBeInTheDocument();
  });

  it.each(['ageRestricted', 'inheritedAgeRestriction'])('keeps a logged-out %s tile covered without mounting media', flag => {
    renderGrid(
      <VideoGrid
        videos={[
          makeVideo({
            id: 'restricted-video',
            title: 'Constructive criticism',
            [flag]: true,
          }),
        ]}
      />
    );

    expect(screen.getByText('Log in to view')).toBeInTheDocument();
    expect(screen.getByText('Age-restricted')).toBeInTheDocument();
    expect(screen.queryByTestId('video-thumbnail-restricted-video')).not.toBeInTheDocument();
    expect(screen.queryByTestId('video-player-restricted-video')).not.toBeInTheDocument();
  });

  it('opens the login dialog when the gated tile is clicked', () => {
    renderGrid(
      <VideoGrid
        videos={[
          makeVideo({
            id: 'restricted-video',
            ageRestricted: true,
          }),
        ]}
      />
    );

    fireEvent.click(screen.getByTestId('video-grid-item'));

    expect(mockOpenLoginDialog).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('lets a viewer hide age-restricted tiles from the feed', () => {
    renderGrid(<VideoGrid videos={[makeVideo({ id: 'restricted-video', ageRestricted: true })]} />);

    fireEvent.click(screen.getByRole('button', { name: /don't show me these videos/i }));

    expect(localStorage.getItem('hide-age-restricted-videos')).toBe('true');
    expect(mockOpenLoginDialog).not.toHaveBeenCalled();
    expect(screen.queryByText('Age-restricted')).not.toBeInTheDocument();
  });

  it('honors the browser preference when a standalone grid is opened', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify(['discovered-video']));
    renderGrid(<VideoGrid videos={[
      makeVideo({ id: 'restricted-video', ageRestricted: true }),
      makeVideo({ id: 'discovered-video' }),
      makeVideo({ id: 'public-video', content: 'Public video' }),
    ]} navigationContext={{ source: 'profile', pubkey: 'f'.repeat(64) }} />);

    expect(screen.queryByText('Age-restricted')).not.toBeInTheDocument();
    expect(screen.queryByTestId('video-thumbnail-discovered-video')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Public video' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Public video' }).getAttribute('href')).toContain('index=2');
  });

  it('restores an all-hidden standalone grid and can request another page without scrolling', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    const onLoadMore = vi.fn();
    renderGrid(<VideoGrid videos={[makeVideo({ ageRestricted: true })]} onLoadMore={onLoadMore} />);
    fireEvent.click(screen.getByRole('button', { name: /go to next page/i }));
    expect(onLoadMore).toHaveBeenCalledOnce();
    expect(screen.queryByText('No videos to display')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /show age-restricted videos/i }));
    expect(screen.getByRole('button', { name: /log in to view/i })).toBeInTheDocument();
  });

  it('does not add a recovery paging control when no rows were hidden', () => {
    renderGrid(<VideoGrid videos={[makeVideo()]} onLoadMore={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /go to next page/i })).not.toBeInTheDocument();
  });

  it.each(['Enter', ' '])('does not confirm adulthood when %s is pressed on the hide button', (key) => {
    const confirmAdult = vi.fn();
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    mockUseAdultVerification.mockReturnValue({ isVerified: false, confirmAdult, getAuthHeader: vi.fn() });
    renderGrid(<VideoGrid videos={[makeVideo({ ageRestricted: true })]} />);

    fireEvent.keyDown(screen.getByRole('button', { name: /don't show me these videos/i }), { key });

    expect(confirmAdult).not.toHaveBeenCalled();
  });

  it('explains a refused age confirmation rather than silently doing nothing', () => {
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    mockUseAdultVerification.mockReturnValue({ isVerified: false, confirmAdult: vi.fn(() => false), getAuthHeader: vi.fn() });
    renderGrid(<VideoGrid videos={[makeVideo({ ageRestricted: true })]} />);
    fireEvent.click(screen.getByRole('button', { name: /verify age to view/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't confirm/i);
  });

  it('keeps refusal feedback on the selected tile and clears it after an account change', () => {
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    mockUseAdultVerification.mockReturnValue({ isVerified: false, confirmAdult: vi.fn(() => false) });
    const videos = [makeVideo({ id: 'one', ageRestricted: true }), makeVideo({ id: 'two', ageRestricted: true })];
    const { rerender } = renderGrid(<VideoGrid videos={videos} />);
    fireEvent.click(screen.getAllByRole('button', { name: /verify age to view/i })[0]);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'b'.repeat(64) } });
    rerender(<MemoryRouter><VideoGrid videos={videos} /></MemoryRouter>);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows in-flight paging feedback and refuses repeated next-page clicks', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    const onLoadMore = vi.fn();
    renderGrid(<VideoGrid videos={[makeVideo({ ageRestricted: true })]} onLoadMore={onLoadMore} isLoadingMore />);
    const button = screen.getByRole('button', { name: /loading more videos/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('disables protected-minor confirmation and guards tile activation too', () => {
    const confirmAdult = vi.fn();
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    mockUseAdultVerification.mockReturnValue({ isVerified: false, isProtectedMinor: true, confirmAdult, getAuthHeader: vi.fn() });
    renderGrid(<VideoGrid videos={[makeVideo({ ageRestricted: true })]} />);
    expect(screen.getByRole('button', { name: /verify age to view/i })).toBeDisabled();
    expect(screen.getByText(/aren't available/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId('video-grid-item'), { key: 'Enter' });
    expect(confirmAdult).not.toHaveBeenCalled();
  });

  it('keeps player actions available after an external poster failure', async () => {
    const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
    const { usePlayerAgeGate } = await import('@/hooks/useAgeRestrictedPreference');
    vi.mocked(checkMediaAuth).mockResolvedValue({ authorized: false, status: 403 });
    const clip = makeVideo({ thumbnailUrl: 'https://example.com/expired.jpg' });
    renderGrid(<VideoGrid videos={[clip]} />);
    await act(async () => { fireEvent.error(screen.getByTestId('video-thumbnail-video-1')); });
    expect(renderHook(() => usePlayerAgeGate(clip)).result.current.discoveredAgeGate).toBe(false);
  });

  it.each(['https://media.divine.video:8443', 'http://media.divine.video'])('leaves a poster on %s unsigned', origin => {
    const getAuthHeader = vi.fn();
    mockUseAdultVerification.mockReturnValue({ isVerified: true, getAuthHeader });
    const thumbnailUrl = origin + '/poster.jpg';
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    renderGrid(<VideoGrid videos={[makeVideo({ thumbnailUrl, ageRestricted: true })]} />);
    expect(getAuthHeader).not.toHaveBeenCalled();
  });

  it('keeps a discovered gate across revisions but signs only the refused poster', async () => {
    const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
    vi.mocked(checkMediaAuth).mockResolvedValueOnce({ authorized: false, status: 401 });
    const clip = makeVideo();
    const view = renderGrid(<VideoGrid videos={[clip]} />);
    fireEvent.error(screen.getByTestId('video-thumbnail-video-1'));
    await screen.findByText('Log in to view');
    view.rerender(<MemoryRouter><VideoGrid videos={[{ ...clip, id: 'revision' }]} /></MemoryRouter>);
    expect(screen.getByText('Log in to view')).toBeInTheDocument();

    const getAuthHeader = vi.fn().mockResolvedValue('Nostr grid-auth-header');
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    mockUseAdultVerification.mockReturnValue({ isVerified: true, getAuthHeader });
    const changed = { ...clip, thumbnailUrl: 'https://media.divine.video/public.jpg' };
    view.rerender(<MemoryRouter><VideoGrid videos={[changed]} /></MemoryRouter>);
    expect(getAuthHeader).not.toHaveBeenCalled();
    expect(screen.getByTestId('video-thumbnail-video-1')).toHaveAttribute('src', changed.thumbnailUrl);
    view.rerender(<MemoryRouter><VideoGrid videos={[clip]} /></MemoryRouter>);
    await waitFor(() => expect(getAuthHeader).toHaveBeenCalledWith(clip.thumbnailUrl));
  });

  it('shows the age-restricted gate when a thumbnail media error probes as 401', async () => {
    const { checkMediaAuth } = await import('@/hooks/useAdultVerification');
    (checkMediaAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
      authorized: false,
      status: 401,
    });

    renderGrid(
      <VideoGrid
        videos={[
          makeVideo({
            id: 'unknown-restricted-video',
            ageRestricted: false,
          }),
        ]}
      />
    );

    fireEvent.error(screen.getByTestId('video-thumbnail-unknown-restricted-video'));

    await waitFor(() => {
      expect(screen.getByText('Log in to view')).toBeInTheDocument();
    });

    expect(JSON.parse(localStorage.getItem('discovered-age-restricted-video-ids') ?? '[]')).toContain(`${'f'.repeat(64)}:34236:vine-id-1`);

    expect(screen.getByText('Age-restricted')).toBeInTheDocument();
    expect(screen.queryByTestId('video-thumbnail-unknown-restricted-video')).not.toBeInTheDocument();
    expect(screen.queryByTestId('video-player-unknown-restricted-video')).not.toBeInTheDocument();
  });

  it('renders unrestricted videos with their thumbnail media as before', () => {
    renderGrid(
      <VideoGrid
        videos={[
          makeVideo({
            id: 'public-video',
            ageRestricted: false,
          }),
        ]}
      />
    );

    expect(screen.getByTestId('video-thumbnail-public-video')).toBeInTheDocument();
    expect(screen.queryByText('Log in to view')).not.toBeInTheDocument();
  });

  // A card skipped by content-visibility must keep its real square size, so a
  // remounted grid (Back from a video) restores scroll to the same tile at any column width.
  it('sizes every skipped grid card as a square from its column width, not a fixed height', () => {
    renderGrid(<VideoGrid videos={[makeVideo({ id: 'tile-a' }), makeVideo({ id: 'tile-b' })]} />);

    for (const card of screen.getAllByTestId('video-grid-item')) {
      expect(card).toHaveClass('[content-visibility:auto]', 'aspect-square');
      expect(card.className).not.toMatch(/contain-intrinsic-size/);
    }
  });

  it('skips rendering an unchanged sibling when another tile is hovered or loses its thumbnail', async () => {
    const sibling = makeVideo({ id: 'sibling' });
    const readCount = vi.fn(() => 10);
    Object.defineProperty(sibling, 'divineViewCount', { get: readCount });
    renderGrid(<VideoGrid videos={[makeVideo({ thumbnailUrl: 'https://example.com/expired.jpg' }), sibling]} />);
    expect(readCount).toHaveBeenCalled();
    readCount.mockClear();
    fireEvent.mouseEnter(screen.getAllByTestId('video-grid-item')[0]);
    await act(async () => { fireEvent.error(screen.getByTestId('video-thumbnail-video-1')); });
    expect(screen.getByTestId('video-player-video-1')).toBeInTheDocument();
    expect(readCount).not.toHaveBeenCalled();
  });

  it('plays a failed thumbnail’s fallback on hover and rewinds it on leave', async () => {
    renderGrid(<VideoGrid videos={[makeVideo({ thumbnailUrl: 'https://example.com/expired.jpg' })]} />);
    await act(async () => { fireEvent.error(screen.getByTestId('video-thumbnail-video-1')); });
    const player = screen.getByTestId<HTMLVideoElement>('video-player-video-1');
    const play = vi.spyOn(player, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(player, 'pause').mockImplementation(() => {});
    const tile = screen.getByTestId('video-grid-item');
    fireEvent.mouseEnter(tile);
    expect(play).toHaveBeenCalledOnce();
    player.currentTime = 1;
    fireEvent.mouseLeave(tile);
    expect(pause).toHaveBeenCalledOnce();
    expect(player.currentTime).toBe(0);
  });

  it('shows a tile’s metadata only while it is hovered, even if its media was covered during the hover', () => {
    const tileA = makeVideo({ id: 'tile-a', content: 'Tile A caption' });
    const tileB = makeVideo({ id: 'tile-b', content: 'Tile B caption' });
    const { rerender } = renderGrid(<VideoGrid videos={[tileA, tileB]} />);
    const [cardA, cardB] = screen.getAllByTestId('video-grid-item');

    fireEvent.mouseEnter(cardA);
    expect(screen.getByTestId('metadata-overlay-tile-a')).toBeInTheDocument();

    rerender(<MemoryRouter><VideoGrid videos={[{ ...tileA, contentWarnings: ['flashing-lights'] }, tileB]} /></MemoryRouter>);
    fireEvent.mouseLeave(cardA);
    fireEvent.mouseEnter(cardB);
    rerender(<MemoryRouter><VideoGrid videos={[tileA, tileB]} /></MemoryRouter>);

    expect(screen.queryByTestId('metadata-overlay-tile-a')).not.toBeInTheDocument();
    expect(screen.getByTestId('metadata-overlay-tile-b')).toBeInTheDocument();
    fireEvent.mouseLeave(cardB);
    expect(screen.queryByTestId('metadata-overlay-tile-b')).not.toBeInTheDocument();
  });

  it('names a tile’s content warning instead of loading its media, and still links to the video', () => {
    renderGrid(<VideoGrid videos={[makeVideo({ id: 'flashing', contentWarnings: ['flashing-lights'] })]} />);

    expect(screen.getByText('Flashing lights')).toBeInTheDocument();
    expect(screen.queryByTestId('video-thumbnail-flashing')).not.toBeInTheDocument();
    expect(screen.queryByTestId('video-player-flashing')).not.toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/video/flashing');
  });

  it('blurs an image thumbnail behind a tile’s content warning and loads it lazily', () => {
    renderGrid(<VideoGrid videos={[makeVideo({ id: 'flashing', contentWarnings: ['flashing-lights'] })]} />);

    const backdrop = screen.getByTestId('content-warning-overlay').querySelector('img');
    expect(backdrop).toHaveAttribute('src', 'https://media.divine.video/video-1.jpg');
    expect(backdrop).toHaveAttribute('loading', 'lazy');
  });

  it('requests nothing behind a tile’s content warning when its thumbnail is the video itself', () => {
    renderGrid(<VideoGrid videos={[makeVideo({
      id: 'flashing',
      contentWarnings: ['flashing-lights'],
      thumbnailUrl: 'https://media.divine.video/video-1',
    })]} />);

    expect(screen.getByTestId('content-warning-overlay').querySelector('img')).toBeNull();
  });

  it('names a tile’s content warnings in its link, whose label replaces the overlay text', () => {
    renderGrid(<VideoGrid videos={[makeVideo({ id: 'flashing', contentWarnings: ['flashing-lights', 'spoiler'] })]} />);

    expect(screen.getByRole('link')).toHaveAccessibleName('Test video, Content warning, Flashing lights, Spoiler');
  });

  it('keeps the loop count off a tile covered by a content warning', () => {
    renderGrid(<VideoGrid videos={[
      makeVideo({ id: 'flashing', contentWarnings: ['flashing-lights'], loopCount: 1200, isVineMigrated: true }),
    ]} />);

    expect(screen.getByText('Flashing lights')).toBeInTheDocument();
    expect(screen.queryByText('1.2K loops')).not.toBeInTheDocument();
  });

  it('age-gates a tile its creator labeled alcohol', () => {
    renderGrid(<VideoGrid videos={[makeVideo({ id: 'drinks', contentWarnings: ['alcohol'] })]} />);

    expect(screen.getByText('Log in to view')).toBeInTheDocument();
    expect(screen.queryByTestId('video-thumbnail-drinks')).not.toBeInTheDocument();
  });

  it('leaves out tiles their creator labeled 18+ once the viewer hides age-restricted videos', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    renderGrid(<VideoGrid videos={[
      makeVideo({ id: 'drinks', contentWarnings: ['alcohol'] }),
      makeVideo({ id: 'twist', contentWarnings: ['spoiler'] }),
    ]} />);

    expect(screen.queryByText('Age-restricted')).not.toBeInTheDocument();
    expect(screen.getByText('Spoiler')).toBeInTheDocument();
  });

  it('fetches protected thumbnails with auth for verified viewers', async () => {
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    mockUseAdultVerification.mockReturnValue({
      isVerified: true,
      confirmAdult: vi.fn(),
      getAuthHeader: vi.fn().mockResolvedValue('Nostr grid-auth-header'),
    });

    renderGrid(
      <VideoGrid
        videos={[
          makeVideo({
            id: 'verified-restricted-video',
            ageRestricted: true,
            thumbnailUrl: 'https://media.divine.video/verified-restricted-video.jpg',
          }),
        ]}
      />
    );

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        'https://media.divine.video/verified-restricted-video.jpg',
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Nostr grid-auth-header',
          }),
        }),
      );
    });

    expect(screen.getByTestId('video-thumbnail-verified-restricted-video')).toHaveAttribute('src', 'blob:grid-thumb');
  });
});

describe('VideoGrid native link navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseCurrentUser.mockReturnValue({ user: null });
    mockUseAdultVerification.mockReturnValue({ isVerified: false, confirmAdult: vi.fn(), getAuthHeader: vi.fn() });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: async () => new Blob(['thumb'], { type: 'image/jpeg' }),
    }) as typeof fetch;
    global.URL.createObjectURL = vi.fn().mockReturnValue('blob:grid-thumb');
    global.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders unrestricted tiles as real links to the video page', () => {
    renderGrid(
      <VideoGrid videos={[makeVideo({ id: 'public-video' })]} />
    );

    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', '/video/public-video');
  });

  it('builds the link href from the navigation context when provided', () => {
    renderGrid(
      <VideoGrid
        videos={[makeVideo({ id: 'ctx-video' })]}
        navigationContext={{ source: 'profile', pubkey: 'f'.repeat(64) }}
      />
    );

    const href = screen.getByRole('link').getAttribute('href') ?? '';
    expect(href).toContain('/video/ctx-video');
    expect(href).toContain('source=profile');
    expect(href).toContain('index=0');
  });

  it('preserves people-list navigation context in tile links', () => {
    const owner = 'a'.repeat(64);
    renderGrid(
      <VideoGrid
        videos={[makeVideo({ id: 'ctx-video' })]}
        navigationContext={{ source: 'people-list', pubkey: owner, listId: 'friends' }}
      />
    );

    const href = screen.getByRole('link').getAttribute('href') ?? '';
    expect(href).toContain('/video/ctx-video');
    expect(href).toContain('source=people-list');
    expect(href).toContain(`pubkey=${owner}`);
    expect(href).toContain('listId=friends');
    expect(href).toContain('index=0');
  });

  it('does not render a link for age-gated tiles', () => {
    renderGrid(
      <VideoGrid
        videos={[makeVideo({ id: 'restricted-video', ageRestricted: true })]}
      />
    );

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('VideoGrid playback count badge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseCurrentUser.mockReturnValue({ user: null });
    mockUseAdultVerification.mockReturnValue({ isVerified: false, confirmAdult: vi.fn(), getAuthHeader: vi.fn() });
  });

  it('shows native video playback counts without adding view starts and loops together', () => {
    renderGrid(
      <VideoGrid
        videos={[
          makeVideo({
            id: 'native-video',
            loopCount: 11,
            divineViewCount: 20,
            isVineMigrated: false,
          }),
        ]}
      />
    );

    expect(screen.getByText('20 loops')).toBeInTheDocument();
    expect(screen.queryByText('11 loops')).not.toBeInTheDocument();
    expect(screen.queryByText('31 loops')).not.toBeInTheDocument();
  });
});
