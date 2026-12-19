import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';

import { getEventLookupRelayUrls } from '@/config/relays';
import { parseVideoListFromEvent } from '@/lib/parseVideoListFromEvent';
import {
  markSeriesDeleted,
  markSeriesEventDeleted,
  recordObservedSeriesRevision,
  resetDeletedSeriesForTests,
} from '@/lib/seriesDiscoveryCache';
import ListDetailPage from './ListDetailPage';

const OWNER = 'a'.repeat(64);
const COLLABORATOR = 'b'.repeat(64);
const OUTSIDER = 'c'.repeat(64);
const { mockCurrentUser, mockDeleteVideoList, mockQuery, mockFetchListVideos, mockEnterFullscreen } = vi.hoisted(() => ({
  mockCurrentUser: vi.fn(),
  mockDeleteVideoList: vi.fn(),
  mockQuery: vi.fn(),
  mockFetchListVideos: vi.fn(),
  mockEnterFullscreen: vi.fn(),
}));

vi.mock('@/lib/listVideos', () => ({ fetchListVideos: mockFetchListVideos }));

vi.mock('@/contexts/FullscreenFeedContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/contexts/FullscreenFeedContext')>()),
  useFullscreenFeed: () => ({
    state: { isOpen: false, requestId: 0, videos: [], startIndex: 0 },
    enterFullscreen: mockEnterFullscreen,
    exitFullscreen: vi.fn(),
    requestFullscreen: vi.fn(),
    setVideosForFullscreen: vi.fn(() => () => false),
    updateVideos: vi.fn(),
  }),
}));

// Play all: capture the list the page hands the compilation, and mute by event id.
const { compilationVideoIds, compilationEnabled, mutedEventIds } = vi.hoisted(() => ({
  compilationVideoIds: { value: [] as string[] },
  compilationEnabled: { value: undefined as boolean | undefined },
  mutedEventIds: new Set<string>(),
}));

vi.mock('@/hooks/useCompilationFullscreen', () => ({
  useCompilationFullscreen: ({
    videos,
    enabled,
  }: {
    videos: Array<{ id: string }>;
    enabled?: boolean;
  }) => {
    compilationVideoIds.value = videos.map(video => video.id);
    compilationEnabled.value = enabled;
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
vi.mock('@/components/VideoGrid', () => ({
  VideoGrid: ({
    videos,
    episodeNumbers,
  }: {
    videos: Array<{ id: string }>;
    episodeNumbers?: ReadonlyMap<string, number>;
  }) => (
    <div>
      {videos.map(video => (
        <span key={video.id}>
          {episodeNumbers?.has(video.id) ? `Ep ${episodeNumbers.get(video.id)}:${video.id}` : video.id}
        </span>
      ))}
    </div>
  ),
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockQuery,
    },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (key === 'listDetailPage.videoCount') return `${params?.count ?? 0} videos`;
      if (key === 'series.episodeCount') return `${params?.count ?? 0} episodes`;
      return key;
    },
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: mockCurrentUser() }),
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({
    data: {
      metadata: {
        name: 'Owner',
      },
    },
  }),
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useRemoveVideoFromList: () => ({ mutateAsync: vi.fn() }),
  useDeleteVideoList: () => ({ mutateAsync: mockDeleteVideoList }),
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      relayUrl: 'wss://relay.divine.video',
      relayUrls: ['wss://relay.divine.video'],
    },
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock('@/hooks/useShare', () => ({
  useShare: () => ({ share: vi.fn() }),
}));

vi.mock('@/components/EditListDialog', () => ({
  EditListDialog: () => <div />,
}));

vi.mock('@/components/DeleteListDialog', () => ({
  DeleteListDialog: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) => (
    open ? <button onClick={onConfirm}>confirm-delete</button> : null
  ),
}));

function makeListEvent(): NostrEvent {
  return {
    id: 'd'.repeat(64),
    pubkey: OWNER,
    created_at: 1_700_000_000,
    kind: 30005,
    tags: [
      ['d', 'favorites'],
      ['title', 'Favorites'],
      ['collaborative', 'true'],
      ['collaborator', COLLABORATOR],
    ],
    content: '',
    sig: 'e'.repeat(128),
  };
}

function renderPage(
  currentUserPubkey: string,
  options: {
    initialPath?: string | { pathname: string; search?: string; state?: unknown };
    listEvent?: NostrEvent;
    queryClient?: QueryClient;
  } = {},
) {
  mockCurrentUser.mockReturnValue({ pubkey: currentUserPubkey });
  if (options.listEvent || !mockQuery.getMockImplementation()) {
    const eventToReturn = options.listEvent ?? makeListEvent();
    mockQuery.mockImplementation(async (filters: Array<{ kinds?: number[] }>) => {
      if (filters[0]?.kinds?.includes(30005)) {
        return [eventToReturn];
      }

      return [];
    });
  }

  const queryClient = options.queryClient ?? new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[options.initialPath ?? `/list/${OWNER}/favorites`]}>
        <Routes>
          <Route path="/list/:pubkey/:listId" element={<ListDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ListDetailPage permissions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQuery.mockReset();
    resetDeletedSeriesForTests();
    localStorage.clear();
    compilationVideoIds.value = [];
    mutedEventIds.clear();
    mockFetchListVideos.mockResolvedValue([]);
  });

  it('filters the editable grid and count together instead of leaving hidden item menus', async () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    mockFetchListVideos.mockResolvedValue([
      { id: 'hidden-video', ageRestricted: true },
      { id: 'public-video', ageRestricted: false },
    ]);
    renderPage(OWNER);

    expect(await screen.findByText('1 videos')).toBeInTheDocument();
    expect(screen.getByText('public-video')).toBeInTheDocument();
    expect(screen.queryByText('hidden-video')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /common\.playAll/i })).toBeInTheDocument();
  });

  it('leaves clips the viewer muted out of Play all without changing the grid', async () => {
    mutedEventIds.add('muted-video');
    mockFetchListVideos.mockResolvedValue([
      { id: 'kept-video', ageRestricted: false },
      { id: 'muted-video', ageRestricted: false },
    ]);
    renderPage(OWNER);

    expect(await screen.findByText('2 videos')).toBeInTheDocument();
    expect(screen.getByText('muted-video')).toBeInTheDocument();
    expect(compilationVideoIds.value).toEqual(['kept-video']);
    expect(screen.getByRole('button', { name: /common\.playAll/i })).toBeInTheDocument();
  });

  it('hides Play all when every clip in the list is muted', async () => {
    mutedEventIds.add('muted-video');
    mockFetchListVideos.mockResolvedValue([{ id: 'muted-video', ageRestricted: false }]);
    renderPage(OWNER);

    expect(await screen.findByText('1 videos')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /common\.playAll/i })).not.toBeInTheDocument();
  });

  it('lets the owner edit metadata, delete the list, and edit content', async () => {
    renderPage(OWNER);

    expect(await screen.findByRole('button', { name: /listDetailPage.editList/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /listDetailPage.delete/ })).toBeInTheDocument();
    expect(await screen.findByText('listDetailPage.emptyListOwnerHint')).toBeInTheDocument();
  });

  it('lets collaborators edit content without editing metadata or deleting the list', async () => {
    renderPage(COLLABORATOR);

    expect(await screen.findByText('listDetailPage.emptyListOwnerHint')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /listDetailPage.editList/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /listDetailPage.delete/ })).not.toBeInTheDocument();
  });

  it.each(['a', 'e'])('does not reopen a series deleted by %s from the creation history snapshot', async (tag) => {
    const event = makeListEvent();
    event.tags.push(['series', 'true']);
    const initialList = parseVideoListFromEvent(event)!;
    if (tag === 'a') markSeriesDeleted(`30005:${OWNER}:${initialList.id}`, initialList.createdAt + 1);
    else markSeriesEventDeleted(OWNER, event.id);
    mockQuery.mockResolvedValue([]);
    renderPage(OWNER, { initialPath: { pathname: `/list/${OWNER}/${initialList.id}`, state: { initialList } } });
    expect(await screen.findByText('listDetailPage.notFoundTitle')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /series.manageEpisodesButton/ })).not.toBeInTheDocument();
  });

  it('does not offer collaborator editing on an empty owner-marked series', async () => {
    const event = makeListEvent();
    event.tags.push(['series', 'true']);
    renderPage(COLLABORATOR, { listEvent: event });
    expect(await screen.findByText('listDetailPage.emptyList')).toBeInTheDocument();
    expect(screen.queryByText('listDetailPage.emptyListOwnerHint')).not.toBeInTheDocument();
  });

  it('hides edit controls from non-collaborators', async () => {
    renderPage(OUTSIDER);

    expect(await screen.findByText('listDetailPage.emptyList')).toBeInTheDocument();
    expect(screen.queryByText('listDetailPage.emptyListOwnerHint')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /listDetailPage.editList/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /listDetailPage.delete/ })).not.toBeInTheDocument();
  });

  it('keeps the delete dialog open when video-list deletion fails', async () => {
    mockDeleteVideoList.mockRejectedValueOnce(new Error('relay rejected deletion'));
    renderPage(OWNER);

    fireEvent.click(await screen.findByRole('button', { name: /listDetailPage.delete/ }));
    fireEvent.click(screen.getByRole('button', { name: 'confirm-delete' }));

    await waitFor(() => expect(mockDeleteVideoList).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'confirm-delete' })).toBeInTheDocument();
  });

  it('shows only creator episodes in series mode, preserves numbering across gaps, and opens ?play= at the requested episode', async () => {
    const seriesEvent: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Midnight Kitchen'],
        ['series', 'true'],
        ['playorder', 'manual'],
        ['a', `34236:${OUTSIDER}:guest-clip`],
        ['a', `34236:${OWNER}:ep-1`],
        ['a', `34236:${OWNER}:ep-2`],
        ['a', `34236:${OWNER}:ep-3`],
      ],
    };
    mockQuery.mockResolvedValue([seriesEvent]);
    mockFetchListVideos.mockResolvedValue([
      {
        id: 'guest-id',
        pubkey: OUTSIDER,
        kind: 34236,
        vineId: 'guest-clip',
        hashtags: [],
        content: '',
        ageRestricted: false,
        listMember: { type: 'a', value: `34236:${OUTSIDER}:guest-clip` },
      },
      {
        id: 'ep1-id',
        pubkey: OWNER,
        kind: 34236,
        vineId: 'ep-1',
        hashtags: [],
        content: '',
        ageRestricted: false,
        listMember: { type: 'a', value: `34236:${OWNER}:ep-1` },
      },
      // ep-2 failed to load
      {
        id: 'ep3-id',
        pubkey: OWNER,
        kind: 34236,
        vineId: 'ep-3',
        hashtags: [],
        content: '',
        ageRestricted: false,
        listMember: { type: 'a', value: `34236:${OWNER}:ep-3` },
      },
    ]);

    renderPage(OUTSIDER, { initialPath: `/list/${OWNER}/list-1?play=3`, listEvent: seriesEvent });

    expect(await screen.findByText('Ep 1:ep1-id')).toBeInTheDocument();
    expect(screen.getByText('Ep 3:ep3-id')).toBeInTheDocument();
    expect(screen.queryByText(/guest-id/)).not.toBeInTheDocument();
    // The heading counts the series, like the chip and drawer, not only what loaded.
    expect(screen.getByRole('heading', { name: '3 episodes' })).toBeInTheDocument();

    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: 'ep1-id' }),
        expect.objectContaining({ id: 'ep3-id' }),
      ]),
      1,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
  });

  it('does not reopen the requested episode when the current series revision refreshes', async () => {
    const event = makeListEvent();
    const coordinate = `34236:${OWNER}:ep-1`;
    event.tags.push(['series', 'true'], ['a', coordinate]);
    mockFetchListVideos.mockResolvedValue([{
      id: 'ep1-id', pubkey: OWNER, kind: 34236, vineId: 'ep-1', hashtags: [], content: '',
      listMember: { type: 'a', value: coordinate },
    }]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderPage(OUTSIDER, { initialPath: `/list/${OWNER}/favorites?play=0`, listEvent: event, queryClient });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    act(() => {
      queryClient.setQueriesData({ queryKey: ['list-detail', OWNER, 'favorites'] }, (previous: unknown) => ({
        ...(previous as object), createdAt: event.created_at + 1, name: 'Updated name',
      }));
    });
    expect(await screen.findByRole('heading', { name: 'Updated name' })).toBeInTheDocument();
    expect(mockEnterFullscreen).toHaveBeenCalledTimes(1);
  });

  it('stays on the grid when ?play= points to an unavailable or invalid episode index', async () => {
    const seriesEvent: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Midnight Kitchen'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-1`],
        ['a', `34236:${OWNER}:ep-2`],
      ],
    };
    mockQuery.mockResolvedValue([seriesEvent]);
    mockFetchListVideos.mockResolvedValue([
      {
        id: 'ep1-id',
        pubkey: OWNER,
        kind: 34236,
        vineId: 'ep-1',
        hashtags: [],
        content: '',
        ageRestricted: false,
        listMember: { type: 'a', value: `34236:${OWNER}:ep-1` },
      },
    ]);

    // Index 1 is ep-2 which is unavailable — must NOT silently play ep-1.
    renderPage(OUTSIDER, { initialPath: `/list/${OWNER}/list-1?play=1`, listEvent: seriesEvent });
    expect(await screen.findByText('Ep 1:ep1-id')).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('resolves ?play= through authoritative owner a-tags when an earlier e-tag references the same episode', async () => {
    const ep1Id = '1'.repeat(64);
    const seriesEvent: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Midnight Kitchen'],
        ['series', 'true'],
        ['e', ep1Id],
        ['a', `34236:${OWNER}:ep-1`],
      ],
    };
    const resolvedEp1 = {
      id: ep1Id,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-1',
      hashtags: [],
      content: '',
      ageRestricted: false,
    };
    mockFetchListVideos.mockImplementation(async (_nostr, members) => [{
      ...resolvedEp1, listMember: members[0],
    }]);

    // Index 0 is the raw `e` reference, not the episode's authoritative `a` member index.
    const first = renderPage(OUTSIDER, { initialPath: `/list/${OWNER}/list-1?play=0`, listEvent: seriesEvent });
    expect(await screen.findByText(`Ep 1:${ep1Id}`)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    expect(mockFetchListVideos).toHaveBeenCalledWith(
      expect.anything(), [expect.objectContaining({ type: 'a', value: `34236:${OWNER}:ep-1` })], expect.any(AbortSignal),
    );
    first.unmount();

    // Index 1 is the authoritative `a` member and must open episode 1 in fullscreen.
    renderPage(OUTSIDER, { initialPath: `/list/${OWNER}/list-1?play=1`, listEvent: seriesEvent });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: ep1Id })],
      0,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
  });

  it('opens a repeated episode at its later authoritative member index', async () => {
    const coordinate = `34236:${OWNER}:ep-1`;
    const seriesEvent: NostrEvent = {
      id: '9'.repeat(64), pubkey: OWNER, kind: 30005, created_at: 200, content: '', sig: '8'.repeat(128),
      tags: [['d', 'list-1'], ['title', 'Midnight Kitchen'], ['series', 'true'], ['a', coordinate], ['a', coordinate]],
    };
    mockFetchListVideos.mockResolvedValue([{
      id: '1'.repeat(64), pubkey: OWNER, kind: 34236, vineId: 'ep-1', hashtags: [], content: '',
      listMember: { type: 'a', value: coordinate },
    }]);
    renderPage(OUTSIDER, { initialPath: `/list/${OWNER}/list-1?play=1`, listEvent: seriesEvent });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ vineId: 'ep-1' })], 0, expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
  });

  it('does not reopen a numeric play link when the series revision updates during playback', async () => {
    const coordinate = `34236:${OWNER}:ep-1`;
    const seriesEvent: NostrEvent = {
      id: '9'.repeat(64), pubkey: OWNER, kind: 30005, created_at: 200, content: '', sig: '8'.repeat(128),
      tags: [['d', 'list-1'], ['title', 'Midnight Kitchen'], ['series', 'true'], ['a', coordinate]],
    };
    mockFetchListVideos.mockResolvedValue([{
      id: '1'.repeat(64), pubkey: OWNER, kind: 34236, vineId: 'ep-1', hashtags: [], content: '',
      listMember: { type: 'a', value: coordinate },
    }]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderPage(OUTSIDER, { initialPath: `/list/${OWNER}/list-1?play=0`, listEvent: seriesEvent, queryClient });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    const updated = parseVideoListFromEvent({ ...seriesEvent, created_at: 300, tags: [
      ...seriesEvent.tags.filter(tag => tag[0] !== 'title'), ['title', 'New title'],
    ] });
    act(() => { queryClient.setQueriesData({ queryKey: ['list-detail', OWNER, 'list-1'] }, updated); });
    expect(await screen.findByRole('heading', { name: 'New title' })).toBeInTheDocument();
    expect(mockEnterFullscreen).toHaveBeenCalledTimes(1);
  });

  it('keeps an owner-marked collaborative series from being shadowed by a newer unmarked participant revision', async () => {
    const ownerSeriesEvent: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'collab-series'],
        ['title', 'Owner Series'],
        ['series', 'true'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['a', `34236:${OWNER}:ep-1`],
      ],
    };
    const participantRevision: NostrEvent = {
      id: '7'.repeat(64),
      pubkey: COLLABORATOR,
      created_at: 300,
      kind: 30005,
      content: '',
      sig: '6'.repeat(128),
      tags: [
        ['d', 'collab-series'],
        ['title', 'Hijacked Plain List'],
        ['a', `34236:${COLLABORATOR}:other-clip`],
      ],
    };
    mockQuery.mockImplementation(async (filters: Array<{ authors?: string[] }>) => {
      if (filters[0]?.authors?.includes(COLLABORATOR)) {
        return [ownerSeriesEvent, participantRevision];
      }
      return [ownerSeriesEvent];
    });
    mockFetchListVideos.mockResolvedValue([
      {
        id: 'ep1-id',
        pubkey: OWNER,
        kind: 34236,
        vineId: 'ep-1',
        hashtags: [],
        content: '',
        ageRestricted: false,
        listMember: { type: 'a', value: `34236:${OWNER}:ep-1` },
      },
    ]);

    renderPage(OUTSIDER, { initialPath: `/list/${OWNER}/collab-series` });
    expect(await screen.findByText('Owner Series')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '1 episodes' })).toBeInTheDocument();
    expect(screen.queryByText('Hijacked Plain List')).not.toBeInTheDocument();
  });

  it('refetches a stale cached list when ?play= targets a newly appended episode index', async () => {
    const freshSeriesEvent: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Midnight Kitchen'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-1`],
        ['a', `34236:${OWNER}:ep-2`],
      ],
    };
    mockQuery.mockResolvedValue([freshSeriesEvent]);
    mockFetchListVideos.mockImplementation(async (_nostr, members: Array<{ value: string }>) => (
      members.map((member, index) => ({
        id: `ep${index + 1}-id`,
        pubkey: OWNER,
        kind: 34236,
        vineId: `ep-${index + 1}`,
        hashtags: [],
        content: '',
        ageRestricted: false,
        listMember: member,
      }))
    ));

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 60_000 },
      },
    });
    // Pre-populate stale 1-episode revision in the cache before navigation.
    queryClient.setQueryData(['list-detail', OWNER, 'list-1', getEventLookupRelayUrls({ configuredRelayUrls: ['wss://relay.divine.video'] }).join(',')], {
      id: 'list-1',
      name: 'Midnight Kitchen',
      pubkey: OWNER,
      createdAt: 100,
      members: [{ type: 'a', value: `34236:${OWNER}:ep-1` }],
      memberCount: 1,
      videoCoordinates: [`34236:${OWNER}:ep-1`],
      public: true,
      sourceTags: [['d', 'list-1'], ['series', 'true']],
    });

    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=1`,
      listEvent: freshSeriesEvent,
      queryClient,
    });

    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: 'ep1-id' }),
        expect.objectContaining({ id: 'ep2-id' }),
      ]),
      1,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
  });

  it('resolves supplied seriesEpisodeCoordinate across removal, index shifts, reordering, and list conversion without positional fallback', async () => {
    const epAId = '1'.repeat(64);
    const epBId = '2'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const epB = {
      id: epBId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-b',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-b` },
    };

    // Case 1: ep-a (formerly at index 0) was removed, leaving only ep-b at index 0.
    // Navigating with stale ?play=0 + seriesEpisodeCoordinate=ep-a must stay on the grid, NOT open ep-b.
    const onlyBSeries: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 300,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Midnight Kitchen'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-b`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epB]);
    const removedView = renderPage(OUTSIDER, {
      initialPath: {
        pathname: `/list/${OWNER}/list-1`,
        search: '?play=0',
        state: { seriesEpisodeCoordinate: `34236:${OWNER}:ep-a` },
      },
      listEvent: onlyBSeries,
    });
    expect(await screen.findByText(`Ep 1:${epBId}`)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    removedView.unmount();

    // Case 2: ep-b shifted from index 1 to index 0 after ep-a was removed.
    // Navigating with stale ?play=1 (now out of range!) + seriesEpisodeCoordinate=ep-b must open ep-b.
    const shiftedView = renderPage(OUTSIDER, {
      initialPath: {
        pathname: `/list/${OWNER}/list-1`,
        search: '?play=1',
        state: { seriesEpisodeCoordinate: `34236:${OWNER}:ep-b` },
      },
      listEvent: onlyBSeries,
    });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epBId })],
      0,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
    shiftedView.unmount();
    mockEnterFullscreen.mockClear();

    // Case 3: episodes reordered [ep-b, ep-a]; stale ?play=0 + seriesEpisodeCoordinate=ep-a must open ep-a at index 1.
    const reorderedSeries: NostrEvent = {
      ...onlyBSeries,
      created_at: 400,
      tags: [
        ['d', 'list-1'],
        ['title', 'Midnight Kitchen'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-b`],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epB, epA]);
    const reorderedView = renderPage(OUTSIDER, {
      initialPath: {
        pathname: `/list/${OWNER}/list-1`,
        search: '?play=0',
        state: { seriesEpisodeCoordinate: `34236:${OWNER}:ep-a` },
      },
      listEvent: reorderedSeries,
    });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epBId }), expect.objectContaining({ id: epAId })],
      1,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
    reorderedView.unmount();
    mockEnterFullscreen.mockClear();

    // Case 4: owner converted the series into an ordinary list; stale seriesEpisodeCoordinate
    // link must stay on the grid instead of falling back to positional index 0.
    const convertedOrdinaryList: NostrEvent = {
      ...onlyBSeries,
      created_at: 500,
      tags: [
        ['d', 'list-1'],
        ['title', 'Now Ordinary'],
        ['a', `34236:${OWNER}:ep-b`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epB]);
    renderPage(OUTSIDER, {
      initialPath: {
        pathname: `/list/${OWNER}/list-1`,
        search: '?play=0',
        state: { seriesEpisodeCoordinate: `34236:${OWNER}:ep-a` },
      },
      listEvent: convertedOrdinaryList,
    });
    expect(await screen.findByText(epBId)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('revalidates a warm cached series before coordinate-driven autoplay so converted or removed episodes stay on the grid', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const convertedOrdinaryEvent: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 500,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Now Ordinary'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epA]);

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 60_000 },
      },
    });
    // Pre-populate warm 60s cache claiming `list-1` is STILL a series containing `ep-a`.
    queryClient.setQueryData(
      ['list-detail', OWNER, 'list-1', getEventLookupRelayUrls({ configuredRelayUrls: ['wss://relay.divine.video'] }).join(',')],
      {
        id: 'list-1',
        name: 'Stale Series',
        pubkey: OWNER,
        createdAt: 100,
        members: [{ type: 'a', value: `34236:${OWNER}:ep-a` }],
        memberCount: 1,
        videoCoordinates: [`34236:${OWNER}:ep-a`],
        public: true,
        sourceTags: [['d', 'list-1'], ['series', 'true']],
      },
    );

    renderPage(OUTSIDER, {
      initialPath: {
        pathname: `/list/${OWNER}/list-1`,
        search: '?play=0',
        state: { seriesEpisodeCoordinate: `34236:${OWNER}:ep-a` },
      },
      listEvent: convertedOrdinaryEvent,
      queryClient,
    });

    // Must revalidate against relays and discover it is now an ordinary list -> no autoplay!
    expect(await screen.findByText('Now Ordinary')).toBeInTheDocument();
    expect(mockQuery).toHaveBeenCalled();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('stays on the grid without autoplaying when post-mount revalidation fails on a warm cached coordinate link', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    mockFetchListVideos.mockResolvedValue([epA]);
    // Post-mount relay lookup returns empty -> throws notFoundError while warm data remains in cache.
    mockQuery.mockResolvedValue([]);

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 60_000 },
      },
    });
    queryClient.setQueryData(
      ['list-detail', OWNER, 'list-1', getEventLookupRelayUrls({ configuredRelayUrls: ['wss://relay.divine.video'] }).join(',')],
      {
        id: 'list-1',
        name: 'Stale Series',
        pubkey: OWNER,
        createdAt: 100,
        members: [{ type: 'a', value: `34236:${OWNER}:ep-a` }],
        memberCount: 1,
        videoCoordinates: [`34236:${OWNER}:ep-a`],
        public: true,
        sourceTags: [['d', 'list-1'], ['series', 'true']],
      },
    );

    renderPage(OUTSIDER, {
      initialPath: {
        pathname: `/list/${OWNER}/list-1`,
        search: '?play=0',
        state: { seriesEpisodeCoordinate: `34236:${OWNER}:ep-a` },
      },
      queryClient,
    });

    await waitFor(() => expect(mockQuery).toHaveBeenCalled());
    expect(await screen.findByText(`Ep 1:${epAId}`)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('preserves episode identity from URL ?episode= query params without router state (new tab / copied link)', async () => {
    const epAId = '1'.repeat(64);
    const epBId = '2'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const epB = {
      id: epBId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-b',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-b` },
    };

    // Case 1: Series was reordered [ep-b, ep-a]; opening copied ?play=0&episode=34236:OWNER:ep-a
    // in a new tab (no location.state) must open ep-a at index 1, NOT ep-b at index 0.
    const reorderedSeries: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 400,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Midnight Kitchen'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-b`],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epB, epA]);
    const encodedEpA = encodeURIComponent(`34236:${OWNER}:ep-a`);
    const reorderedView = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
      listEvent: reorderedSeries,
    });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epBId }), expect.objectContaining({ id: epAId })],
      1,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
    reorderedView.unmount();
    mockEnterFullscreen.mockClear();

    // Case 2: Series was converted to an ordinary list; opening copied ?play=0&episode=...
    // in a new tab (no location.state) must stay on the grid instead of falling back to index 0.
    const convertedOrdinaryList: NostrEvent = {
      ...reorderedSeries,
      created_at: 500,
      tags: [
        ['d', 'list-1'],
        ['title', 'Now Ordinary'],
        ['a', `34236:${OWNER}:ep-b`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epB]);
    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
      listEvent: convertedOrdinaryList,
    });
    expect(await screen.findByText(epBId)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('keeps the grid visible without autoplaying when the complete coordinate verification read times out on a stale backup', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const staleBackupSeries: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Backup Series'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epA]);
    // Main list query omits requireComplete -> gets partial backup series so the grid stays usable.
    // Coordinate verification passes requireComplete: true -> times out when primary stalls.
    mockQuery.mockImplementation(async (_filters: unknown, options?: { requireComplete?: boolean }) => {
      if (options?.requireComplete) {
        throw new Error('Relay query timed out before all relays completed');
      }
      return [staleBackupSeries];
    });

    const encodedEpA = encodeURIComponent(`34236:${OWNER}:ep-a`);
    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
    });

    expect(await screen.findByText('Backup Series')).toBeInTheDocument();
    expect(await screen.findByText(`Ep 1:${epAId}`)).toBeInTheDocument();
    await waitFor(() => {
      expect(mockQuery).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ requireComplete: true }),
      );
    });
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('preserves trailing whitespace in episode d-tags when resolving URL ?episode= coordinates', async () => {
    const trimmedId = '1'.repeat(64);
    const trailingSpaceId = '2'.repeat(64);
    const trimmedEp = {
      id: trimmedId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-1',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-1` },
    };
    const trailingSpaceEp = {
      id: trailingSpaceId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-1 ',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-1 ` },
    };
    const seriesEvent: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 300,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Whitespace Series'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-1`],
        ['a', `34236:${OWNER}:ep-1 `],
      ],
    };
    mockFetchListVideos.mockResolvedValue([trimmedEp, trailingSpaceEp]);

    const params = new URLSearchParams();
    params.set('play', '0');
    params.set('episode', `34236:${OWNER}:ep-1 `);

    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?${params.toString()}`,
      listEvent: seriesEvent,
    });

    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: trimmedId }), expect.objectContaining({ id: trailingSpaceId })],
      1,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
  });

  it('opens fullscreen on repeat visits with both identical and older reordered warm caches', async () => {
    const epAId = '1'.repeat(64);
    const epBId = '2'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const epB = {
      id: epBId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-b',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-b` },
    };
    const relayKey = getEventLookupRelayUrls({ configuredRelayUrls: ['wss://relay.divine.video'] }).join(',');
    const encodedEpA = encodeURIComponent(`34236:${OWNER}:ep-a`);

    // Case 1: Warm cache already holds an identical snapshot (TanStack Query structural sharing
    // keeps the cached object reference when setQueryData writes a deeply equal list).
    const identicalSeriesEvent: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 300,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Midnight Kitchen'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
        ['a', `34236:${OWNER}:ep-b`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epA, epB]);
    const identicalQc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    identicalQc.setQueryData(['list-detail', OWNER, 'list-1', relayKey], {
      id: 'list-1',
      name: 'Midnight Kitchen',
      pubkey: OWNER,
      createdAt: 300,
      members: [
        { type: 'a', value: `34236:${OWNER}:ep-a` },
        { type: 'a', value: `34236:${OWNER}:ep-b` },
      ],
      memberCount: 2,
      videoCoordinates: [`34236:${OWNER}:ep-a`, `34236:${OWNER}:ep-b`],
      public: true,
      sourceTags: identicalSeriesEvent.tags,
    });
    const identicalView = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
      listEvent: identicalSeriesEvent,
      queryClient: identicalQc,
    });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epAId }), expect.objectContaining({ id: epBId })],
      0,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
    identicalView.unmount();
    mockEnterFullscreen.mockClear();

    // Case 2: Warm cache holds an older order [ep-a, ep-b] while relay returns reordered [ep-b, ep-a].
    const reorderedSeriesEvent: NostrEvent = {
      ...identicalSeriesEvent,
      created_at: 400,
      tags: [
        ['d', 'list-1'],
        ['title', 'Midnight Kitchen'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-b`],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockImplementation(async (_nostr, members: Array<{ value: string }>) => (
      members.map((member) => (member.value.endsWith(':ep-a') ? epA : epB))
    ));
    const olderQc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    olderQc.setQueryData(['list-detail', OWNER, 'list-1', relayKey], {
      id: 'list-1',
      name: 'Midnight Kitchen',
      pubkey: OWNER,
      createdAt: 300,
      members: [
        { type: 'a', value: `34236:${OWNER}:ep-a` },
        { type: 'a', value: `34236:${OWNER}:ep-b` },
      ],
      memberCount: 2,
      videoCoordinates: [`34236:${OWNER}:ep-a`, `34236:${OWNER}:ep-b`],
      public: true,
      sourceTags: identicalSeriesEvent.tags,
    });
    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
      listEvent: reorderedSeriesEvent,
      queryClient: olderQc,
    });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epBId }), expect.objectContaining({ id: epAId })],
      1,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
  });

  it('refuses coordinate autoplay when a lagging complete read returns a predecessor of a deleted series while allowing a newer recreation', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const revBId = 'b'.repeat(64);
    const revCId = 'c'.repeat(64);
    const revDId = 'd'.repeat(64);
    const coord = `30005:${OWNER}:list-1`;
    recordObservedSeriesRevision(coord, OWNER, revCId, 300);
    markSeriesEventDeleted(OWNER, revCId);

    const laggingB: NostrEvent = {
      id: revBId,
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Lagging Predecessor B'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const recreatedD: NostrEvent = {
      ...laggingB,
      id: revDId,
      created_at: 400,
      tags: [
        ['d', 'list-1'],
        ['title', 'Recreated D'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epA]);
    const encodedEpA = encodeURIComponent(`34236:${OWNER}:ep-a`);

    // Lagging predecessor B@200 -> stripped as deleted (neither displayed nor autoplayed)!
    const laggingView = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
      listEvent: laggingB,
    });
    await waitFor(() => {
      expect(mockQuery).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ requireComplete: true }),
      );
    });
    expect(screen.queryByText('Lagging Predecessor B')).not.toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    laggingView.unmount();

    // Newer recreation D@400 -> opens fullscreen!
    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
      listEvent: recreatedD,
    });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
  });

  it('rejects a lagging verification revision older than the latest observed revision and blocks warm index-only links after session deletion', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const coord = `30005:${OWNER}:list-1`;
    const relayKey = getEventLookupRelayUrls({ configuredRelayUrls: ['wss://relay.divine.video'] }).join(',');
    const encodedEpA = encodeURIComponent(`34236:${OWNER}:ep-a`);

    // Part A: session already observed live C@300 (where ep-a was removed); lagging verifier returns
    // older B@200 still containing ep-a -> must NOT autoplay!
    recordObservedSeriesRevision(coord, OWNER, 'c'.repeat(64), 300, true);
    const olderB: NostrEvent = {
      id: 'b'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Older B With Removed Ep'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epA]);
    const laggingView = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
      listEvent: olderB,
    });
    expect(await screen.findByText('Older B With Removed Ep')).toBeInTheDocument();
    await waitFor(() => {
      expect(mockQuery).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ requireComplete: true }),
      );
    });
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    laggingView.unmount();

    // Part B: warm index-only link (?play=0, no ?episode=) after session event-ID deletion of C@300 ->
    // must NOT autoplay from warm cache!
    markSeriesEventDeleted(OWNER, 'c'.repeat(64));
    mockQuery.mockReset();
    mockQuery.mockResolvedValue([]);
    const warmQc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    warmQc.setQueryData(['list-detail', OWNER, 'list-1', relayKey], {
      id: 'list-1',
      name: 'Deleted Warm Series',
      pubkey: OWNER,
      createdAt: 300,
      members: [{ type: 'a', value: `34236:${OWNER}:ep-a` }],
      memberCount: 1,
      videoCoordinates: [`34236:${OWNER}:ep-a`],
      public: true,
      sourceTags: [['d', 'list-1'], ['series', 'true']],
    });
    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0`,
      queryClient: warmQc,
    });
    await waitFor(() => expect(mockQuery).toHaveBeenCalled());
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('hides a deleted warm snapshot even after a newer recreation is observed and only plays the recreation on ?play=0', async () => {
    const oldEpId = '1'.repeat(64);
    const newEpId = '2'.repeat(64);
    const oldEp = {
      id: oldEpId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-old',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-old` },
    };
    const newEp = {
      id: newEpId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-new',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-new` },
    };
    const coord = `30005:${OWNER}:list-1`;
    const relayKey = getEventLookupRelayUrls({ configuredRelayUrls: ['wss://relay.divine.video'] }).join(',');
    const rev200Id = 'a'.repeat(64);
    const rev500Id = 'b'.repeat(64);

    // rev200 was deleted by event ID, then recreation rev500 was observed (so latestObserved is rev500, alive).
    recordObservedSeriesRevision(coord, OWNER, rev200Id, 200, true);
    markSeriesEventDeleted(OWNER, rev200Id);
    recordObservedSeriesRevision(coord, OWNER, rev500Id, 500, true);

    const recreatedEvent: NostrEvent = {
      id: rev500Id,
      pubkey: OWNER,
      created_at: 500,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Recreated Series'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-new`],
      ],
    };
    mockFetchListVideos.mockImplementation(async (_nostr, members: Array<{ value: string }>) => (
      members.map((member) => (member.value.endsWith(':ep-new') ? newEp : oldEp))
    ));
    mockQuery.mockResolvedValue([recreatedEvent]);

    const warmQc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    // Warm cache holds the deleted rev200 snapshot with its eventId preserved.
    warmQc.setQueryData(['list-detail', OWNER, 'list-1', relayKey], {
      id: 'list-1',
      eventId: rev200Id,
      name: 'Deleted Old Series',
      pubkey: OWNER,
      createdAt: 200,
      members: [{ type: 'a', value: `34236:${OWNER}:ep-old` }],
      memberCount: 1,
      videoCoordinates: [`34236:${OWNER}:ep-old`],
      public: true,
      sourceTags: [['d', 'list-1'], ['series', 'true']],
    });

    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0`,
      queryClient: warmQc,
    });

    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: newEpId })],
      0,
      expect.objectContaining({ seriesCoordinate: coord }),
    );
    expect(screen.queryByText('Deleted Old Series')).not.toBeInTheDocument();
  });

  it('prevents a late older display read from overwriting a newer verified snapshot regardless of completion order', async () => {
    const epAId = '1'.repeat(64);
    const epBId = '2'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const epB = {
      id: epBId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-b',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-b` },
    };
    const olderDisplayEvent: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Old 200'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const newerVerifiedEvent: NostrEvent = {
      id: 'b'.repeat(64),
      pubkey: OWNER,
      created_at: 600,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Verified 600'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-b`],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockImplementation(async (_nostr, members: Array<{ value: string }>) => (
      members.map((member) => (member.value.endsWith(':ep-a') ? epA : epB))
    ));
    const encodedEpA = encodeURIComponent(`34236:${OWNER}:ep-a`);

    // Order 1: verification (t=600) settles FIRST, display (t=200) settles LAST -> must keep 600 and open ep-a at index 1!
    let resolveDisplay!: (events: NostrEvent[]) => void;
    const displayPromise = new Promise<NostrEvent[]>((resolve) => {
      resolveDisplay = resolve;
    });
    mockQuery.mockImplementation((_filters: unknown, options?: { requireComplete?: boolean }) => (
      options?.requireComplete ? Promise.resolve([newerVerifiedEvent]) : displayPromise
    ));

    const view1 = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
    });
    await waitFor(() => {
      expect(mockQuery).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ requireComplete: true }));
    });
    await act(async () => {
      resolveDisplay([olderDisplayEvent]);
      await Promise.resolve();
    });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epBId }), expect.objectContaining({ id: epAId })],
      1,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
    view1.unmount();
    mockEnterFullscreen.mockClear();

    // Order 2: display (t=200) settles FIRST, verification (t=600) settles LAST -> must update to 600 and open ep-a at index 1!
    let resolveVerify!: (events: NostrEvent[]) => void;
    const verifyPromise = new Promise<NostrEvent[]>((resolve) => {
      resolveVerify = resolve;
    });
    mockQuery.mockImplementation((_filters: unknown, options?: { requireComplete?: boolean }) => (
      options?.requireComplete ? verifyPromise : Promise.resolve([olderDisplayEvent])
    ));

    const view2 = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
    });
    expect(await screen.findByText('Old 200')).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    await act(async () => {
      resolveVerify([newerVerifiedEvent]);
      await Promise.resolve();
    });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epBId }), expect.objectContaining({ id: epAId })],
      1,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
    view2.unmount();
    mockEnterFullscreen.mockClear();

    // Order 3: BOTH resolve in the EXACT same turn (display 200 first, verification 600 right after
    // without awaiting between them) -> derived winner MUST stay 600 and open ep-a at index 1!
    let resolveDisplaySameTurn!: (events: NostrEvent[]) => void;
    let resolveVerifySameTurn!: (events: NostrEvent[]) => void;
    const sameTurnDisplay = new Promise<NostrEvent[]>((resolve) => {
      resolveDisplaySameTurn = resolve;
    });
    const sameTurnVerify = new Promise<NostrEvent[]>((resolve) => {
      resolveVerifySameTurn = resolve;
    });
    mockQuery.mockImplementation((_filters: unknown, options?: { requireComplete?: boolean }) => (
      options?.requireComplete ? sameTurnVerify : sameTurnDisplay
    ));

    const view3 = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
    });
    await waitFor(() => {
      expect(mockQuery).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ requireComplete: true }));
    });
    await act(async () => {
      resolveDisplaySameTurn([olderDisplayEvent]);
      resolveVerifySameTurn([newerVerifiedEvent]);
      await Promise.resolve();
    });
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epBId }), expect.objectContaining({ id: epAId })],
      1,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
    expect(screen.getByText('Verified 600')).toBeInTheDocument();
    view3.unmount();
  });

  it('lets a verified owner series at t=600 supersede a higher-timestamp warm collaborator revision at t=700', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const relayKey = getEventLookupRelayUrls({ configuredRelayUrls: ['wss://relay.divine.video'] }).join(',');
    const ownerSeries600: NostrEvent = {
      id: 'c'.repeat(64),
      pubkey: OWNER,
      created_at: 600,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner Series 600'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epA]);
    mockQuery.mockResolvedValue([ownerSeries600]);

    const warmQc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    // Warm cache holds a collaborator's higher-timestamp revision at t=700!
    warmQc.setQueryData(['list-detail', OWNER, 'list-1', relayKey], {
      id: 'list-1',
      eventId: 'd'.repeat(64),
      name: 'Collaborator 700',
      pubkey: COLLABORATOR,
      createdAt: 700,
      members: [],
      memberCount: 0,
      videoCoordinates: [],
      public: true,
      isCollaborative: true,
      allowedCollaborators: [COLLABORATOR],
      sourceTags: [['d', 'list-1'], ['title', 'Collaborator 700']],
    });

    const encodedEpA = encodeURIComponent(`34236:${OWNER}:ep-a`);
    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
      queryClient: warmQc,
    });

    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epAId })],
      0,
      expect.objectContaining({ seriesCoordinate: `30005:${OWNER}:list-1` }),
    );
    expect(screen.getByText('Owner Series 600')).toBeInTheDocument();
  });

  it('prefers a newer same-owner ordinary conversion (t=700) over an older verified series (t=600) and suppresses autoplay', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const verifiedSeries600: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: OWNER,
      created_at: 600,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Old Series 600'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const newerOrdinary700: NostrEvent = {
      id: 'b'.repeat(64),
      pubkey: OWNER,
      created_at: 700,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Converted Owner 700'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };

    let resolveVideos!: (videos: unknown[]) => void;
    mockFetchListVideos.mockImplementation(() => new Promise((resolve) => {
      resolveVideos = resolve;
    }));
    let resolveDisplay!: (events: NostrEvent[]) => void;
    const displayPromise = new Promise<NostrEvent[]>((resolve) => {
      resolveDisplay = resolve;
    });
    mockQuery.mockImplementation((_filters: unknown, options?: { requireComplete?: boolean }) => (
      options?.requireComplete ? Promise.resolve([verifiedSeries600]) : displayPromise
    ));

    const encodedEpA = encodeURIComponent(`34236:${OWNER}:ep-a`);
    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`,
    });
    // Wait for verified series 600 to land first, then resolve display with newer owner conversion 700, then videos.
    expect(await screen.findByText('Old Series 600')).toBeInTheDocument();
    await act(async () => {
      resolveDisplay([newerOrdinary700]);
      await Promise.resolve();
    });
    expect(await screen.findByText('Converted Owner 700')).toBeInTheDocument();
    await act(async () => {
      resolveVideos([epA]);
      await Promise.resolve();
    });
    expect(await screen.findByText(epAId)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('retains the verified owner series (t=600) on the grid after closing fullscreen clears ?play=&episode=', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const ownerSeries600: NostrEvent = {
      id: 'c'.repeat(64),
      pubkey: OWNER,
      created_at: 600,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Verified Owner 600'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const staleDisplay200: NostrEvent = {
      id: 'd'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Stale Display 200'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([epA]);
    mockQuery.mockImplementation((_filters: unknown, options?: { requireComplete?: boolean }) => (
      Promise.resolve(options?.requireComplete ? [ownerSeries600] : [staleDisplay200])
    ));

    const { useNavigate } = await import('react-router-dom');
    function CloseFullscreenButton() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate(`/list/${OWNER}/list-1`, { replace: true })}>
          Clear play params
        </button>
      );
    }

    const encodedEpA = encodeURIComponent(`34236:${OWNER}:ep-a`);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockCurrentUser.mockReturnValue({ user: { pubkey: OUTSIDER } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/list/${OWNER}/list-1?play=0&episode=${encodedEpA}`]}>
          <Routes>
            <Route
              path="/list/:pubkey/:listId"
              element={(
                <>
                  <CloseFullscreenButton />
                  <ListDetailPage />
                </>
              )}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Verified Owner 600')).toBeInTheDocument();

    // Simulate AppLayout clearing ?play=&episode= on fullscreen close -> must keep Verified Owner 600!
    fireEvent.click(screen.getByRole('button', { name: 'Clear play params' }));
    expect(screen.getByText('Verified Owner 600')).toBeInTheDocument();
    expect(screen.queryByText('Stale Display 200')).not.toBeInTheDocument();
  });

  it('waits for pending display conversion even when videos resolve first and never autoplays unverified display-only episodes', async () => {
    const epAId = '1'.repeat(64);
    const epBId = '2'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const epB = {
      id: epBId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-b',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-b` },
    };
    const verifiedSeries600: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: OWNER,
      created_at: 600,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Verified 600'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const conversion700: NostrEvent = {
      id: 'b'.repeat(64),
      pubkey: OWNER,
      created_at: 700,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner Conversion 700'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const unverifiedSeries700WithEpB: NostrEvent = {
      id: 'c'.repeat(64),
      pubkey: OWNER,
      created_at: 700,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Unverified Display 700'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
        ['a', `34236:${OWNER}:ep-b`],
      ],
    };

    // Case 1: videos resolve immediately while display read is still pending with conversion 700 ->
    // must wait for display read and NOT open fullscreen on old verified 600!
    mockFetchListVideos.mockResolvedValue([epA]);
    let resolveDisplay!: (events: NostrEvent[]) => void;
    const displayPromise = new Promise<NostrEvent[]>((resolve) => {
      resolveDisplay = resolve;
    });
    mockQuery.mockImplementation((_filters: unknown, options?: { requireComplete?: boolean }) => (
      options?.requireComplete ? Promise.resolve([verifiedSeries600]) : displayPromise
    ));

    const view1 = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodeURIComponent(`34236:${OWNER}:ep-a`)}`,
    });
    expect(await screen.findByText(`Ep 1:${epAId}`)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    await act(async () => {
      resolveDisplay([conversion700]);
      await Promise.resolve();
    });
    expect(await screen.findByText('Owner Conversion 700')).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    view1.unmount();

    // Case 2: unverified display-only series 700 has ep-b absent from verified 600 -> must NOT autoplay ep-b!
    resetDeletedSeriesForTests();
    mockFetchListVideos.mockResolvedValue([epA, epB]);
    mockQuery.mockImplementation((_filters: unknown, options?: { requireComplete?: boolean }) => (
      Promise.resolve(options?.requireComplete ? [verifiedSeries600] : [unverifiedSeries700WithEpB])
    ));

    const view2 = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=1&episode=${encodeURIComponent(`34236:${OWNER}:ep-b`)}`,
    });
    expect(await screen.findByText('Unverified Display 700')).toBeInTheDocument();
    expect(await screen.findByText(`Ep 2:${epBId}`)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    view2.unmount();
  });

  it('preserves owner conversion to ordinary collaborative list (t=700) when allowed collaborator edits at t=800 over an older verified series (t=600)', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const verifiedSeries600: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: OWNER,
      created_at: 600,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Old Series 600'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const ownerCollabConversion700: NostrEvent = {
      id: 'b'.repeat(64),
      pubkey: OWNER,
      created_at: 700,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner Collab 700'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const collaboratorEdit800: NostrEvent = {
      id: 'c'.repeat(64),
      pubkey: COLLABORATOR,
      created_at: 800,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Collaborator 800'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };

    mockFetchListVideos.mockResolvedValue([epA]);
    mockQuery.mockImplementation((filters: Array<{ authors?: string[] }>, options?: { requireComplete?: boolean }) => {
      if (filters[0]?.authors?.includes(COLLABORATOR)) {
        return Promise.resolve([ownerCollabConversion700, collaboratorEdit800]);
      }
      if (options?.requireComplete) {
        return Promise.resolve([verifiedSeries600]);
      }
      return Promise.resolve([ownerCollabConversion700]);
    });

    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodeURIComponent(`34236:${OWNER}:ep-a`)}`,
    });

    expect(await screen.findByText('Collaborator 800')).toBeInTheDocument();
    expect(screen.queryByText('Old Series 600')).not.toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('does not let an older collaborator (t=800) displace a newer verified collaborative owner revision (t=900)', async () => {
    const epAId = '1'.repeat(64);
    const epBId = '2'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const epB = {
      id: epBId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-b',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-b` },
    };
    const displayOwner100: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: OWNER,
      created_at: 100,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner Collab 100'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const collaborator800: NostrEvent = {
      id: 'b'.repeat(64),
      pubkey: COLLABORATOR,
      created_at: 800,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Stale Collaborator 800'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const verifiedOwner900: NostrEvent = {
      id: 'c'.repeat(64),
      pubkey: OWNER,
      created_at: 900,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Verified Owner 900'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['a', `34236:${OWNER}:ep-a`],
        ['a', `34236:${OWNER}:ep-b`],
      ],
    };

    mockFetchListVideos.mockImplementation(async (_nostr: unknown, members: Array<{ value: string }>) => {
      return members.map((member) => (member.value.endsWith(':ep-b') ? epB : epA));
    });
    mockQuery.mockImplementation((filters: Array<{ authors?: string[] }>, options?: { requireComplete?: boolean }) => {
      if (filters[0]?.authors?.includes(COLLABORATOR)) {
        return Promise.resolve([displayOwner100, collaborator800]);
      }
      if (options?.requireComplete) {
        return Promise.resolve([verifiedOwner900]);
      }
      return Promise.resolve([displayOwner100]);
    });

    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodeURIComponent(`34236:${OWNER}:ep-a`)}`,
    });

    expect(await screen.findByText('Verified Owner 900')).toBeInTheDocument();
    expect(await screen.findByText(epBId)).toBeInTheDocument();
    expect(screen.queryByText('Stale Collaborator 800')).not.toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('retains a newer owner conversion (t=700) and suppresses autoplay when participant lookup fails', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const verifiedSeries600: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: OWNER,
      created_at: 600,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Verified Series 600'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const ownerConversion700: NostrEvent = {
      id: 'b'.repeat(64),
      pubkey: OWNER,
      created_at: 700,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner Conversion 700'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };

    mockFetchListVideos.mockResolvedValue([epA]);
    mockQuery.mockImplementation((filters: Array<{ authors?: string[] }>, options?: { requireComplete?: boolean }) => {
      if (filters[0]?.authors?.includes(COLLABORATOR)) {
        return Promise.reject(new Error('participant relay timeout'));
      }
      if (options?.requireComplete) {
        return Promise.resolve([verifiedSeries600]);
      }
      return Promise.resolve([ownerConversion700]);
    });

    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0&episode=${encodeURIComponent(`34236:${OWNER}:ep-a`)}`,
    });

    expect(await screen.findByText('Owner Conversion 700')).toBeInTheDocument();
    expect(screen.queryByText('Verified Series 600')).not.toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('disables useCompilationFullscreen on coordinate episode links so /play or play=compilation cannot bypass verification', async () => {
    const epAId = '1'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const seriesEvent: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: OWNER,
      created_at: 600,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Series 600'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };

    mockFetchListVideos.mockResolvedValue([epA]);
    mockQuery.mockImplementation((_filters: unknown, options?: { requireComplete?: boolean }) => (
      options?.requireComplete
        ? Promise.reject(new Error('strict read failed'))
        : Promise.resolve([seriesEvent])
    ));

    compilationEnabled.value = undefined;
    renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=compilation&episode=${encodeURIComponent(`34236:${OWNER}:ep-a`)}`,
    });

    expect(await screen.findByText('Series 600')).toBeInTheDocument();
    expect(await screen.findByText(`Ep 1:${epAId}`)).toBeInTheDocument();
    expect(compilationEnabled.value).toBe(false);
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  });

  it('hides and refuses to play a collaborator copy after owner deletion is learned, while allowing a genuine newer owner recreation', async () => {
    const epAId = '1'.repeat(64);
    const epBId = '2'.repeat(64);
    const epA = {
      id: epAId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-a',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-a` },
    };
    const epB = {
      id: epBId,
      pubkey: OWNER,
      kind: 34236,
      vineId: 'ep-b',
      hashtags: [],
      content: '',
      ageRestricted: false,
      listMember: { type: 'a' as const, value: `34236:${OWNER}:ep-b` },
    };
    const owner100: NostrEvent = {
      id: 'a'.repeat(64),
      pubkey: OWNER,
      created_at: 100,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner Collab 100'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const collaborator200: NostrEvent = {
      id: 'b'.repeat(64),
      pubkey: COLLABORATOR,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Collaborator Copy 200'],
        ['a', `34236:${OWNER}:ep-a`],
      ],
    };
    const recreatedOwner400: NostrEvent = {
      id: 'c'.repeat(64),
      pubkey: OWNER,
      created_at: 400,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Recreated Owner 400'],
        ['a', `34236:${OWNER}:ep-b`],
      ],
    };

    // Case 1: owner returned on Read 1 (t=100); participant read learns owner event-ID deletion (t=300)
    // and returns only collaborator (t=200) -> must NOT display collaborator copy or open fullscreen!
    mockFetchListVideos.mockResolvedValue([epA]);
    mockQuery.mockImplementation((filters: Array<{ authors?: string[] }>) => {
      if (filters[0]?.authors?.includes(COLLABORATOR)) {
        markSeriesEventDeleted(OWNER, owner100.id);
        return Promise.resolve([collaborator200]);
      }
      return Promise.resolve([owner100]);
    });

    const view1 = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0`,
    });
    expect(await screen.findByText('listDetailPage.notFoundTitle')).toBeInTheDocument();
    expect(screen.queryByText('Collaborator Copy 200')).not.toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    view1.unmount();

    // Case 2: warm collaborator cache from an earlier live visit; owner deletes t=100, then
    // genuinely recreates at t=400 -> revisiting ?play=0 hides stale collaborator200, revalidates,
    // renders Recreated Owner 400, and plays ep-b!
    resetDeletedSeriesForTests();
    mockEnterFullscreen.mockClear();
    const warmQc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });

    mockQuery.mockImplementation((filters: Array<{ authors?: string[] }>) => {
      if (filters[0]?.authors?.includes(COLLABORATOR)) {
        return Promise.resolve([owner100, collaborator200]);
      }
      return Promise.resolve([owner100]);
    });
    const warmSeed = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1`,
      queryClient: warmQc,
    });
    expect(await screen.findByText('Collaborator Copy 200')).toBeInTheDocument();
    warmSeed.unmount();

    // Owner event 100 is now deleted in session cache, while relays hold a newer recreation at t=400.
    markSeriesEventDeleted(OWNER, owner100.id);
    mockFetchListVideos.mockResolvedValue([epB]);
    mockQuery.mockResolvedValue([recreatedOwner400]);

    const view2 = renderPage(OUTSIDER, {
      initialPath: `/list/${OWNER}/list-1?play=0`,
      queryClient: warmQc,
    });
    expect(await screen.findByText('Recreated Owner 400')).toBeInTheDocument();
    expect(screen.queryByText('Collaborator Copy 200')).not.toBeInTheDocument();
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: epBId })],
      0,
      undefined,
    );
    view2.unmount();
  });

  it('refetches from relays even when router state supplies an empty initialList snapshot', async () => {
    const ep1Id = '1'.repeat(64);
    const freshSeriesEvent: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 300,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'fresh-series'],
        ['title', 'Fresh Series'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-1`],
      ],
    };
    mockFetchListVideos.mockResolvedValue([
      {
        id: ep1Id,
        pubkey: OWNER,
        kind: 34236,
        vineId: 'ep-1',
        hashtags: [],
        content: '',
        ageRestricted: false,
        listMember: { type: 'a', value: `34236:${OWNER}:ep-1` },
      },
    ]);

    const staleCreationSnapshot = {
      id: 'fresh-series',
      name: 'Fresh Series',
      pubkey: OWNER,
      createdAt: 100,
      members: [],
      memberCount: 0,
      videoCoordinates: [],
      public: true,
      sourceTags: [['d', 'fresh-series'], ['title', 'Fresh Series'], ['series', 'true']],
    };

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 60_000 },
      },
    });

    renderPage(OWNER, {
      initialPath: {
        pathname: `/list/${OWNER}/fresh-series`,
        state: { initialList: staleCreationSnapshot },
      },
      listEvent: freshSeriesEvent,
      queryClient,
    });

    expect(await screen.findByText(`Ep 1:${ep1Id}`)).toBeInTheDocument();
    expect(mockQuery).toHaveBeenCalled();
  });
});
