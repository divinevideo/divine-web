// ABOUTME: Tests for useVideoLists hooks and list query/mutation behaviour

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import type { NostrEvent } from '@nostrify/nostrify';
import { SHORT_VIDEO_KIND } from '@/types/video';
import { parseVideoListFromEvent, type VideoList } from '@/lib/parseVideoListFromEvent';
import { buildEventRouter, buildReqRouter } from '@/lib/relayRouting';
import { getRelayUrls, PROFILE_RELAYS } from '@/config/relays';

vi.mock('@/lib/eventCache', () => ({
  eventCache: {
    query: vi.fn().mockResolvedValue([]),
    event: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockNostrQuery = vi.fn();
vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockNostrQuery,
    },
  }),
}));

const mockPublishAsync = vi.fn().mockResolvedValue({
  id: 'e'.repeat(64),
  kind: 30005,
  pubkey: 'a'.repeat(64),
  tags: [],
  content: '',
  sig: 's'.repeat(128),
  created_at: 1,
});

vi.mock('@/hooks/useNostrPublish', () => ({
  useNostrPublish: () => ({
    mutateAsync: mockPublishAsync,
    mutate: mockPublishAsync,
  }),
}));

const TEST_PUBKEY = 'a'.repeat(64);
const OTHER_PUBKEY = 'f'.repeat(64);

const mockUseCurrentUser = vi.fn();

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => mockUseCurrentUser(),
}));

function createWrapper(queryClient?: QueryClient) {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

function listEvent(overrides: Partial<NostrEvent> = {}): NostrEvent {
  const coord = `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:vid-1`;
  return {
    id: '1'.repeat(64),
    pubkey: TEST_PUBKEY,
    kind: 30005,
    created_at: 2000,
    tags: [
      ['d', 'my-list'],
      ['title', 'Cool list'],
      ['a', coord],
    ],
    content: '',
    sig: 's'.repeat(128),
    ...overrides,
  };
}

describe('useVideoLists hooks', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mockNostrQuery.mockResolvedValue([]);
    mockPublishAsync.mockResolvedValue({
      id: 'e'.repeat(64),
      kind: 30005,
      pubkey: TEST_PUBKEY,
      tags: [],
      content: '',
      sig: 's'.repeat(128),
      created_at: 1,
    });
    mockUseCurrentUser.mockReturnValue({
      user: { pubkey: TEST_PUBKEY },
      signer: { signEvent: vi.fn() },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('useVideoLists', () => {
    it('queries kind 30005 with authors when explicit pubkey is passed', async () => {
      const { useVideoLists } = await import('./useVideoLists');
      mockNostrQuery.mockResolvedValue([listEvent({ created_at: 100 }), listEvent({ created_at: 300, tags: [['d', 'l2'], ['title', 'Second'], ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:v2`]] })]);

      const { result } = renderHook(() => useVideoLists(OTHER_PUBKEY), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockNostrQuery).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            kinds: [30005],
            authors: [OTHER_PUBKEY],
            limit: 100,
          }),
        ],
        expect.any(Object)
      );

      const lists = result.current.data ?? [];
      expect(lists.map((l) => l.id)).toEqual(['l2', 'my-list']);
    });

    it('collapses duplicate relay versions of the same addressable list', async () => {
      const { useVideoLists } = await import('./useVideoLists');
      mockNostrQuery.mockResolvedValue([
        listEvent({ created_at: 100, tags: [['d', 'same'], ['title', 'Old']] }),
        listEvent({ created_at: 300, tags: [['d', 'same'], ['title', 'New']] }),
      ]);

      const { result } = renderHook(() => useVideoLists(TEST_PUBKEY), { wrapper: createWrapper() });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(result.current.data?.map((list) => list.name)).toEqual(['New']);
    });

    it('uses current user pubkey in filter when hook arg is omitted', async () => {
      const { useVideoLists } = await import('./useVideoLists');
      mockNostrQuery.mockResolvedValue([listEvent()]);

      const { result } = renderHook(() => useVideoLists(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockNostrQuery).toHaveBeenCalledWith(
        [expect.objectContaining({ authors: [TEST_PUBKEY] })],
        expect.any(Object)
      );
    });

    it('runs browse-all query when no pubkey arg and no logged-in user', async () => {
      mockUseCurrentUser.mockReturnValue({ user: null, signer: null });
      const { useVideoLists } = await import('./useVideoLists');
      mockNostrQuery.mockResolvedValue([]);

      const { result } = renderHook(() => useVideoLists(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockNostrQuery).toHaveBeenCalledWith(
        [expect.objectContaining({ kinds: [30005], limit: 100 })],
        expect.any(Object)
      );
      const filter = mockNostrQuery.mock.calls[0][0][0] as { authors?: string[] };
      expect(filter.authors).toBeUndefined();
    });
  });

  describe('useVideosInLists', () => {
    it('shares one recent-list request between video cards while selecting their memberships separately', async () => {
      const { useVideosInLists } = await import('./useVideoLists');
      mockNostrQuery.mockResolvedValue([
        listEvent({ tags: [['d', 'one'], ['a', `34236:${TEST_PUBKEY}:video-one`]] }),
        listEvent({ id: '3'.repeat(64), tags: [['d', 'two'], ['a', `34236:${TEST_PUBKEY}:video-two`]] }),
      ]);
      const { result } = renderHook(() => [useVideosInLists('video-one'), useVideosInLists('video-two')], {
        wrapper: createWrapper(),
      });

      await waitFor(() => expect(result.current.every(query => query.isSuccess)).toBe(true));
      expect(result.current[0].data?.map(list => list.id)).toEqual(['one']);
      expect(result.current[1].data?.map(list => list.id)).toEqual(['two']);
      expect(mockNostrQuery).toHaveBeenCalledTimes(1);
    });
    it('queries public video lists without unsupported wildcards and filters locally', async () => {
      const { useVideosInLists } = await import('./useVideoLists');

      const { result: disabled } = renderHook(() => useVideosInLists(undefined), {
        wrapper: createWrapper(),
      });
      expect(disabled.current.fetchStatus).toBe('idle');

      mockNostrQuery.mockResolvedValue([
        listEvent({
          tags: [
            ['d', 'matching'],
            ['title', 'Matching'],
            ['a', `34236:${'b'.repeat(64)}:my-dtag`],
          ],
        }),
        listEvent({
          tags: [
            ['d', 'other'],
            ['title', 'Other'],
            ['a', `34236:${'b'.repeat(64)}:other-dtag`],
          ],
        }),
      ]);
      const { result } = renderHook(() => useVideosInLists('my-dtag'), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isFetched).toBe(true));

      expect(mockNostrQuery).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            kinds: [30005],
            limit: 100,
          }),
        ],
        expect.any(Object)
      );
      expect(mockNostrQuery.mock.calls[0][0][0]).not.toHaveProperty('#a');
      expect(result.current.data?.map((list) => list.id)).toEqual(['matching']);
    });

    it('matches e-tag membership by event id', async () => {
      const { useVideosInLists } = await import('./useVideoLists');
      const eventId = '2'.repeat(64);

      mockNostrQuery.mockResolvedValue([
        listEvent({
          tags: [
            ['d', 'matching-e'],
            ['title', 'Matching e'],
            ['e', eventId],
          ],
        }),
      ]);
      const { result } = renderHook(() => useVideosInLists('my-dtag', eventId), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isFetched).toBe(true));

      expect(result.current.data?.map((list) => list.id)).toEqual(['matching-e']);
    });
    it('excludes marked series from useVideosInLists membership counts (series-only and mixed)', async () => {
      mockNostrQuery.mockResolvedValue([
        listEvent({
          id: '1'.repeat(64),
          tags: [
            ['d', 'my-series'],
            ['title', 'My Series'],
            ['series', 'true'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:vid-1`],
          ],
        }),
        listEvent({
          id: '2'.repeat(64),
          tags: [
            ['d', 'ordinary-list'],
            ['title', 'Ordinary'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:vid-2`],
          ],
        }),
        listEvent({
          id: '3'.repeat(64),
          tags: [
            ['d', 'series-2'],
            ['title', 'Series 2'],
            ['series', 'true'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:vid-2`],
          ],
        }),
      ]);
      const { useVideosInLists } = await import('./useVideoLists');

      // vid-1 is ONLY in a series -> 0 ordinary lists.
      const seriesOnly = renderHook(() => useVideosInLists('vid-1'), { wrapper: createWrapper() });
      await waitFor(() => expect(seriesOnly.result.current.isSuccess).toBe(true));
      expect(seriesOnly.result.current.data).toEqual([]);

      // vid-2 is in both a series and an ordinary list -> only ordinary list counted.
      const mixed = renderHook(() => useVideosInLists('vid-2'), { wrapper: createWrapper() });
      await waitFor(() => expect(mixed.result.current.isSuccess).toBe(true));
      expect(mixed.result.current.data?.map((l) => l.id)).toEqual(['ordinary-list']);
    });
  });

  describe('useCreateVideoList', () => {
    it('keeps a newly published list after refetch when only a backup relay accepted it', async () => {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      const wrapper = createWrapper(queryClient);
      const routing = {
        relayUrl: 'wss://relay.divine.video',
        relayUrls: ['wss://relay.divine.video'],
      };
      const backupRelay = getRelayUrls(PROFILE_RELAYS).find(url => url !== routing.relayUrl)!;
      const storedEvents = new Map<string, NostrEvent[]>();
      mockNostrQuery.mockImplementation(async (filters) => (
        [...buildReqRouter(routing)(filters).keys()].flatMap(relay => storedEvents.get(relay) ?? [])
      ));
      mockPublishAsync.mockImplementation(async (input) => {
        expect(buildEventRouter(routing)(listEvent(input))).toContain(backupRelay);
        const event = listEvent({ ...input, id: 'e'.repeat(64), created_at: 3000 });
        storedEvents.set(backupRelay, [event]);
        return event;
      });
      const { useVideoLists, useCreateVideoList } = await import('./useVideoLists');
      const lists = renderHook(() => useVideoLists(TEST_PUBKEY), { wrapper });
      await waitFor(() => expect(lists.result.current.isSuccess).toBe(true));
      expect(lists.result.current.data).toEqual([]);
      const create = renderHook(() => useCreateVideoList(), { wrapper });

      await create.result.current.mutateAsync({
        id: 'backup-list', name: 'Saved list', videoCoordinates: [],
      });

      await waitFor(() => expect(mockNostrQuery).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(lists.result.current.isFetching).toBe(false));
      expect(lists.result.current.data?.map(list => list.id)).toEqual(['backup-list']);

      await lists.result.current.refetch();
      expect(lists.result.current.data?.map(list => list.id)).toEqual(['backup-list']);
    });

    it('throws when not logged in', async () => {
      mockUseCurrentUser.mockReturnValue({ user: null, signer: null });
      const { useCreateVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });

      await expect(
        result.current.mutateAsync({
          id: 'new',
          name: 'N',
          videoCoordinates: [],
        })
      ).rejects.toThrow('Must be logged in to create lists');
      expect(mockPublishAsync).not.toHaveBeenCalled();
    });

    it('publishes kind 30005 with expected tags on success', async () => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const wrapper = createWrapper(queryClient);
      const { useCreateVideoList } = await import('./useVideoLists');
      const { useVideoLists } = await import('./useVideoLists');

      mockNostrQuery.mockResolvedValue([]);

      const videoLists = renderHook(() => useVideoLists(TEST_PUBKEY), { wrapper });
      await waitFor(() => expect(videoLists.result.current.isSuccess).toBe(true));

      const create = renderHook(() => useCreateVideoList(), { wrapper });

      await create.result.current.mutateAsync({
        id: 'new-list',
        name: 'Fresh',
        description: 'D',
        image: 'https://img',
        videoCoordinates: [`${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:a`],
        tags: ['x', 'y'],
        isCollaborative: true,
        allowedCollaborators: [OTHER_PUBKEY],
        thumbnailEventId: 'thumb1',
        playOrder: 'shuffle',
      });

      expect(mockPublishAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 30005,
          content: '',
          tags: expect.arrayContaining([
            ['d', 'new-list'],
            ['title', 'Fresh'],
            ['description', 'D'],
            ['image', 'https://img'],
            ['t', 'x'],
            ['t', 'y'],
            ['collaborative', 'true'],
            ['collaborator', OTHER_PUBKEY],
            ['thumbnail', 'thumb1'],
            ['playorder', 'shuffle'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:a`],
          ]),
        })
      );

      await waitFor(() => expect(videoLists.result.current.isFetching).toBe(false));
    });

    it('omits playorder tag when playOrder is chronological or omitted', async () => {
      const { useCreateVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });

      mockPublishAsync.mockClear();
      await result.current.mutateAsync({
        id: 'chron',
        name: 'Chron',
        videoCoordinates: [],
        playOrder: 'chronological',
      });
      let tags = (mockPublishAsync.mock.calls[0][0] as { tags: string[][] }).tags;
      expect(tags.find((t) => t[0] === 'playorder')).toBeUndefined();

      mockPublishAsync.mockClear();
      await result.current.mutateAsync({
        id: 'default-order',
        name: 'Default',
        videoCoordinates: [],
      });
      tags = (mockPublishAsync.mock.calls[0][0] as { tags: string[][] }).tags;
      expect(tags.find((t) => t[0] === 'playorder')).toBeUndefined();
    });

    it('preserves source membership and unknown tags when updating metadata', async () => {
      const { useCreateVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });
      const eventId = '2'.repeat(64);

      await result.current.mutateAsync({
        id: 'mobile-list',
        name: 'Renamed',
        videoCoordinates: [],
        members: [{ type: 'e', value: eventId, sourceTag: ['e', eventId, 'wss://relay.example', 'root'] }],
        sourceTags: [
          ['d', 'mobile-list'],
          ['title', 'Old'],
          ['client', 'divine-mobile'],
          ['e', eventId, 'wss://relay.example', 'root'],
        ],
      });

      const tags = (mockPublishAsync.mock.calls[0][0] as { tags: string[][] }).tags;
      expect(tags).toContainEqual(['title', 'Renamed']);
      expect(tags).toContainEqual(['client', 'divine-mobile']);
      expect(tags.filter((tag) => tag[0] === 'e')).toEqual([['e', eventId, 'wss://relay.example', 'root']]);
    });

    it('drops empty and nameless source tags instead of re-signing them', async () => {
      const { useCreateVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });

      await result.current.mutateAsync({
        id: 'mobile-list',
        name: 'Renamed',
        videoCoordinates: [],
        members: [],
        sourceTags: [
          ['d', 'mobile-list'],
          ['title', 'Old'],
          [],
          [''],
          ['client', 'divine-mobile'],
        ],
      });

      const tags = (mockPublishAsync.mock.calls[0][0] as { tags: string[][] }).tags;
      expect(tags).toContainEqual(['client', 'divine-mobile']);
      expect(tags.every((tag) => tag.length > 0 && tag[0] !== '')).toBe(true);
    });

    it('prepends new list to video-lists cache on success (before refetch)', async () => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
      const wrapper = createWrapper(queryClient);
      mockNostrQuery.mockResolvedValue([]);

      const { useCreateVideoList } = await import('./useVideoLists');
      const { useVideoLists } = await import('./useVideoLists');

      const lists = renderHook(() => useVideoLists(TEST_PUBKEY), { wrapper });
      await waitFor(() => expect(lists.result.current.isSuccess).toBe(true));

      const create = renderHook(() => useCreateVideoList(), { wrapper });
      await create.result.current.mutateAsync({
        id: 'cache-list',
        name: 'Cached',
        videoCoordinates: [`${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:coord-z`],
      });

      const cached = queryClient.getQueryData<VideoList[]>(['video-lists', TEST_PUBKEY]);
      expect(cached?.[0]?.id).toBe('cache-list');
      expect(cached?.some((l) => l.id === 'cache-list')).toBe(true);
    });

    it('rejects generic list creation that would overwrite an existing marked series', async () => {
      mockNostrQuery.mockResolvedValue([listEvent({
        tags: [
          ['d', 'my-series'],
          ['title', 'My Series'],
          ['series', 'true'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        ],
      })]);
      const { useCreateVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });

      await expect(
        result.current.mutateAsync({
          id: 'my-series',
          name: 'My Series',
          videoCoordinates: [`${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:vid-1`],
        }),
      ).rejects.toThrow('A series with this identifier already exists');
      expect(mockPublishAsync).not.toHaveBeenCalled();
    });

    it('rejects generic list creation when the series collision lookup fails instead of overwriting blindly', async () => {
      mockNostrQuery.mockRejectedValueOnce(new Error('relay timeout'));
      const { useCreateVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });

      await expect(
        result.current.mutateAsync({
          id: 'maybe-series',
          name: 'Maybe Series',
          videoCoordinates: [`${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:vid-1`],
        }),
      ).rejects.toThrow('relay timeout');
      expect(mockPublishAsync).not.toHaveBeenCalled();
    });

    it('preserves freshly fetched relay membership when editing metadata on a marked series', async () => {
      const newestTimestamp = Math.floor(Date.now() / 1000) + 2;
      mockNostrQuery.mockResolvedValueOnce([listEvent({
        created_at: newestTimestamp,
        tags: [
          ['d', 'my-series'],
          ['title', 'Old Name'],
          ['series', 'true'],
          ['a', `30000:${TEST_PUBKEY}:related`],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-2`],
        ],
      })]);
      mockPublishAsync.mockImplementationOnce(async (event) => ({ ...event, pubkey: TEST_PUBKEY, id: 'e'.repeat(64), sig: 's'.repeat(128) }));
      const { useCreateVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });

      await result.current.mutateAsync({
        id: 'my-series',
        name: 'New Name',
        videoCoordinates: [],
        // Stale caller snapshot only had ep-1; fresh relay revision has ep-1 + ep-2.
        members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
        sourceTags: [['d', 'my-series'], ['series', 'true']],
        playOrder: 'shuffle',
        isCollaborative: true,
        allowedCollaborators: [OTHER_PUBKEY],
      });

      const publishedTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(mockPublishAsync.mock.calls[0]?.[0].created_at).toBeGreaterThan(newestTimestamp);
      expect(mockPublishAsync.mock.calls[0]?.[0].expectedPubkey).toBe(TEST_PUBKEY);
      expect(publishedTags).toContainEqual(['title', 'New Name']);
      expect(publishedTags).toContainEqual(['playorder', 'manual']);
      expect(publishedTags).not.toContainEqual(['collaborative', 'true']);
      expect(publishedTags).toContainEqual(['a', `30000:${TEST_PUBKEY}:related`]);
      expect(publishedTags).toContainEqual(['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`]);
      expect(publishedTags).toContainEqual(['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-2`]);
    });
    it('rejects stale series metadata edits when the series is missing, deleted, or converted to an ordinary list', async () => {
      const { useCreateVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });

      // 1. Missing / deleted on relays
      mockNostrQuery.mockResolvedValueOnce([]);
      await expect(
        result.current.mutateAsync({
          id: 'gone-series',
          name: 'Renamed',
          videoCoordinates: [],
          members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
          sourceTags: [['d', 'gone-series'], ['series', 'true']],
        }),
      ).rejects.toThrow('Series no longer exists or is no longer a series');

      // 2. Deleted by kind-5 #a event
      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          created_at: 100,
          tags: [
            ['d', 'deleted-series'],
            ['title', 'Old'],
            ['series', 'true'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
          ],
        }),
        {
          id: '5'.repeat(64),
          pubkey: TEST_PUBKEY,
          kind: 5,
          created_at: 200,
          content: '',
          sig: '6'.repeat(128),
          tags: [['a', `30005:${TEST_PUBKEY}:deleted-series`]],
        },
      ]);
      await expect(
        result.current.mutateAsync({
          id: 'deleted-series',
          name: 'Renamed',
          videoCoordinates: [],
          members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
          sourceTags: [['d', 'deleted-series'], ['series', 'true']],
        }),
      ).rejects.toThrow('Series no longer exists or is no longer a series');

      // 3. Converted to an ordinary list on relays
      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          created_at: 300,
          tags: [
            ['d', 'converted-list'],
            ['title', 'Plain List'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
          ],
        }),
      ]);
      await expect(
        result.current.mutateAsync({
          id: 'converted-list',
          name: 'Renamed',
          videoCoordinates: [],
          members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
          sourceTags: [['d', 'converted-list'], ['series', 'true']],
        }),
      ).rejects.toThrow('Series no longer exists or is no longer a series');

      expect(mockPublishAsync).not.toHaveBeenCalled();
    });

    it('rejects stale series metadata edits when Discovery already observed a coordinate or event-ID deletion, but allows genuine newer recreations', async () => {
      const {
        markSeriesDeleted,
        markSeriesEventDeleted,
        resetDeletedSeriesForTests,
      } = await import('@/lib/seriesDiscoveryCache');
      resetDeletedSeriesForTests();
      const { useCreateVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });

      // Case 1: coordinate deleted at t=200; lagging relay returns older revision at t=100 without kind-5.
      markSeriesDeleted(`30005:${TEST_PUBKEY}:lagging-coord`, 200);
      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          id: '1'.repeat(64),
          created_at: 100,
          tags: [
            ['d', 'lagging-coord'],
            ['title', 'Old'],
            ['series', 'true'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
          ],
        }),
      ]);
      await expect(
        result.current.mutateAsync({
          id: 'lagging-coord',
          name: 'Renamed',
          videoCoordinates: [],
          members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
          sourceTags: [['d', 'lagging-coord'], ['series', 'true']],
        }),
      ).rejects.toThrow('Series no longer exists or is no longer a series');

      // Case 2: exact event ID deleted; lagging relay still serves that event ID.
      const deletedEventId = '2'.repeat(64);
      markSeriesEventDeleted(TEST_PUBKEY, deletedEventId);
      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          id: deletedEventId,
          created_at: 300,
          tags: [
            ['d', 'lagging-event'],
            ['title', 'Old'],
            ['series', 'true'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
          ],
        }),
      ]);
      await expect(
        result.current.mutateAsync({
          id: 'lagging-event',
          name: 'Renamed',
          videoCoordinates: [],
          members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
          sourceTags: [['d', 'lagging-event'], ['series', 'true']],
        }),
      ).rejects.toThrow('Series no longer exists or is no longer a series');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Case 3: genuine newer recreation (t=400 > deletedAt=200, new event ID) succeeds!
      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          id: '3'.repeat(64),
          created_at: 400,
          tags: [
            ['d', 'lagging-coord'],
            ['title', 'Recreated'],
            ['series', 'true'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
          ],
        }),
      ]);
      mockPublishAsync.mockImplementationOnce(async (template: { tags: string[][]; created_at?: number }) => (
        listEvent({
          id: '4'.repeat(64),
          created_at: template.created_at ?? 401,
          tags: template.tags,
        })
      ));
      await result.current.mutateAsync({
        id: 'lagging-coord',
        name: 'Recreated Renamed',
        videoCoordinates: [],
        members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
        sourceTags: [['d', 'lagging-coord'], ['series', 'true']],
      });
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);
      expect(mockPublishAsync).toHaveBeenCalledWith(expect.objectContaining({
        expectedPubkey: TEST_PUBKEY,
      }));
      mockPublishAsync.mockClear();

      // Case 4: after A@100 and C@300 are observed and C is deleted by ID, an unseen intermediate
      // predecessor B@200 returned by a lagging relay must be rejected, while D@400 succeeds!
      const { recordObservedSeriesRevision } = await import('@/lib/seriesDiscoveryCache');
      const revA = 'a'.repeat(64);
      const revB = 'b'.repeat(64);
      const revC = 'c'.repeat(64);
      const revD = 'd'.repeat(64);
      const predCoord = `30005:${TEST_PUBKEY}:predecessor-series`;
      recordObservedSeriesRevision(predCoord, TEST_PUBKEY, revA, 100);
      recordObservedSeriesRevision(predCoord, TEST_PUBKEY, revC, 300);
      markSeriesEventDeleted(TEST_PUBKEY, revC);

      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          id: revB,
          created_at: 200,
          tags: [
            ['d', 'predecessor-series'],
            ['title', 'Lagging Predecessor B'],
            ['series', 'true'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
          ],
        }),
      ]);
      await expect(
        result.current.mutateAsync({
          id: 'predecessor-series',
          name: 'Renamed From B',
          videoCoordinates: [],
          members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
          sourceTags: [['d', 'predecessor-series'], ['series', 'true']],
        }),
      ).rejects.toThrow('Series no longer exists or is no longer a series');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          id: revD,
          created_at: 400,
          tags: [
            ['d', 'predecessor-series'],
            ['title', 'Recreated D'],
            ['series', 'true'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
          ],
        }),
      ]);
      await result.current.mutateAsync({
        id: 'predecessor-series',
        name: 'Renamed D',
        videoCoordinates: [],
        members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
        sourceTags: [['d', 'predecessor-series'], ['series', 'true']],
      });
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);
      mockPublishAsync.mockClear();

      // Case 5 (no deletion): session observed a newer 2-episode revision at t=300; a lagging
      // relay returning an older 1-episode revision at t=200 must be rejected so metadata edits
      // cannot drop episodes or undo a newer conversion!
      const liveCoord = `30005:${TEST_PUBKEY}:lagging-live`;
      const newerTwoEpId = 'e'.repeat(64);
      const olderOneEpId = 'f'.repeat(64);
      recordObservedSeriesRevision(liveCoord, TEST_PUBKEY, newerTwoEpId, 300);

      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          id: olderOneEpId,
          created_at: 200,
          tags: [
            ['d', 'lagging-live'],
            ['title', 'Old 1-Ep'],
            ['series', 'true'],
            ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
          ],
        }),
      ]);
      await expect(
        result.current.mutateAsync({
          id: 'lagging-live',
          name: 'Renamed On Lagging Read',
          videoCoordinates: [],
          members: [
            { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` },
            { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-2` },
          ],
          sourceTags: [['d', 'lagging-live'], ['series', 'true']],
        }),
      ).rejects.toThrow('Series no longer exists or is no longer a series');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Case 6: generic writes (create, owner add, owner remove) cannot overwrite a newer observed
      // live series when relays return a lagging ordinary revision (t=200) or empty miss, while a
      // genuinely newer ordinary conversion (t=400) succeeds!
      const { useAddVideoToList, useRemoveVideoFromList } = await import('./useVideoLists');
      const addHook = renderHook(() => useAddVideoToList(), { wrapper: createWrapper() });
      const removeHook = renderHook(() => useRemoveVideoFromList(), { wrapper: createWrapper() });
      const guardCoord = `30005:${TEST_PUBKEY}:guarded-series`;
      recordObservedSeriesRevision(guardCoord, TEST_PUBKEY, '7'.repeat(64), 300, true);

      const laggingOrdinary = listEvent({
        id: '8'.repeat(64),
        created_at: 200,
        tags: [
          ['d', 'guarded-series'],
          ['title', 'Old Ordinary'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        ],
      });
      const newerConversion = listEvent({
        id: '9'.repeat(64),
        created_at: 400,
        tags: [
          ['d', 'guarded-series'],
          ['title', 'Converted Ordinary'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        ],
      });

      // Create with lagging ordinary revision -> rejected
      mockNostrQuery.mockResolvedValueOnce([laggingOrdinary]);
      await expect(
        result.current.mutateAsync({
          id: 'guarded-series',
          name: 'Clobber',
          videoCoordinates: [],
        }),
      ).rejects.toThrow('A series with this identifier already exists');
      // Create with unexplained empty miss -> rejected
      mockNostrQuery.mockResolvedValueOnce([]);
      await expect(
        result.current.mutateAsync({
          id: 'guarded-series',
          name: 'Clobber',
          videoCoordinates: [],
        }),
      ).rejects.toThrow('A series with this identifier already exists');
      // Owner add with lagging ordinary revision -> rejected
      mockNostrQuery.mockResolvedValueOnce([laggingOrdinary]);
      await expect(
        addHook.result.current.mutateAsync({
          listId: 'guarded-series',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-2`,
        }),
      ).rejects.toThrow('Cannot modify a series through generic lists');
      // Owner remove with lagging ordinary revision -> rejected
      mockNostrQuery.mockResolvedValueOnce([laggingOrdinary]);
      await expect(
        removeHook.result.current.mutateAsync({
          listId: 'guarded-series',
          ownerPubkey: TEST_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` },
        }),
      ).rejects.toThrow('Cannot modify a series through generic lists');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Positive control: genuinely newer ordinary conversion (t=400 > t=300) succeeds!
      mockNostrQuery.mockResolvedValueOnce([newerConversion]);
      await addHook.result.current.mutateAsync({
        listId: 'guarded-series',
        ownerPubkey: TEST_PUBKEY,
        videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-2`,
      });
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);
      mockPublishAsync.mockClear();

      // Case 7: owner collaborative read returns ordinary t=100, then participant read includes
      // owner's newer marked series at t=200 alongside collaborator's t=300 -> both owner add and
      // remove MUST reject without publishing unmarked tags!
      resetDeletedSeriesForTests();
      const oldCollabOwner = listEvent({
        id: '1'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'owner-recheck'],
          ['title', 'Old Collab'],
          ['collaborative', 'true'],
          ['collaborator', OTHER_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        ],
      });
      const ownerMarkedSeries200 = listEvent({
        id: '2'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 200,
        tags: [
          ['d', 'owner-recheck'],
          ['title', 'Now A Series'],
          ['series', 'true'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        ],
      });
      const collabOrdinary300 = listEvent({
        id: '3'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 300,
        tags: [
          ['d', 'owner-recheck'],
          ['title', 'Collab Update'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        ],
      });
      mockNostrQuery
        .mockResolvedValueOnce([oldCollabOwner])
        .mockResolvedValueOnce([ownerMarkedSeries200, collabOrdinary300]);
      await expect(
        addHook.result.current.mutateAsync({
          listId: 'owner-recheck',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-2`,
        }),
      ).rejects.toThrow('Cannot add videos to a series through generic lists');

      resetDeletedSeriesForTests();
      mockNostrQuery
        .mockResolvedValueOnce([oldCollabOwner])
        .mockResolvedValueOnce([ownerMarkedSeries200, collabOrdinary300]);
      await expect(
        removeHook.result.current.mutateAsync({
          listId: 'owner-recheck',
          ownerPubkey: TEST_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` },
        }),
      ).rejects.toThrow(/series through generic lists/);
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Case 8: warm signer video-lists cache holds a series at t=200 -> still rejects older
      // ordinary revisions (t=150) and empty misses, but allows a genuinely newer ordinary
      // conversion (t=400) returned by the fresh signer lookup!
      resetDeletedSeriesForTests();
      mockNostrQuery.mockReset();
      const warmQc = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      warmQc.setQueryData(['video-lists', TEST_PUBKEY], [{
        id: 'warm-converted',
        eventId: '4'.repeat(64),
        name: 'Warm Series',
        pubkey: TEST_PUBKEY,
        createdAt: 200,
        members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` }],
        memberCount: 1,
        videoCoordinates: [`${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        public: true,
        sourceTags: [['d', 'warm-converted'], ['series', 'true']],
      }]);
      const warmCreate = renderHook(() => useCreateVideoList(), {
        wrapper: ({ children }: { children: React.ReactNode }) =>
          React.createElement(QueryClientProvider, { client: warmQc }, children),
      });

      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          id: '5'.repeat(64),
          created_at: 150,
          tags: [['d', 'warm-converted'], ['title', 'Older Ordinary']],
        }),
      ]);
      await expect(
        warmCreate.result.current.mutateAsync({
          id: 'warm-converted',
          name: 'Plain',
          videoCoordinates: [],
        }),
      ).rejects.toThrow('A series with this identifier already exists');

      mockNostrQuery.mockResolvedValueOnce([]);
      await expect(
        warmCreate.result.current.mutateAsync({
          id: 'warm-converted',
          name: 'Plain',
          videoCoordinates: [],
        }),
      ).rejects.toThrow('A series with this identifier already exists');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      mockNostrQuery.mockResolvedValueOnce([
        listEvent({
          id: '6'.repeat(64),
          created_at: 400,
          tags: [['d', 'warm-converted'], ['title', 'Converted Ordinary']],
        }),
      ]);
      await warmCreate.result.current.mutateAsync({
        id: 'warm-converted',
        name: 'Updated Plain',
        videoCoordinates: [],
      });
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);
      mockPublishAsync.mockClear();

      // Case 9: lagging participant read returns an older owner copy (t=100, [one]) while the first
      // owner read returned t=300 ([one, two]) -> must retain [one, two] and never drop members!
      const owner300 = listEvent({
        id: 'a'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 300,
        tags: [
          ['d', 'lagging-part-owner'],
          ['title', 'Collab List'],
          ['collaborative', 'true'],
          ['collaborator', OTHER_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:one`],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:two`],
        ],
      });
      const owner100Lagging = listEvent({
        id: 'b'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'lagging-part-owner'],
          ['title', 'Collab List'],
          ['collaborative', 'true'],
          ['collaborator', OTHER_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:one`],
        ],
      });

      mockNostrQuery
        .mockResolvedValueOnce([owner300])
        .mockResolvedValueOnce([owner100Lagging]);
      await addHook.result.current.mutateAsync({
        listId: 'lagging-part-owner',
        ownerPubkey: TEST_PUBKEY,
        videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:three`,
      });
      const addedTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(addedTags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:one`,
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:two`,
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:three`,
      ]);

      mockPublishAsync.mockClear();
      mockNostrQuery
        .mockResolvedValueOnce([owner300])
        .mockResolvedValueOnce([owner100Lagging]);
      await removeHook.result.current.mutateAsync({
        listId: 'lagging-part-owner',
        ownerPubkey: TEST_PUBKEY,
        videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:one` },
      });
      const removedTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(removedTags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:two`,
      ]);
      mockPublishAsync.mockClear();

      // Case 10: collaborator add & remove reconcile a newer signer revision (t=400, [one, two, four])
      // returned by the signer guard read instead of dropping four!
      const collabOwner300 = listEvent({
        id: '1'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 300,
        tags: [
          ['d', 'collab-reconcile'],
          ['title', 'Shared'],
          ['collaborative', 'true'],
          ['collaborator', TEST_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`],
        ],
      });
      const signer400 = listEvent({
        id: '2'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 400,
        tags: [
          ['d', 'collab-reconcile'],
          ['title', 'Shared'],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:four`],
        ],
      });

      mockNostrQuery
        .mockResolvedValueOnce([collabOwner300])
        .mockResolvedValueOnce([collabOwner300])
        .mockResolvedValueOnce([signer400]);
      await addHook.result.current.mutateAsync({
        listId: 'collab-reconcile',
        ownerPubkey: OTHER_PUBKEY,
        videoCoordinate: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:three`,
      });
      const collabAdded = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(collabAdded.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`,
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`,
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:four`,
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:three`,
      ]);
      expect(collabAdded).toContainEqual(['collaborative', 'true']);

      mockPublishAsync.mockClear();
      mockNostrQuery
        .mockResolvedValueOnce([collabOwner300])
        .mockResolvedValueOnce([collabOwner300])
        .mockResolvedValueOnce([signer400]);
      await removeHook.result.current.mutateAsync({
        listId: 'collab-reconcile',
        ownerPubkey: OTHER_PUBKEY,
        videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one` },
      });
      const collabRemoved = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(collabRemoved.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`,
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:four`,
      ]);

      // Case 11: owner deletion learned during the participant read aborts add and remove!
      mockPublishAsync.mockClear();
      const deletedMidwayId = 'c'.repeat(64);
      const ownerDeletedMidway = listEvent({
        id: deletedMidwayId,
        pubkey: TEST_PUBKEY,
        created_at: 300,
        tags: [
          ['d', 'deleted-midway'],
          ['title', 'Collab Soon Deleted'],
          ['collaborative', 'true'],
          ['collaborator', OTHER_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:one`],
        ],
      });
      mockNostrQuery
        .mockResolvedValueOnce([ownerDeletedMidway])
        .mockImplementationOnce(async () => {
          // Simulate cachedNostr learning the owner's event-ID deletion during the participant read.
          markSeriesEventDeleted(TEST_PUBKEY, deletedMidwayId);
          return [];
        });
      await expect(
        removeHook.result.current.mutateAsync({
          listId: 'deleted-midway',
          ownerPubkey: TEST_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:one` },
        }),
      ).rejects.toThrow('List not found');

      resetDeletedSeriesForTests();
      mockNostrQuery
        .mockResolvedValueOnce([ownerDeletedMidway])
        .mockImplementationOnce(async () => {
          markSeriesDeleted(`30005:${TEST_PUBKEY}:deleted-midway`, 500);
          return [];
        });
      await expect(
        addHook.result.current.mutateAsync({
          listId: 'deleted-midway',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:two`,
        }),
      ).rejects.toThrow('List not found');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Case 12: signer's earlier collaborator revision (t=300, containing deletedOnly) is deleted
      // by event ID or address during the final signer read -> both add and remove recompute from
      // surviving owner revision (t=200, [one, two]) and NEVER republish deletedOnly!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const collabOwner200 = listEvent({
        id: '1'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 200,
        tags: [
          ['d', 'collab-del-edit'],
          ['title', 'Shared'],
          ['collaborative', 'true'],
          ['collaborator', TEST_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`],
        ],
      });
      const signerEdit300Id = '2'.repeat(64);
      const signerEdit300 = listEvent({
        id: signerEdit300Id,
        pubkey: TEST_PUBKEY,
        created_at: 300,
        tags: [
          ['d', 'collab-del-edit'],
          ['title', 'Shared'],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:deletedOnly`],
        ],
      });

      // Add with signer event-ID deletion learned during signer read
      mockNostrQuery
        .mockResolvedValueOnce([collabOwner200])
        .mockResolvedValueOnce([collabOwner200, signerEdit300])
        .mockImplementationOnce(async () => {
          markSeriesEventDeleted(TEST_PUBKEY, signerEdit300Id);
          return [];
        });
      await addHook.result.current.mutateAsync({
        listId: 'collab-del-edit',
        ownerPubkey: OTHER_PUBKEY,
        videoCoordinate: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:three`,
      });
      const addedAfterDel = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags
        .filter((t) => t[0] === 'a')
        .map((t) => t[1]);
      expect(addedAfterDel).toEqual([
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`,
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`,
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:three`,
      ]);

      // Remove with signer address deletion learned during signer read
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      mockNostrQuery
        .mockResolvedValueOnce([collabOwner200])
        .mockResolvedValueOnce([collabOwner200, signerEdit300])
        .mockImplementationOnce(async () => {
          markSeriesDeleted(`30005:${TEST_PUBKEY}:collab-del-edit`, 400);
          return [];
        });
      await removeHook.result.current.mutateAsync({
        listId: 'collab-del-edit',
        ownerPubkey: OTHER_PUBKEY,
        videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one` },
      });
      const removedAfterDel = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags
        .filter((t) => t[0] === 'a')
        .map((t) => t[1]);
      expect(removedAfterDel).toEqual([
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`,
      ]);

      // Case 13 (through real createCachedNostr): relay already removed signer's edit 300 (returns []
      // on final signer read) while holding its kind-5 deletion, AND another allowed collaborator owns
      // a marked series at t=250 with the same d-tag -> neither deletedOnly nor the collaborator's
      // marked series is ever promoted or published!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const { createCachedNostr } = await import('@/lib/cachedNostr');
      const thirdCollab = 'd'.repeat(64);
      const owner200WithTwoCollabs = listEvent({
        id: '1'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 200,
        tags: [
          ['d', 'collab-cached-del'],
          ['title', 'Shared'],
          ['collaborative', 'true'],
          ['collaborator', TEST_PUBKEY],
          ['collaborator', thirdCollab],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`],
        ],
      });
      const thirdCollabSeries250 = listEvent({
        id: '4'.repeat(64),
        pubkey: thirdCollab,
        created_at: 250,
        tags: [
          ['d', 'collab-cached-del'],
          ['title', 'Other Creator Series'],
          ['series', 'true'],
          ['a', `${SHORT_VIDEO_KIND}:${thirdCollab}:foreign-ep`],
        ],
      });
      const signerEdit300CachedId = '5'.repeat(64);
      const signerEdit300Cached = listEvent({
        id: signerEdit300CachedId,
        pubkey: TEST_PUBKEY,
        created_at: 300,
        tags: [
          ['d', 'collab-cached-del'],
          ['title', 'Shared'],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:deletedOnly`],
        ],
      });
      const signerDelEvent = {
        id: '6'.repeat(64),
        pubkey: TEST_PUBKEY,
        kind: 5,
        created_at: 350,
        content: '',
        sig: '9'.repeat(128),
        tags: [['e', signerEdit300CachedId]],
      };
      let signerQueryCount = 0;
      const cachedClient = createCachedNostr({
        query: async (
          filters,
          _opts?: { signal?: AbortSignal; relays?: string[]; requireComplete?: boolean },
        ) => {
          if (filters.some((f) => f.kinds?.includes(5))) {
            return [signerDelEvent];
          }
          const authors = filters[0]?.authors ?? [];
          if (authors.length === 1 && authors[0] === OTHER_PUBKEY) {
            return [owner200WithTwoCollabs];
          }
          if (authors.length > 1) {
            return [owner200WithTwoCollabs, thirdCollabSeries250, signerEdit300Cached];
          }
          if (authors.length === 1 && authors[0] === TEST_PUBKEY) {
            signerQueryCount += 1;
            // Relay has already removed the deleted signer edit -> returns []!
            return [];
          }
          return [];
        },
        event: async () => {},
      });
      mockNostrQuery.mockImplementation((filters, opts) => cachedClient.query(filters, opts));

      await addHook.result.current.mutateAsync({
        listId: 'collab-cached-del',
        ownerPubkey: OTHER_PUBKEY,
        videoCoordinate: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:three`,
      });
      expect(signerQueryCount).toBe(1);
      const cachedAddTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(cachedAddTags.some((t) => t[0] === 'series')).toBe(false);
      expect(cachedAddTags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`,
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`,
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:three`,
      ]);

      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      await removeHook.result.current.mutateAsync({
        listId: 'collab-cached-del',
        ownerPubkey: OTHER_PUBKEY,
        videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one` },
      });
      const cachedRemoveTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(cachedRemoveTags.some((t) => t[0] === 'series')).toBe(false);
      expect(cachedRemoveTags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`,
      ]);

      // Case 14: Through the real cached client, owner returns on Read 1, then on Read 2
      // (participant read) the relay returns ONLY the collaborator copy while the owner
      // issued an address-only kind-5 deletion -> BOTH add and remove abort with 0 publications!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const ownerCoord = `30005:${OTHER_PUBKEY}:owner-addr-del`;
      const owner100AddrDel = listEvent({
        id: '1'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'owner-addr-del'],
          ['title', 'Owner Collab 100'],
          ['collaborative', 'true'],
          ['collaborator', TEST_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
        ],
      });
      const collab200AddrDel = listEvent({
        id: '2'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 200,
        tags: [
          ['d', 'owner-addr-del'],
          ['title', 'Collab Copy 200'],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
        ],
      });
      const ownerAddrOnlyDeletion: NostrEvent = {
        id: '9'.repeat(64),
        pubkey: OTHER_PUBKEY,
        kind: 5,
        created_at: 300,
        content: '',
        sig: 's'.repeat(128),
        tags: [['a', ownerCoord]],
      };
      const makeAddrDelClient = () => {
        let sawParticipantRead = false;
        return createCachedNostr({
          query: async (
            filters,
            _opts?: { signal?: AbortSignal; relays?: string[]; requireComplete?: boolean },
          ) => {
            if (filters.some((f) => f.kinds?.includes(5))) {
              if (!sawParticipantRead) return [];
              const authors = filters.flatMap((f) => f.authors ?? []);
              const aTargets = filters.flatMap((f) => f['#a'] ?? []);
              return authors.includes(OTHER_PUBKEY) && aTargets.includes(ownerCoord)
                ? [ownerAddrOnlyDeletion]
                : [];
            }
            const authors = filters[0]?.authors ?? [];
            if (authors.length === 1 && authors[0] === OTHER_PUBKEY) {
              return [owner100AddrDel];
            }
            if (authors.length > 1) {
              sawParticipantRead = true;
              // Partially populated participant response: only collaborator survives on relay.
              return [collab200AddrDel];
            }
            return [];
          },
          event: async () => {},
        });
      };

      const addrDelClient1 = makeAddrDelClient();
      mockNostrQuery.mockImplementation((filters, opts) => addrDelClient1.query(filters, opts));
      await expect(
        addHook.result.current.mutateAsync({
          listId: 'owner-addr-del',
          ownerPubkey: OTHER_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`,
        }),
      ).rejects.toThrow(/List not found|deleted/i);
      expect(mockPublishAsync).not.toHaveBeenCalled();

      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const addrDelClient2 = makeAddrDelClient();
      mockNostrQuery.mockImplementation((filters, opts) => addrDelClient2.query(filters, opts));
      await expect(
        removeHook.result.current.mutateAsync({
          listId: 'owner-addr-del',
          ownerPubkey: OTHER_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one` },
        }),
      ).rejects.toThrow(/List not found|deleted/i);
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Case 15: Owner revision 150 adds a second collaborator during the participant read, and
      // the owner's address deletion becomes available during that follow-up read -> BOTH add
      // and remove include the owner in the follow-up read, learn the deletion, and abort!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const extraCollabPubkey = 'd'.repeat(64);
      const lateDelCoord = `30005:${OTHER_PUBKEY}:owner-followup-del`;
      const owner100Initial = listEvent({
        id: '1'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'owner-followup-del'],
          ['title', 'Owner 100'],
          ['collaborative', 'true'],
          ['collaborator', TEST_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
        ],
      });
      const owner150AddsExtra = listEvent({
        id: '2'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 150,
        tags: [
          ['d', 'owner-followup-del'],
          ['title', 'Owner 150'],
          ['collaborative', 'true'],
          ['collaborator', TEST_PUBKEY],
          ['collaborator', extraCollabPubkey],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one`],
        ],
      });
      const lateOwnerAddrDeletion: NostrEvent = {
        id: '9'.repeat(64),
        pubkey: OTHER_PUBKEY,
        kind: 5,
        created_at: 300,
        content: '',
        sig: 's'.repeat(128),
        tags: [['a', lateDelCoord]],
      };
      const makeFollowupDelClient = () => {
        let sawFollowupRead = false;
        return createCachedNostr({
          query: async (
            filters,
            _opts?: { signal?: AbortSignal; relays?: string[]; requireComplete?: boolean },
          ) => {
            if (filters.some((f) => f.kinds?.includes(5))) {
              if (!sawFollowupRead) return [];
              const authors = filters.flatMap((f) => f.authors ?? []);
              const aTargets = filters.flatMap((f) => f['#a'] ?? []);
              return authors.includes(OTHER_PUBKEY) && aTargets.includes(lateDelCoord)
                ? [lateOwnerAddrDeletion]
                : [];
            }
            const authors = filters[0]?.authors ?? [];
            if (authors.includes(extraCollabPubkey)) {
              sawFollowupRead = true;
              return [];
            }
            if (authors.includes(TEST_PUBKEY)) {
              return [owner150AddsExtra];
            }
            return [owner100Initial];
          },
          event: async () => {},
        });
      };

      const followupDelClient1 = makeFollowupDelClient();
      mockNostrQuery.mockImplementation((filters, opts) => followupDelClient1.query(filters, opts));
      await expect(
        addHook.result.current.mutateAsync({
          listId: 'owner-followup-del',
          ownerPubkey: OTHER_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:two`,
        }),
      ).rejects.toThrow(/List not found|deleted/i);
      expect(mockPublishAsync).not.toHaveBeenCalled();

      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const followupDelClient2 = makeFollowupDelClient();
      mockNostrQuery.mockImplementation((filters, opts) => followupDelClient2.query(filters, opts));
      await expect(
        removeHook.result.current.mutateAsync({
          listId: 'owner-followup-del',
          ownerPubkey: OTHER_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:one` },
        }),
      ).rejects.toThrow(/List not found|deleted/i);
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Case 16: Metadata rename via useCreateVideoList on an existing collaborative list must
      // strictly reconcile winning collaborator membership (preserving collaborator's newer queue)
      // and abort with 0 publications if participant reconciliation fails!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const collabOwnerRev = listEvent({
        id: '1'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'collab-rename'],
          ['title', 'Old Title'],
          ['collaborative', 'true'],
          ['collaborator', OTHER_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:old-clip`],
        ],
      });
      const collabNewerQueue = listEvent({
        id: '2'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 200,
        tags: [
          ['d', 'collab-rename'],
          ['title', 'Old Title'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:new-clip`],
        ],
      });
      const createHook = renderHook(() => useCreateVideoList(), { wrapper: createWrapper() });

      // Subcase A: delayed collaborator edit exists -> rename publishes new title WITH new-clip!
      mockNostrQuery.mockImplementation(async (filters: Array<{ authors?: string[] }>) => {
        if (filters[0]?.authors?.includes(OTHER_PUBKEY)) {
          return [collabOwnerRev, collabNewerQueue];
        }
        return [collabOwnerRev];
      });
      await createHook.result.current.mutateAsync({
        id: 'collab-rename',
        name: 'Renamed Title',
        videoCoordinates: [],
        members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:old-clip` }],
        isCollaborative: true,
        allowedCollaborators: [OTHER_PUBKEY],
      });
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);
      const renamedTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(renamedTags).toContainEqual(['title', 'Renamed Title']);
      expect(renamedTags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:new-clip`,
      ]);

      // Subcase B: participant reconciliation fails -> rename rejects with 0 publications!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      mockNostrQuery.mockImplementation(async (filters: Array<{ authors?: string[] }>) => {
        if (filters[0]?.authors?.includes(OTHER_PUBKEY)) {
          throw new Error('Relay ended the read before sending all stored events');
        }
        return [collabOwnerRev];
      });
      await expect(
        createHook.result.current.mutateAsync({
          id: 'collab-rename',
          name: 'Should Fail Rename',
          videoCoordinates: [],
          members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:old-clip` }],
          isCollaborative: true,
          allowedCollaborators: [OTHER_PUBKEY],
        }),
      ).rejects.toThrow('Relay ended the read before sending all stored events');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Case 17: Relay split across lookup relays + regression guard + collaborator settings
      // preservation + create-and-add collision rejection.
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const collabB = 'c'.repeat(64);
      const { getEventLookupRelayUrls } = await import('@/config/relays');
      const { NPool } = await import('@nostrify/nostrify');
      const lookupRelays = getEventLookupRelayUrls({ configuredRelayUrls: ['wss://relay.divine.video'] });
      const nosLol = 'wss://nos.lol';
      expect(lookupRelays).toContain(nosLol);

      // Subcase A: Collaborator's newer queue lives ONLY on wss://nos.lol (5th lookup relay) ->
      // passing relays: lookupRelays preserves new-clip instead of reverting to old-clip!
      const splitPool = new NPool({
        open: (url) => ({
          query: async () => [],
          event: async () => {},
          async *req(filters) {
            const isDeletion = filters.some((f) => f.kinds?.includes(5));
            const authors = filters[0]?.authors ?? [];
            if (!isDeletion) {
              if (url === nosLol && authors.includes(OTHER_PUBKEY)) {
                yield ['EVENT', 'sub', collabNewerQueue];
              } else if (authors.includes(TEST_PUBKEY)) {
                yield ['EVENT', 'sub', collabOwnerRev];
              }
            }
            yield ['EOSE', 'sub'];
          },
          close: async () => {},
        }),
        reqRouter: buildReqRouter({ relayUrl: 'wss://relay.divine.video', relayUrls: ['wss://relay.divine.video'] }),
        eventRouter: buildEventRouter({ relayUrl: 'wss://relay.divine.video', relayUrls: ['wss://relay.divine.video'] }),
      });
      const splitCached = createCachedNostr(splitPool, {
        getReadRoutes: buildReqRouter({ relayUrl: 'wss://relay.divine.video', relayUrls: ['wss://relay.divine.video'] }),
      });
      mockNostrQuery.mockImplementation((filters, opts) => splitCached.query(filters, opts));

      await createHook.result.current.mutateAsync({
        mode: 'edit',
        id: 'collab-rename',
        name: 'Split Relay Rename',
        videoCoordinates: [],
        members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:new-clip` }],
        relays: lookupRelays,
        editBase: {
          ownerCreatedAt: 100,
          ownerEventId: collabOwnerRev.id,
          contentCreatedAt: 200,
          contentEventId: collabNewerQueue.id,
          contentPubkey: OTHER_PUBKEY,
          isCollaborative: true,
          allowedCollaborators: [OTHER_PUBKEY],
        },
      });
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);
      const splitTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(splitTags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:new-clip`,
      ]);
      await splitPool.close();

      // Subcase B: Regression guard rejects unexplained regression behind live editBase participant!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      mockNostrQuery.mockResolvedValue([collabOwnerRev]);
      await expect(
        createHook.result.current.mutateAsync({
          mode: 'edit',
          id: 'collab-rename',
          name: 'Regressed Rename',
          videoCoordinates: [],
          members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:new-clip` }],
          editBase: {
            ownerCreatedAt: 100,
            ownerEventId: collabOwnerRev.id,
            contentCreatedAt: 200,
            contentEventId: collabNewerQueue.id,
            contentPubkey: OTHER_PUBKEY,
            isCollaborative: true,
            allowedCollaborators: [OTHER_PUBKEY],
          },
        }),
      ).rejects.toThrow('Could not reconcile list to the latest collaborator revision');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Subcase C: Collaborator replaced [OTHER_PUBKEY -> collabB] while dialog was open ->
      // rename preserves collabB AND collabB's videos (never restoring OTHER_PUBKEY)!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const ownerReplacedCollab = listEvent({
        id: '3'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 150,
        tags: [
          ['d', 'collab-rename'],
          ['title', 'Old Title'],
          ['collaborative', 'true'],
          ['collaborator', collabB],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:old-clip`],
        ],
      });
      const collabBQueue = listEvent({
        id: '4'.repeat(64),
        pubkey: collabB,
        created_at: 250,
        tags: [
          ['d', 'collab-rename'],
          ['title', 'Old Title'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:b-clip`],
        ],
      });
      mockNostrQuery.mockImplementation(async (filters: Array<{ authors?: string[] }>) => {
        if (filters[0]?.authors?.includes(collabB)) {
          return [ownerReplacedCollab, collabBQueue];
        }
        return [ownerReplacedCollab];
      });
      await createHook.result.current.mutateAsync({
        mode: 'edit',
        id: 'collab-rename',
        name: 'Renamed After Replacement',
        videoCoordinates: [],
        members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:old-clip` }],
        editBase: {
          ownerCreatedAt: 100,
          ownerEventId: collabOwnerRev.id,
          contentCreatedAt: 100,
          contentEventId: collabOwnerRev.id,
          contentPubkey: TEST_PUBKEY,
          isCollaborative: true,
          allowedCollaborators: [OTHER_PUBKEY],
        },
      });
      const replacedTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(replacedTags).toContainEqual(['title', 'Renamed After Replacement']);
      expect(replacedTags).toContainEqual(['collaborative', 'true']);
      expect(replacedTags.filter((t) => t[0] === 'collaborator').map((t) => t[1])).toEqual([collabB]);
      expect(replacedTags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:b-clip`,
      ]);

      // Subcase D: Collaboration turned OFF while dialog was open -> rename preserves non-collaborative!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const ownerTurnedOffCollab = listEvent({
        id: '5'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 180,
        tags: [
          ['d', 'collab-rename'],
          ['title', 'Old Title'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:owner-only`],
        ],
      });
      mockNostrQuery.mockResolvedValue([ownerTurnedOffCollab]);
      await createHook.result.current.mutateAsync({
        mode: 'edit',
        id: 'collab-rename',
        name: 'Renamed After Collab Off',
        videoCoordinates: [],
        members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:old-clip` }],
        editBase: {
          ownerCreatedAt: 100,
          ownerEventId: collabOwnerRev.id,
          contentCreatedAt: 100,
          contentEventId: collabOwnerRev.id,
          contentPubkey: TEST_PUBKEY,
          isCollaborative: true,
          allowedCollaborators: [OTHER_PUBKEY],
        },
      });
      const offTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(offTags).toContainEqual(['title', 'Renamed After Collab Off']);
      expect(offTags.some((t) => t[0] === 'collaborative')).toBe(false);
      expect(offTags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:owner-only`,
      ]);

      // Subcase E: Create-and-add with an ID colliding with an existing collaborative list rejects
      // cleanly with 0 publications so existing list & collaboration stay intact!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      mockNostrQuery.mockResolvedValue([collabOwnerRev]);
      await expect(
        createHook.result.current.mutateAsync({
          mode: 'create',
          id: 'collab-rename',
          name: 'Collab Rename',
          videoCoordinates: [`${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:requested-vid`],
        }),
      ).rejects.toThrow('A list with this identifier already exists');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Case 18: Cover all four remaining data-loss cases:
      // (A) Create-and-add rejects an ordinary list on the 5th lookup relay AND unexplained empty
      //     relay misses against a live cached/observed ordinary list.
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const ordinaryOnFifth = listEvent({
        id: '6'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'fifth-relay-list'],
          ['title', 'Fifth Relay List'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:existing-clip`],
        ],
      });
      const fifthPool = new NPool({
        open: (url) => ({
          query: async () => [],
          event: async () => {},
          async *req(filters) {
            const isDeletion = filters.some((f) => f.kinds?.includes(5));
            if (!isDeletion && url === nosLol) {
              yield ['EVENT', 'sub', ordinaryOnFifth];
            }
            yield ['EOSE', 'sub'];
          },
          close: async () => {},
        }),
        reqRouter: buildReqRouter({ relayUrl: 'wss://relay.divine.video', relayUrls: ['wss://relay.divine.video'] }),
        eventRouter: buildEventRouter({ relayUrl: 'wss://relay.divine.video', relayUrls: ['wss://relay.divine.video'] }),
      });
      const fifthCached = createCachedNostr(fifthPool, {
        getReadRoutes: buildReqRouter({ relayUrl: 'wss://relay.divine.video', relayUrls: ['wss://relay.divine.video'] }),
      });
      mockNostrQuery.mockImplementation((filters, opts) => fifthCached.query(filters, opts));

      await expect(
        createHook.result.current.mutateAsync({
          mode: 'create',
          id: 'fifth-relay-list',
          name: 'Fifth Relay List',
          videoCoordinates: [`${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:new-vid`],
          relays: lookupRelays,
        }),
      ).rejects.toThrow('A list with this identifier already exists');
      expect(mockPublishAsync).not.toHaveBeenCalled();
      await fifthPool.close();

      // Unexplained empty relay miss after observing live ordinary list -> still rejects!
      mockNostrQuery.mockResolvedValueOnce([]);
      await expect(
        createHook.result.current.mutateAsync({
          mode: 'create',
          id: 'fifth-relay-list',
          name: 'Fifth Relay List',
          videoCoordinates: [`${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:new-vid`],
        }),
      ).rejects.toThrow('A list with this identifier already exists');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // (B) Rename where Read 1 returns owner 200 (2 clips + replacement collaborator B) and
      //     subsequent reads return lagging owner 100 -> preserves owner 200 + collabB + B's queue!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const owner100Old = listEvent({
        id: '1'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'double-read-rename'],
          ['title', 'Old 100'],
          ['collaborative', 'true'],
          ['collaborator', OTHER_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-1`],
        ],
      });
      const owner200New = listEvent({
        id: '2'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 200,
        tags: [
          ['d', 'double-read-rename'],
          ['title', 'New 200'],
          ['collaborative', 'true'],
          ['collaborator', collabB],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-1`],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-2`],
        ],
      });
      let ownerReadCount = 0;
      mockNostrQuery.mockImplementation(async (filters: Array<{ authors?: string[] }>) => {
        const authors = filters[0]?.authors ?? [];
        if (authors.length === 1 && authors[0] === TEST_PUBKEY) {
          ownerReadCount += 1;
          return ownerReadCount === 1 ? [owner200New] : [owner100Old];
        }
        return [owner100Old];
      });
      await createHook.result.current.mutateAsync({
        mode: 'edit',
        id: 'double-read-rename',
        name: 'Renamed Safely',
        videoCoordinates: [],
        members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-1` }],
        editBase: {
          ownerCreatedAt: 100,
          ownerEventId: owner100Old.id,
          contentCreatedAt: 100,
          contentEventId: owner100Old.id,
          contentPubkey: TEST_PUBKEY,
          isCollaborative: true,
          allowedCollaborators: [OTHER_PUBKEY],
        },
      });
      const doubleReadTags = (mockPublishAsync.mock.calls[0]?.[0] as { tags: string[][] }).tags;
      expect(doubleReadTags).toContainEqual(['title', 'Renamed Safely']);
      expect(doubleReadTags.filter((t) => t[0] === 'collaborator').map((t) => t[1])).toEqual([collabB]);
      expect(doubleReadTags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-1`,
        `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-2`,
      ]);

      // (C) Removal rejects unexplained regression behind displayed owner (2 clips -> lagging 1 clip)
      //     AND behind a missing still-authorized participant revision, with 0 publications!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const ownerTwoClips = listEvent({
        id: '7'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 200,
        tags: [
          ['d', 'remove-regress'],
          ['title', 'Two Clips'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-1`],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-2`],
        ],
      });
      const ownerLaggingOneClip = listEvent({
        id: '8'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'remove-regress'],
          ['title', 'One Clip'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-1`],
        ],
      });
      mockNostrQuery.mockResolvedValue([ownerLaggingOneClip]);
      await expect(
        removeHook.result.current.mutateAsync({
          listId: 'remove-regress',
          ownerPubkey: TEST_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-1` },
          editBase: {
            ownerCreatedAt: 200,
            ownerEventId: ownerTwoClips.id,
            contentCreatedAt: 200,
            contentEventId: ownerTwoClips.id,
            contentPubkey: TEST_PUBKEY,
            isCollaborative: false,
          },
        }),
      ).rejects.toThrow('Could not reconcile list to the latest owner revision');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Missing still-authorized participant revision on removal -> also rejects with 0 publications!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      mockNostrQuery.mockResolvedValue([collabOwnerRev]);
      await expect(
        removeHook.result.current.mutateAsync({
          listId: 'collab-rename',
          ownerPubkey: TEST_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:old-clip` },
          editBase: {
            ownerCreatedAt: 100,
            ownerEventId: collabOwnerRev.id,
            contentCreatedAt: 200,
            contentEventId: collabNewerQueue.id,
            contentPubkey: OTHER_PUBKEY,
            isCollaborative: true,
            allowedCollaborators: [OTHER_PUBKEY],
          },
        }),
      ).rejects.toThrow('Could not reconcile list to the latest collaborator revision');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // (D) Disabling collaboration while another device replaced collaborator A with B rejects
      //     instead of silently dropping B!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      mockNostrQuery.mockImplementation(async (filters: Array<{ authors?: string[] }>) => {
        if (filters[0]?.authors?.includes(collabB)) {
          return [ownerReplacedCollab, collabBQueue];
        }
        return [ownerReplacedCollab];
      });
      await expect(
        createHook.result.current.mutateAsync({
          mode: 'edit',
          id: 'collab-rename',
          name: 'Try Disable Collab',
          videoCoordinates: [],
          members: [{ type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:old-clip` }],
          isCollaborative: false,
          allowedCollaborators: undefined,
          editBase: {
            ownerCreatedAt: 100,
            ownerEventId: collabOwnerRev.id,
            contentCreatedAt: 100,
            contentEventId: collabOwnerRev.id,
            contentPubkey: TEST_PUBKEY,
            isCollaborative: true,
            allowedCollaborators: [OTHER_PUBKEY],
          },
        }),
      ).rejects.toThrow('Collaboration settings changed while editing; reload and try again');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Case 19:
      // (A) Add with owner-only editBase (AddToListDialog payload) rejects missing or lagging
      //     observed collaborator revision, while allowing deletion and revocation controls.
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const collabAddOwner100 = listEvent({
        id: '1'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'obs-collab-add'],
          ['title', 'Shared'],
          ['collaborative', 'true'],
          ['collaborator', OTHER_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-a`],
        ],
      });
      const collabAddLagging150 = listEvent({
        id: '2'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 150,
        tags: [
          ['d', 'obs-collab-add'],
          ['title', 'Shared'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-a`],
        ],
      });
      const collabAdd200 = listEvent({
        id: '3'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 200,
        tags: [
          ['d', 'obs-collab-add'],
          ['title', 'Shared'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-a`],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-b`],
        ],
      });
      recordObservedSeriesRevision(
        `30005:${OTHER_PUBKEY}:obs-collab-add`,
        OTHER_PUBKEY,
        collabAdd200.id,
        collabAdd200.created_at,
        false,
      );
      const dialogOwnerOnlyBase = {
        ownerCreatedAt: 100,
        ownerEventId: collabAddOwner100.id,
        contentCreatedAt: 100,
        contentEventId: collabAddOwner100.id,
        contentPubkey: TEST_PUBKEY,
        isCollaborative: true,
        allowedCollaborators: [OTHER_PUBKEY],
      };

      // Missing participant -> rejects with 0 publications!
      mockNostrQuery.mockResolvedValue([collabAddOwner100]);
      await expect(
        addHook.result.current.mutateAsync({
          listId: 'obs-collab-add',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-c`,
          editBase: dialogOwnerOnlyBase,
        }),
      ).rejects.toThrow('Could not reconcile list to the latest collaborator revision');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Lagging participant (t=150 < observed t=200) -> rejects with 0 publications!
      mockNostrQuery.mockImplementation(async (filters: Array<{ authors?: string[] }>) => (
        filters[0]?.authors?.includes(OTHER_PUBKEY)
          ? [collabAddOwner100, collabAddLagging150]
          : [collabAddOwner100]
      ));
      await expect(
        addHook.result.current.mutateAsync({
          listId: 'obs-collab-add',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-c`,
          editBase: dialogOwnerOnlyBase,
        }),
      ).rejects.toThrow('Could not reconcile list to the latest collaborator revision');
      expect(mockPublishAsync).not.toHaveBeenCalled();

      // Control 1 (deletion): collaborator revision 200 deleted -> add succeeds on owner 100!
      markSeriesEventDeleted(OTHER_PUBKEY, collabAdd200.id);
      mockNostrQuery.mockResolvedValue([collabAddOwner100]);
      await addHook.result.current.mutateAsync({
        listId: 'obs-collab-add',
        ownerPubkey: TEST_PUBKEY,
        videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-c`,
        editBase: dialogOwnerOnlyBase,
      });
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);

      // Control 2 (revocation): owner revoked collaborator -> add succeeds even with live collab 200!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      recordObservedSeriesRevision(
        `30005:${OTHER_PUBKEY}:obs-collab-add`,
        OTHER_PUBKEY,
        collabAdd200.id,
        collabAdd200.created_at,
        false,
      );
      const ownerRevoked120 = listEvent({
        id: '4'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 120,
        tags: [
          ['d', 'obs-collab-add'],
          ['title', 'Shared'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-a`],
        ],
      });
      mockNostrQuery.mockResolvedValue([ownerRevoked120]);
      await addHook.result.current.mutateAsync({
        listId: 'obs-collab-add',
        ownerPubkey: TEST_PUBKEY,
        videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-c`,
        editBase: dialogOwnerOnlyBase,
      });
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);

      // (B) Successive membership writes record the acknowledged revision so a stale second read
      //     (still returning t=100 after adding B at t=400) stops before erasing B!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const seqOwner100 = listEvent({
        id: '1'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'seq-writes'],
          ['title', 'Sequential'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-a`],
        ],
      });
      mockNostrQuery.mockResolvedValue([seqOwner100]);
      mockPublishAsync.mockResolvedValueOnce({
        id: '5'.repeat(64),
        kind: 30005,
        pubkey: TEST_PUBKEY,
        tags: [],
        content: '',
        sig: 's'.repeat(128),
        created_at: 400,
      });
      await addHook.result.current.mutateAsync({
        listId: 'seq-writes',
        ownerPubkey: TEST_PUBKEY,
        videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-b`,
      });
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);

      // Second write sees lagging relay still serving t=100 -> must abort before publishing [A, C]!
      await expect(
        addHook.result.current.mutateAsync({
          listId: 'seq-writes',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-c`,
        }),
      ).rejects.toThrow('Could not reconcile list to the latest owner revision');
      expect(mockPublishAsync).toHaveBeenCalledTimes(1);

      // (C) Delayed acknowledgement after rename caches signed created_at (400) and eventId (not
      //     wall clock 401), so a subsequent removal against the signed rename succeeds!
      resetDeletedSeriesForTests();
      mockPublishAsync.mockClear();
      const renameBase100 = listEvent({
        id: '1'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'delayed-ack-rename'],
          ['title', 'Before Rename'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-a`],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-b`],
        ],
      });
      const signedRename400 = listEvent({
        id: '6'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 400,
        tags: [
          ['d', 'delayed-ack-rename'],
          ['title', 'After Rename'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-a`],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-b`],
        ],
      });
      const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(401_000);
      try {
        mockNostrQuery.mockResolvedValue([renameBase100]);
        mockPublishAsync.mockResolvedValueOnce(signedRename400);
        const cachedSnapshot = await createHook.result.current.mutateAsync({
          mode: 'edit',
          id: 'delayed-ack-rename',
          name: 'After Rename',
          videoCoordinates: [],
          members: [
            { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-a` },
            { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-b` },
          ],
        });
        expect(cachedSnapshot.createdAt).toBe(400);
        expect(cachedSnapshot.eventId).toBe(signedRename400.id);

        // Next removal uses cachedSnapshot as editBase while relay returns exact signedRename400 -> succeeds!
        mockPublishAsync.mockClear();
        mockNostrQuery.mockResolvedValue([signedRename400]);
        await removeHook.result.current.mutateAsync({
          listId: 'delayed-ack-rename',
          ownerPubkey: TEST_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:clip-a` },
          editBase: {
            ownerCreatedAt: cachedSnapshot.createdAt,
            ownerEventId: cachedSnapshot.eventId,
            contentCreatedAt: cachedSnapshot.createdAt,
            contentEventId: cachedSnapshot.eventId,
            contentPubkey: cachedSnapshot.pubkey,
            isCollaborative: Boolean(cachedSnapshot.isCollaborative),
            allowedCollaborators: cachedSnapshot.allowedCollaborators,
          },
        });
        expect(mockPublishAsync).toHaveBeenCalledTimes(1);
      } finally {
        dateNowSpy.mockRestore();
      }
      resetDeletedSeriesForTests();
    });

    it('updates list detail caches after revoking collaborators so a subsequent edit cannot restore them', async () => {
      const queryClient = new QueryClient();
      const { useCreateVideoList } = await import('./useVideoLists');
      const initialEvent = listEvent({
        id: '1'.repeat(64),
        created_at: 100,
        tags: [['d', 'my-list'], ['title', 'Cool list'], ['collaborative', 'true'], ['collaborator', OTHER_PUBKEY]],
      });
      const list = parseVideoListFromEvent(initialEvent)!;
      let latestPublishedEvent = initialEvent;
      mockNostrQuery.mockImplementation(async (filters: Array<{ kinds?: number[] }>) => {
        if (filters.some((f) => f.kinds?.includes(5))) return [];
        return [latestPublishedEvent];
      });
      mockPublishAsync.mockImplementation(async (event: { kind: number; content: string; tags: string[][] }) => {
        latestPublishedEvent = listEvent({
          id: `${mockPublishAsync.mock.calls.length + 1}`.repeat(64),
          created_at: latestPublishedEvent.created_at + 10,
          tags: event.tags,
        });
        return latestPublishedEvent;
      });
      const detailKey = ['list-detail', TEST_PUBKEY, list.id, 'relay-a'];
      const backupDetailKey = ['list-detail', TEST_PUBKEY, list.id, 'relay-b'];
      const otherOwnerKey = ['list-detail', OTHER_PUBKEY, list.id, 'relay-a'];
      queryClient.setQueryData(detailKey, list);
      queryClient.setQueryData(backupDetailKey, list);
      queryClient.setQueryData(otherOwnerKey, { ...list, pubkey: OTHER_PUBKEY });
      const { result } = renderHook(() => useCreateVideoList(), { wrapper: createWrapper(queryClient) });

      await result.current.mutateAsync({ ...list, mode: 'edit', isCollaborative: false, allowedCollaborators: [] });

      const updated = queryClient.getQueryData<VideoList>(detailKey)!;
      expect(updated).toMatchObject({ isCollaborative: false, allowedCollaborators: [] });
      expect(queryClient.getQueryData(backupDetailKey)).toEqual(updated);
      expect(queryClient.getQueryData(otherOwnerKey)).toMatchObject({ isCollaborative: true });

      await result.current.mutateAsync({ ...updated, mode: 'edit', name: 'Renamed' });
      for (const [event] of mockPublishAsync.mock.calls) {
        expect(event.tags.filter((tag: string[]) => ['collaborative', 'collaborator'].includes(tag[0]))).toEqual([]);
      }
      expect(mockPublishAsync).toHaveBeenCalledTimes(2);
    });
  });

  describe('useAddVideoToList', () => {
    it('rejects generic list additions and removals on a marked series even when a collaborative participant published a newer unmarked revision', async () => {
      const ownerMarkedSeries = listEvent({
        id: '1'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'collab-series'],
          ['title', 'Collab Series'],
          ['series', 'true'],
          ['collaborative', 'true'],
          ['collaborator', OTHER_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        ],
      });
      const newerUnmarkedParticipant = listEvent({
        id: '2'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 500,
        tags: [
          ['d', 'collab-series'],
          ['title', 'Hijacked Plain List'],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:clip-1`],
        ],
      });
      mockNostrQuery.mockImplementation(async (filters: Array<{ authors?: string[] }>) => {
        if (filters[0]?.authors?.includes(OTHER_PUBKEY)) {
          return [ownerMarkedSeries, newerUnmarkedParticipant];
        }
        return [ownerMarkedSeries];
      });
      const { useAddVideoToList, useRemoveVideoFromList } = await import('./useVideoLists');
      const addHook = renderHook(() => useAddVideoToList(), { wrapper: createWrapper() });
      const removeHook = renderHook(() => useRemoveVideoFromList(), { wrapper: createWrapper() });

      await expect(
        addHook.result.current.mutateAsync({
          listId: 'collab-series',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-2`,
        }),
      ).rejects.toThrow('Cannot add videos to a series through generic lists');
      await expect(
        removeHook.result.current.mutateAsync({
          listId: 'collab-series',
          ownerPubkey: TEST_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1` },
        }),
      ).rejects.toThrow('Cannot remove videos from a series through generic lists');
      expect(mockPublishAsync).not.toHaveBeenCalled();
    });

    it.each(['add', 'remove'])('rejects collaborative %s when the signer owns a series at the same d-tag or collision lookup fails', async (operation) => {
      const ownerPlainCollab = listEvent({
        id: '1'.repeat(64),
        pubkey: OTHER_PUBKEY,
        created_at: 500,
        tags: [
          ['d', 'shared-slug'],
          ['title', 'Shared Playlist'],
          ['collaborative', 'true'],
          ['collaborator', TEST_PUBKEY],
          ['a', `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:clip-1`],
        ],
      });
      const signerSeries = listEvent({
        id: '2'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 100,
        tags: [
          ['d', 'shared-slug'],
          ['title', 'My Own Series'],
          ['series', 'true'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        ],
      });

      const { useAddVideoToList, useRemoveVideoFromList } = await import('./useVideoLists');
      const hook = operation === 'add' ? useAddVideoToList : useRemoveVideoFromList;
      const { result } = renderHook(() => hook(), { wrapper: createWrapper() });

      const variables = {
        listId: 'shared-slug',
        ownerPubkey: OTHER_PUBKEY,
        videoCoordinate: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:clip-2`,
        videoMember: { type: 'a' as const, value: `${SHORT_VIDEO_KIND}:${OTHER_PUBKEY}:clip-1` },
      };

      // Case 1: signer's own coordinate is a series
      mockNostrQuery
        .mockResolvedValueOnce([ownerPlainCollab])
        .mockResolvedValueOnce([ownerPlainCollab, signerSeries])
        .mockResolvedValueOnce([signerSeries]);

      await expect(result.current.mutateAsync(variables)).rejects.toThrow(
        'A series with this identifier already exists',
      );

      // Case 2: signer collision lookup fails -> fail closed
      mockNostrQuery
        .mockResolvedValueOnce([ownerPlainCollab])
        .mockResolvedValueOnce([ownerPlainCollab])
        .mockRejectedValueOnce(new Error('incomplete relay read'));

      await expect(result.current.mutateAsync(variables)).rejects.toThrow('incomplete relay read');
      expect(mockPublishAsync).not.toHaveBeenCalled();
    });
    it('rejects generic list additions when the freshly fetched list is a marked series', async () => {
      mockNostrQuery.mockResolvedValue([listEvent({
        tags: [
          ['d', 'converted-series'],
          ['title', 'Converted Series'],
          ['series', 'true'],
          ['a', `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-1`],
        ],
      })]);
      const { useAddVideoToList } = await import('./useVideoLists');
      const { result } = renderHook(() => useAddVideoToList(), { wrapper: createWrapper() });

      await expect(
        result.current.mutateAsync({
          listId: 'converted-series',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:ep-2`,
        }),
      ).rejects.toThrow('Cannot add videos to a series through generic lists');
      expect(mockPublishAsync).not.toHaveBeenCalled();
    });
    it.each(['add', 'remove'])('does not %s membership from an aborted collaborative participant read', async (operation) => {
      const controller = new AbortController();
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
      mockNostrQuery.mockResolvedValueOnce([listEvent({
        tags: [['d', 'my-list'], ['collaborative', 'true'], ['collaborator', OTHER_PUBKEY]],
      })]).mockImplementationOnce(async () => {
        controller.abort();
        return [];
      });
      const { useAddVideoToList, useRemoveVideoFromList } = await import('./useVideoLists');
      const hook = operation === 'add' ? useAddVideoToList : useRemoveVideoFromList;
      const { result } = renderHook(() => hook(), { wrapper: createWrapper() });
      const coordinate = `34236:${TEST_PUBKEY}:new-video`;
      const variables = {
        listId: 'my-list', ownerPubkey: TEST_PUBKEY, videoCoordinate: coordinate,
        videoMember: { type: 'a' as const, value: coordinate },
      };

      await expect(result.current.mutateAsync(variables)).rejects.toThrow();
      expect(mockPublishAsync).not.toHaveBeenCalled();
    });
    it('returns without publishing when video already in list', async () => {
      const coord = `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:vid-1`;
      mockNostrQuery.mockResolvedValue([listEvent()]);
      const { useAddVideoToList } = await import('./useVideoLists');
      const { result } = renderHook(() => useAddVideoToList(), { wrapper: createWrapper() });

      mockPublishAsync.mockClear();
      await result.current.mutateAsync({
        listId: 'my-list',
        ownerPubkey: TEST_PUBKEY,
        videoCoordinate: coord,
      });

      expect(mockPublishAsync).not.toHaveBeenCalled();
    });

    it('throws when list not found', async () => {
      mockNostrQuery.mockResolvedValue([]);
      const { useAddVideoToList } = await import('./useVideoLists');
      const { result } = renderHook(() => useAddVideoToList(), { wrapper: createWrapper() });

      await expect(
        result.current.mutateAsync({
          listId: 'missing',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:x`,
        })
      ).rejects.toThrow('List not found');
    });

    it('throws when list event cannot be parsed', async () => {
      mockNostrQuery.mockResolvedValue([
        listEvent({ tags: [['title', 'no-d-tag']] }),
      ]);
      const { useAddVideoToList } = await import('./useVideoLists');
      const { result } = renderHook(() => useAddVideoToList(), { wrapper: createWrapper() });

      await expect(
        result.current.mutateAsync({
          listId: 'irrelevant',
          ownerPubkey: TEST_PUBKEY,
          videoCoordinate: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:x`,
        })
      ).rejects.toThrow('Invalid list format');
    });

    it('publishes kind 30005 with existing and new video coordinates', async () => {
      const existing = `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:vid-1`;
      const incoming = `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:new-vid`;
      mockNostrQuery.mockResolvedValue([
        listEvent({
          tags: [
            ['d', 'my-list'],
            ['title', 'Cool list'],
            ['description', 'About'],
            ['image', 'https://cover.example/img.jpg'],
            ['a', existing],
          ],
        }),
      ]);
      const { useAddVideoToList } = await import('./useVideoLists');
      const { result } = renderHook(() => useAddVideoToList(), { wrapper: createWrapper() });

      mockPublishAsync.mockClear();
      await result.current.mutateAsync({
        listId: 'my-list',
        ownerPubkey: TEST_PUBKEY,
        videoCoordinate: incoming,
      });

      expect(mockPublishAsync).toHaveBeenCalledTimes(1);
      const payload = mockPublishAsync.mock.calls[0][0] as { kind: number; tags: string[][] };
      expect(payload.kind).toBe(30005);
      const { tags } = payload;
      expect(tags).toContainEqual(['d', 'my-list']);
      expect(tags).toContainEqual(['title', 'Cool list']);
      expect(tags).toContainEqual(['description', 'About']);
      expect(tags).toContainEqual(['image', 'https://cover.example/img.jpg']);
      expect(tags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([existing, incoming]);
    });

    it('adds one coordinate without dropping existing e-tag members', async () => {
      const eventId = '3'.repeat(64);
      const incoming = `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:new-vid`;
      mockNostrQuery.mockResolvedValue([
        listEvent({
          tags: [
            ['d', 'my-list'],
            ['title', 'Mobile list'],
            ['client', 'divine-mobile'],
            ['e', eventId],
          ],
        }),
      ]);
      const { useAddVideoToList } = await import('./useVideoLists');
      const { result } = renderHook(() => useAddVideoToList(), { wrapper: createWrapper() });

      mockPublishAsync.mockClear();
      await result.current.mutateAsync({
        listId: 'my-list',
        ownerPubkey: TEST_PUBKEY,
        videoCoordinate: incoming,
      });

      const tags = (mockPublishAsync.mock.calls[0][0] as { tags: string[][] }).tags;
      expect(tags).toContainEqual(['client', 'divine-mobile']);
      expect(tags.filter((t) => t[0] === 'e')).toEqual([['e', eventId]]);
      expect(tags.filter((t) => t[0] === 'a')).toEqual([['a', incoming]]);
    });

    it('returns without publishing when video already exists as an e-tag member', async () => {
      const eventId = '6'.repeat(64);
      const incoming = `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:vid-1`;
      mockNostrQuery.mockResolvedValue([
        listEvent({
          tags: [
            ['d', 'my-list'],
            ['title', 'Mobile list'],
            ['e', eventId],
          ],
        }),
      ]);
      const { useAddVideoToList } = await import('./useVideoLists');
      const { result } = renderHook(() => useAddVideoToList(), { wrapper: createWrapper() });

      mockPublishAsync.mockClear();
      await result.current.mutateAsync({
        listId: 'my-list',
        ownerPubkey: TEST_PUBKEY,
        videoCoordinate: incoming,
        videoEventId: eventId,
      });

      expect(mockPublishAsync).not.toHaveBeenCalled();
    });
  });

  describe('useRemoveVideoFromList', () => {
    it('throws when list not found', async () => {
      mockNostrQuery.mockResolvedValue([]);
      const { useRemoveVideoFromList } = await import('./useVideoLists');
      const { result } = renderHook(() => useRemoveVideoFromList(), { wrapper: createWrapper() });

      await expect(
        result.current.mutateAsync({
          listId: 'x',
          ownerPubkey: TEST_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:v` },
        })
      ).rejects.toThrow('List not found');
    });

    it('throws when list event cannot be parsed', async () => {
      mockNostrQuery.mockResolvedValue([listEvent({ tags: [['title', 'bad']] })]);
      const { useRemoveVideoFromList } = await import('./useVideoLists');
      const { result } = renderHook(() => useRemoveVideoFromList(), { wrapper: createWrapper() });

      await expect(
        result.current.mutateAsync({
          listId: 'any',
          ownerPubkey: TEST_PUBKEY,
          videoMember: { type: 'a', value: `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:v` },
        })
      ).rejects.toThrow('Invalid list format');
    });

    it('rebuilds tags preserving metadata when removing a video', async () => {
      const coord1 = `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:v1`;
      const coord2 = `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:v2`;
      const ev = listEvent({
        tags: [
          ['d', 'my-list'],
          ['title', 'Cool list'],
          ['description', 'Desc'],
          ['image', 'https://i'],
          ['t', 'tag1'],
          ['collaborative', 'true'],
          ['collaborator', OTHER_PUBKEY],
          ['thumbnail-event', 'th'],
          ['play-order', 'reverse'],
          ['a', coord1],
          ['a', coord2],
        ],
      });
      mockNostrQuery.mockResolvedValue([ev]);
      const { useRemoveVideoFromList } = await import('./useVideoLists');
      const { result } = renderHook(() => useRemoveVideoFromList(), { wrapper: createWrapper() });

      mockPublishAsync.mockClear();
      await result.current.mutateAsync({
        listId: 'my-list',
        ownerPubkey: TEST_PUBKEY,
        videoMember: { type: 'a', value: coord1 },
      });

      expect(mockPublishAsync).toHaveBeenCalledTimes(1);
      const payload = mockPublishAsync.mock.calls[0][0] as { tags: string[][] };
      const tags = payload.tags;
      expect(tags).toContainEqual(['d', 'my-list']);
      expect(tags).toContainEqual(['title', 'Cool list']);
      expect(tags).toContainEqual(['description', 'Desc']);
      expect(tags).toContainEqual(['image', 'https://i']);
      expect(tags).toContainEqual(['t', 'tag1']);
      expect(tags).toContainEqual(['collaborative', 'true']);
      expect(tags).toContainEqual(['collaborator', OTHER_PUBKEY]);
      expect(tags).toContainEqual(['thumbnail-event', 'th']);
      expect(tags).toContainEqual(['play-order', 'reverse']);
      expect(tags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([coord2]);
    });

    it('removes an e-tag member without dropping the rest of the list', async () => {
      const keepEventId = '4'.repeat(64);
      const removeEventId = '5'.repeat(64);
      const coord = `${SHORT_VIDEO_KIND}:${TEST_PUBKEY}:coord`;
      mockNostrQuery.mockResolvedValue([
        listEvent({
          tags: [
            ['d', 'my-list'],
            ['title', 'Mobile list'],
            ['e', keepEventId],
            ['e', removeEventId],
            ['a', coord],
          ],
        }),
      ]);
      const { useRemoveVideoFromList } = await import('./useVideoLists');
      const { result } = renderHook(() => useRemoveVideoFromList(), { wrapper: createWrapper() });

      mockPublishAsync.mockClear();
      await result.current.mutateAsync({
        listId: 'my-list',
        ownerPubkey: TEST_PUBKEY,
        videoMember: { type: 'e', value: removeEventId },
      });

      const tags = (mockPublishAsync.mock.calls[0][0] as { tags: string[][] }).tags;
      expect(tags.filter((t) => t[0] === 'e')).toEqual([['e', keepEventId]]);
      expect(tags.filter((t) => t[0] === 'a')).toEqual([['a', coord]]);
    });
  });

  describe('useDeleteVideoList', () => {
    it('publishes kind 5 deletion with addressable a tag and deleted kind tag', async () => {
      const { useDeleteVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useDeleteVideoList(), { wrapper: createWrapper() });

      await result.current.mutateAsync({ listId: 'to-delete', ownerPubkey: TEST_PUBKEY });

      expect(mockPublishAsync).toHaveBeenCalledWith({
        kind: 5,
        content: 'List deleted by owner',
        tags: [
          ['a', `30005:${TEST_PUBKEY}:to-delete`],
          ['k', '30005'],
        ],
        expectedPubkey: TEST_PUBKEY,
      });
    });

    it('dates deletion at least as late as the confirmed series revision', async () => {
      const latestTimestamp = Math.floor(Date.now() / 1000) + 3;
      mockNostrQuery.mockResolvedValueOnce([listEvent({
        created_at: latestTimestamp,
        tags: [['d', 'to-delete'], ['series', 'true']],
      })]);
      mockPublishAsync.mockImplementationOnce(async (event) => ({ ...event, pubkey: TEST_PUBKEY, id: 'e'.repeat(64), sig: 's'.repeat(128) }));
      const client = new QueryClient();
      const { useDeleteVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useDeleteVideoList(), { wrapper: createWrapper(client) });
      await result.current.mutateAsync({ listId: 'to-delete', ownerPubkey: TEST_PUBKEY, isSeries: true });
      expect(mockPublishAsync.mock.calls[0][0].created_at).toBeGreaterThanOrEqual(latestTimestamp);
      expect(mockPublishAsync.mock.calls[0][0].expectedPubkey).toBe(TEST_PUBKEY);
      expect(client.getQueryData(['series-list', `30005:${TEST_PUBKEY}:to-delete`])).toBeNull();
    });

    it('removes list from video-lists cache on success', async () => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
      const wrapper = createWrapper(queryClient);

      queryClient.setQueryData<VideoList[]>(['video-lists', TEST_PUBKEY], [
        {
          id: 'keep',
          name: 'Keep',
          pubkey: TEST_PUBKEY,
          createdAt: 1,
          members: [],
          memberCount: 0,
          videoCoordinates: [],
          public: true,
          sourceTags: [],
        },
        {
          id: 'del-me',
          name: 'Delete',
          pubkey: TEST_PUBKEY,
          createdAt: 2,
          members: [],
          memberCount: 0,
          videoCoordinates: [],
          public: true,
          sourceTags: [],
        },
      ]);

      const { useDeleteVideoList } = await import('./useVideoLists');
      const { result } = renderHook(() => useDeleteVideoList(), { wrapper });

      mockPublishAsync.mockClear();
      await result.current.mutateAsync({ listId: 'del-me', ownerPubkey: TEST_PUBKEY });

      const data = queryClient.getQueryData<VideoList[]>(['video-lists', TEST_PUBKEY]);
      expect(data?.map((l) => l.id)).toEqual(['keep']);
    });
  });

  describe('useTrendingVideoLists', () => {
    it('filters by since window and drops lists with no videos', async () => {
      const { useTrendingVideoLists } = await import('./useVideoLists');
      const emptyCoords = listEvent({
        tags: [['d', 'empty'], ['title', 'E']],
      });
      const withCoords = listEvent({ created_at: 9_999_999 });
      mockNostrQuery.mockResolvedValue([emptyCoords, withCoords]);

      const { result } = renderHook(() => useTrendingVideoLists(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockNostrQuery).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            kinds: [30005],
            limit: 50,
            since: expect.any(Number) as number,
          }),
        ],
        expect.any(Object)
      );
      const since = (mockNostrQuery.mock.calls[0][0][0] as { since: number }).since;
      expect(since).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));

      const ids = (result.current.data ?? []).map((l) => l.id);
      expect(ids).toContain('my-list');
      expect(ids).not.toContain('empty');
    });
  });

  describe('useFollowedUsersLists', () => {
    it('returns empty array without querying when followed list is empty', async () => {
      const { useFollowedUsersLists } = await import('./useVideoLists');
      const { result } = renderHook(() => useFollowedUsersLists([]), { wrapper: createWrapper() });

      expect(result.current.fetchStatus).toBe('idle');
      expect(mockNostrQuery).not.toHaveBeenCalled();
      expect(result.current.data).toBeUndefined();
    });

    it('queries at most 50 author pubkeys and filters empty video lists', async () => {
      const { useFollowedUsersLists } = await import('./useVideoLists');
      const pubkeys = Array.from({ length: 60 }, (_, i) => i.toString(16).padStart(64, '0'));
      const empty = listEvent({ pubkey: pubkeys[0], tags: [['d', 'e'], ['title', 'E']] });
      const full = listEvent({ pubkey: pubkeys[1], created_at: 5000 });
      mockNostrQuery.mockResolvedValue([empty, full]);

      const { result } = renderHook(() => useFollowedUsersLists(pubkeys), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockNostrQuery).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            kinds: [30005],
            authors: pubkeys.slice(0, 50),
            limit: 100,
          }),
        ],
        expect.any(Object)
      );
      expect((result.current.data ?? []).every((l) => l.memberCount > 0)).toBe(true);
    });
  });

  describe('useDeleteVideoList', () => {
    it('binds deletion publication to expectedPubkey and leaves caches unchanged on signer mismatch', async () => {
      const { getLocalSeriesDeletedAt, resetDeletedSeriesForTests } = await import('@/lib/seriesDiscoveryCache');
      resetDeletedSeriesForTests();
      const { useDeleteVideoList } = await import('./useVideoLists');

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      const existingList = {
        id: 'my-series',
        name: 'My Series',
        pubkey: TEST_PUBKEY,
        createdAt: 100,
        members: [],
        memberCount: 0,
        videoCoordinates: [],
        public: true,
        sourceTags: [['d', 'my-series'], ['series', 'true']],
      };
      queryClient.setQueryData(['video-lists', TEST_PUBKEY], [existingList]);

      mockPublishAsync.mockRejectedValueOnce(new Error('Active account changed before publish'));

      const wrapper = ({ children }: { children: React.ReactNode }) =>
        React.createElement(QueryClientProvider, { client: queryClient }, children);
      const { result } = renderHook(() => useDeleteVideoList(), { wrapper });

      await expect(
        result.current.mutateAsync({ listId: 'my-series', ownerPubkey: TEST_PUBKEY }),
      ).rejects.toThrow('Active account changed before publish');

      expect(mockPublishAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 5,
          expectedPubkey: TEST_PUBKEY,
        }),
      );
      expect(queryClient.getQueryData(['video-lists', TEST_PUBKEY])).toEqual([existingList]);
      expect(getLocalSeriesDeletedAt(`30005:${TEST_PUBKEY}:my-series`)).toBeUndefined();
    });
  });
});
