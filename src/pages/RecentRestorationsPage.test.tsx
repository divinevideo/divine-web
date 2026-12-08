import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { initializeI18n } from '@/lib/i18n';
import type { ParsedVideoData } from '@/types/video';
import RecentRestorationsPage from './RecentRestorationsPage';

vi.mock('@/components/VideoGrid', () => ({
  VideoGrid: ({ videos }: { videos: ParsedVideoData[] }) => (
    <ul>{videos.map((video) => (
      <li key={video.id}><Link to={`/video/${video.id}`}>{video.content}</Link></li>
    ))}</ul>
  ),
}));

const moderation = vi.hoisted(() => ({
  blocked: new Set(['e'.repeat(64)]),
  checkContent: vi.fn(({ text, hashtags }: { text: string; hashtags: string[] }) => ({
    shouldFilter: text === 'Muted video' || hashtags.includes('muted-tag'),
  })),
}));

vi.mock('@/hooks/useFeedBlocklist', () => ({
  useFeedBlocklist: () => moderation.blocked,
}));

vi.mock('@/hooks/useModeration', () => ({
  useContentModeration: () => ({ checkContent: moderation.checkContent }),
}));

const batch = 1_700_002_800;

function rawVideo(id: number, content = `Rank ${id + 1}`, author = 'f') {
  return {
    id: id.toString(16).padStart(64, '0'),
    pubkey: author.repeat(64),
    created_at: 1418010221,
    kind: 34236,
    d_tag: String(id),
    content,
    video_url: 'https://media.divine.video/test.mp4',
    platform: 'vine',
  };
}

function NewVisit() {
  const navigate = useNavigate();
  return <button onClick={() => navigate('/discovery/classics/restored')}>Open restorations again</button>;
}

function VideoDetails() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Back from video</button>;
}

function pageTree(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/discovery/classics/restored']}>
        <NewVisit />
        <Routes>
          <Route path="/discovery/classics/restored" element={<RecentRestorationsPage />} />
          <Route path="/video/:id" element={<VideoDetails />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

// retryDelay 0 keeps the feed's own retry policy without real backoff waits.
function mountPage(client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })) {
  return render(pageTree(client));
}

describe('Popular restorations', () => {
  beforeEach(async () => {
    await initializeI18n({ force: true, languages: ['en-US'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.removeItem('hide-age-restricted-videos');
  });

  it('replaces an open feed with the newer hour without refetching its old pages', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const requested: URL[] = [];
    let currentBatch = batch;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      const request = new URL(url);
      requested.push(request);
      const offset = Number(request.searchParams.get('offset') ?? 0);
      return Promise.resolve(Response.json({
        batch: currentBatch,
        next_offset: offset === 0 ? 24 : null,
        data: [rawVideo((currentBatch === batch ? 0 : 100) + offset)],
      }));
    }));
    mountPage();
    await screen.findByText('Rank 1');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('Rank 25');

    currentBatch = batch + 3600;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    expect(await screen.findByText('Rank 101')).toBeInTheDocument();
    expect(screen.queryByText('Rank 1')).toBeNull();
    expect(screen.queryByText('Rank 25')).toBeNull();
    expect(requested).toHaveLength(3);
    expect(requested[2].search).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Rank 125')).toBeInTheDocument();
    expect(requested[3].searchParams.get('batch')).toBe(String(batch + 3600));
  });

  it('checks for the latest hour when returning to the tab and preserves unchanged pages', async () => {
    let currentBatch = batch;
    const requested: URL[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      requested.push(new URL(url));
      return Promise.resolve(Response.json({ batch: currentBatch, next_offset: null, data: [rawVideo(currentBatch === batch ? 0 : 100)] }));
    }));
    mountPage();
    await screen.findByText('Rank 1');
    moderation.checkContent.mockClear();
    fireEvent.focus(window);
    await waitFor(() => expect(requested).toHaveLength(2));
    expect(screen.getByText('Rank 1')).toBeInTheDocument();
    expect(moderation.checkContent).not.toHaveBeenCalled();

    currentBatch = batch + 3600;
    fireEvent.focus(window);
    expect(await screen.findByText('Rank 101')).toBeInTheDocument();
    expect(screen.queryByText('Rank 1')).toBeNull();
  });

  it('cannot append an old in-flight page after moving to a newer batch', async () => {
    let resolveOldPage: ((response: Response) => void) | undefined;
    let oldSignal: AbortSignal | undefined;
    let currentBatch = batch;
    vi.stubGlobal('fetch', vi.fn((url: string, options: RequestInit) => {
      const request = new URL(url);
      if (request.searchParams.get('batch') === String(batch)) {
        oldSignal = options.signal as AbortSignal;
        return new Promise<Response>((resolve) => { resolveOldPage = resolve; });
      }
      return Promise.resolve(Response.json({
        batch: currentBatch,
        next_offset: 24,
        data: [rawVideo(currentBatch === batch ? 0 : 100)],
      }));
    }));
    mountPage();
    await screen.findByText('Rank 1');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(resolveOldPage).toBeDefined());
    currentBatch = batch + 3600;
    fireEvent.focus(window);
    await screen.findByText('Rank 101');

    await act(async () => {
      resolveOldPage?.(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    });

    expect(oldSignal?.aborted).toBe(true);
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Rank 101']);
  });

  it('keeps the current feed visible and reports a failed freshness check', async () => {
    let available = true;
    let currentBatch = batch;
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(available
      ? Response.json({ batch: currentBatch, next_offset: null, data: [rawVideo(currentBatch === batch ? 0 : 100)] })
      : new Response(null, { status: 503 }))));
    mountPage();
    await screen.findByText('Rank 1');
    available = false;
    fireEvent.focus(window);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Rank 1')).toBeInTheDocument();

    available = true;
    currentBatch = batch + 3600;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Rank 101')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps paged clips when retrying a freshness check in the same hour', async () => {
    let available = true;
    let finishRetry: ((response: Response) => void) | undefined;
    let retrying = false;
    const fetchPage = vi.fn((url: string) => {
      if (!available) return Promise.resolve(new Response(null, { status: 503 }));
      if (retrying) return new Promise<Response>((resolve) => { finishRetry = resolve; });
      const offset = Number(new URL(url).searchParams.get('offset') ?? 0);
      return Promise.resolve(Response.json({
        batch, next_offset: offset === 0 ? 24 : null, data: [rawVideo(offset)],
      }));
    });
    vi.stubGlobal('fetch', fetchPage);
    mountPage();
    await screen.findByText('Rank 1');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('Rank 25');
    available = false;
    fireEvent.focus(window);
    await screen.findByRole('alert');

    available = true;
    retrying = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(finishRetry).toBeDefined());
    expect(screen.getByText('Rank 25')).toBeVisible();
    await act(async () => { finishRetry?.(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] })); });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByText('Rank 25')).toBeVisible();
  });

  it('keeps ranked order and viewer moderation across pages', async () => {
    const makeResponse = vi.fn()
      .mockResolvedValueOnce(Response.json({
        batch,
        next_offset: 24,
        data: [rawVideo(0), rawVideo(1, 'Muted video'), rawVideo(2, 'Blocked author', 'e')],
      }))
      .mockResolvedValueOnce(Response.json({
        batch,
        next_offset: null,
        data: [rawVideo(24), rawVideo(25)],
      }));
    vi.stubGlobal('fetch', makeResponse);
    mountPage();

    expect(await screen.findByText('Rank 1')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Popular restorations' })).toBeInTheDocument();
    expect(screen.queryByText('Muted video')).toBeNull();
    expect(screen.queryByText('Blocked author')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Rank 26')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Rank 1', 'Rank 25', 'Rank 26']);
    const pageUrl = new URL(makeResponse.mock.calls[1][0]);
    expect(pageUrl.searchParams.get('batch')).toBe(String(batch));
    expect(pageUrl.searchParams.get('offset')).toBe('24');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('accepts the current server batch when the viewer clock is behind', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue((batch - 300) * 1000);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      batch,
      next_offset: null,
      data: [rawVideo(0)],
    })));
    mountPage();

    try {
      expect(await screen.findByText('Rank 1')).toBeInTheDocument();
    } finally {
      clock.mockRestore();
    }
  });

  it('hides a restored clip whose muted hashtag appears only in its event tags', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      batch,
      next_offset: null,
      data: [rawVideo(0), { ...rawVideo(1), tags: [['t', 'Muted-Tag']] }],
    })));
    mountPage();

    expect(await screen.findByText('Rank 1')).toBeInTheDocument();
    expect(screen.queryByText('Rank 2')).toBeNull();
  });

  it('lets viewers recover clips hidden by their age preference when the batch ends', async () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    const fetchPage = vi.fn().mockResolvedValue(Response.json({
      batch,
      next_offset: null,
      data: [{ ...rawVideo(0), age_restricted: true }, rawVideo(1, 'Muted video')],
    }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();

    const showVideos = await screen.findByRole('button', { name: 'Show age-restricted videos' });
    expect(screen.queryByText('Rank 1')).toBeNull();
    expect(screen.queryByText('No recently restored Vines right now.')).toBeNull();

    await userEvent.click(showVideos);

    expect(await screen.findByText('Rank 1')).toBeInTheDocument();
    expect(screen.queryByText('Muted video')).toBeNull();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('loads hundreds of clips on scroll and stops at the end of the batch', async () => {
    let intersect: IntersectionObserverCallback | undefined;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { intersect = callback; }
      observe() {}
      disconnect() { intersect = undefined; }
    });
    const makeResponse = vi.fn((url: string) => {
      const offset = Number(new URL(url).searchParams.get('offset') ?? 0);
      return Promise.resolve(Response.json({
        batch,
        data: Array.from({ length: 24 }, (_, index) => rawVideo(offset + index)),
        next_offset: offset + 24 < 216 ? offset + 24 : null,
      }));
    });
    vi.stubGlobal('fetch', makeResponse);
    mountPage();

    await screen.findByText('Rank 24');
    for (let end = 48; end <= 216; end += 24) {
      act(() => intersect?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
      await screen.findByText(`Rank ${end}`);
    }
    expect(screen.getAllByRole('listitem')).toHaveLength(216);
    expect(makeResponse).toHaveBeenCalledTimes(9);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('does not re-run moderation over loaded clips when nothing new arrived', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      batch,
      next_offset: null,
      data: [rawVideo(0), rawVideo(1)],
    })));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = mountPage(client);
    await screen.findByText('Rank 2');
    moderation.checkContent.mockClear();

    view.rerender(pageTree(client));

    expect(screen.getByText('Rank 2')).toBeInTheDocument();
    expect(moderation.checkContent).not.toHaveBeenCalled();
  });

  it('retries a busy feed instead of showing an error', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: 'Restoration feed busy' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(0)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();

    expect(await screen.findByText('Rank 1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('retries a next page that a replica has not loaded yet', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(Response.json({ error: 'Restoration batch unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();
    await screen.findByText('Rank 1');

    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));

    expect(await screen.findByText('Rank 25')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(new URL(fetchPage.mock.calls[2][0]).searchParams.get('offset')).toBe('24');
  });

  it('keeps loaded pages when the viewer returns from a video', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(24)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();
    await screen.findByText('Rank 1');
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await userEvent.click(await screen.findByRole('link', { name: 'Rank 25' }));
    expect(screen.queryByRole('heading', { name: 'Popular restorations' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Back from video' }));

    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Rank 1', 'Rank 25']);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('requests the latest batch for a new history entry while the old visit is cached', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(Response.json({ batch: batch + 3600, next_offset: null, data: [rawVideo(99)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();
    await screen.findByText('Rank 1');

    await userEvent.click(screen.getByRole('button', { name: 'Open restorations again' }));

    expect(await screen.findByText('Rank 100')).toBeInTheDocument();
    expect(screen.queryByText('Rank 1')).toBeNull();
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('keeps what the viewer has seen when a batch expires and can open the latest one', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(Response.json({ batch, next_offset: 24, data: [rawVideo(0)] }))
      .mockResolvedValueOnce(new Response(null, { status: 410 }))
      .mockResolvedValueOnce(Response.json({ batch: batch + 3600, next_offset: null, data: [rawVideo(99)] }));
    vi.stubGlobal('fetch', fetchPage);
    mountPage();

    expect(await screen.findByText('Rank 1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This batch has expired');
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Rank 1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Load the latest batch' }));
    expect(await screen.findByText('Rank 100')).toBeInTheDocument();
    expect(screen.queryByText('Rank 1')).toBeNull();
  });
});
