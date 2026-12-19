// ABOUTME: Integration tests exercising ListDetailPage with the real useCompilationFullscreen hook and createCachedNostr

import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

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

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: OUTSIDER } }),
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
});
