import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MoreFromCreator } from './MoreFromCreator';
import { initializeI18n } from '@/lib/i18n';
import type { ParsedVideoData } from '@/types/video';

const { feed, view, author, hidden, gridProps } = vi.hoisted(() => ({
  feed: { videos: [] as unknown[] },
  view: { near: true },
  author: { data: undefined as unknown },
  hidden: new Set<string>(),
  gridProps: vi.fn(),
}));

vi.mock('@/hooks/useVideoProvider', () => ({
  useVideoProvider: ({ feedType, pubkey, enabled }: { feedType: string; pubkey: string; enabled: boolean }) => ({
    data: enabled && feedType === 'profile' && pubkey === 'a'.repeat(64)
      ? { pages: [{ videos: feed.videos }] } : undefined,
  }),
}));
vi.mock('@/hooks/useAuthor', () => ({ useAuthor: () => author }));
vi.mock('react-intersection-observer', () => ({ useInView: () => ({ ref: vi.fn(), inView: view.near }) }));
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
    view.near = true;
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
