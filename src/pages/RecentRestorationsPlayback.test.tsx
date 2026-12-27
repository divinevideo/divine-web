import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';

import { FullscreenFeedProvider, useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import { initializeI18n } from '@/lib/i18n';
import type { ParsedVideoData } from '@/types/video';
import RecentRestorationsPage from './RecentRestorationsPage';
import VideoPage from './VideoPage';

const lookups = vi.hoisted(() => ({ rest: vi.fn(), relay: vi.fn(), isDefinitiveNotFound: false }));
vi.mock('@unhead/react', () => ({ useSeoMeta: vi.fn(), useHead: vi.fn() }));
vi.mock('@/hooks/useVideoByIdFunnelcake', () => ({
  useVideoByIdFunnelcake: (options: { enabled: boolean }) => {
    lookups.rest(options);
    return {
      video: null,
      directVideo: null,
      directRevision: null,
      directPreservedRestrictions: null,
      videos: null,
      isLoading: false,
      isLookupPending: false,
      isInitialLookupPending: false,
      isDefinitiveNotFound: Boolean(options.enabled && lookups.isDefinitiveNotFound),
      windowOffset: 0,
      fetchedCount: 0,
    };
  },
}));
vi.mock('@/hooks/useVideoNavigation', async (original) => ({
  ...await original<typeof import('@/hooks/useVideoNavigation')>(),
  useVideoNavigation: (_id: string, options: { enabled: boolean }) => {
    lookups.relay(options);
    return { currentVideo: null, videos: undefined, isLoading: false };
  },
}));
vi.mock('@/hooks/useFeedBlocklist', () => ({ useFeedBlocklist: () => new Set(['e'.repeat(64)]) }));
vi.mock('@/hooks/useModeration', () => ({
  useContentModeration: () => ({ checkContent: ({ text }: { text: string }) => ({ shouldFilter: text === 'Muted video' }) }),
}));
vi.mock('@/hooks/useAuthor', () => ({ useAuthor: () => ({ data: null }) }));
vi.mock('@/hooks/useBatchedVideoInteractions', () => ({ useBatchedVideoInteractions: () => ({ interactions: new Map() }) }));
vi.mock('@/hooks/useNostrPublish', () => ({ useNostrPublish: () => ({ mutateAsync: vi.fn() }) }));
vi.mock('@/hooks/usePublishVideo', () => ({ useRepostVideo: () => ({ mutateAsync: vi.fn() }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: null }) }));
vi.mock('@/hooks/useVideoSocialMetrics', () => ({
  useVideoSocialMetrics: () => ({ data: null }),
  useVideoUserInteractions: () => ({ data: undefined }),
}));
vi.mock('@/hooks/useOptimisticLike', () => ({ useOptimisticLike: () => ({ toggleLike: vi.fn() }) }));
vi.mock('@/contexts/LoginDialogContext', () => ({ useLoginDialog: () => ({ openLoginDialog: vi.fn() }) }));
vi.mock('@/components/MobileAppLink', () => ({ MobileAppLink: () => null }));
vi.mock('@/components/VideoCard', () => ({
  VideoCard: ({ video }: { video: ParsedVideoData }) => <article aria-label={video.content}>{video.content}</article>,
}));
vi.mock('@/components/VideoGrid', async () => {
  const { buildVideoNavigationUrl } = await import('@/hooks/useVideoNavigation');
  return {
    VideoGrid: ({ videos, navigationContext, navigationState }: {
      videos: ParsedVideoData[];
      navigationContext?: Parameters<typeof buildVideoNavigationUrl>[1];
      navigationState?: Record<string, unknown>;
    }) => (
      <ul>{videos.map((video, index) => <li key={video.id}>
        <Link to={navigationContext ? buildVideoNavigationUrl(video.id, navigationContext, index) : `/video/${video.id}`} state={navigationState}>{video.content}</Link>
      </li>)}</ul>
    ),
  };
});
vi.mock('react-infinite-scroll-component', () => ({
  default: ({ children, next, hasMore }: { children: ReactNode; next: () => Promise<void>; hasMore: boolean }) => (
    <div>{children}{hasMore && <button onClick={() => void next()}>Scroll for more</button>}</div>
  ),
}));

const batch = 1_700_002_800;
const videoId = (id: number) => id.toString(16).padStart(64, '0');
function rawVideo(id: number, content = `Rank ${id + 1}`, author = 'f') {
  return { id: videoId(id), pubkey: author.repeat(64), created_at: 1418010221, kind: 34236,
    d_tag: String(id), content, video_url: 'https://media.divine.video/test.mp4', platform: 'vine' };
}
function BrowserControls() {
  const location = useLocation();
  const navigate = useNavigate();
  return <><output aria-label="Current URL">{location.pathname}{location.search}</output><button onClick={() => navigate(-1)}>Browser Back</button></>;
}
function mountPage(path = '/discovery/classics/restored', client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })) {
  return render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[path]}><BrowserControls /><Routes>
      <Route path="/discovery/classics/restored" element={<RecentRestorationsPage />} />
      <Route path="/video/:id" element={<VideoPage />} />
    </Routes></MemoryRouter>
  </QueryClientProvider>);
}

describe('Restorations playback', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv('VITE_POPULAR_RESTORATIONS_ENABLED', 'true');
    await initializeI18n({ force: true, languages: ['en-US'] });
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    localStorage.removeItem('hide-age-restricted-videos');
  });

  it('opens the ranked list, pages the same batch, and returns to the cached grid with Back', async () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0), rawVideo(1), rawVideo(2, 'Muted video'), rawVideo(3, 'Blocked video', 'e'), { ...rawVideo(4), age_restricted: true }] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24), rawVideo(25)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();
    await userEvent.click(await screen.findByRole('link', { name: 'Rank 2' }));

    expect(await screen.findByRole('article', { name: 'Rank 2' })).toBeVisible();
    expect(await screen.findByRole('article', { name: 'Rank 1' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Muted video' })).toBeNull();
    expect(screen.queryByRole('article', { name: 'Blocked video' })).toBeNull();
    expect(screen.queryByRole('article', { name: 'Rank 5' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Scroll for more' }));
    expect(await screen.findByRole('article', { name: 'Rank 26' })).toBeVisible();
    expect(screen.getAllByRole('article').map(row => row.textContent)).toEqual(['Rank 1', 'Rank 2', 'Rank 25', 'Rank 26']);
    expect(new URL(fetchPage.mock.calls[1][0]).searchParams.get('batch')).toBe(String(batch));

    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    await waitFor(() => expect(screen.getByLabelText('Current URL')).toHaveTextContent(`/video/${videoId(24)}?source=restorations`));
    await userEvent.click(screen.getByRole('button', { name: 'Popular restorations' }));
    expect(await screen.findByRole('heading', { name: 'Popular restorations' })).toBeVisible();
    expect(screen.getAllByRole('listitem').map(row => row.textContent)).toEqual(['Rank 1', 'Rank 2', 'Rank 25', 'Rank 26']);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(lookups.rest.mock.calls.every(([options]) => !options.enabled)).toBe(true);
    expect(lookups.relay.mock.calls.every(([options]) => !options.enabled)).toBe(true);
  });

  it('rehydrates a copied playback link across multiple fast pages of its pinned batch', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 48, data: [rawVideo(24)] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(48)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage(`/video/${videoId(48)}?source=restorations&batch=${batch}&visit=original&index=2`);
    expect(await screen.findByRole('article', { name: 'Rank 49' })).toBeVisible();
    expect(fetchPage.mock.calls.map(([url]) => new URL(url).search)).toEqual(
      [0, 24, 48].map(offset => `?batch=${batch}&offset=${offset}`),
    );
  });

  it('opens a fresh grid when leaving a copied link without a grid history entry', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(Response.json({ batch: batch + 3600, next_offset: null, data: [rawVideo(99)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage(`/video/${videoId(0)}?source=restorations&batch=${batch}&visit=original`);

    await screen.findByRole('article', { name: 'Rank 1' });
    await userEvent.click(screen.getByRole('button', { name: 'Popular restorations' }));
    expect(await screen.findByRole('link', { name: 'Rank 100' })).toBeVisible();
  });

  it('keeps loaded pages when advancing from a pinned link without a visit key', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(0), rawVideo(1)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage(`/video/${videoId(0)}?source=restorations&batch=${batch}`);

    await screen.findByRole('article', { name: 'Rank 1' });
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    await waitFor(() => expect(screen.getByLabelText('Current URL')).toHaveTextContent(`/video/${videoId(1)}?source=restorations`));
    expect(await screen.findByRole('article', { name: 'Rank 2' })).toBeVisible();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('reopens playback with pages loaded on the grid after returning from playback', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();

    await userEvent.click(await screen.findByRole('link', { name: 'Rank 1' }));
    await screen.findByRole('article', { name: 'Rank 1' });
    await userEvent.click(screen.getByRole('button', { name: 'Browser Back' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await userEvent.click(await screen.findByRole('link', { name: 'Rank 25' }));

    expect(await screen.findByRole('article', { name: 'Rank 25' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Browser Back' }));
    expect(await screen.findByRole('link', { name: 'Rank 25' })).toBeVisible();
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('shows only loading feedback while looking for the clip in a copied link', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let finishPage!: (response: Response) => void;
    const laterPage = new Promise<Response>((resolve) => { finishPage = resolve; });
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockReturnValueOnce(laterPage);
    vi.stubGlobal('fetch', fetchPage);
    mountPage(`/video/${videoId(24)}?source=restorations&batch=${batch}`);

    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('article', { name: 'Rank 1' })).toBeNull();
    finishPage(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole('article', { name: 'Rank 25' })).toBeVisible();
  });

  it('stops looking once the requested event is found and filtered out', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0, 'Muted video')] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage(`/video/${videoId(0)}?source=restorations&batch=${batch}`);

    expect(await screen.findByRole('button', { name: 'Load the latest batch' })).toBeVisible();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('retries a failed pinned page for a copied link at the same offset', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage(`/video/${videoId(24)}?source=restorations&batch=${batch}`);

    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('article', { name: 'Rank 25' })).toBeVisible();
    expect(fetchPage.mock.calls.slice(1).map(([url]) => new URL(url).search)).toEqual([
      `?batch=${batch}&offset=24`,
      `?batch=${batch}&offset=24`,
    ]);
  });

  it('uses standard video lookup when the restorations flag is off', async () => {
    vi.stubEnv('VITE_POPULAR_RESTORATIONS_ENABLED', 'false');
    const fetchPage = vi.fn();
    vi.stubGlobal('fetch', fetchPage);
    const id = videoId(0);
    mountPage(`/video/${id}?source=restorations&batch=${batch}`);

    await waitFor(() => expect(lookups.rest).toHaveBeenCalledWith(expect.objectContaining({
      videoId: id, enabled: true,
    })));
    expect(lookups.relay).toHaveBeenCalledWith(expect.objectContaining({ context: null, enabled: true }));
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('skips a fully hidden page when advancing beyond the last loaded clip', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 48, data: [rawVideo(24, 'Muted video')] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(48)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();
    await userEvent.click(await screen.findByRole('link', { name: 'Rank 1' }));
    await screen.findByRole('article', { name: 'Rank 1' });
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    await waitFor(() => expect(screen.getByLabelText('Current URL')).toHaveTextContent(`/video/${videoId(48)}?source=restorations`));
    expect(await screen.findByRole('article', { name: 'Rank 49' })).toBeVisible();
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it('can load another page when the first page shows only one clip', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0), rawVideo(1, 'Muted video')] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage(`/video/${videoId(0)}?source=restorations&batch=${batch}`);

    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('article', { name: 'Rank 25' })).toBeVisible();
  });

  it('keeps loaded clips when pagination expires and offers a fresh grid', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(new Response(null, { status: 410 }))
      .mockResolvedValueOnce(Response.json({ batch: batch + 3600, next_offset: null, data: [rawVideo(99)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();
    await userEvent.click(await screen.findByRole('link', { name: 'Rank 1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Scroll for more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This batch has expired');
    expect(screen.getByRole('article', { name: 'Rank 1' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Load the latest batch' }));
    expect(await screen.findByRole('link', { name: 'Rank 100' })).toBeVisible();
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(lookups.relay.mock.calls.every(([options]) => !options.enabled)).toBe(true);
  });

  it('starts deep in the grid without mounting every preceding video player', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: Array.from({ length: 24 }, (_, index) => rawVideo(index)) }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: Array.from({ length: 24 }, (_, index) => rawVideo(index + 24)) }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await userEvent.click(await screen.findByRole('link', { name: 'Rank 40' }));
    expect(await screen.findByRole('article', { name: 'Rank 40' })).toBeVisible();
    expect(await screen.findByRole('article', { name: 'Rank 41' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Rank 1' })).toBeNull();
    expect(screen.getAllByRole('article').length).toBeLessThanOrEqual(6);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('keeps playback pinned through freshness ticks, focus, and a newer grid cache', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    vi.stubGlobal('fetch', fetchPage);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    mountPage('/discovery/classics/restored', client);
    await userEvent.click(await screen.findByRole('link', { name: 'Rank 1' }));
    await screen.findByRole('article', { name: 'Rank 1' });
    const gridQuery = client.getQueryCache().find({ queryKey: ['recent-restorations'], exact: false });
    act(() => {
      client.setQueryData(gridQuery!.queryKey, { pages: [{ batch: batch + 3600, videos: [], nextPage: undefined }], pageParams: [null] });
      vi.advanceTimersByTime(120_000);
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByRole('article', { name: 'Rank 1' })).toBeVisible();
    expect(fetchPage).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Scroll for more' }));
    expect(await screen.findByRole('article', { name: 'Rank 25' })).toBeVisible();
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(new URL(fetchPage.mock.calls[1][0]).searchParams.get('batch')).toBe(String(batch));
    expect(client.getQueryData<{ pages: Array<{ batch: number }> }>(gridQuery!.queryKey)?.pages[0].batch).toBe(batch + 3600);
  });

  it('does not re-insert a muted restoration clip from archive fallback even while the batch is loading', async () => {
    const mutedId = videoId(0);
    let resolveBatch!: (response: Response) => void;
    const pendingBatch = new Promise<Response>((resolve) => { resolveBatch = resolve; });
    const fetchPage = vi.fn()
      .mockReturnValueOnce(pendingBatch)
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    vi.stubGlobal('fetch', fetchPage);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/v/legacy-muted?source=restorations&batch=${batch}`]}>
          <Routes>
            <Route
              path="/v/:legacyVineId"
              element={(
                <VideoPage
                  archiveEventId={mutedId}
                  archiveVideo={{
                    id: mutedId,
                    pubkey: 'a'.repeat(64),
                    kind: 34236,
                    createdAt: 1_700_000_000,
                    content: 'Muted video',
                    title: 'Muted video',
                    videoUrl: 'https://media.example/muted.mp4',
                    hashtags: [],
                    reposts: [],
                    isVineMigrated: true,
                    vineId: 'legacy-muted',
                  }}
                />
              )}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Filtered before the batch even resolves so the muted clip never flashes on screen.
    expect(screen.queryByRole('article', { name: 'Muted video' })).toBeNull();
    resolveBatch(Response.json({ batch, next_offset: 24, data: [rawVideo(0, 'Muted video'), rawVideo(1)] }));
    expect(await screen.findByRole('button', { name: 'Load the latest batch' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Muted video' })).toBeNull();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('keeps restoration pagination active when pinning an un-filtered archive clip absent from page 1', async () => {
    const pinnedId = '9'.repeat(64);
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    vi.stubGlobal('fetch', fetchPage);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/v/legacy-pinned?source=restorations&batch=${batch}`]}>
          <Routes>
            <Route
              path="/v/:legacyVineId"
              element={(
                <VideoPage
                  archiveEventId={pinnedId}
                  archiveVideo={{
                    id: pinnedId,
                    pubkey: 'a'.repeat(64),
                    kind: 34236,
                    createdAt: 1_700_000_000,
                    content: 'Pinned archive clip',
                    title: 'Pinned archive clip',
                    videoUrl: 'https://media.example/pinned.mp4',
                    hashtags: [],
                    reposts: [],
                    isVineMigrated: true,
                    vineId: 'legacy-pinned',
                  }}
                />
              )}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Seeking automatically fetches page 2 while keeping the pinned archive clip visible.
    expect(await screen.findByRole('article', { name: 'Pinned archive clip' })).toBeVisible();
    expect(await screen.findByRole('article', { name: 'Rank 25' })).toBeVisible();
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('hides a stale restoration batch row when archiveVideo flags it age-restricted and Hide age-restricted is enabled', async () => {
    const restrictedRow = rawVideo(0, 'Stale unflagged restoration');
    const fetchPage = vi.fn().mockResolvedValueOnce(Response.json({
      batch,
      next_offset: null,
      data: [restrictedRow, rawVideo(1)],
    }));
    vi.stubGlobal('fetch', fetchPage);
    localStorage.setItem('hide-age-restricted-videos', 'true');
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[`/v/legacy-stale-age?source=restorations&batch=${batch}`]}>
            <Routes>
              <Route
                path="/v/:legacyVineId"
                element={(
                  <VideoPage
                    archiveEventId={restrictedRow.id}
                    archiveVideo={{
                      id: restrictedRow.id,
                      pubkey: restrictedRow.pubkey,
                      kind: 34236,
                      createdAt: restrictedRow.created_at,
                      content: 'Stale unflagged restoration',
                      title: 'Stale unflagged restoration',
                      videoUrl: restrictedRow.video_url,
                      hashtags: [],
                      reposts: [],
                      isVineMigrated: true,
                      vineId: restrictedRow.d_tag,
                      ageRestricted: true,
                    }}
                  />
                )}
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      expect(await screen.findByRole('button', { name: 'Load the latest batch' })).toBeVisible();
      expect(screen.queryByRole('article', { name: 'Stale unflagged restoration' })).toBeNull();
    } finally {
      localStorage.removeItem('hide-age-restricted-videos');
    }
  });

  it('does not pin an unflagged older archive clip when the restoration batch flags a newer event at the same address', async () => {
    const olderId = '1'.repeat(64);
    const newerRestrictedRow = {
      ...rawVideo(0, 'Newer restricted restoration'),
      d_tag: 'shared-vine-slug',
      age_restricted: true,
    };
    let resolveBatch!: (response: Response) => void;
    const fetchPage = vi.fn(() => new Promise<Response>((resolve) => {
      resolveBatch = resolve;
    }));
    vi.stubGlobal('fetch', fetchPage);
    localStorage.setItem('hide-age-restricted-videos', 'true');
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[`/v/shared-vine-slug?source=restorations&batch=${batch}`]}>
            <Routes>
              <Route
                path="/v/:legacyVineId"
                element={(
                  <VideoPage
                    archiveEventId={olderId}
                    archiveVideo={{
                      id: olderId,
                      pubkey: newerRestrictedRow.pubkey,
                      kind: 34236,
                      createdAt: newerRestrictedRow.created_at - 10,
                      content: 'Older unflagged archive copy',
                      title: 'Older unflagged archive copy',
                      videoUrl: 'https://media.example/older.mp4',
                      hashtags: [],
                      reposts: [],
                      isVineMigrated: true,
                      vineId: 'shared-vine-slug',
                    }}
                  />
                )}
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      // Must stay in loading state until the restoration batch establishes eligibility.
      expect(screen.queryByRole('article', { name: 'Older unflagged archive copy' })).toBeNull();
      resolveBatch(Response.json({
        batch,
        next_offset: null,
        data: [newerRestrictedRow, rawVideo(1)],
      }));

      expect(await screen.findByRole('button', { name: 'Load the latest batch' })).toBeVisible();
      expect(screen.queryByRole('article', { name: 'Older unflagged archive copy' })).toBeNull();
    } finally {
      localStorage.removeItem('hide-age-restricted-videos');
    }
  });

  it('keeps fullscreen stable without a render loop on archive restorations and closes fullscreen if moderation empties the queue', async () => {
    const row = rawVideo(0, 'Single restoration clip');
    const fetchPage = vi.fn().mockResolvedValueOnce(Response.json({
      batch,
      next_offset: null,
      data: [row],
    }));
    vi.stubGlobal('fetch', fetchPage);
    localStorage.setItem('hide-age-restricted-videos', 'true');

    let renderCount = 0;
    function FullscreenObserver() {
      const { state, enterFullscreen } = useFullscreenFeed();
      renderCount++;
      return (
        <div>
          <output aria-label="Fullscreen open">{String(state.isOpen)}</output>
          <button type="button" onClick={() => enterFullscreen(state.videos.length ? state.videos : [{
            id: row.id,
            pubkey: row.pubkey,
            kind: 34236,
            createdAt: row.created_at,
            content: 'Single restoration clip',
            title: 'Single restoration clip',
            videoUrl: row.video_url,
            hashtags: [],
            reposts: [],
            isVineMigrated: true,
            vineId: row.d_tag,
          }], 0)}>
            Open fullscreen
          </button>
        </div>
      );
    }

    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
      const baseArchive = {
        id: row.id,
        pubkey: row.pubkey,
        kind: 34236,
        createdAt: row.created_at,
        content: 'Single restoration clip',
        title: 'Single restoration clip',
        videoUrl: row.video_url,
        hashtags: [],
        reposts: [],
        isVineMigrated: true,
        vineId: row.d_tag,
      };
      const tree = (ageRestricted: boolean) => (
        <QueryClientProvider client={client}>
          <FullscreenFeedProvider>
            <MemoryRouter initialEntries={[`/v/${row.d_tag}?source=restorations&batch=${batch}`]}>
              <FullscreenObserver />
              <Routes>
                <Route
                  path="/v/:legacyVineId"
                  element={<VideoPage archiveEventId={row.id} archiveVideo={{ ...baseArchive, ageRestricted }} />}
                />
              </Routes>
            </MemoryRouter>
          </FullscreenFeedProvider>
        </QueryClientProvider>
      );

      const view = render(tree(false));
      expect(await screen.findByRole('article', { name: 'Single restoration clip' })).toBeVisible();

      const countBeforeOpen = renderCount;
      fireEvent.click(screen.getByRole('button', { name: 'Open fullscreen' }));
      expect(screen.getByLabelText('Fullscreen open')).toHaveTextContent('true');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(renderCount - countBeforeOpen).toBeLessThan(10);

      // Refreshed archive metadata marks the sole clip age-restricted:
      // Hide age-restricted empties the queue and must close the open fullscreen feed.
      view.rerender(tree(true));
      await waitFor(() => {
        expect(screen.getByLabelText('Fullscreen open')).toHaveTextContent('false');
      });
    } finally {
      localStorage.removeItem('hide-age-restricted-videos');
    }
  });

  it('shows expired-batch recovery when an uncached restoration batch returns HTTP 410 even with archiveVideo', async () => {
    const row = rawVideo(0, 'Expired batch archive clip');
    const fetchPage = vi.fn().mockResolvedValueOnce(new Response('Batch expired', { status: 410 }));
    vi.stubGlobal('fetch', fetchPage);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/v/${row.d_tag}?source=restorations&batch=${batch}`]}>
          <Routes>
            <Route
              path="/v/:legacyVineId"
              element={(
                <VideoPage
                  archiveEventId={row.id}
                  archiveVideo={{
                    id: row.id,
                    pubkey: row.pubkey,
                    kind: 34236,
                    createdAt: row.created_at,
                    content: 'Expired batch archive clip',
                    title: 'Expired batch archive clip',
                    videoUrl: row.video_url,
                    hashtags: [],
                    reposts: [],
                    isVineMigrated: true,
                    vineId: row.d_tag,
                  }}
                />
              )}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('button', { name: 'Load the latest batch' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Expired batch archive clip' })).toBeNull();
  });

  it('hides a restoration clip when an unflagged row precedes a stricter duplicate in the same batch response', async () => {
    const baseRow = rawVideo(0, 'Same-page duplicate restoration');
    const flaggedDuplicate = {
      ...baseRow,
      id: '8'.repeat(64),
      age_restricted: true,
    };
    const fetchPage = vi.fn().mockResolvedValueOnce(Response.json({
      batch,
      next_offset: null,
      data: [baseRow, flaggedDuplicate, rawVideo(1)],
    }));
    vi.stubGlobal('fetch', fetchPage);
    localStorage.setItem('hide-age-restricted-videos', 'true');
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[`/v/${baseRow.d_tag}?source=restorations&batch=${batch}`]}>
            <Routes>
              <Route
                path="/v/:legacyVineId"
                element={(
                  <VideoPage
                    archiveEventId={baseRow.id}
                    archiveVideo={{
                      id: baseRow.id,
                      pubkey: baseRow.pubkey,
                      kind: 34236,
                      createdAt: baseRow.created_at,
                      content: 'Same-page duplicate restoration',
                      title: 'Same-page duplicate restoration',
                      videoUrl: baseRow.video_url,
                      hashtags: [],
                      reposts: [],
                      isVineMigrated: true,
                      vineId: baseRow.d_tag,
                    }}
                  />
                )}
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      expect(await screen.findByRole('button', { name: 'Load the latest batch' })).toBeVisible();
      expect(screen.queryByRole('article', { name: 'Same-page duplicate restoration' })).toBeNull();
    } finally {
      localStorage.removeItem('hide-age-restricted-videos');
    }
  });

  it('stays in loading state when the restoration batch lookup pauses offline with archiveVideo', async () => {
    const row = rawVideo(0, 'Offline archive clip');
    const fetchPage = vi.fn();
    vi.stubGlobal('fetch', fetchPage);
    onlineManager.setOnline(false);
    try {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, retryDelay: 0, networkMode: 'online' } },
      });
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[`/v/${row.d_tag}?source=restorations&batch=${batch}`]}>
            <Routes>
              <Route
                path="/v/:legacyVineId"
                element={(
                  <VideoPage
                    archiveEventId={row.id}
                    archiveVideo={{
                      id: row.id,
                      pubkey: row.pubkey,
                      kind: 34236,
                      createdAt: row.created_at,
                      content: 'Offline archive clip',
                      title: 'Offline archive clip',
                      videoUrl: row.video_url,
                      hashtags: [],
                      reposts: [],
                      isVineMigrated: true,
                      vineId: row.d_tag,
                    }}
                  />
                )}
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(screen.queryByRole('article', { name: 'Offline archive clip' })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(fetchPage).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('shows the retry screen instead of archive fallback when the first restoration page returns HTTP 503', async () => {
    const row = rawVideo(0, 'First-page 503 archive clip');
    const fetchPage = vi.fn().mockResolvedValue(new Response('Service Unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchPage);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/v/${row.d_tag}?source=restorations&batch=${batch}`]}>
          <Routes>
            <Route
              path="/v/:legacyVineId"
              element={(
                <VideoPage
                  archiveEventId={row.id}
                  archiveVideo={{
                    id: row.id,
                    pubkey: row.pubkey,
                    kind: 34236,
                    createdAt: row.created_at,
                    content: 'First-page 503 archive clip',
                    title: 'First-page 503 archive clip',
                    videoUrl: row.video_url,
                    hashtags: [],
                    reposts: [],
                    isVineMigrated: true,
                    vineId: row.d_tag,
                  }}
                />
              )}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'First-page 503 archive clip' })).toBeNull();
  });

  it('shows the retry screen instead of archive fallback when seeking a later restoration page returns HTTP 503', async () => {
    const missingId = '9'.repeat(64);
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValue(new Response('Service Unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchPage);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/v/legacy-seek-503?source=restorations&batch=${batch}`]}>
          <Routes>
            <Route
              path="/v/:legacyVineId"
              element={(
                <VideoPage
                  archiveEventId={missingId}
                  archiveVideo={{
                    id: missingId,
                    pubkey: 'a'.repeat(64),
                    kind: 34236,
                    createdAt: 1_700_000_000,
                    content: 'Seeking 503 archive clip',
                    title: 'Seeking 503 archive clip',
                    videoUrl: 'https://media.example/seek503.mp4',
                    hashtags: [],
                    reposts: [],
                    isVineMigrated: true,
                    vineId: 'legacy-seek-503',
                  }}
                />
              )}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Seeking 503 archive clip' })).toBeNull();
  });

  it('honors definitive exact-event removal in Restorations playback and closes fullscreen', async () => {
    const row = rawVideo(0, 'Removed restoration archive clip');
    const fetchPage = vi.fn().mockResolvedValueOnce(Response.json({
      batch,
      next_offset: null,
      data: [row, rawVideo(1)],
    }));
    vi.stubGlobal('fetch', fetchPage);
    lookups.isDefinitiveNotFound = false;

    function FullscreenProbe() {
      const { state, enterFullscreen } = useFullscreenFeed();
      return (
        <>
          <output aria-label="Fullscreen open">{String(state.isOpen)}</output>
          <button
            type="button"
            onClick={() => enterFullscreen([{
              id: row.id,
              pubkey: row.pubkey,
              kind: 34236,
              createdAt: row.created_at,
              content: 'Removed restoration archive clip',
              title: 'Removed restoration archive clip',
              videoUrl: row.video_url,
              hashtags: [],
              reposts: [],
              isVineMigrated: true,
              vineId: row.d_tag,
            }], 0)}
          >
            Open fullscreen
          </button>
        </>
      );
    }

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    const tree = () => (
      <QueryClientProvider client={client}>
        <FullscreenFeedProvider>
          <FullscreenProbe />
          <MemoryRouter initialEntries={[`/v/${row.d_tag}?source=restorations&batch=${batch}`]}>
            <Routes>
              <Route
                path="/v/:legacyVineId"
                element={(
                  <VideoPage
                    archiveEventId={row.id}
                    archiveVideo={{
                      id: row.id,
                      pubkey: row.pubkey,
                      kind: 34236,
                      createdAt: row.created_at,
                      content: 'Removed restoration archive clip',
                      title: 'Removed restoration archive clip',
                      videoUrl: row.video_url,
                      hashtags: [],
                      reposts: [],
                      isVineMigrated: true,
                      vineId: row.d_tag,
                    }}
                  />
                )}
              />
            </Routes>
          </MemoryRouter>
        </FullscreenFeedProvider>
      </QueryClientProvider>
    );

    try {
      const view = render(tree());
      expect(await screen.findByRole('article', { name: 'Removed restoration archive clip' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Open fullscreen' }));
      expect(screen.getByLabelText('Fullscreen open')).toHaveTextContent('true');

      // Exact-event lookup confirms definitive removal: both inline playback and fullscreen close.
      lookups.isDefinitiveNotFound = true;
      view.rerender(tree());

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Load the latest batch' })).toBeVisible();
        expect(screen.queryByRole('article', { name: 'Removed restoration archive clip' })).toBeNull();
        expect(screen.getByLabelText('Fullscreen open')).toHaveTextContent('false');
      });
    } finally {
      lookups.isDefinitiveNotFound = false;
    }
  });

  it('keeps an eligible archive clip playable when an earlier page contains a different event at the same address', async () => {
    const newerRow = {
      ...rawVideo(0, 'Newer version at same address'),
      d_tag: 'shared-eligible-d',
    };
    const pinnedRow = {
      ...rawVideo(24, 'Pinned eligible archive version'),
      id: '7'.repeat(64),
      pubkey: newerRow.pubkey,
      d_tag: 'shared-eligible-d',
    };
    const otherRow = rawVideo(1, 'Other restoration clip');
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [newerRow, otherRow] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 48, data: [pinnedRow] }));
    vi.stubGlobal('fetch', fetchPage);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/v/shared-eligible-d?source=restorations&batch=${batch}`]}>
          <Routes>
            <Route
              path="/v/:legacyVineId"
              element={(
                <VideoPage
                  archiveEventId={pinnedRow.id}
                  archiveVideo={{
                    id: pinnedRow.id,
                    pubkey: pinnedRow.pubkey,
                    kind: 34236,
                    createdAt: pinnedRow.created_at,
                    content: 'Pinned eligible archive version',
                    title: 'Pinned eligible archive version',
                    videoUrl: pinnedRow.video_url,
                    hashtags: [],
                    reposts: [],
                    isVineMigrated: true,
                    vineId: pinnedRow.d_tag,
                  }}
                />
              )}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('article', { name: 'Pinned eligible archive version' })).toBeVisible();
    expect(await screen.findByRole('article', { name: 'Other restoration clip' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Newer version at same address' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // Stops seeking after finding the eligible exact event on page 2 (does not request page 3).
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });
});
