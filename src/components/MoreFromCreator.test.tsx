import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MoreFromCreator } from './MoreFromCreator';
import { initializeI18n } from '@/lib/i18n';
import type { ParsedVideoData } from '@/types/video';

const { feed, hidden, gridProps } = vi.hoisted(() => ({
  feed: { videos: [] as unknown[] },
  hidden: new Set<string>(),
  gridProps: vi.fn(),
}));

vi.mock('@/hooks/useVideoProvider', () => ({
  useVideoProvider: () => ({ data: { pages: [{ videos: feed.videos }] } }),
}));
vi.mock('@/hooks/useAgeRestrictedPreference', () => ({
  useAgeRestrictedPreference: () => ({ shouldHideVideo: (video: { id: string }) => hidden.has(video.id) }),
}));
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
    <MemoryRouter><MoreFromCreator video={video} creatorName="Alice" /></MemoryRouter>,
  );
}

describe('MoreFromCreator', () => {
  beforeEach(async () => {
    await initializeI18n({ force: true, languages: ['en-US'] });
    feed.videos = [];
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

  it('renders nothing when there is nothing else to watch', () => {
    feed.videos = [clip(1), clip(2)];
    hidden.add('event-2');

    expect(renderFor(clip(1)).container).toBeEmptyDOMElement();
  });
});
