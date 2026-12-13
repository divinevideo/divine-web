// ABOUTME: Tests that the profile grid feeds infinite scroll a fetched-row count
// ABOUTME: divine-web#380 — a page that dedupes away must still re-arm the trigger

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TestApp } from '@/test/TestApp';

const PUBKEY = 'a'.repeat(64);

// Two rows that collapse to one under `pubkey:kind:d-tag` dedup, plus one unique
// row. Rendered length is 2; fetched length is 3.
function makeVideo(vineId: string, id: string) {
  return {
    id,
    pubkey: PUBKEY,
    kind: 34236,
    createdAt: 1700000000,
    content: '',
    videoUrl: `https://cdn.example/${id}.mp4`,
    thumbnailUrl: undefined,
    title: vineId,
    hashtags: [],
    vineId,
    reposts: [],
  };
}

const videoProviderResult = {
  data: {
    pages: [
      { videos: [makeVideo('v1', 'e1'), makeVideo('v2', 'e2')], nextCursor: undefined },
      // Whole page is a repeat of v1 — dedup drops it entirely.
      { videos: [makeVideo('v1', 'e3')], nextCursor: undefined },
    ],
    pageParams: [undefined, undefined],
  },
  fetchNextPage: vi.fn(),
  hasNextPage: true,
  isLoading: false,
  error: null,
  refetch: vi.fn(),
  fetchedCount: 3,
  dataSource: 'funnelcake' as const,
  apiUrl: 'https://api.example',
};

const infiniteScrollProps: Array<Record<string, unknown>> = [];

vi.mock('react-infinite-scroll-component', () => ({
  default: (props: Record<string, unknown>) => {
    infiniteScrollProps.push(props);
    return <div data-testid="infinite-scroll">{props.children as React.ReactNode}</div>;
  },
}));

vi.mock('@/hooks/useVideoProvider', () => ({
  useVideoProvider: () => videoProviderResult,
}));

vi.mock('@/hooks/useFunnelcakeProfile', () => ({
  useFunnelcakeProfile: () => ({ data: { video_count: 3, name: 'tester' }, isLoading: false }),
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({ data: { metadata: { name: 'tester' } }, isLoading: false }),
}));

vi.mock('@/hooks/useProfileJoinedDate', () => ({
  useProfileJoinedDate: () => ({ data: null, isLoading: false }),
}));

vi.mock('@/hooks/useClassicVineArchiveStats', () => ({
  useClassicVineArchiveStats: () => ({ data: undefined, isLoading: false }),
}));

vi.mock('@/hooks/useNip05Validation', () => ({
  useNip05Validation: () => ({ isValid: false }),
}));

vi.mock('@/hooks/useResolveSubdomainPubkey', () => ({
  useResolveSubdomainPubkey: () => ({ pubkey: undefined, isLoading: false }),
}));

vi.mock('@/hooks/useNip05Pubkey', () => ({
  useNip05Pubkey: () => ({ data: undefined, isLoading: false }),
}));

vi.mock('@/hooks/useSubdomainUser', () => ({
  getSubdomainUser: () => null,
}));

// Everything below is chrome around the grid. Stubbing it keeps this test on
// the scroll wiring instead of the whole profile page's data fetching.
vi.mock('@/components/ProfileHeader', () => ({
  ProfileHeader: () => <div data-testid="profile-header" />,
}));

vi.mock('@/components/PinnedVideosSection', () => ({
  PinnedVideosSection: () => null,
}));

vi.mock('@/components/ProfileListsSection', () => ({
  ProfileListsSection: () => null,
}));

vi.mock('@/components/VideoGrid', () => ({
  VideoGrid: ({ videos, onLoadMore }: { videos: unknown[]; onLoadMore?: () => void }) => (
    <div data-testid="video-grid" data-count={videos.length}>
      {onLoadMore && <button onClick={onLoadMore}>fetch-next-profile-page</button>}
    </div>
  ),
}));

vi.mock('@/components/VideoFeed', () => ({
  VideoFeed: () => null,
}));

// Play all: capture the list the page hands the compilation, and mute by event id.
const { compilationVideoIds, mutedEventIds } = vi.hoisted(() => ({
  compilationVideoIds: { value: [] as string[] },
  mutedEventIds: new Set<string>(),
}));

vi.mock('@/hooks/useCompilationFullscreen', () => ({
  useCompilationFullscreen: ({ videos }: { videos: Array<{ id: string }> }) => {
    compilationVideoIds.value = videos.map(video => video.id);
  },
}));

vi.mock('@/hooks/useModeration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useModeration')>()),
  useContentModeration: () => ({
    checkContent: ({ eventId }: { eventId?: string }) => ({
      shouldFilter: Boolean(eventId && mutedEventIds.has(eventId)),
      reasons: [],
      matchingItems: [],
    }),
  }),
}));

describe('ProfilePage infinite scroll', () => {
  beforeEach(() => {
    infiniteScrollProps.length = 0;
    compilationVideoIds.value = [];
    mutedEventIds.clear();
    vi.clearAllMocks();
  });

  it('supplies explicit next-page recovery to the default grid', async () => {
    const { ProfilePage } = await import('./ProfilePage');
    render(<TestApp><ProfilePage pubkeyOverride={PUBKEY} /></TestApp>);
    fireEvent.click(screen.getByRole('button', { name: 'fetch-next-profile-page' }));
    expect(videoProviderResult.fetchNextPage).toHaveBeenCalledOnce();
  }, 20_000);

  it('passes the fetched row count as dataLength, not the deduplicated length', async () => {
    const { ProfilePage } = await import('./ProfilePage');

    render(
      <TestApp>
        <ProfilePage pubkeyOverride={PUBKEY} />
      </TestApp>
    );

    const props = infiniteScrollProps.at(-1);
    expect(props).toBeDefined();
    // Rendered grid shows 2 unique videos; 3 rows were fetched. Using the
    // rendered length here is what stalls the feed, because the second page
    // leaves it unchanged and the scroll trigger never re-arms.
    expect(props?.dataLength).toBe(3);
    expect(props?.hasMore).toBe(true);
    // ...while the grid itself still renders only the deduplicated videos.
    expect(screen.getByTestId('video-grid')).toHaveAttribute('data-count', '2');
    // Rendering the whole page pulls in a large module graph; the default 5s
    // budget is tight for it when the suite runs in parallel.
  }, 20_000);

  it('renders a Play all compilation launcher in the default grid view', async () => {
    const { ProfilePage } = await import('./ProfilePage');

    render(
      <TestApp>
        <ProfilePage pubkeyOverride={PUBKEY} />
      </TestApp>,
    );

    const playAllButton = screen.getByRole('button', { name: /common\.playAll|play all/i });
    expect(playAllButton).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(playAllButton).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    fireEvent.click(screen.getByRole('button', { name: /common\.playAll|play all/i }));
    expect(window.location.pathname).toBe('/play');
    expect(window.location.hash).toBe('#1');
  }, 20_000);

  it('leaves clips the viewer muted out of the grid Play all compilation', async () => {
    mutedEventIds.add('e2');
    const { ProfilePage } = await import('./ProfilePage');

    render(
      <TestApp>
        <ProfilePage pubkeyOverride={PUBKEY} />
      </TestApp>,
    );

    expect(compilationVideoIds.value).toEqual(['e1']);
  }, 20_000);
});
