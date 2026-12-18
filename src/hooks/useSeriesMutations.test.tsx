// ABOUTME: Hook tests for relay-confirmed series creation, adding published videos, and single-revision episode reorder

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { resetDeletedSeriesForTests } from '@/lib/seriesDiscoveryCache';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import {
  resetSeriesMutationCacheForTests,
  getRecentPublishedSeries,
  useAddPublishedVideosToSeries,
  useAppendEpisodesToSeries,
  useCreateSeries,
  useSaveSeriesEpisodeOrder,
} from './useSeriesMutations';

const mockQuery = vi.fn();
const mockPublish = vi.fn();
const mockRelay = vi.fn();
let useRelaySource = false;

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockQuery,
      ...(useRelaySource ? { relay: mockRelay } : {}),
    },
  }),
}));

vi.mock('@/hooks/useNostrPublish', () => ({
  useNostrPublish: () => ({
    mutateAsync: mockPublish,
  }),
}));

const OWNER = 'a'.repeat(64);

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: OWNER } }),
}));

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe('useSeriesMutations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSeriesMutationCacheForTests();
    resetDeletedSeriesForTests();
    useRelaySource = false;
  });

  it('creates a series only after relay acceptance and rejects without caching on relay failure', async () => {
    const queryClient = new QueryClient();
    const wrapper = createWrapper(queryClient);

    queryClient.setQueryData<VideoList[]>(['video-lists', OWNER], []);
    mockPublish.mockRejectedValueOnce(new Error('relay rejected'));
    const { result } = renderHook(() => useCreateSeries(), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ name: 'Midnight Kitchen' }),
      ).rejects.toThrow('relay rejected');
    });
    expect(queryClient.getQueryData(['video-lists', OWNER])).toEqual([]);

    mockPublish.mockResolvedValueOnce({
      id: '1'.repeat(64),
      pubkey: OWNER,
      kind: 30005,
      created_at: 100,
      content: '',
      sig: '2'.repeat(128),
      tags: [['d', 'series-1'], ['title', 'Midnight Kitchen'], ['playorder', 'manual'], ['series', 'true']],
    });

    const created = await act(async () => result.current.mutateAsync({ name: 'Midnight Kitchen' }));
    expect(mockPublish.mock.calls.at(-1)?.[0].expectedPubkey).toBe(OWNER);
    expect(created.name).toBe('Midnight Kitchen');
    expect(created.sourceTags).toContainEqual(['series', 'true']);
    expect(queryClient.getQueryData<VideoList[]>(['video-lists', OWNER])?.[0]?.name).toBe('Midnight Kitchen');
  });

  it('republishes picked videos with the target series tag, appends them in one revision, and removes moved videos from old series', async () => {
    const oldSeriesCoord = `30005:${OWNER}:old-series`;
    const targetSeries: VideoList = {
      id: 'new-series',
      name: 'New Series',
      pubkey: OWNER,
      createdAt: 100,
      members: [{ type: 'a', value: `34236:${OWNER}:ep-1` }],
      memberCount: 1,
      videoCoordinates: [`34236:${OWNER}:ep-1`],
      public: true,
      sourceTags: [['d', 'new-series'], ['title', 'New Series'], ['playorder', 'manual'], ['series', 'true']],
    };

    const ep2Event: NostrEvent = {
      id: '2'.repeat(64),
      pubkey: OWNER,
      kind: 34236,
      created_at: 150,
      content: 'Ep 2',
      sig: '3'.repeat(128),
      tags: [
        ['d', 'ep-2'],
        ['title', 'Second'],
        ['published_at', '150'],
        ['a', oldSeriesCoord, '', 'series'],
      ],
    };

    mockQuery.mockImplementation(async (filters: Array<{ kinds?: number[]; '#d'?: string[] }>) => {
      const f = filters[0];
      if (f?.kinds?.includes(34236)) return [ep2Event];
      if (f?.kinds?.includes(30005) && f['#d']?.includes('new-series')) {
        return [{
          id: '4'.repeat(64),
          pubkey: OWNER,
          kind: 30005,
          created_at: 100,
          content: '',
          sig: '5'.repeat(128),
          tags: [
            ['d', 'new-series'],
            ['title', 'New Series'],
            ['playorder', 'manual'],
            ['series', 'true'],
            ['a', `34236:${OWNER}:ep-1`],
          ],
        }];
      }
      if (f?.kinds?.includes(30005) && f['#d']?.includes('old-series')) {
        return [{
          id: '6'.repeat(64),
          pubkey: OWNER,
          kind: 30005,
          created_at: 100,
          content: '',
          sig: '7'.repeat(128),
          tags: [
            ['d', 'old-series'],
            ['title', 'Old Series'],
            ['playorder', 'manual'],
            ['series', 'true'],
            ['a', `34236:${OWNER}:ep-2`],
          ],
        }];
      }
      return [];
    });

    mockPublish.mockImplementation(async (event: Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>) => ({
      ...event,
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      sig: '8'.repeat(128),
    }));

    const queryClient = new QueryClient();
    const { result } = renderHook(() => useAddPublishedVideosToSeries(), {
      wrapper: createWrapper(queryClient),
    });

    const outcome = await act(async () => result.current.mutateAsync({
      targetSeries,
      videos: [{
        id: '2'.repeat(64),
        pubkey: OWNER,
        vineId: 'ep-2',
        seriesCoordinate: oldSeriesCoord,
      }],
    }));

    expect(outcome.succeeded).toEqual([`34236:${OWNER}:ep-2`]);
    expect(outcome.failed).toEqual([]);

    // 1) Video republished with target series tag and original published_at
    expect(mockPublish.mock.calls[0]?.[0]).toMatchObject({
      kind: 34236,
      tags: expect.arrayContaining([
        ['published_at', '150'],
        ['a', `30005:${OWNER}:new-series`, '', 'series'],
      ]),
    });
    // 2) Target series appended in one revision
    expect(mockPublish.mock.calls[1]?.[0]).toMatchObject({
      kind: 30005,
      tags: expect.arrayContaining([
        ['d', 'new-series'],
        ['series', 'true'],
        ['a', `34236:${OWNER}:ep-1`],
        ['a', `34236:${OWNER}:ep-2`],
      ]),
    });
    // 3) Old series had moved video removed
    expect(mockPublish.mock.calls[2]?.[0].tags).not.toContainEqual(['a', `34236:${OWNER}:ep-2`]);
    expect(mockPublish.mock.calls.map(([event]) => event.expectedPubkey)).toEqual([OWNER, OWNER, OWNER]);
  });

  it('saves reordered and removed episodes in one reconciled revision', async () => {
    mockQuery.mockResolvedValueOnce([{
      id: '4'.repeat(64),
      pubkey: OWNER,
      kind: 30005,
      created_at: 100,
      content: '',
      sig: '5'.repeat(128),
      tags: [
        ['d', 'my-series'],
        ['title', 'My Series'],
        ['playorder', 'manual'],
        ['series', 'true'],
        ['custom', 'keep'],
        ['a', `34236:${OWNER}:ep-1`],
        ['a', `34236:${OWNER}:ep-2`],
        ['a', `34236:${OWNER}:ep-3`],
      ],
    }]);
    mockPublish.mockResolvedValueOnce({
      id: '9'.repeat(64),
      pubkey: OWNER,
      kind: 30005,
      created_at: 200,
      content: '',
      sig: '8'.repeat(128),
      tags: [],
    });

    const queryClient = new QueryClient();
    const { result } = renderHook(() => useSaveSeriesEpisodeOrder(), {
      wrapper: createWrapper(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync({
        ownerPubkey: OWNER,
        listId: 'my-series',
        orderedEpisodeCoordinates: [`34236:${OWNER}:ep-3`, `34236:${OWNER}:ep-1`],
        removedCoordinates: [`34236:${OWNER}:ep-2`],
        reordered: true,
      });
    });

    expect(mockPublish).toHaveBeenCalledTimes(1);
    const publishedTags = mockPublish.mock.calls[0]?.[0].tags as string[][];
    expect(publishedTags).toContainEqual(['series', 'true']);
    expect(publishedTags).toContainEqual(['custom', 'keep']);
    expect(publishedTags.filter((t) => t[0] === 'a')).toEqual([
      ['a', `34236:${OWNER}:ep-3`],
      ['a', `34236:${OWNER}:ep-1`],
    ]);
  });

  it('succeeds when a relay does not immediately serve events it just accepted (create -> append -> reorder)', async () => {
    const queryClient = new QueryClient();
    const wrapper = createWrapper(queryClient);

    // Relay always lags behind and returns [] on reads.
    mockQuery.mockResolvedValue([]);

    let seq = 1;
    mockPublish.mockImplementation(async (event: Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>) => {
      seq += 1;
      return {
        ...event,
        id: String(seq).repeat(64).slice(0, 64),
        pubkey: OWNER,
        created_at: 100 + seq,
        sig: '8'.repeat(128),
      };
    });

    const createHook = renderHook(() => useCreateSeries(), { wrapper });
    const appendHook = renderHook(() => useAppendEpisodesToSeries(), { wrapper });
    const saveHook = renderHook(() => useSaveSeriesEpisodeOrder(), { wrapper });

    const created = await act(async () => createHook.result.current.mutateAsync({ name: 'Fresh Series' }));
    const afterAppend = await act(async () => appendHook.result.current.mutateAsync({
      ownerPubkey: OWNER,
      listId: created.id,
      episodeCoordinates: [`34236:${OWNER}:ep-1`, `34236:${OWNER}:ep-2`],
    }));
    expect(afterAppend?.videoCoordinates).toEqual([
      `34236:${OWNER}:ep-1`,
      `34236:${OWNER}:ep-2`,
    ]);

    // Immediate reorder save still sees the just-appended episodes even though the relay returned [].
    const afterReorder = await act(async () => saveHook.result.current.mutateAsync({
      ownerPubkey: OWNER,
      listId: created.id,
      orderedEpisodeCoordinates: [`34236:${OWNER}:ep-2`, `34236:${OWNER}:ep-1`],
      removedCoordinates: [],
      reordered: true,
    }));
    expect(afterReorder?.videoCoordinates).toEqual([
      `34236:${OWNER}:ep-2`,
      `34236:${OWNER}:ep-1`,
    ]);
    // Create, append and reorder each bind their publish to the creator who started them.
    expect(mockPublish.mock.calls.map(([event]) => event.expectedPubkey)).toEqual([OWNER, OWNER, OWNER]);
  });

  it('requires a new move confirmation when the freshly fetched series differs from the picker', async () => {
    const freshOldSeries = `30005:${OWNER}:real-old-series`;
    const targetSeries: VideoList = {
      id: 'target-series',
      name: 'Target Series',
      pubkey: OWNER,
      createdAt: 100,
      members: [],
      memberCount: 0,
      videoCoordinates: [],
      public: true,
      sourceTags: [['d', 'target-series'], ['title', 'Target Series'], ['playorder', 'manual'], ['series', 'true']],
    };
    const epEvent: NostrEvent = {
      id: '2'.repeat(64),
      pubkey: OWNER,
      kind: 34236,
      created_at: 150,
      content: 'Ep 1',
      sig: '3'.repeat(128),
      tags: [
        ['d', 'ep-1'],
        ['title', 'First'],
        ['published_at', '150'],
        ['a', freshOldSeries, '', 'series'],
      ],
    };

    mockQuery.mockImplementation(async (filters: Array<{ kinds?: number[]; '#d'?: string[] }>) => {
      const f = filters[0];
      if (f?.kinds?.includes(34236)) return [epEvent];
      if (f?.kinds?.includes(30005) && f['#d']?.includes('target-series')) {
        return [{
          id: '5'.repeat(64),
          pubkey: OWNER,
          kind: 30005,
          created_at: 100,
          content: '',
          sig: '7'.repeat(128),
          tags: [
            ['d', 'target-series'],
            ['title', 'Target Series'],
            ['playorder', 'manual'],
            ['series', 'true'],
          ],
        }];
      }
      if (f?.kinds?.includes(30005) && f['#d']?.includes('real-old-series')) {
        return [{
          id: '6'.repeat(64),
          pubkey: OWNER,
          kind: 30005,
          created_at: 100,
          content: '',
          sig: '7'.repeat(128),
          tags: [
            ['d', 'real-old-series'],
            ['title', 'Real Old Series'],
            ['series', 'true'],
            ['a', `34236:${OWNER}:ep-1`],
          ],
        }];
      }
      return [];
    });

    mockPublish.mockImplementation(async (event: Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>) => ({
      ...event,
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 200,
      sig: '8'.repeat(128),
    }));

    const queryClient = new QueryClient();
    const { result } = renderHook(() => useAddPublishedVideosToSeries(), {
      wrapper: createWrapper(queryClient),
    });

    const outcome = await act(async () => result.current.mutateAsync({
      targetSeries,
      // Stale picker cache had seriesCoordinate: undefined, but freshest event has real-old-series!
      videos: [{
        id: '2'.repeat(64),
        pubkey: OWNER,
        vineId: 'ep-1',
        seriesCoordinate: undefined,
      }],
    }));

    expect(outcome.succeeded).toEqual([]);
    expect(outcome.failed.map((item) => item.coordinate)).toEqual([`34236:${OWNER}:ep-1`]);
    expect(mockPublish).not.toHaveBeenCalled();

    const confirmed = await act(async () => result.current.mutateAsync({
      targetSeries,
      videos: [{ id: epEvent.id, pubkey: OWNER, vineId: 'ep-1', seriesCoordinate: freshOldSeries }],
    }));
    expect(confirmed.succeeded).toEqual([`34236:${OWNER}:ep-1`]);
    expect(confirmed.cleanupFailed).toEqual([]);
    expect(mockPublish.mock.calls[2]?.[0].tags).toContainEqual(['d', 'real-old-series']);
    expect(mockPublish.mock.calls[2]?.[0].tags).not.toContainEqual(['a', `34236:${OWNER}:ep-1`]);
  });

  it('does not replace video tags from a primary read that closes before EOSE', async () => {
    useRelaySource = true;
    const targetSeries: VideoList = {
      id: 'target-series', name: 'Target', pubkey: OWNER, createdAt: 100,
      members: [], memberCount: 0, videoCoordinates: [], public: true,
      sourceTags: [['d', 'target-series'], ['series', 'true']],
    };
    const video: NostrEvent = {
      id: '2'.repeat(64), pubkey: OWNER, kind: 34236, created_at: 150,
      content: 'Episode', sig: '3'.repeat(128), tags: [['d', 'ep-1']],
    };
    const list: NostrEvent = {
      id: '4'.repeat(64), pubkey: OWNER, kind: 30005, created_at: 100,
      content: '', sig: '5'.repeat(128), tags: targetSeries.sourceTags,
    };
    mockRelay.mockReturnValue({ req: async function* (filters: Array<{ kinds?: number[] }>) {
      if (filters[0].kinds?.includes(34236)) {
        yield ['EVENT', 'sub', video];
        yield ['CLOSED', 'sub', 'disconnected'];
      } else {
        yield ['EVENT', 'sub', list];
        yield ['EOSE', 'sub'];
      }
    } });
    const { result } = renderHook(() => useAddPublishedVideosToSeries(), {
      wrapper: createWrapper(new QueryClient()),
    });
    const outcome = await act(async () => result.current.mutateAsync({
      targetSeries, videos: [{ id: video.id, pubkey: OWNER, vineId: 'ep-1' }],
    }));
    expect(outcome.failed.map((item) => item.coordinate)).toEqual([`34236:${OWNER}:ep-1`]);
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('does not republish a video when the target series has been deleted since the picker opened', async () => {
    const targetSeries: VideoList = {
      id: 'target-series', name: 'Target', pubkey: OWNER, createdAt: 100,
      members: [], memberCount: 0, videoCoordinates: [], public: true,
      sourceTags: [['d', 'target-series'], ['series', 'true']],
    };
    const video: NostrEvent = {
      id: '2'.repeat(64), pubkey: OWNER, kind: 34236, created_at: 150,
      content: 'Episode', sig: '3'.repeat(128), tags: [['d', 'ep-1']],
    };
    mockQuery.mockImplementation(async (filters: Array<{ kinds?: number[] }>) => (
      filters[0]?.kinds?.includes(34236) ? [video] : []
    ));
    const { result } = renderHook(() => useAddPublishedVideosToSeries(), {
      wrapper: createWrapper(new QueryClient()),
    });
    await act(async () => {
      await expect(result.current.mutateAsync({
        targetSeries, videos: [{ id: video.id, pubkey: OWNER, vineId: 'ep-1' }],
      })).rejects.toThrow('Series not found on relays');
    });
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('adds a video whose previous series has already been deleted without requiring endless cleanup retries', async () => {
    const targetSeries: VideoList = {
      id: 'target-series', name: 'Target', pubkey: OWNER, createdAt: 100,
      members: [], memberCount: 0, videoCoordinates: [], public: true,
      sourceTags: [['d', 'target-series'], ['series', 'true']],
    };
    const priorCoordinate = `30005:${OWNER}:deleted-series`;
    const video: NostrEvent = {
      id: '2'.repeat(64), pubkey: OWNER, kind: 34236, created_at: 150,
      content: 'Episode', sig: '3'.repeat(128), tags: [['d', 'ep-1'], ['a', priorCoordinate, '', 'series']],
    };
    const targetEvent: NostrEvent = {
      id: '4'.repeat(64), pubkey: OWNER, kind: 30005, created_at: 100,
      content: '', sig: '5'.repeat(128), tags: targetSeries.sourceTags,
    };
    mockQuery.mockImplementation(async (filters: Array<{ kinds?: number[]; '#d'?: string[] }>) => {
      if (filters[0]?.kinds?.includes(34236)) return [video];
      if (filters[0]?.['#d']?.includes('target-series')) return [targetEvent];
      return [];
    });
    mockPublish.mockImplementation(async (event: Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>) => ({
      ...event, id: '9'.repeat(64), pubkey: OWNER, sig: '8'.repeat(128),
    }));
    const { result } = renderHook(() => useAddPublishedVideosToSeries(), {
      wrapper: createWrapper(new QueryClient()),
    });
    const outcome = await act(async () => result.current.mutateAsync({
      targetSeries, videos: [{ id: video.id, pubkey: OWNER, vineId: 'ep-1', seriesCoordinate: priorCoordinate }],
    }));
    expect(outcome.succeeded).toEqual([`34236:${OWNER}:ep-1`]);
    expect(outcome.pendingListUpdates).toBeNull();
    expect(mockPublish).toHaveBeenCalledTimes(2);
  });

  it.each(['a', 'e'])('refuses to resurrect a series deleted by a %s tag', async (deletionTag) => {
    const queryClient = new QueryClient();
    const wrapper = createWrapper(queryClient);

    // Relay returns a kind 5 deletion for a series created earlier in this session.
    mockPublish.mockResolvedValueOnce({
      id: '1'.repeat(64),
      pubkey: OWNER,
      kind: 30005,
      created_at: 100,
      content: '',
      sig: '2'.repeat(128),
      tags: [['d', 'deleted-series'], ['title', 'Deleted'], ['series', 'true']],
    });
    const createHook = renderHook(() => useCreateSeries(), { wrapper });
    const created = await act(async () => createHook.result.current.mutateAsync({ name: 'Deleted' }));

    mockQuery.mockResolvedValueOnce([{
      id: 'd'.repeat(64),
      pubkey: OWNER,
      kind: 5,
      created_at: 200,
      content: '',
      sig: 'e'.repeat(128),
      tags: [[deletionTag, deletionTag === 'a' ? `30005:${OWNER}:${created.id}` : '1'.repeat(64)], ['k', '30005']],
    }]);

    const saveHook = renderHook(() => useSaveSeriesEpisodeOrder(), { wrapper });
    await act(async () => {
      await expect(
        saveHook.result.current.mutateAsync({
          ownerPubkey: OWNER,
          listId: created.id,
          orderedEpisodeCoordinates: [],
          removedCoordinates: [],
          reordered: true,
        }),
      ).rejects.toThrow('Series not found on relays');
    });
    expect(getRecentPublishedSeries(OWNER, created.id)).toBeUndefined();
    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it.each(['unchanged', 'moved', 'deleted'])('retries list repair without clobbering a subsequent change (%s)', async (change) => {
    const oldSeriesCoord = `30005:${OWNER}:old-series`;
    const targetSeries: VideoList = {
      id: 'new-series',
      name: 'New Series',
      pubkey: OWNER,
      createdAt: 100,
      members: [],
      memberCount: 0,
      videoCoordinates: [],
      public: true,
      sourceTags: [['d', 'new-series'], ['title', 'New Series'], ['series', 'true']],
    };
    const epEvent: NostrEvent = {
      id: '2'.repeat(64),
      pubkey: OWNER,
      kind: 34236,
      created_at: 150,
      content: 'Ep 1',
      sig: '3'.repeat(128),
      tags: [['d', 'ep-1'], ['title', 'First'], ['a', oldSeriesCoord, '', 'series']],
    };

    let newestVideo: NostrEvent | null = epEvent;
    mockQuery.mockImplementation(async (filters: Array<{ kinds?: number[]; '#d'?: string[] }>) => {
      const f = filters[0];
      if (f?.kinds?.includes(34236)) return newestVideo ? [newestVideo] : [];
      if (f?.kinds?.includes(30005) && f['#d']?.includes('new-series')) {
        return [{
          id: '4'.repeat(64),
          pubkey: OWNER,
          kind: 30005,
          created_at: 100,
          content: '',
          sig: '5'.repeat(128),
          tags: [['d', 'new-series'], ['title', 'New Series'], ['series', 'true']],
        }];
      }
      if (f?.kinds?.includes(30005) && f['#d']?.includes('old-series')) {
        return [{
          id: '6'.repeat(64),
          pubkey: OWNER,
          kind: 30005,
          created_at: 100,
          content: '',
          sig: '7'.repeat(128),
          tags: [['d', 'old-series'], ['title', 'Old Series'], ['series', 'true'], ['a', `34236:${OWNER}:ep-1`]],
        }];
      }
      return [];
    });

    // 1st publish (video) succeeds; 2nd publish (target series) fails; retry succeeds for target + old cleanup.
    mockPublish
      .mockResolvedValueOnce({
        id: '9'.repeat(64),
        pubkey: OWNER,
        kind: 34236,
        created_at: 200,
        content: 'Ep 1',
        sig: '8'.repeat(128),
        tags: [['d', 'ep-1'], ['a', `30005:${OWNER}:new-series`, '', 'series']],
      })
      .mockRejectedValueOnce(new Error('target relay timeout'))
      .mockImplementation(async (event: Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>) => ({
        ...event,
        id: 'a'.repeat(64),
        pubkey: OWNER,
        created_at: 205,
        sig: '8'.repeat(128),
      }));

    const queryClient = new QueryClient();
    queryClient.setQueryData(['list-detail', OWNER, 'new-series', 'relay-key'], targetSeries);
    const { result } = renderHook(() => useAddPublishedVideosToSeries(), {
      wrapper: createWrapper(queryClient),
    });

    const firstAttempt = await act(async () => result.current.mutateAsync({
      targetSeries,
      videos: [{ id: '2'.repeat(64), pubkey: OWNER, vineId: 'ep-1', seriesCoordinate: oldSeriesCoord }],
    }));

    expect(firstAttempt.targetAppendFailed).toBe(true);
    expect(firstAttempt.pendingListUpdates).toEqual({
      succeeded: [`34236:${OWNER}:ep-1`],
      movedFromSeries: { [oldSeriesCoord]: [`34236:${OWNER}:ep-1`] },
      targetNeedsAppend: true,
      confirmedVideoRevisions: { [`34236:${OWNER}:ep-1`]: { id: '9'.repeat(64), created_at: 200 } },
    });
    if (change === 'deleted') newestVideo = null;
    if (change === 'moved') {
      newestVideo = { ...epEvent, created_at: 300, tags: [['d', 'ep-1'], ['a', oldSeriesCoord, '', 'series']] };
    }

    const retryAttempt = await act(async () => result.current.mutateAsync({
      targetSeries,
      videos: [],
      retryListUpdates: firstAttempt.pendingListUpdates!,
    }));

    expect(retryAttempt.targetAppendFailed).toBe(false);
    expect(retryAttempt.cleanupFailed).toEqual([]);
    expect(retryAttempt.pendingListUpdates).toBeNull();
    if (change !== 'unchanged') {
      expect(retryAttempt.succeeded).toEqual([]);
      expect(mockPublish).toHaveBeenCalledTimes(2);
      return;
    }
    // Video was NEVER republished on retry (only 1 video publish total, plus target retry + old cleanup).
    expect(mockPublish.mock.calls.filter((call) => call[0].kind === 34236)).toHaveLength(1);
    expect(mockPublish.mock.calls.at(-1)?.[0].tags).toContainEqual(['d', 'old-series']);
    expect(mockPublish.mock.calls.at(-1)?.[0].tags).not.toContainEqual(['a', `34236:${OWNER}:ep-1`]);
    // List detail cache seeded with the newly saved revision!
    const seededDetail = queryClient.getQueryData<VideoList>(['list-detail', OWNER, 'new-series', 'relay-key']);
    expect(seededDetail?.videoCoordinates).toEqual([`34236:${OWNER}:ep-1`]);
  });

  it('completes cleanly without stuck cleanup retries when moving a video out of a kind-5 deleted series', async () => {
    const deletedOldCoord = `30005:${OWNER}:deleted-old-series`;
    const targetSeries: VideoList = {
      id: 'new-series',
      name: 'New Series',
      pubkey: OWNER,
      createdAt: 100,
      members: [],
      memberCount: 0,
      videoCoordinates: [],
      public: true,
      sourceTags: [['d', 'new-series'], ['title', 'New Series'], ['series', 'true']],
    };
    const epEvent: NostrEvent = {
      id: '2'.repeat(64),
      pubkey: OWNER,
      kind: 34236,
      created_at: 150,
      content: 'Ep 1',
      sig: '3'.repeat(128),
      tags: [['d', 'ep-1'], ['title', 'First'], ['a', deletedOldCoord, '', 'series']],
    };

    mockQuery.mockImplementation(async (filters: Array<{ kinds?: number[]; '#d'?: string[] }>) => {
      const f = filters[0];
      if (f?.kinds?.includes(34236)) return [epEvent];
      if (f?.kinds?.includes(30005) && f['#d']?.includes('new-series')) {
        return [{
          id: '4'.repeat(64),
          pubkey: OWNER,
          kind: 30005,
          created_at: 100,
          content: '',
          sig: '5'.repeat(128),
          tags: [['d', 'new-series'], ['title', 'New Series'], ['series', 'true']],
        }];
      }
      if (f?.kinds?.includes(30005) && f['#d']?.includes('deleted-old-series')) {
        // Old series is covered by an owner kind-5 deletion.
        return [{
          id: 'd'.repeat(64),
          pubkey: OWNER,
          kind: 5,
          created_at: 200,
          content: '',
          sig: 'e'.repeat(128),
          tags: [['a', deletedOldCoord], ['k', '30005']],
        }];
      }
      return [];
    });

    mockPublish.mockImplementation(async (event: Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>) => ({
      ...event,
      id: '9'.repeat(64),
      pubkey: OWNER,
      created_at: 250,
      sig: '8'.repeat(128),
    }));

    const queryClient = new QueryClient();
    const { result } = renderHook(() => useAddPublishedVideosToSeries(), {
      wrapper: createWrapper(queryClient),
    });

    const outcome = await act(async () => result.current.mutateAsync({
      targetSeries,
      videos: [{ id: '2'.repeat(64), pubkey: OWNER, vineId: 'ep-1', seriesCoordinate: deletedOldCoord }],
    }));

    expect(outcome.succeeded).toEqual([`34236:${OWNER}:ep-1`]);
    expect(outcome.targetAppendFailed).toBe(false);
    expect(outcome.cleanupFailed).toEqual([]);
    expect(outcome.pendingListUpdates).toBeNull();
    // Only 2 publishes: video republish + target series append (no resurrection of deleted old series).
    expect(mockPublish).toHaveBeenCalledTimes(2);
  });

  it('does not create an incomplete video-lists cache entry when video-lists was not previously cached', async () => {
    mockPublish.mockResolvedValueOnce({
      id: '1'.repeat(64),
      pubkey: OWNER,
      kind: 30005,
      created_at: 100,
      content: '',
      sig: '2'.repeat(128),
      tags: [['d', 'fresh-series'], ['title', 'Fresh'], ['series', 'true']],
    });

    const queryClient = new QueryClient();
    const { result } = renderHook(() => useCreateSeries(), {
      wrapper: createWrapper(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync({ name: 'Fresh' });
    });

    // video-lists was never loaded before -> must remain undefined instead of a 1-item array!
    expect(queryClient.getQueryData(['video-lists', OWNER])).toBeUndefined();
  });

  describe('owner guards', () => {
    const OTHER = 'b'.repeat(64);
    const otherSeries: VideoList = {
      id: 'their-series',
      name: 'Their Series',
      pubkey: OTHER,
      createdAt: 100,
      members: [],
      memberCount: 0,
      videoCoordinates: [],
      public: true,
      sourceTags: [['d', 'their-series'], ['title', 'Their Series'], ['series', 'true']],
    };

    it('refuses to append episodes to a series the signer does not own, before any relay read or publish', async () => {
      const { result } = renderHook(() => useAppendEpisodesToSeries(), {
        wrapper: createWrapper(new QueryClient()),
      });
      await act(async () => {
        await expect(result.current.mutateAsync({
          ownerPubkey: OTHER,
          listId: 'their-series',
          episodeCoordinates: [`34236:${OWNER}:ep-1`],
        })).rejects.toThrow('Only the series creator can add episodes');
      });
      expect(mockQuery).not.toHaveBeenCalled();
      expect(mockPublish).not.toHaveBeenCalled();
    });

    it('refuses to add published videos to a series the signer does not own, before republishing anything', async () => {
      const { result } = renderHook(() => useAddPublishedVideosToSeries(), {
        wrapper: createWrapper(new QueryClient()),
      });
      await act(async () => {
        await expect(result.current.mutateAsync({
          targetSeries: otherSeries,
          videos: [{ id: '1'.repeat(64), pubkey: OWNER, vineId: 'ep-1', seriesCoordinate: undefined }],
        })).rejects.toThrow('Only the series creator can add episodes');
      });
      expect(mockQuery).not.toHaveBeenCalled();
      expect(mockPublish).not.toHaveBeenCalled();
    });

    it('refuses to save episode order for a series the signer does not own, before any relay read or publish', async () => {
      const { result } = renderHook(() => useSaveSeriesEpisodeOrder(), {
        wrapper: createWrapper(new QueryClient()),
      });
      await act(async () => {
        await expect(result.current.mutateAsync({
          ownerPubkey: OTHER,
          listId: 'their-series',
          orderedEpisodeCoordinates: [],
          removedCoordinates: [],
          reordered: true,
        })).rejects.toThrow('Only the series creator can manage episodes');
      });
      expect(mockQuery).not.toHaveBeenCalled();
      expect(mockPublish).not.toHaveBeenCalled();
    });
  });

  it('never rewrites a series from a relay event for another list or another author', async () => {
    // The revision copies the latest event's tags, `d` included, so a relay that ignores the
    // #d/authors filter must not get another list's tags into the creator's revision.
    mockQuery.mockResolvedValueOnce([{
      id: '6'.repeat(64),
      pubkey: OWNER,
      kind: 30005,
      created_at: 300,
      content: '',
      sig: '7'.repeat(128),
      tags: [['d', 'some-other-list'], ['title', 'Other List'], ['series', 'true']],
    }, {
      id: '8'.repeat(64),
      pubkey: 'c'.repeat(64),
      kind: 30005,
      created_at: 400,
      content: '',
      sig: '9'.repeat(128),
      tags: [['d', 'my-series'], ['title', 'Not Mine'], ['series', 'true']],
    }]);

    const { result } = renderHook(() => useSaveSeriesEpisodeOrder(), {
      wrapper: createWrapper(new QueryClient()),
    });
    await act(async () => {
      await expect(result.current.mutateAsync({
        ownerPubkey: OWNER,
        listId: 'my-series',
        orderedEpisodeCoordinates: [],
        removedCoordinates: [],
        reordered: true,
      })).rejects.toThrow('Series not found on relays');
    });
    expect(mockPublish).not.toHaveBeenCalled();
  });
});
