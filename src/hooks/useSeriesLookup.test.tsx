// ABOUTME: Unit tests for exact-coordinate series lookup and negative-membership cache revalidation

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { useSeriesLookup } from './useSeriesLookup';

const mockQuery = vi.fn();

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockQuery,
    },
  }),
}));

const CREATOR = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

function makeSeriesEvent(dTag: string, episodeDTags: string[], overrides: Partial<NostrEvent> = {}): NostrEvent {
  return {
    id: '1'.repeat(64),
    pubkey: CREATOR,
    kind: 30005,
    created_at: 100,
    content: '',
    sig: '2'.repeat(128),
    tags: [
      ['d', dTag],
      ['title', 'Midnight Kitchen'],
      ['series', 'true'],
      ['playorder', 'manual'],
      ...episodeDTags.map((ep) => ['a', `34236:${CREATOR}:${ep}`]),
    ],
    ...overrides,
  };
}

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe('useSeriesLookup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns null without querying when video has no valid same-author seriesCoordinate', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = createWrapper(queryClient);

    const { result: noSeries } = renderHook(
      () => useSeriesLookup({ pubkey: CREATOR, vineId: 'ep-1' }),
      { wrapper },
    );
    const { result: foreign } = renderHook(
      () => useSeriesLookup({ pubkey: CREATOR, vineId: 'ep-1', seriesCoordinate: `30005:${OTHER}:theirs` }),
      { wrapper },
    );

    expect(noSeries.current.data).toBeNull();
    expect(foreign.current.data).toBeNull();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('resolves exact series title, episode number, total, and list index', async () => {
    mockQuery.mockResolvedValueOnce([
      makeSeriesEvent('midnight-kitchen', ['ep-1', 'ep-2', 'ep-3']),
    ]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = createWrapper(queryClient);

    const { result } = renderHook(
      () => useSeriesLookup({
        pubkey: CREATOR,
        vineId: 'ep-2',
        seriesCoordinate: `30005:${CREATOR}:midnight-kitchen`,
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(result.current.data).toMatchObject({
      episodeNumber: 2,
      totalEpisodes: 3,
      listIndex: 1,
    });
    expect(result.current.data?.series.name).toBe('Midnight Kitchen');
  });

  it('uses the lowest event id when relays return same-second list revisions', async () => {
    mockQuery.mockResolvedValueOnce([
      makeSeriesEvent('tied-series', ['ep-2'], { id: 'f'.repeat(64) }),
      makeSeriesEvent('tied-series', ['ep-1', 'ep-2'], { id: '1'.repeat(64) }),
    ]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesLookup({
      pubkey: CREATOR,
      vineId: 'ep-2',
      seriesCoordinate: `30005:${CREATOR}:tied-series`,
    }), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toMatchObject({ episodeNumber: 2, totalEpisodes: 2, listIndex: 1 });
  });

  it('reads the series list without failing closed on a slow relay', async () => {
    // A complete read throws when any routed relay misses its deadline, which would
    // hide the chip even though the primary relay returned the list. The chip is
    // display-only, so it takes whatever the relays answered in time.
    mockQuery.mockResolvedValueOnce([
      makeSeriesEvent('midnight-kitchen', ['ep-1', 'ep-2']),
    ]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result } = renderHook(
      () => useSeriesLookup({
        pubkey: CREATOR,
        vineId: 'ep-1',
        seriesCoordinate: `30005:${CREATOR}:midnight-kitchen`,
      }),
      { wrapper: createWrapper(queryClient) },
    );

    await waitFor(() => expect(result.current.data?.episodeNumber).toBe(1));
    expect(mockQuery.mock.calls[0][1]).not.toHaveProperty('requireComplete', true);
  });

  it('returns null when the referenced list is not marked as a series', async () => {
    mockQuery.mockResolvedValue([
      makeSeriesEvent('plain-list', ['ep-1'], {
        tags: [
          ['d', 'plain-list'],
          ['title', 'Just a playlist'],
          ['a', `34236:${CREATOR}:ep-1`],
        ],
      }),
    ]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = createWrapper(queryClient);

    const { result } = renderHook(
      () => useSeriesLookup({
        pubkey: CREATOR,
        vineId: 'ep-1',
        seriesCoordinate: `30005:${CREATOR}:plain-list`,
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toBeNull();
  });

  it('invalidates a cached series and refetches once when a newly published episode is missing from cache', async () => {
    // First query caches episodes 1-2.
    mockQuery
      .mockResolvedValueOnce([makeSeriesEvent('midnight-kitchen', ['ep-1', 'ep-2'], { created_at: 100 })])
      // Fresh refetch sees episode 3 appended.
      .mockResolvedValueOnce([makeSeriesEvent('midnight-kitchen', ['ep-1', 'ep-2', 'ep-3'], { created_at: 200 })]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = createWrapper(queryClient);

    // Warm the cache via episode 1.
    const first = renderHook(
      () => useSeriesLookup({
        pubkey: CREATOR,
        vineId: 'ep-1',
        seriesCoordinate: `30005:${CREATOR}:midnight-kitchen`,
      }),
      { wrapper },
    );
    await waitFor(() => expect(first.result.current.data?.episodeNumber).toBe(1));
    expect(mockQuery).toHaveBeenCalledTimes(1);

    // Now episode 3 mounts against the 60s cached list that only has ep-1..ep-2.
    const second = renderHook(
      () => useSeriesLookup({
        pubkey: CREATOR,
        vineId: 'ep-3',
        seriesCoordinate: `30005:${CREATOR}:midnight-kitchen`,
      }),
      { wrapper },
    );

    await waitFor(() => expect(second.result.current.data?.episodeNumber).toBe(3));
    expect(second.result.current.data?.totalEpisodes).toBe(3);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('revalidates a cached miss once, however many chips mount against it', async () => {
    // The series was deleted: every read comes back without it.
    mockQuery.mockResolvedValue([]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = createWrapper(queryClient);
    const coordinate = `30005:${CREATOR}:deleted-show`;

    const warm = renderHook(
      () => useSeriesLookup({ pubkey: CREATOR, vineId: 'gone-1', seriesCoordinate: coordinate }),
      { wrapper },
    );
    await waitFor(() => expect(warm.result.current.isLoading).toBe(false));
    expect(mockQuery).toHaveBeenCalledTimes(1);

    // A feed mounts several episode cards of that series at once against the cached miss.
    const chips = renderHook(
      () => [2, 3, 4].map((episode) => useSeriesLookup({
        pubkey: CREATOR,
        vineId: `gone-${episode}`,
        seriesCoordinate: coordinate,
      })),
      { wrapper },
    );
    await waitFor(() => expect(chips.result.current.every((chip) => !chip.isLoading)).toBe(true));
    expect(mockQuery).toHaveBeenCalledTimes(2);

    // Scrolling back remounts the same cards; their misses were already revalidated.
    chips.unmount();
    const remounted = renderHook(
      () => [2, 3, 4].map((episode) => useSeriesLookup({
        pubkey: CREATOR,
        vineId: `gone-${episode}`,
        seriesCoordinate: coordinate,
      })),
      { wrapper },
    );
    await waitFor(() => expect(remounted.result.current.every((chip) => !chip.isLoading)).toBe(true));
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('returns null without querying when video.kind is not 34236', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = createWrapper(queryClient);

    const { result } = renderHook(
      () => useSeriesLookup({
        pubkey: CREATOR,
        kind: 34235,
        vineId: 'ep-1',
        seriesCoordinate: `30005:${CREATOR}:midnight-kitchen`,
      }),
      { wrapper },
    );

    expect(result.current.data).toBeNull();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('refreshes warm list-detail caches when a fresher series revision is fetched', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['list-detail', CREATOR, 'midnight-kitchen', 'wss://relay.divine.video'], {
      id: 'midnight-kitchen',
      name: 'Old Name',
      pubkey: CREATOR,
      createdAt: 50,
      members: [{ type: 'a', value: `34236:${CREATOR}:ep-1` }],
      memberCount: 1,
      videoCoordinates: [`34236:${CREATOR}:ep-1`],
      public: true,
      sourceTags: [['d', 'midnight-kitchen'], ['series', 'true']],
    });
    mockQuery.mockResolvedValueOnce([
      makeSeriesEvent('midnight-kitchen', ['ep-1', 'ep-2'], { created_at: 200 }),
    ]);

    const { result } = renderHook(
      () => useSeriesLookup({
        pubkey: CREATOR,
        kind: 34236,
        vineId: 'ep-2',
        seriesCoordinate: `30005:${CREATOR}:midnight-kitchen`,
      }),
      { wrapper: createWrapper(queryClient) },
    );

    await waitFor(() => expect(result.current.data?.episodeNumber).toBe(2));
    const updated = queryClient.getQueryData<{ createdAt: number; members: unknown[] }>([
      'list-detail',
      CREATOR,
      'midnight-kitchen',
      'wss://relay.divine.video',
    ]);
    expect(updated?.createdAt).toBe(200);
    expect(updated?.members).toHaveLength(2);
  });
});
