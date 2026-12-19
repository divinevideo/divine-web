// ABOUTME: Integration tests exercising ListDetailPage with the real useCompilationFullscreen hook and createCachedNostr

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NPool,
  type NostrEvent,
  type NostrFilter,
  type NostrRelayEOSE,
  type NostrRelayEVENT,
} from '@nostrify/nostrify';

import { createCachedNostr, type CachedNostrQueryOptions } from '@/lib/cachedNostr';
import { resetDeletedSeriesForTests } from '@/lib/seriesDiscoveryCache';
import ListDetailPage from './ListDetailPage';

const OWNER = 'a'.repeat(64);
const COLLABORATOR = 'b'.repeat(64);
const OUTSIDER = 'c'.repeat(64);

const {
  mockNostrQuery,
  mockFetchListVideos,
  mockEnterFullscreen,
  mockExitFullscreen,
  mockSetVideosForFullscreen,
  mockUpdateVideos,
} = vi.hoisted(() => ({
  mockNostrQuery: vi.fn(),
  mockFetchListVideos: vi.fn(),
  mockEnterFullscreen: vi.fn(),
  mockExitFullscreen: vi.fn(),
  mockSetVideosForFullscreen: vi.fn(() => () => false),
  mockUpdateVideos: vi.fn(),
}));

vi.mock('@/lib/eventCache', () => ({
  eventCache: {
    query: vi.fn().mockResolvedValue([]),
    event: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockNostrQuery,
    },
  }),
}));

vi.mock('@/lib/listVideos', () => ({
  fetchListVideos: mockFetchListVideos,
}));

vi.mock('@/contexts/FullscreenFeedContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/contexts/FullscreenFeedContext')>()),
  useFullscreenFeed: () => ({
    state: { isOpen: false, requestId: 0, videos: [], startIndex: 0 },
    enterFullscreen: mockEnterFullscreen,
    exitFullscreen: mockExitFullscreen,
    requestFullscreen: vi.fn(),
    setVideosForFullscreen: mockSetVideosForFullscreen,
    updateVideos: mockUpdateVideos,
  }),
}));

let currentViewerPubkey = OUTSIDER;
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: currentViewerPubkey } }),
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      relayUrl: 'wss://relay.divine.video',
      relayUrls: ['wss://relay.divine.video'],
    },
  }),
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({ data: { metadata: { name: 'Creator' } } }),
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useRemoveVideoFromList: () => ({ mutateAsync: vi.fn() }),
  useDeleteVideoList: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock('@/hooks/useAgeRestrictedPreference', () => ({
  useAgeRestrictedPreference: () => ({
    hideAgeRestricted: false,
    shouldHideVideo: () => false,
  }),
}));

vi.mock('@/hooks/useModeration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useModeration')>()),
  useContentModeration: () => ({
    checkContent: () => ({
      shouldFilter: false,
      reasons: [],
      matchingItems: [],
    }),
  }),
}));

vi.mock('@/components/VideoGrid', () => ({
  VideoGrid: ({ videos }: { videos: Array<{ id: string }> }) => (
    <div>
      {videos.map((video) => (
        <span key={video.id}>{video.id}</span>
      ))}
    </div>
  ),
}));

vi.mock('@/components/EditListDialog', () => ({ EditListDialog: () => null }));
vi.mock('@/components/DeleteListDialog', () => ({ DeleteListDialog: () => null }));
vi.mock('@/components/ListCollaboratorsDialog', () => ({ ListCollaboratorsDialog: () => null }));
vi.mock('@/components/series/SeriesNotifyBell', () => ({ SeriesNotifyBell: () => null }));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

function renderCompilationPage(initialPath: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/list/:pubkey/:listId" element={<ListDetailPage />} />
          <Route path="/list/:pubkey/:listId/play" element={<ListDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ListDetailPage compilation playback reconciliation', () => {
  const oldClipId = '1'.repeat(64);
  const newClipId = '2'.repeat(64);
  const oldClip = {
    id: oldClipId,
    pubkey: OWNER,
    kind: 34236,
    vineId: 'old-clip',
    hashtags: [],
    content: '',
    ageRestricted: false,
    listMember: { type: 'a' as const, value: `34236:${OWNER}:old-clip` },
  };
  const newClip = {
    id: newClipId,
    pubkey: OWNER,
    kind: 34236,
    vineId: 'new-clip',
    hashtags: [],
    content: '',
    ageRestricted: false,
    listMember: { type: 'a' as const, value: `34236:${OWNER}:new-clip` },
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
      ['title', 'Provisional Owner 100'],
      ['collaborative', 'true'],
      ['collaborator', COLLABORATOR],
      ['a', `34236:${OWNER}:old-clip`],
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
      ['title', 'Collaborator Update 200'],
      ['a', `34236:${OWNER}:new-clip`],
    ],
  };
  const ownerAddressDeletion: NostrEvent = {
    id: 'f'.repeat(64),
    pubkey: OWNER,
    created_at: 300,
    kind: 5,
    content: '',
    sig: '8'.repeat(128),
    tags: [['a', `30005:${OWNER}:list-1`]],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    currentViewerPubkey = OUTSIDER;
    resetDeletedSeriesForTests();
    mockFetchListVideos.mockImplementation(async (_nostr: unknown, members: Array<{ value: string }>) => {
      return members.map((member) => (member.value.endsWith(':new-clip') ? newClip : oldClip));
    });
  });

  it.each([
    ['/list/' + OWNER + '/list-1/play'],
    ['/list/' + OWNER + '/list-1?play=compilation'],
  ])('waits for deferred participant reconciliation on %s and opens once with the winning collaborator queue', async (initialPath) => {
    let resolveParticipants!: (events: NostrEvent[]) => void;
    const participantsPromise = new Promise<NostrEvent[]>((resolve) => {
      resolveParticipants = resolve;
    });

    const cachedClient = createCachedNostr({
      query: async (filters: NostrFilter[], _opts?: CachedNostrQueryOptions) => {
        if (filters.some((f) => f.kinds?.includes(5))) {
          return [];
        }
        if (filters[0]?.authors?.includes(COLLABORATOR)) {
          return participantsPromise;
        }
        return [owner100];
      },
      event: async () => {},
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    const view = renderCompilationPage(initialPath);

    // Provisional owner renders while participant read is still pending,
    // and compilation playback must NOT open early with oldClip.
    expect(await screen.findByText('Provisional Owner 100')).toBeInTheDocument();
    expect(await screen.findByText(oldClipId)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();

    // Resolving the participant read with the newer collaborator edit opens fullscreen ONCE
    // with the winning newClip queue.
    await act(async () => {
      resolveParticipants([owner100, collaborator200]);
      await Promise.resolve();
    });

    expect(await screen.findByText('Collaborator Update 200')).toBeInTheDocument();
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: newClipId })],
      0,
      undefined,
    );
    view.unmount();
  });

  it.each([
    ['/list/' + OWNER + '/list-1/play'],
    ['/list/' + OWNER + '/list-1?play=compilation'],
  ])('keeps zero opens on %s when deferred participant reconciliation learns an owner address deletion', async (initialPath) => {
    let resolveParticipants!: (events: NostrEvent[]) => void;
    const participantsPromise = new Promise<NostrEvent[]>((resolve) => {
      resolveParticipants = resolve;
    });
    let sawParticipantRead = false;

    const cachedClient = createCachedNostr({
      query: async (filters: NostrFilter[], _opts?: CachedNostrQueryOptions) => {
        if (filters.some((f) => f.kinds?.includes(5))) {
          if (!sawParticipantRead) return [];
          const authors = filters.flatMap((f) => f.authors ?? []);
          const aTargets = filters.flatMap((f) => f['#a'] ?? []);
          if (authors.includes(OWNER) && aTargets.includes(`30005:${OWNER}:list-1`)) {
            return [ownerAddressDeletion];
          }
          return [];
        }
        if (filters[0]?.authors?.includes(COLLABORATOR)) {
          sawParticipantRead = true;
          return participantsPromise;
        }
        return [owner100];
      },
      event: async () => {},
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    const view = renderCompilationPage(initialPath);

    // Provisional owner is visible while participant read is pending, with zero early fullscreen opens.
    expect(await screen.findByText('Provisional Owner 100')).toBeInTheDocument();
    expect(await screen.findByText(oldClipId)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();

    // Participant read returns only collaborator while owner address deletion is discovered ->
    // list resolves to Not Found and fullscreen is NEVER opened.
    await act(async () => {
      resolveParticipants([collaborator200]);
      await Promise.resolve();
    });

    expect(await screen.findByText('listDetailPage.notFoundTitle')).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each([
    ['/list/' + OWNER + '/list-1/play'],
    ['/list/' + OWNER + '/list-1?play=compilation'],
  ])('queries newly authorized collaborators added by a newer owner revision on %s and opens once with the winning queue', async (initialPath) => {
    const secondCollaborator = 'd'.repeat(64);
    const owner150AddingSecond: NostrEvent = {
      id: 'c'.repeat(64),
      pubkey: OWNER,
      created_at: 150,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner 150 Added Collab 2'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['collaborator', secondCollaborator],
        ['a', `34236:${OWNER}:old-clip`],
      ],
    };
    const secondCollabEdit200: NostrEvent = {
      id: 'e'.repeat(64),
      pubkey: secondCollaborator,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'New Collaborator Queue 200'],
        ['a', `34236:${OWNER}:new-clip`],
      ],
    };

    let resolveExtraCollab!: (events: NostrEvent[]) => void;
    const extraCollabPromise = new Promise<NostrEvent[]>((resolve) => {
      resolveExtraCollab = resolve;
    });

    const cachedClient = createCachedNostr({
      query: async (filters: NostrFilter[], _opts?: CachedNostrQueryOptions) => {
        if (filters.some((f) => f.kinds?.includes(5))) {
          return [];
        }
        const authors = filters[0]?.authors ?? [];
        if (authors.includes(secondCollaborator)) {
          return extraCollabPromise;
        }
        if (authors.includes(COLLABORATOR)) {
          return [owner150AddingSecond];
        }
        return [owner100];
      },
      event: async () => {},
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    const view = renderCompilationPage(initialPath);

    // Must wait for the newly added collaborator query before opening fullscreen.
    expect(await screen.findByText('Owner 150 Added Collab 2')).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();

    await act(async () => {
      resolveExtraCollab([secondCollabEdit200]);
      await Promise.resolve();
    });

    expect(await screen.findByText('New Collaborator Queue 200')).toBeInTheDocument();
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: newClipId })],
      0,
      undefined,
    );
    view.unmount();
  });

  it.each([
    ['address deletion (#a)', [['a', `30005:${OWNER}:list-1`]]],
    ['event deletion (#e)', [['e', '5'.repeat(64)]]],
  ])('suppresses coordinate autoplay and removes the grid when a late display read learns an owner %s after verification finished', async (_label, deletionTags) => {
    const verifiedSeries600: NostrEvent = {
      id: '5'.repeat(64),
      pubkey: OWNER,
      created_at: 600,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Verified Series 600'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:old-clip`],
      ],
    };
    const lateDeletion: NostrEvent = {
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 700,
      kind: 5,
      content: '',
      sig: '8'.repeat(128),
      tags: deletionTags,
    };

    let resolveDisplayRead!: (events: NostrEvent[]) => void;
    const displayReadPromise = new Promise<NostrEvent[]>((resolve) => {
      resolveDisplayRead = resolve;
    });
    let displaySettled = false;

    const cachedClient = createCachedNostr({
      query: async (filters: NostrFilter[], opts?: CachedNostrQueryOptions) => {
        if (filters.some((f) => f.kinds?.includes(5))) {
          return displaySettled ? [lateDeletion] : [];
        }
        if (opts?.requireComplete) {
          return [verifiedSeries600];
        }
        return displayReadPromise;
      },
      event: async () => {},
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    const view = renderCompilationPage(
      `/list/${OWNER}/list-1?play=0&episode=${encodeURIComponent(`34236:${OWNER}:old-clip`)}`,
    );

    // Verification and video loading finish first while display read is still pending.
    expect(await screen.findByText('Verified Series 600')).toBeInTheDocument();
    expect(await screen.findByText(oldClipId)).toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();

    // Display read settles empty while cachedNostr learns the owner's late deletion ->
    // grid disappears (Not Found) and fullscreen NEVER opens!
    await act(async () => {
      displaySettled = true;
      resolveDisplayRead([]);
      await Promise.resolve();
    });

    expect(await screen.findByText('listDetailPage.notFoundTitle')).toBeInTheDocument();
    expect(screen.queryByText('Verified Series 600')).not.toBeInTheDocument();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each([
    ['/list/' + OWNER + '/list-1/play'],
    ['/list/' + OWNER + '/list-1?play=compilation'],
  ])('recursively queries newly authorized collaborators across multiple owner expansions (100 -> 150 -> 175 -> C@200) on %s and opens once with C queue', async (initialPath) => {
    const collabB = 'd'.repeat(64);
    const collabC = 'e'.repeat(64);
    const owner150AddsB: NostrEvent = {
      id: '3'.repeat(64),
      pubkey: OWNER,
      created_at: 150,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner 150 Added B'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['collaborator', collabB],
        ['a', `34236:${OWNER}:old-clip`],
      ],
    };
    const owner175AddsC: NostrEvent = {
      id: '4'.repeat(64),
      pubkey: OWNER,
      created_at: 175,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner 175 Added C'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['collaborator', collabB],
        ['collaborator', collabC],
        ['a', `34236:${OWNER}:old-clip`],
      ],
    };
    const collabCEdit200: NostrEvent = {
      id: '6'.repeat(64),
      pubkey: collabC,
      created_at: 200,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Collaborator C Queue 200'],
        ['a', `34236:${OWNER}:new-clip`],
      ],
    };

    const cachedClient = createCachedNostr({
      query: async (filters: NostrFilter[], _opts?: CachedNostrQueryOptions) => {
        if (filters.some((f) => f.kinds?.includes(5))) {
          return [];
        }
        const authors = filters[0]?.authors ?? [];
        if (authors.includes(collabC)) {
          return [collabCEdit200];
        }
        if (authors.includes(collabB)) {
          return [owner175AddsC];
        }
        if (authors.includes(COLLABORATOR)) {
          return [owner150AddsB];
        }
        return [owner100];
      },
      event: async () => {},
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    const view = renderCompilationPage(initialPath);

    expect(await screen.findByText('Collaborator C Queue 200')).toBeInTheDocument();
    await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: newClipId })],
      0,
      undefined,
    );
    view.unmount();
  });

  it.each([
    ['/list/' + OWNER + '/list-1/play'],
    ['/list/' + OWNER + '/list-1?play=compilation'],
  ])('keeps partial grid visible with zero opens on %s when initial participant read closes before EOSE via NPool', async (initialPath) => {
    const primary = 'wss://relay.divine.video';
    const pool = new NPool({
      open: () => ({
        query: async () => [],
        event: async () => {},
        async *req(filters: NostrFilter[]): AsyncIterable<NostrRelayEVENT | NostrRelayEOSE> {
          const isDeletion = filters.some((f) => f.kinds?.includes(5));
          const authors = filters[0]?.authors ?? [];
          if (!isDeletion && authors.includes(COLLABORATOR)) {
            yield ['CLOSED', 'sub', 'error: overloaded'] as unknown as NostrRelayEOSE;
            return;
          }
          if (!isDeletion) {
            yield ['EVENT', 'sub', owner100] as NostrRelayEVENT;
          }
          yield ['EOSE', 'sub'] as NostrRelayEOSE;
        },
        close: async () => {},
      }),
      reqRouter: (filters) => new Map([[primary, filters]]),
      eventRouter: () => [primary],
    });
    const cachedClient = createCachedNostr(pool, {
      getReadRoutes: (filters) => new Map([[primary, filters]]),
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    const view = renderCompilationPage(initialPath);

    expect(await screen.findByText('Provisional Owner 100')).toBeInTheDocument();
    expect(await screen.findByText(oldClipId)).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    view.unmount();
    await pool.close();
  });

  it.each([
    ['/list/' + OWNER + '/list-1/play'],
    ['/list/' + OWNER + '/list-1?play=compilation'],
  ])('keeps partial grid visible with zero opens on %s when follow-up collaborator read closes before EOSE via NPool', async (initialPath) => {
    const primary = 'wss://relay.divine.video';
    const collabB = 'd'.repeat(64);
    const owner150AddsB: NostrEvent = {
      id: '3'.repeat(64),
      pubkey: OWNER,
      created_at: 150,
      kind: 30005,
      content: '',
      sig: '8'.repeat(128),
      tags: [
        ['d', 'list-1'],
        ['title', 'Owner 150 Added B'],
        ['collaborative', 'true'],
        ['collaborator', COLLABORATOR],
        ['collaborator', collabB],
        ['a', `34236:${OWNER}:old-clip`],
      ],
    };

    const pool = new NPool({
      open: () => ({
        query: async () => [],
        event: async () => {},
        async *req(filters: NostrFilter[]): AsyncIterable<NostrRelayEVENT | NostrRelayEOSE> {
          const isDeletion = filters.some((f) => f.kinds?.includes(5));
          const authors = filters[0]?.authors ?? [];
          if (!isDeletion && authors.includes(collabB)) {
            yield ['CLOSED', 'sub', 'error: overloaded'] as unknown as NostrRelayEOSE;
            return;
          }
          if (!isDeletion && authors.includes(COLLABORATOR)) {
            yield ['EVENT', 'sub', owner150AddsB] as NostrRelayEVENT;
            yield ['EOSE', 'sub'] as NostrRelayEOSE;
            return;
          }
          if (!isDeletion) {
            yield ['EVENT', 'sub', owner100] as NostrRelayEVENT;
          }
          yield ['EOSE', 'sub'] as NostrRelayEOSE;
        },
        close: async () => {},
      }),
      reqRouter: (filters) => new Map([[primary, filters]]),
      eventRouter: () => [primary],
    });
    const cachedClient = createCachedNostr(pool, {
      getReadRoutes: (filters) => new Map([[primary, filters]]),
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    const view = renderCompilationPage(initialPath);

    expect(await screen.findByText('Owner 150 Added B')).toBeInTheDocument();
    expect(await screen.findByText(oldClipId)).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    view.unmount();
    await pool.close();
  });

  it.each([
    ['/list/' + OWNER + '/list-1/play'],
    ['/list/' + OWNER + '/list-1?play=compilation'],
  ])('keeps partial grid visible with zero opens on %s when initial participant read times out via NPool', async (initialPath) => {
    const primary = 'wss://relay.divine.video';
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => realTimeout(Math.min(ms, 40)));
    const pool = new NPool({
      open: () => ({
        query: async () => [],
        event: async () => {},
        async *req(filters: NostrFilter[], opts?: { signal?: AbortSignal }): AsyncIterable<NostrRelayEVENT | NostrRelayEOSE> {
          const isDeletion = filters.some((f) => f.kinds?.includes(5));
          const authors = filters[0]?.authors ?? [];
          if (!isDeletion && authors.includes(COLLABORATOR)) {
            await new Promise<void>((resolve) => {
              if (opts?.signal?.aborted) {
                resolve();
                return;
              }
              opts?.signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            return;
          }
          if (!isDeletion) {
            yield ['EVENT', 'sub', owner100] as NostrRelayEVENT;
          }
          yield ['EOSE', 'sub'] as NostrRelayEOSE;
        },
        close: async () => {},
      }),
      reqRouter: (filters) => new Map([[primary, filters]]),
      eventRouter: () => [primary],
    });
    const cachedClient = createCachedNostr(pool, {
      getReadRoutes: (filters) => new Map([[primary, filters]]),
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    try {
      const view = renderCompilationPage(initialPath);

      expect(await screen.findByText('Provisional Owner 100')).toBeInTheDocument();
      expect(await screen.findByText(oldClipId)).toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(mockEnterFullscreen).not.toHaveBeenCalled();
      view.unmount();
    } finally {
      timeoutSpy.mockRestore();
      await pool.close();
    }
  });

  it('recovers Play all after an incomplete collaborator read even within the 60s staleTime without autoplaying partial data', async () => {
    const primary = 'wss://relay.divine.video';
    let relayHealthy = false;
    let participantRequests = 0;

    const pool = new NPool({
      open: () => ({
        query: async () => [],
        event: async () => {},
        async *req(filters: NostrFilter[]): AsyncIterable<NostrRelayEVENT | NostrRelayEOSE> {
          const isDeletion = filters.some((f) => f.kinds?.includes(5));
          const authors = filters[0]?.authors ?? [];
          if (!isDeletion && authors.includes(COLLABORATOR)) {
            participantRequests += 1;
            if (!relayHealthy) {
              yield ['CLOSED', 'sub', 'error: overloaded'] as unknown as NostrRelayEOSE;
              return;
            }
            yield ['EVENT', 'sub', owner100] as NostrRelayEVENT;
            yield ['EVENT', 'sub', collaborator200] as NostrRelayEVENT;
            yield ['EOSE', 'sub'] as NostrRelayEOSE;
            return;
          }
          if (!isDeletion) {
            yield ['EVENT', 'sub', owner100] as NostrRelayEVENT;
          }
          yield ['EOSE', 'sub'] as NostrRelayEOSE;
        },
        close: async () => {},
      }),
      reqRouter: (filters) => new Map([[primary, filters]]),
      eventRouter: () => [primary],
    });
    const cachedClient = createCachedNostr(pool, {
      getReadRoutes: (filters) => new Map([[primary, filters]]),
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    // Match the app's 60-second staleTime so navigation alone would otherwise serve the warm
    // unreconciled snapshot without refetching.
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 60_000 },
      },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/list/${OWNER}/list-1`]}>
          <Routes>
            <Route path="/list/:pubkey/:listId" element={<ListDetailPage />} />
            <Route path="/list/:pubkey/:listId/play" element={<ListDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    try {
      // Initial grid load fails strict participant reconciliation -> partial owner grid renders.
      expect(await screen.findByText('Provisional Owner 100')).toBeInTheDocument();
      expect(await screen.findByText(oldClipId)).toBeInTheDocument();
      expect(mockEnterFullscreen).not.toHaveBeenCalled();

      // Clicking Play all while relay is STILL broken retries reconciliation, navigates to /play,
      // keeps partial grid visible, and opens ZERO times.
      const beforeFirstClick = participantRequests;
      fireEvent.click(screen.getByRole('button', { name: 'common.playAll' }));
      await waitFor(() => expect(participantRequests).toBeGreaterThan(beforeFirstClick));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockEnterFullscreen).not.toHaveBeenCalled();

      // Once relay recovers, clicking Play all retries strict reconciliation even inside the
      // 60s staleTime window and opens fullscreen ONCE with the winning collaborator queue!
      relayHealthy = true;
      fireEvent.click(screen.getByRole('button', { name: 'common.playAll' }));

      expect(await screen.findByText('Collaborator Update 200')).toBeInTheDocument();
      await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
      expect(mockEnterFullscreen).toHaveBeenCalledWith(
        [expect.objectContaining({ id: newClipId })],
        0,
        undefined,
      );
      view.unmount();
    } finally {
      await pool.close();
    }
  });

  it('recovers compilation playback when returning to /play via browser history (Back -> restore relay -> Forward) within 60s staleTime', async () => {
    const primary = 'wss://relay.divine.video';
    let relayHealthy = false;
    let participantRequests = 0;

    const pool = new NPool({
      open: () => ({
        query: async () => [],
        event: async () => {},
        async *req(filters: NostrFilter[]): AsyncIterable<NostrRelayEVENT | NostrRelayEOSE> {
          const isDeletion = filters.some((f) => f.kinds?.includes(5));
          const authors = filters[0]?.authors ?? [];
          if (!isDeletion && authors.includes(COLLABORATOR)) {
            participantRequests += 1;
            if (!relayHealthy) {
              yield ['CLOSED', 'sub', 'error: overloaded'] as unknown as NostrRelayEOSE;
              return;
            }
            yield ['EVENT', 'sub', owner100] as NostrRelayEVENT;
            yield ['EVENT', 'sub', collaborator200] as NostrRelayEVENT;
            yield ['EOSE', 'sub'] as NostrRelayEOSE;
            return;
          }
          if (!isDeletion) {
            yield ['EVENT', 'sub', owner100] as NostrRelayEVENT;
          }
          yield ['EOSE', 'sub'] as NostrRelayEOSE;
        },
        close: async () => {},
      }),
      reqRouter: (filters) => new Map([[primary, filters]]),
      eventRouter: () => [primary],
    });
    const cachedClient = createCachedNostr(pool, {
      getReadRoutes: (filters) => new Map([[primary, filters]]),
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    function HistoryControls() {
      const navigate = useNavigate();
      return (
        <>
          <button type="button" onClick={() => navigate(-1)}>Go Back</button>
          <button type="button" onClick={() => navigate(1)}>Go Forward</button>
        </>
      );
    }

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 60_000 },
      },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/list/${OWNER}/list-1`]}>
          <HistoryControls />
          <Routes>
            <Route path="/list/:pubkey/:listId" element={<ListDetailPage />} />
            <Route path="/list/:pubkey/:listId/play" element={<ListDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    try {
      // Load grid while relay is degraded, then click Play all -> enters /play with 0 opens.
      expect(await screen.findByText('Provisional Owner 100')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'common.playAll' }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockEnterFullscreen).not.toHaveBeenCalled();

      // Go Back to grid, restore relay health, then go Forward to /play within 60s staleTime.
      fireEvent.click(screen.getByRole('button', { name: 'Go Back' }));
      await act(async () => {
        await Promise.resolve();
      });
      relayHealthy = true;
      const requestsBeforeForward = participantRequests;
      fireEvent.click(screen.getByRole('button', { name: 'Go Forward' }));

      await waitFor(() => expect(participantRequests).toBeGreaterThan(requestsBeforeForward));
      expect(await screen.findByText('Collaborator Update 200')).toBeInTheDocument();
      await waitFor(() => expect(mockEnterFullscreen).toHaveBeenCalledTimes(1));
      expect(mockEnterFullscreen).toHaveBeenCalledWith(
        [expect.objectContaining({ id: newClipId })],
        0,
        undefined,
      );
      view.unmount();
    } finally {
      await pool.close();
    }
  });

  it('keeps Edit list disabled on provisional or unreconciled collaborative snapshots and enables it once reconciliation succeeds', async () => {
    currentViewerPubkey = OWNER;
    let resolveParticipants!: (events: NostrEvent[]) => void;
    const participantsPromise = new Promise<NostrEvent[]>((resolve) => {
      resolveParticipants = resolve;
    });

    const cachedClient = createCachedNostr({
      query: async (filters: NostrFilter[], _opts?: CachedNostrQueryOptions) => {
        if (filters.some((f) => f.kinds?.includes(5))) {
          return [];
        }
        if (filters[0]?.authors?.includes(COLLABORATOR)) {
          return participantsPromise;
        }
        return [owner100];
      },
      event: async () => {},
    });
    mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

    // Case 1: deferred participant read -> provisional owner displays, Edit list stays disabled!
    const view1 = renderCompilationPage(`/list/${OWNER}/list-1`);
    expect(await screen.findByText('Provisional Owner 100')).toBeInTheDocument();
    const editBtn1 = screen.getByRole('button', { name: 'listDetailPage.editList' });
    expect(editBtn1).toBeDisabled();

    await act(async () => {
      resolveParticipants([owner100, collaborator200]);
      await Promise.resolve();
    });
    expect(await screen.findByText('Collaborator Update 200')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'listDetailPage.editList' })).toBeEnabled());
    view1.unmount();

    // Case 2: failed strict participant read (CLOSED before EOSE) -> Edit list remains disabled!
    const primary = 'wss://relay.divine.video';
    const pool = new NPool({
      open: () => ({
        query: async () => [],
        event: async () => {},
        async *req(filters: NostrFilter[]): AsyncIterable<NostrRelayEVENT | NostrRelayEOSE> {
          const isDeletion = filters.some((f) => f.kinds?.includes(5));
          const authors = filters[0]?.authors ?? [];
          if (!isDeletion && authors.includes(COLLABORATOR)) {
            yield ['CLOSED', 'sub', 'error: overloaded'] as unknown as NostrRelayEOSE;
            return;
          }
          if (!isDeletion) {
            yield ['EVENT', 'sub', owner100] as NostrRelayEVENT;
          }
          yield ['EOSE', 'sub'] as NostrRelayEOSE;
        },
        close: async () => {},
      }),
      reqRouter: (filters) => new Map([[primary, filters]]),
      eventRouter: () => [primary],
    });
    const failedClient = createCachedNostr(pool, {
      getReadRoutes: (filters) => new Map([[primary, filters]]),
    });
    mockNostrQuery.mockImplementation((filters, opts) => failedClient.query(filters, opts));

    try {
      const view2 = renderCompilationPage(`/list/${OWNER}/list-1`);
      expect(await screen.findByText('Provisional Owner 100')).toBeInTheDocument();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByRole('button', { name: 'listDetailPage.editList' })).toBeDisabled();
      view2.unmount();
    } finally {
      await pool.close();
    }
  });
});
