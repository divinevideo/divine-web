// ABOUTME: Unit tests for Funnelcake series discovery client and useSeriesDiscovery hydration hook

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { discoverPublicLists } from '@/lib/funnelcakeClient';
import { useSeriesDiscovery } from './useSeriesDiscovery';

const mockQuery = vi.fn();
const mockFetch = vi.fn();
const mockShouldFilter = vi.fn();

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockQuery,
    },
  }),
}));

vi.mock('@/hooks/useModeration', () => ({
  useContentModeration: () => ({
    checkContent: (...args: unknown[]) => ({
      shouldFilter: mockShouldFilter(...args),
      reasons: [],
      matchingItems: [],
    }),
  }),
}));

vi.mock('@/hooks/useVideoProvider', () => ({
  useFunnelcakeSupport: () => ({
    apiUrl: 'https://api.divine.video',
    isAvailable: true,
  }),
}));

const CREATOR = 'a'.repeat(64);
const BLOCKED = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe('discoverPublicLists', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', mockFetch);
  });

  it('calls /api/v2/lists/discover with kind, series filter, limit, and cursor', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [
          {
            event_id: '1'.repeat(64),
            kind: 30005,
            pubkey: CREATOR,
            d_tag: 'midnight-kitchen',
            title: 'Midnight Kitchen',
            description: 'Late night loops',
            item_count: 3,
            member_count: 0,
            is_series: true,
            updated_at: '2026-12-10T10:00:00Z',
            previews: [
              { id: '2'.repeat(64), pubkey: CREATOR, title: 'Ep 1', thumbnail: 'https://media.divine.video/1.jpg' },
            ],
          },
        ],
        pagination: { next_cursor: 'cursor-2', has_more: true },
      }),
    });

    const result = await discoverPublicLists(
      'https://api.divine.video',
      { kind: 30005, series: 'only', limit: 20, cursor: 'cursor-1' },
    );

    const calledUrl = String(mockFetch.mock.calls[0]?.[0] ?? '');
    expect(calledUrl).toContain('/api/v2/lists/discover');
    expect(calledUrl).toContain('kind=30005');
    expect(calledUrl).toContain('series=only');
    expect(calledUrl).toContain('limit=20');
    expect(calledUrl).toContain('cursor=cursor-1');
    expect(result.data).toHaveLength(1);
    expect(result.pagination?.next_cursor).toBe('cursor-2');
  });
});

describe('useSeriesDiscovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', mockFetch);
    mockShouldFilter.mockReturnValue(false);
    mockQuery.mockResolvedValue([]);
  });

  it('filters out non-series cards, blocked authors, foreign preview videos, and hydrates from relays', async () => {
    mockShouldFilter.mockImplementation((input: { pubkey?: string }) => input.pubkey === BLOCKED);

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [
          {
            event_id: '1'.repeat(64),
            kind: 30005,
            pubkey: CREATOR,
            d_tag: 'midnight-kitchen',
            title: 'Midnight Kitchen',
            description: 'Late night recipes',
            item_count: 3,
            member_count: 0,
            is_series: true,
            updated_at: '2026-12-10T10:00:00Z',
            previews: [
              { id: '2'.repeat(64), pubkey: CREATOR, title: 'Toast', thumbnail: 'https://media.divine.video/1.jpg' },
              { id: '3'.repeat(64), pubkey: OTHER, title: 'Guest clip', thumbnail: 'https://media.divine.video/guest.jpg' },
              { id: '4'.repeat(64), pubkey: CREATOR, title: 'Soup', thumbnail: 'https://media.divine.video/2.jpg' },
            ],
          },
          {
            event_id: '5'.repeat(64),
            kind: 30005,
            pubkey: BLOCKED,
            d_tag: 'blocked-series',
            title: 'Blocked',
            description: '',
            item_count: 2,
            member_count: 0,
            is_series: true,
            updated_at: '2026-12-10T09:00:00Z',
            previews: [],
          },
          {
            event_id: '6'.repeat(64),
            kind: 30005,
            pubkey: CREATOR,
            d_tag: 'ordinary-list',
            title: 'Ordinary list',
            description: '',
            item_count: 2,
            member_count: 0,
            is_series: false,
            updated_at: '2026-12-10T08:00:00Z',
            previews: [],
          },
          {
            event_id: '7'.repeat(64),
            kind: 30005,
            pubkey: CREATOR,
            d_tag: 'emptied-series',
            title: 'Emptied',
            description: '',
            item_count: 1,
            member_count: 0,
            is_series: true,
            updated_at: '2026-12-10T07:00:00Z',
            previews: [],
          },
        ],
        pagination: { has_more: false },
      }),
    });

    const relayEvents: NostrEvent[] = [
      {
        id: '8'.repeat(64),
        pubkey: CREATOR,
        kind: 30005,
        created_at: 200,
        content: '',
        sig: '9'.repeat(128),
        tags: [
          ['d', 'midnight-kitchen'],
          ['title', 'Midnight Kitchen'],
          ['series', 'true'],
          ['a', `34236:${OTHER}:guest`],
          ['a', `34236:${CREATOR}:ep-1`],
          ['a', `34236:${CREATOR}:ep-2`],
        ],
      },
      // Emptied series now has 0 episodes on relay -> must drop out!
      {
        id: 'a'.repeat(64),
        pubkey: CREATOR,
        kind: 30005,
        created_at: 300,
        content: '',
        sig: 'b'.repeat(128),
        tags: [
          ['d', 'emptied-series'],
          ['title', 'Emptied'],
          ['series', 'true'],
        ],
      },
    ];
    mockQuery.mockResolvedValueOnce(relayEvents);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    const items = result.current.series;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      pubkey: CREATOR,
      listId: 'midnight-kitchen',
      title: 'Midnight Kitchen',
      episodeCount: 2,
    });
    // Foreign preview dropped; hydrated list indices align with relay member positions (1 and 2, skipping guest at 0).
    expect(items[0].previews).toEqual([
      {
        number: 1,
        videoId: '2'.repeat(64),
        title: 'Toast',
        thumbnailUrl: 'https://media.divine.video/1.jpg',
        listIndex: 1,
        episodeCoordinate: `34236:${CREATOR}:ep-1`,
      },
      {
        number: 2,
        videoId: '4'.repeat(64),
        title: 'Soup',
        thumbnailUrl: 'https://media.divine.video/2.jpg',
        listIndex: 2,
        episodeCoordinate: `34236:${CREATOR}:ep-2`,
      },
    ]);
  });
});
