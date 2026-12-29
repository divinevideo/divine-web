import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MoreFromCreator } from './MoreFromCreator';
import { initializeI18n } from '@/lib/i18n';
import type { ParsedVideoData } from '@/types/video';

const { feed, view, author, hidden, gridProps, next, provider } = vi.hoisted(() => ({
  feed: { videos: [] as unknown[], more: false, second: [] as unknown[], loading: false },
  next: vi.fn(), provider: vi.fn(),
  view: { near: true, cached: false, ref: vi.fn() },
  author: { data: undefined as unknown },
  hidden: new Set<string>(),
  gridProps: vi.fn(),
}));

vi.mock('@/hooks/useVideoProvider', () => ({
  useVideoProvider: (options: { feedType: string; pubkey: string; enabled: boolean }) => {
    provider(options);
    const pages = [{ videos: feed.videos }];
    if (feed.second.length) pages.push({ videos: feed.second });
    return {
      data: (options.enabled || view.cached) && options.feedType === 'profile' && options.pubkey === 'a'.repeat(64)
        ? { pages } : undefined,
      hasNextPage: feed.more, fetchNextPage: next, isFetchingNextPage: feed.loading,
    };
  },
}));
vi.mock('@/hooks/useAuthor', () => ({ useAuthor: () => author }));
vi.mock('react-intersection-observer', () => ({ useInView: () => ({ ref: view.ref, inView: view.near }) }));
vi.mock('@/components/VideoGrid', () => ({
  VideoGrid: (props: { videos: { id: string }[] }) => {
    gridProps(props);
    return <ul>{props.videos.map(video => <li key={video.id}>{video.id}</li>)}</ul>;
  },
}));

const PUBKEY = 'a'.repeat(64);

function clip(index: number): ParsedVideoData {
  return {
    id: `event-${index}`, pubkey: PUBKEY, kind: 34236, createdAt: index, vineId: `d-${index}`,
    content: '', videoUrl: `https://example.com/${index}.mp4`, hashtags: [], reposts: [], isVineMigrated: false,
  } as unknown as ParsedVideoData;
}

function renderFor(video: ParsedVideoData) {
  return render(
    <MemoryRouter>
      <MoreFromCreator video={video} shouldHideVideo={item => hidden.has(item.id)} />
    </MemoryRouter>,
  );
}

describe('MoreFromCreator', () => {
  beforeEach(async () => {
    await initializeI18n({ force: true, languages: ['en-US'] });
    feed.videos = [];
    feed.more = false;
    feed.second = [];
    feed.loading = false;
    next.mockClear();
    provider.mockClear();
    view.near = true;
    view.cached = false;
    view.ref.mockClear();
    author.data = { metadata: { name: 'Alice' } };
    hidden.clear();
    gridProps.mockClear();
  });

  it('shows six other loops under a heading that links to the creator', () => {
    feed.videos = [0, 1, 2, 3, 4, 5, 6, 7].map(clip);
    renderFor(clip(1));

    expect(screen.getByRole('heading', { name: 'More from Alice' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'More from Alice' })).toHaveAttribute('href', expect.stringMatching(/^\/profile\/npub1/));
    expect(screen.getAllByRole('listitem').map(item => item.textContent))
      .toEqual(['event-0', 'event-2', 'event-3', 'event-4', 'event-5', 'event-6']);
  });

  it('checks only a tile-sized page when the first six are usable', () => {
    feed.videos = [1, 2, 3, 4, 5, 6].map(clip);
    feed.more = true;
    renderFor(clip(0));
    expect(provider).toHaveBeenCalledWith(expect.objectContaining({ pageSize: 6, enabled: true, creatorPreview: true }));
    expect(next).not.toHaveBeenCalled();
  });

  it('requests one more page when filtering leaves gaps, preserving the original slots', () => {
    feed.videos = [0, 1, 2, 3, 4, 5].map(clip);
    feed.more = true;
    hidden.add('event-2');
    const { rerender } = renderFor(clip(1));
    expect(next).toHaveBeenCalledTimes(1);
    feed.second = [{ ...clip(6), ageRestricted: true }, clip(7), clip(8), clip(9)];
    rerender(<MemoryRouter><MoreFromCreator video={clip(1)} shouldHideVideo={item => hidden.has(item.id)} /></MemoryRouter>);
    expect(screen.getAllByRole('listitem').map(item => item.textContent))
      .toEqual(['event-0', 'event-3', 'event-4', 'event-5', 'event-7', 'event-8']);
    expect(gridProps.mock.lastCall![0].navigationIndices.get('event-7')).toBe(7);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('stops at two pages even if both contain gated clips', () => {
    feed.more = true;
    feed.videos = [0, 1, 2, 3, 4, 5].map(clip);
    feed.second = [{ ...clip(6), ageRestricted: true }];
    renderFor(clip(1));
    expect(next).not.toHaveBeenCalled();
  });

  it('observes a partial cached grid so it can fill gaps when scrolled near', () => {
    view.near = false;
    view.cached = true;
    feed.more = true;
    feed.videos = [0, 1, 2, 3, 4, 5].map(clip);
    const { rerender } = renderFor(clip(1));
    expect(view.ref).toHaveBeenCalledWith(screen.getByRole('heading').closest('section'));
    expect(next).not.toHaveBeenCalled();
    view.near = true;
    rerender(<MemoryRouter><MoreFromCreator video={clip(1)} shouldHideVideo={() => false} /></MemoryRouter>);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('opens each loop at its own place in the creator feed', () => {
    feed.videos = [0, 1, 2].map(clip);
    renderFor(clip(1));

    const { navigationContext, navigationIndices } = gridProps.mock.lastCall![0];
    expect(navigationContext).toEqual({ source: 'profile', pubkey: PUBKEY });
    expect(navigationIndices.get('event-2')).toBe(2);
  });

  it('leaves out a newer version of the video being watched', () => {
    feed.videos = [{ ...clip(1), id: 'republished' }, clip(2)];
    renderFor(clip(1));

    expect(screen.queryByText('republished')).not.toBeInTheDocument();
    expect(screen.getByText('event-2')).toBeInTheDocument();
  });

  it('leaves out videos that need a prompt, that the viewer hides, or that someone else made', () => {
    feed.videos = [
      clip(1),
      { ...clip(2), ageRestricted: true },
      { ...clip(3), contentWarnings: ['alcohol'] },
      clip(4),
      { ...clip(5), pubkey: 'b'.repeat(64) },
      clip(6),
    ];
    hidden.add('event-4');
    renderFor(clip(1));

    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['event-6']);
  });

  it('waits to load until the viewer scrolls near it', () => {
    feed.videos = [clip(2)];
    view.near = false;
    renderFor(clip(1));

    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('shows no heading when there is nothing else to watch', () => {
    feed.videos = [clip(1)];
    renderFor(clip(1));

    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});
