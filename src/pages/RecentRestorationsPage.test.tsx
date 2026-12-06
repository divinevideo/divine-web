import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { initializeI18n } from '@/lib/i18n';
import type { ParsedVideoData } from '@/types/video';
import RecentRestorationsPage from './RecentRestorationsPage';

vi.mock('@/components/VideoGrid', () => ({
  VideoGrid: ({ videos }: { videos: ParsedVideoData[] }) => (
    <ul>{videos.map((video) => <li key={video.id}>{video.content}</li>)}</ul>
  ),
}));

vi.mock('@/hooks/useFeedBlocklist', () => ({
  useFeedBlocklist: () => new Set(['e'.repeat(64)]),
}));

vi.mock('@/hooks/useModeration', () => ({
  useContentModeration: () => ({
    checkContent: ({ text }: { text: string }) => ({ shouldFilter: text === 'Muted video' }),
  }),
}));

vi.mock('@/hooks/useAgeRestrictedPreference', () => ({
  useAgeRestrictedPreference: () => ({ shouldHideVideo: () => false }),
}));

const mixKey = 'recent-restorations-mix';

function rawVideo(id: string, content: string, author = 'f') {
  return {
    id: id.repeat(64),
    pubkey: author.repeat(64),
    created_at: 1418010221,
    kind: 34236,
    d_tag: id,
    content,
    video_url: 'https://media.divine.video/test.mp4',
    platform: 'vine',
  };
}

function mountPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><RecentRestorationsPage /></QueryClientProvider>);
}

describe('Just restored', () => {
  beforeEach(async () => {
    await initializeI18n({ force: true, languages: ['en-US'] });
    window.sessionStorage.setItem(mixKey, '7');
  });

  afterEach(() => {
    window.sessionStorage.removeItem(mixKey);
    vi.unstubAllGlobals();
  });

  it('advances the mix on reload and on shuffle while preserving feed order', async () => {
    const makeResponse = vi.fn((url: string) => {
      const mix = new URL(url).searchParams.get('mix');
      const videos = mix === '0'
        ? [rawVideo('a', 'Popular clip'), rawVideo('b', 'New restoration'), rawVideo('c', 'Muted video'), rawVideo('e', 'Blocked author', 'e')]
        : [rawVideo('d', 'Another restoration')];
      return Promise.resolve(Response.json({ data: videos }));
    });
    vi.stubGlobal('fetch', makeResponse);
    const first = mountPage();

    expect(await screen.findByText('Popular clip')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Popular clip', 'New restoration',
    ]);
    expect(screen.queryByText('Muted video')).toBeNull();
    expect(screen.queryByText('Blocked author')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Shuffle' }));
    expect(await screen.findByText('Another restoration')).toBeInTheDocument();
    first.unmount();
    mountPage();
    expect(await screen.findByText('Another restoration')).toBeInTheDocument();
    expect(makeResponse.mock.calls.map(([url]) => new URL(url).searchParams.get('mix'))).toEqual(['0', '1', '2']);
  });

  it('lets viewers retry when the restoration endpoint is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: [] })));
    mountPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load videos');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No recently restored Vines right now.')).toBeInTheDocument();
  });
});
