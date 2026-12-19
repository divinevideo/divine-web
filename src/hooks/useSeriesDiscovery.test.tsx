// ABOUTME: Unit tests for Funnelcake series discovery client and useSeriesDiscovery hydration hook

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { API_CONFIG } from '@/config/api';
import { createCachedNostr, type CachedNostrQueryOptions } from '@/lib/cachedNostr';
import { discoverPublicLists } from '@/lib/funnelcakeClient';
import {
  isFunnelcakeAvailable,
  recordFunnelcakeFailure,
  recordFunnelcakeSuccess,
  resetAllFunnelcakeCircuits,
} from '@/lib/funnelcakeHealth';
import { markSeriesDeleted, resetDeletedSeriesForTests } from '@/lib/seriesDiscoveryCache';
import { useSeriesDiscovery } from './useSeriesDiscovery';

const mockQuery = vi.fn();
const mockFetch = vi.fn();
const mockShouldFilter = vi.fn();
const mockShouldHideVideo = vi.fn();
let mockFeedBlocklist = new Set<string>();
let mockDiscoveredAgeRestrictedIds = new Set<string>();

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockQuery,
    },
  }),
}));

vi.mock('@/hooks/useFeedBlocklist', () => ({
  useFeedBlocklist: () => mockFeedBlocklist,
}));

vi.mock('@/hooks/useAgeRestrictedPreference', () => ({
  useAgeRestrictedPreference: () => ({
    hideAgeRestricted: false,
    shouldHideVideo: (...args: unknown[]) => mockShouldHideVideo(...args),
  }),
  useDiscoveredAgeRestrictedIds: () => mockDiscoveredAgeRestrictedIds,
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
const RECIPROCAL_BLOCKED = 'd'.repeat(64);
const OTHER = 'c'.repeat(64);

function makeVideoEvent(
  id: string,
  pubkey: string,
  dTag: string,
  title: string,
  sha256?: string,
): NostrEvent {
  const imetaParts = sha256
    ? [
        `url https://media.divine.video/${sha256}.mp4`,
        `image https://media.divine.video/${sha256}.jpg`,
        `x ${sha256}`,
      ]
    : [
        `url https://cdn.example.test/${dTag}.mp4`,
        `image https://cdn.example.test/${dTag}.jpg`,
      ];
  return {
    id,
    pubkey,
    kind: 34236,
    created_at: 100,
    content: title,
    sig: '9'.repeat(128),
    tags: [
      ['d', dTag],
      ['title', title],
      ['imeta', ...imetaParts],
    ],
  };
}

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe('discoverPublicLists', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllFunnelcakeCircuits();
    resetDeletedSeriesForTests();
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
    resetAllFunnelcakeCircuits();
    resetDeletedSeriesForTests();
    vi.stubGlobal('fetch', mockFetch);
    mockShouldFilter.mockReturnValue(false);
    mockShouldHideVideo.mockReturnValue(false);
    mockFeedBlocklist = new Set();
    mockDiscoveredAgeRestrictedIds = new Set();
    mockQuery.mockResolvedValue([]);
  });

  it('resolves previews against authoritative relay order (reordered, missing, removed) and filters feed blocklist + episode moderation', async () => {
    mockFeedBlocklist = new Set([RECIPROCAL_BLOCKED]);
    mockShouldFilter.mockImplementation((input: { pubkey?: string; eventId?: string }) => (
      input.pubkey === BLOCKED || input.eventId === 'f'.repeat(64)
    ));
    mockShouldHideVideo.mockImplementation((video: { vineId?: string }) => video.vineId === 'ep-hidden');

    const epAId = '2'.repeat(64);
    const epBId = '4'.repeat(64);
    const epRemovedId = 'e'.repeat(64);
    const epMutedId = 'f'.repeat(64);
    const epHiddenId = '0'.repeat(64);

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
            item_count: 5,
            member_count: 0,
            is_series: true,
            updated_at: 100,
            // REST previews intentionally out of order, include a removed episode, a foreign preview,
            // a muted event, and an age-restricted hidden episode.
            previews: [
              { id: epRemovedId, pubkey: CREATOR, title: 'Removed', thumbnail: 'https://media.divine.video/rem.jpg' },
              { id: epAId, pubkey: CREATOR, title: 'Toast', thumbnail: 'https://media.divine.video/1.jpg' },
              { id: '3'.repeat(64), pubkey: OTHER, title: 'Guest clip', thumbnail: 'https://media.divine.video/guest.jpg' },
              { id: epHiddenId, pubkey: CREATOR, title: 'Hidden', thumbnail: 'https://media.divine.video/hid.jpg' },
              { id: epMutedId, pubkey: CREATOR, title: 'Muted', thumbnail: 'https://media.divine.video/mut.jpg' },
              { id: epBId, pubkey: CREATOR, title: 'Soup', thumbnail: 'https://media.divine.video/2.jpg' },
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
            pubkey: RECIPROCAL_BLOCKED,
            d_tag: 'reciprocal-blocked-series',
            title: 'Reciprocal Blocked',
            description: '',
            item_count: 2,
            member_count: 0,
            is_series: true,
            updated_at: '2026-12-10T08:30:00Z',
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
            updated_at: 100,
            previews: [],
          },
        ],
        pagination: { has_more: false },
      }),
    });

    // Authoritative relay order: guest (idx 0), ep-b (Ep 1, idx 1), ep-hidden (Ep 2, idx 2),
    // ep-muted (Ep 3, idx 3), ep-a (Ep 4, idx 4). ep-removed was deleted from the list.
    const relayListEvents: NostrEvent[] = [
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
          ['a', `34236:${CREATOR}:ep-b`],
          ['a', `34236:${CREATOR}:ep-hidden`],
          ['a', `34236:${CREATOR}:ep-muted`],
          ['a', `34236:${CREATOR}:ep-a`],
        ],
      },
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

    const relayVideoEvents: NostrEvent[] = [
      makeVideoEvent(epAId, CREATOR, 'ep-a', 'Toast'),
      makeVideoEvent(epBId, CREATOR, 'ep-b', 'Soup'),
      makeVideoEvent(epRemovedId, CREATOR, 'ep-removed', 'Removed'),
      makeVideoEvent(epMutedId, CREATOR, 'ep-muted', 'Muted'),
      makeVideoEvent(epHiddenId, CREATOR, 'ep-hidden', 'Hidden'),
    ];

    mockQuery
      .mockResolvedValueOnce(relayListEvents)
      .mockResolvedValueOnce(relayVideoEvents)
      .mockResolvedValueOnce([]);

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
      episodeCount: 4,
    });
    // Sorted by authoritative order; ep-hidden (Ep 2) and ep-muted (Ep 3) filtered out while
    // preserving ep-a's true episode number (Ep 4) and listIndex (4).
    expect(items[0].previews.map(({ number, videoId, listIndex, episodeCoordinate }) => ({
      number,
      videoId,
      listIndex,
      episodeCoordinate,
    }))).toEqual([
      {
        number: 1,
        videoId: epBId,
        listIndex: 1,
        episodeCoordinate: `34236:${CREATOR}:ep-b`,
      },
      {
        number: 4,
        videoId: epAId,
        listIndex: 4,
        episodeCoordinate: `34236:${CREATOR}:ep-a`,
      },
    ]);
  });

  it('omits episode numbers and play indices when relay hydration fails instead of fabricating them', async () => {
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
            description: '',
            item_count: 2,
            member_count: 0,
            is_series: true,
            updated_at: '2026-12-10T10:00:00Z',
            previews: [
              { id: '2'.repeat(64), pubkey: CREATOR, title: 'Soup', thumbnail: 'https://media.divine.video/2.jpg' },
            ],
          },
        ],
        pagination: { has_more: false },
      }),
    });
    mockQuery.mockRejectedValue(new Error('relay offline'));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.series).toHaveLength(1);
    expect(result.current.series[0].episodeCount).toBeUndefined();
    expect(result.current.series[0].previews[0].number).toBeUndefined();
    expect(result.current.series[0].previews[0].listIndex).toBeUndefined();
    expect(result.current.series[0].previews[0].maskThumbnail).toBe(true);
  });

  it('excludes remotely deleted series while allowing recreated series with a newer revision', async () => {
    const deletedCoord = `30005:${CREATOR}:deleted-series`;
    const recreatedCoord = `30005:${CREATOR}:recreated-series`;
    markSeriesDeleted(recreatedCoord, 150);

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [
          {
            event_id: '1'.repeat(64),
            kind: 30005,
            pubkey: CREATOR,
            d_tag: 'deleted-series',
            title: 'Deleted Series',
            description: '',
            item_count: 1,
            member_count: 0,
            is_series: true,
            updated_at: 200,
            previews: [],
          },
          {
            event_id: '2'.repeat(64),
            kind: 30005,
            pubkey: CREATOR,
            d_tag: 'recreated-series',
            title: 'Recreated Series',
            description: '',
            item_count: 1,
            member_count: 0,
            is_series: true,
            updated_at: 200,
            previews: [],
          },
        ],
        pagination: { has_more: false },
      }),
    });

    mockQuery
      // 1) Kind 30005 list hydration: recreated-series has created_at=300 (> deletedAt=150)
      .mockResolvedValueOnce([{
        id: 'a'.repeat(64),
        pubkey: CREATOR,
        kind: 30005,
        created_at: 300,
        content: '',
        sig: 'b'.repeat(128),
        tags: [
          ['d', 'recreated-series'],
          ['title', 'Recreated Series'],
          ['series', 'true'],
          ['a', `34236:${CREATOR}:ep-1`],
        ],
      }])
      // 2) Kind 5 deletion events: deleted-series was deleted remotely at created_at=250
      .mockResolvedValueOnce([{
        id: 'c'.repeat(64),
        pubkey: CREATOR,
        kind: 5,
        created_at: 250,
        content: '',
        sig: 'd'.repeat(128),
        tags: [['a', deletedCoord], ['k', '30005']],
      }]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.series.map((s) => s.listId)).toEqual(['recreated-series']);
  });

  it('applies age-hide by event ID during relay failure and checks preview title for muted keywords', async () => {
    const knownAgeHiddenId = 'a'.repeat(64);
    const keywordTitleId = 'b'.repeat(64);
    mockShouldHideVideo.mockImplementation((video: { id?: string }) => video.id === knownAgeHiddenId);
    mockShouldFilter.mockImplementation((input: { text?: string }) => (
      typeof input.text === 'string' && input.text.includes('spoiler')
    ));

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
            description: '',
            item_count: 2,
            member_count: 0,
            is_series: true,
            updated_at: '2026-12-10T10:00:00Z',
            previews: [
              { id: knownAgeHiddenId, pubkey: CREATOR, title: 'Spicy', thumbnail: 'https://media.divine.video/1.jpg' },
              { id: keywordTitleId, pubkey: CREATOR, title: 'Big spoiler clip', thumbnail: 'https://media.divine.video/2.jpg' },
            ],
          },
        ],
        pagination: { has_more: false },
      }),
    });
    mockQuery.mockRejectedValue(new Error('relay offline'));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.series[0].previews).toEqual([]);
  });

  it('masks thumbnails for previously discovered age-restricted episodes even with default hide preference', async () => {
    const ep1Id = '2'.repeat(64);
    const ep2Id = '3'.repeat(64);
    const ep3Id = '4'.repeat(64);
    const ep1Sha = 'a'.repeat(64);
    const ep2Sha = 'b'.repeat(64);
    const ep3Sha = 'c'.repeat(64);
    mockDiscoveredAgeRestrictedIds = new Set([ep1Id, `${CREATOR}:34236:ep-2`]);

    mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/lists/discover')) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                event_id: '1'.repeat(64),
                kind: 30005,
                pubkey: CREATOR,
                d_tag: 'midnight-kitchen',
                title: 'Midnight Kitchen',
                description: '',
                item_count: 3,
                member_count: 0,
                is_series: true,
                updated_at: 200,
                previews: [
                  { id: ep1Id, pubkey: CREATOR, title: 'Ep 1', thumbnail: 'https://media.divine.video/1.jpg' },
                  { id: ep2Id, pubkey: CREATOR, title: 'Ep 2', thumbnail: 'https://media.divine.video/2.jpg' },
                  { id: ep3Id, pubkey: CREATOR, title: 'Ep 3', thumbnail: 'https://media.divine.video/3.jpg' },
                ],
              },
            ],
            pagination: { has_more: false },
          }),
        };
      }
      const moderationPrefix = 'https://moderation-api.divine.video/check-result/';
      if (url.startsWith(moderationPrefix)) {
        const sha = url.slice(moderationPrefix.length);
        return {
          ok: true,
          json: async () => ({
            sha256: sha,
            moderated: true,
            action: 'SAFE',
            status: 'safe',
            blocked: false,
            quarantined: false,
            age_restricted: false,
            needs_review: false,
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    mockQuery
      .mockResolvedValueOnce([{
        id: '1'.repeat(64),
        pubkey: CREATOR,
        kind: 30005,
        created_at: 200,
        content: '',
        sig: '9'.repeat(128),
        tags: [
          ['d', 'midnight-kitchen'],
          ['title', 'Midnight Kitchen'],
          ['series', 'true'],
          ['a', `34236:${CREATOR}:ep-1`],
          ['a', `34236:${CREATOR}:ep-2`],
          ['a', `34236:${CREATOR}:ep-3`],
        ],
      }])
      .mockResolvedValueOnce([
        makeVideoEvent(ep1Id, CREATOR, 'ep-1', 'Ep 1', ep1Sha),
        makeVideoEvent(ep2Id, CREATOR, 'ep-2', 'Ep 2', ep2Sha),
        makeVideoEvent(ep3Id, CREATOR, 'ep-3', 'Ep 3', ep3Sha),
      ])
      .mockResolvedValueOnce([]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.series[0].previews.map((p) => ({ id: p.videoId, mask: p.maskThumbnail }))).toEqual([
      { id: ep1Id, mask: true },
      { id: ep2Id, mask: true },
      { id: ep3Id, mask: false },
    ]);
  });

  it('verifies media-level moderation status strictly before unmasking thumbnails and fails closed on restricted, removed, malformed, failed, or unhashed media', async () => {
    const restrictedId = '1'.repeat(64);
    const blockedId = '2'.repeat(64);
    const deletedDecisionId = '6'.repeat(64);
    const empty200Id = '7'.repeat(64);
    const paddedHashId = 'a'.repeat(64);
    const failedCheckId = '3'.repeat(64);
    const noHashId = '4'.repeat(64);
    const unscannedSafeId = '8'.repeat(64);
    const safeId = '5'.repeat(64);
    const restrictedSha = 'a'.repeat(64);
    const blockedSha = 'b'.repeat(64);
    const deletedDecisionSha = 'e'.repeat(64);
    const empty200Sha = 'f'.repeat(64);
    const paddedHashSha = '1'.repeat(64);
    const failedSha = 'c'.repeat(64);
    const unscannedSafeSha = '0'.repeat(64);
    const safeSha = 'd'.repeat(64);

    const seenAgeRestrictedFlags = new Map<string, boolean | undefined>();
    mockShouldHideVideo.mockImplementation((video: { id?: string; ageRestricted?: boolean }) => {
      if (video.id) {
        seenAgeRestrictedFlags.set(video.id, video.ageRestricted);
      }
      return false;
    });

    mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/lists/discover')) {
        return {
          ok: true,
          json: async () => ({
            data: [{
              event_id: '9'.repeat(64),
              kind: 30005,
              pubkey: CREATOR,
              d_tag: 'moderation-series',
              title: 'Moderation Series',
              description: '',
              item_count: 9,
              member_count: 0,
              is_series: true,
              updated_at: 200,
              previews: [
                { id: restrictedId, pubkey: CREATOR, title: 'Age Gated', thumbnail: 'https://media.divine.video/1.jpg' },
                { id: blockedId, pubkey: CREATOR, title: 'Blocked', thumbnail: 'https://media.divine.video/2.jpg' },
                { id: deletedDecisionId, pubkey: CREATOR, title: 'Removed', thumbnail: 'https://media.divine.video/6.jpg' },
                { id: empty200Id, pubkey: CREATOR, title: 'Empty 200', thumbnail: 'https://media.divine.video/7.jpg' },
                { id: paddedHashId, pubkey: CREATOR, title: 'Padded Hash', thumbnail: 'https://media.divine.video/a.jpg' },
                { id: failedCheckId, pubkey: CREATOR, title: 'Check Failed', thumbnail: 'https://media.divine.video/3.jpg' },
                { id: noHashId, pubkey: CREATOR, title: 'No Hash', thumbnail: 'https://media.divine.video/4.jpg' },
                { id: unscannedSafeId, pubkey: CREATOR, title: 'Unscanned Valid', thumbnail: 'https://media.divine.video/8.jpg' },
                { id: safeId, pubkey: CREATOR, title: 'Safe', thumbnail: 'https://media.divine.video/5.jpg' },
              ],
            }],
            pagination: { has_more: false },
          }),
        };
      }
      if (url === `https://moderation-api.divine.video/check-result/${restrictedSha}`) {
        return {
          ok: true,
          json: async () => ({
            sha256: restrictedSha,
            moderated: true,
            action: 'AGE_RESTRICTED',
            status: 'age_restricted',
            blocked: false,
            quarantined: false,
            age_restricted: true,
            needs_review: false,
          }),
        };
      }
      if (url === `https://moderation-api.divine.video/check-result/${blockedSha}`) {
        return {
          ok: true,
          json: async () => ({
            sha256: blockedSha,
            moderated: true,
            action: 'PERMANENT_BAN',
            status: 'permanent_ban',
            blocked: true,
            quarantined: false,
            age_restricted: false,
            needs_review: false,
          }),
        };
      }
      if (url === `https://moderation-api.divine.video/check-result/${deletedDecisionSha}`) {
        // DELETE reports blocked: false, but media was removed -> MUST stay masked!
        return {
          ok: true,
          json: async () => ({
            sha256: deletedDecisionSha,
            moderated: true,
            action: 'DELETE',
            status: 'delete',
            blocked: false,
            quarantined: false,
            age_restricted: false,
            needs_review: false,
          }),
        };
      }
      if (url === `https://moderation-api.divine.video/check-result/${empty200Sha}`) {
        // Malformed / incomplete HTTP 200 JSON -> MUST stay masked!
        return { ok: true, json: async () => ({}) };
      }
      if (url === `https://moderation-api.divine.video/check-result/${paddedHashSha}`) {
        // Response hash with surrounding whitespace fails strict 64-hex validation -> MUST stay masked!
        return {
          ok: true,
          json: async () => ({
            sha256: ` ${paddedHashSha} `,
            moderated: true,
            action: 'SAFE',
            status: 'safe',
            blocked: false,
            quarantined: false,
            age_restricted: false,
            needs_review: false,
          }),
        };
      }
      if (url === `https://moderation-api.divine.video/check-result/${failedSha}`) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      if (url === `https://moderation-api.divine.video/check-result/${unscannedSafeSha}`) {
        return {
          ok: true,
          json: async () => ({
            sha256: unscannedSafeSha,
            moderated: false,
            action: null,
            status: 'unknown',
            blocked: false,
            age_restricted: false,
          }),
        };
      }
      if (url === `https://moderation-api.divine.video/check-result/${safeSha}`) {
        return {
          ok: true,
          json: async () => ({
            sha256: safeSha,
            moderated: true,
            action: 'SAFE',
            status: 'safe',
            blocked: false,
            quarantined: false,
            age_restricted: false,
            needs_review: false,
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    mockQuery
      .mockResolvedValueOnce([{
        id: '9'.repeat(64),
        pubkey: CREATOR,
        kind: 30005,
        created_at: 200,
        content: '',
        sig: '8'.repeat(128),
        tags: [
          ['d', 'moderation-series'],
          ['title', 'Moderation Series'],
          ['series', 'true'],
          ['a', `34236:${CREATOR}:ep-1`],
          ['a', `34236:${CREATOR}:ep-2`],
          ['a', `34236:${CREATOR}:ep-3`],
          ['a', `34236:${CREATOR}:ep-4`],
          ['a', `34236:${CREATOR}:ep-5`],
          ['a', `34236:${CREATOR}:ep-6`],
          ['a', `34236:${CREATOR}:ep-7`],
          ['a', `34236:${CREATOR}:ep-8`],
          ['a', `34236:${CREATOR}:ep-9`],
        ],
      }])
      .mockResolvedValueOnce([
        makeVideoEvent(restrictedId, CREATOR, 'ep-1', 'Age Gated', restrictedSha),
        makeVideoEvent(blockedId, CREATOR, 'ep-2', 'Blocked', blockedSha),
        makeVideoEvent(deletedDecisionId, CREATOR, 'ep-3', 'Removed', deletedDecisionSha),
        makeVideoEvent(empty200Id, CREATOR, 'ep-4', 'Empty 200', empty200Sha),
        makeVideoEvent(paddedHashId, CREATOR, 'ep-5', 'Padded Hash', paddedHashSha),
        makeVideoEvent(failedCheckId, CREATOR, 'ep-6', 'Check Failed', failedSha),
        makeVideoEvent(noHashId, CREATOR, 'ep-7', 'No Hash'),
        makeVideoEvent(unscannedSafeId, CREATOR, 'ep-8', 'Unscanned Valid', unscannedSafeSha),
        makeVideoEvent(safeId, CREATOR, 'ep-9', 'Safe', safeSha),
      ])
      .mockResolvedValueOnce([]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.series[0].previews.map((p) => ({
      id: p.videoId,
      mask: p.maskThumbnail,
      ageRestricted: p.video?.ageRestricted ?? false,
    }))).toEqual([
      { id: restrictedId, mask: true, ageRestricted: true },
      { id: blockedId, mask: true, ageRestricted: false },
      { id: deletedDecisionId, mask: true, ageRestricted: false },
      { id: empty200Id, mask: true, ageRestricted: false },
      { id: paddedHashId, mask: true, ageRestricted: false },
      { id: failedCheckId, mask: true, ageRestricted: false },
      { id: noHashId, mask: true, ageRestricted: false },
      { id: unscannedSafeId, mask: false, ageRestricted: false },
      { id: safeId, mask: false, ageRestricted: false },
    ]);
    // Media-level age restriction is enriched before `shouldHideVideo` runs so hide-age-restricted
    // viewers also have the episode filtered out.
    expect(seenAgeRestrictedFlags.get(restrictedId)).toBe(true);
  });

  it('suppresses event-ID-only deletions across subsequent relay failures while allowing a recreated revision', async () => {
    const deletedEventId = 'e'.repeat(64);
    const recreatedEventId = 'f'.repeat(64);

    const makeCardResponse = () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            event_id: deletedEventId,
            kind: 30005,
            pubkey: CREATOR,
            d_tag: 'event-deleted-series',
            title: 'Gone By Event ID',
            description: '',
            item_count: 1,
            member_count: 0,
            is_series: true,
            updated_at: 200,
            previews: [],
          },
        ],
        pagination: { has_more: false },
      }),
    });

    // Pass 1: relay returns no surviving 30005 and an owner kind-5 deleting `deletedEventId` via #e only.
    mockFetch.mockResolvedValueOnce(makeCardResponse());
    mockQuery
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: '5'.repeat(64),
        pubkey: CREATOR,
        kind: 5,
        created_at: 250,
        content: '',
        sig: '6'.repeat(128),
        tags: [['e', deletedEventId]],
      }]);

    const queryClient1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient1),
    });
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    expect(first.result.current.series).toEqual([]);

    // Pass 2: subsequent relay outage still keeps the confirmed deleted event_id suppressed.
    mockFetch.mockResolvedValueOnce(makeCardResponse());
    mockQuery.mockRejectedValueOnce(new Error('relay offline')).mockRejectedValueOnce(new Error('relay offline'));

    const queryClient2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const second = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient2),
    });
    await waitFor(() => expect(second.result.current.isSuccess).toBe(true));
    expect(second.result.current.series).toEqual([]);

    // Pass 3: owner recreates the series with a new event_id -> appears!
    mockFetch.mockResolvedValueOnce(makeCardResponse());
    mockQuery
      .mockResolvedValueOnce([{
        id: recreatedEventId,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 400,
        content: '',
        sig: '7'.repeat(128),
        tags: [
          ['d', 'event-deleted-series'],
          ['title', 'Recreated Series'],
          ['series', 'true'],
          ['a', `34236:${CREATOR}:ep-1`],
        ],
      }])
      .mockResolvedValueOnce([{
        id: '5'.repeat(64),
        pubkey: CREATOR,
        kind: 5,
        created_at: 250,
        content: '',
        sig: '6'.repeat(128),
        tags: [['e', deletedEventId]],
      }]);

    const queryClient3 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const third = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient3),
    });
    await waitFor(() => expect(third.result.current.isSuccess).toBe(true));
    expect(third.result.current.series.map((s) => s.title)).toEqual(['Recreated Series']);
  });

  it('reconciles a multi-target owner deletion for an earlier page hydrated revision and ignores foreign deletions while respecting cleared fields', async () => {
    const restEventId = '1'.repeat(64);
    const hydratedEventId = '2'.repeat(64);
    const page2EventId = '3'.repeat(64);
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              event_id: restEventId,
              kind: 30005,
              pubkey: CREATOR,
              d_tag: 'cleared-fields-series',
              title: 'Old Title',
              description: 'Stale REST description',
              image: 'https://media.divine.video/stale.jpg',
              item_count: 1,
              member_count: 0,
              is_series: true,
              updated_at: 200,
              previews: [],
            },
          ],
          pagination: { has_more: true, next_cursor: 'page-2' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              event_id: page2EventId,
              kind: 30005,
              pubkey: CREATOR,
              d_tag: 'page-2-series',
              title: 'Page 2 Series',
              description: '',
              item_count: 1,
              member_count: 0,
              is_series: true,
              updated_at: '2026-12-10T09:00:00Z',
              previews: [],
            },
          ],
          pagination: { has_more: false },
        }),
      });

    mockQuery
      // Page 1 lists: hydrated revision has cleared description & image and a distinct event ID.
      .mockResolvedValueOnce([{
        id: hydratedEventId,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 300,
        content: '',
        sig: '8'.repeat(128),
        tags: [
          ['d', 'cleared-fields-series'],
          ['title', 'Fresh Title'],
          ['series', 'true'],
          ['a', `34236:${CREATOR}:ep-1`],
        ],
      }])
      // Page 1 deletions: foreign deletion from OTHER targeting hydratedEventId must be ignored!
      .mockResolvedValueOnce([{
        id: '7'.repeat(64),
        pubkey: OTHER,
        kind: 5,
        created_at: 350,
        content: '',
        sig: '6'.repeat(128),
        tags: [['e', hydratedEventId]],
      }])
      // Page 2 lists: none.
      .mockResolvedValueOnce([])
      // Page 2 deletions: single multi-target owner kind-5 deleting BOTH page 1's hydratedEventId and page 2's distinct page2EventId!
      .mockResolvedValueOnce([{
        id: '9'.repeat(64),
        pubkey: CREATOR,
        kind: 5,
        created_at: 400,
        content: '',
        sig: 'a'.repeat(128),
        tags: [['e', hydratedEventId], ['e', page2EventId]],
      }]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.series).toHaveLength(1);
    expect(result.current.series[0]).toMatchObject({
      title: 'Fresh Title',
      description: undefined,
      image: undefined,
      eventId: hydratedEventId,
    });

    await result.current.fetchNextPage();
    await waitFor(() => expect(result.current.series).toEqual([]));

    // Refetching the same pages (online with filtered relay results OR during a relay outage)
    // must NOT restore the superseded REST card `restEventId`.
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              event_id: restEventId,
              kind: 30005,
              pubkey: CREATOR,
              d_tag: 'cleared-fields-series',
              title: 'Old Title',
              description: 'Stale REST description',
              image: 'https://media.divine.video/stale.jpg',
              item_count: 1,
              member_count: 0,
              is_series: true,
              updated_at: 200,
              previews: [],
            },
          ],
          pagination: { has_more: false },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              event_id: restEventId,
              kind: 30005,
              pubkey: CREATOR,
              d_tag: 'cleared-fields-series',
              title: 'Old Title',
              description: 'Stale REST description',
              image: 'https://media.divine.video/stale.jpg',
              item_count: 1,
              member_count: 0,
              is_series: true,
              updated_at: 200,
              previews: [],
            },
          ],
          pagination: { has_more: false },
        }),
      });
    // Refetch 1: relay returns empty (cached client stripped deleted revision) -> stays suppressed.
    mockQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const queryClient2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const refetched = renderHook(() => useSeriesDiscovery(), { wrapper: createWrapper(queryClient2) });
    await waitFor(() => expect(refetched.result.current.isSuccess).toBe(true));
    expect(refetched.result.current.series).toEqual([]);

    // Refetch 2: genuine new recreation with a distinct event ID `recreatedEventId` -> appears!
    const recreatedEventId = '4'.repeat(64);
    mockQuery
      .mockResolvedValueOnce([{
        id: recreatedEventId,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 500,
        content: '',
        sig: 'b'.repeat(128),
        tags: [
          ['d', 'cleared-fields-series'],
          ['title', 'Brand New Recreation'],
          ['series', 'true'],
          ['a', `34236:${CREATOR}:ep-1`],
        ],
      }])
      .mockResolvedValueOnce([]);
    const queryClient3 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const recreated = renderHook(() => useSeriesDiscovery(), { wrapper: createWrapper(queryClient3) });
    await waitFor(() => expect(recreated.result.current.isSuccess).toBe(true));
    expect(recreated.result.current.series.map((s) => ({ title: s.title, eventId: s.eventId }))).toEqual([
      { title: 'Brand New Recreation', eventId: recreatedEventId },
    ]);
  });

  it('queries #e deletions for previously hydrated event IDs and does not propagate deletions from an older lagging relay revision onto a newer REST recreation', async () => {
    // Part A: REST card A (t=100) hydrates to newer B (t=200); next refresh sees a single-target
    // deletion naming ONLY B -> queries #e including B and suppresses A online and offline.
    const restA = 'a'.repeat(64);
    const hydratedB = 'b'.repeat(64);
    const makeAResponse = () => ({
      ok: true,
      json: async () => ({
        data: [{
          event_id: restA,
          kind: 30005,
          pubkey: CREATOR,
          d_tag: 'single-target-del',
          title: 'Rev A',
          description: '',
          item_count: 1,
          member_count: 0,
          is_series: true,
          updated_at: 100,
          previews: [],
        }],
        pagination: { has_more: false },
      }),
    });

    mockFetch.mockResolvedValueOnce(makeAResponse());
    mockQuery
      .mockResolvedValueOnce([{
        id: hydratedB,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 200,
        content: '',
        sig: '9'.repeat(128),
        tags: [['d', 'single-target-del'], ['title', 'Rev B'], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
      }])
      .mockResolvedValueOnce([]);

    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pass1 = renderHook(() => useSeriesDiscovery(), { wrapper: createWrapper(qc1) });
    await waitFor(() => expect(pass1.result.current.isSuccess).toBe(true));
    expect(pass1.result.current.series).toHaveLength(1);

    // Refresh: relay returns no surviving 30005 and a single-target kind-5 naming ONLY `hydratedB`.
    mockFetch.mockResolvedValueOnce(makeAResponse());
    mockQuery
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: '5'.repeat(64),
        pubkey: CREATOR,
        kind: 5,
        created_at: 250,
        content: '',
        sig: '8'.repeat(128),
        tags: [['e', hydratedB]],
      }]);
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pass2 = renderHook(() => useSeriesDiscovery(), { wrapper: createWrapper(qc2) });
    await waitFor(() => expect(pass2.result.current.isSuccess).toBe(true));
    // Verify the deletion query included the previously hydrated ID `hydratedB`.
    const lastDeletionFilters = mockQuery.mock.calls.at(-1)?.[0] as Array<{ '#e'?: string[] }>;
    expect(lastDeletionFilters.some((f) => f['#e']?.includes(hydratedB))).toBe(true);
    expect(pass2.result.current.series).toEqual([]);

    // Subsequent offline outage still suppresses `restA`.
    mockFetch.mockResolvedValueOnce(makeAResponse());
    mockQuery.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    const qc3 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pass3 = renderHook(() => useSeriesDiscovery(), { wrapper: createWrapper(qc3) });
    await waitFor(() => expect(pass3.result.current.isSuccess).toBe(true));
    expect(pass3.result.current.series).toEqual([]);

    // Part B: REST recreation C (t=300) while lagging relay returns older B2 (t=200),
    // then B2 is deleted -> C must NOT be marked deleted!
    const restC = 'c'.repeat(64);
    const laggingB2 = 'd'.repeat(64);
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{
          event_id: restC,
          kind: 30005,
          pubkey: CREATOR,
          d_tag: 'rest-ahead',
          title: 'Recreation C',
          description: '',
          item_count: 1,
          member_count: 0,
          is_series: true,
          updated_at: 300,
          previews: [],
        }],
        pagination: { has_more: false },
      }),
    });
    mockQuery
      .mockResolvedValueOnce([{
        id: laggingB2,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 200,
        content: '',
        sig: '7'.repeat(128),
        tags: [['d', 'rest-ahead'], ['title', 'Lagging B2'], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
      }])
      .mockResolvedValueOnce([]);
    const qc4 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pass4 = renderHook(() => useSeriesDiscovery(), { wrapper: createWrapper(qc4) });
    await waitFor(() => expect(pass4.result.current.isSuccess).toBe(true));
    // While relay lags behind REST C@300, Discovery retains REST's newer summary and omits unverified counts.
    expect(pass4.result.current.series).toHaveLength(1);
    expect(pass4.result.current.series[0]).toMatchObject({
      title: 'Recreation C',
      eventId: restC,
      episodeCount: undefined,
    });

    // Delete older laggingB2, relay now serves Recreation C -> C MUST remain visible!
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{
          event_id: restC,
          kind: 30005,
          pubkey: CREATOR,
          d_tag: 'rest-ahead',
          title: 'Recreation C',
          description: '',
          item_count: 1,
          member_count: 0,
          is_series: true,
          updated_at: 300,
          previews: [],
        }],
        pagination: { has_more: false },
      }),
    });
    mockQuery
      .mockResolvedValueOnce([{
        id: restC,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 300,
        content: '',
        sig: '7'.repeat(128),
        tags: [['d', 'rest-ahead'], ['title', 'Recreation C'], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
      }])
      .mockResolvedValueOnce([{
        id: '6'.repeat(64),
        pubkey: CREATOR,
        kind: 5,
        created_at: 250,
        content: '',
        sig: '8'.repeat(128),
        tags: [['e', laggingB2]],
      }]);
    const qc5 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pass5 = renderHook(() => useSeriesDiscovery(), { wrapper: createWrapper(qc5) });
    await waitFor(() => expect(pass5.result.current.isSuccess).toBe(true));
    expect(pass5.result.current.series.map((s) => s.title)).toEqual(['Recreation C']);
  });

  it('suppresses intermediate revisions when the newest observed winner is deleted by event ID while still allowing a newer recreation', async () => {
    const revA = '1'.repeat(64);
    const revB = '2'.repeat(64);
    const revC = '3'.repeat(64);
    const revD = '4'.repeat(64);
    const makeRestCard = (eventId: string, updatedAt: number, title: string) => ({
      ok: true,
      json: async () => ({
        data: [{
          event_id: eventId,
          kind: 30005,
          pubkey: CREATOR,
          d_tag: 'multi-rev-series',
          title,
          description: '',
          item_count: 1,
          member_count: 0,
          is_series: true,
          updated_at: updatedAt,
          previews: [],
        }],
        pagination: { has_more: false },
      }),
    });
    const makeRelayRev = (id: string, createdAt: number, title: string): NostrEvent => ({
      id,
      pubkey: CREATOR,
      kind: 30005,
      created_at: createdAt,
      content: '',
      sig: '9'.repeat(128),
      tags: [['d', 'multi-rev-series'], ['title', title], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
    });

    // Pass 1: REST A@100 hydrates to B@200.
    mockFetch.mockResolvedValueOnce(makeRestCard(revA, 100, 'Rev A'));
    mockQuery.mockResolvedValueOnce([makeRelayRev(revB, 200, 'Rev B')]).mockResolvedValueOnce([]);
    const p1 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(p1.result.current.isSuccess).toBe(true));

    // Pass 2: REST still A@100 hydrates to C@300.
    mockFetch.mockResolvedValueOnce(makeRestCard(revA, 100, 'Rev A'));
    mockQuery.mockResolvedValueOnce([makeRelayRev(revC, 300, 'Rev C')]).mockResolvedValueOnce([]);
    const p2 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(p2.result.current.isSuccess).toBe(true));

    // Pass 3: Owner deletes C via #e while a lagging relay serves intermediate B@200 -> suppressed!
    mockFetch.mockResolvedValueOnce(makeRestCard(revA, 100, 'Rev A'));
    mockQuery
      .mockResolvedValueOnce([makeRelayRev(revB, 200, 'Rev B')])
      .mockResolvedValueOnce([{
        id: '5'.repeat(64),
        pubkey: CREATOR,
        kind: 5,
        created_at: 350,
        content: '',
        sig: '8'.repeat(128),
        tags: [['e', revC]],
      }]);
    const p3 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(p3.result.current.isSuccess).toBe(true));
    expect(p3.result.current.series).toEqual([]);

    // Pass 4: REST later serves intermediate B@200 alone during relay outage -> still suppressed!
    mockFetch.mockResolvedValueOnce(makeRestCard(revB, 200, 'Rev B'));
    mockQuery.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    const p4 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(p4.result.current.isSuccess).toBe(true));
    expect(p4.result.current.series).toEqual([]);

    // Pass 5: Genuine newer recreation D@400 appears!
    mockFetch.mockResolvedValueOnce(makeRestCard(revB, 200, 'Rev B'));
    mockQuery.mockResolvedValueOnce([makeRelayRev(revD, 400, 'Rev D')]).mockResolvedValueOnce([]);
    const p5 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(p5.result.current.isSuccess).toBe(true));
    expect(p5.result.current.series.map((s) => s.title)).toEqual(['Rev D']);
  });

  it('suppresses a stale REST card on a cold first visit when cachedNostr filters out a deleted newer relay revision, while allowing a newer recreation', async () => {
    const restA = '1'.repeat(64);
    const deletedC = '3'.repeat(64);
    const recreatedD = '4'.repeat(64);

    let activeRelayLists: NostrEvent[] = [{
      id: deletedC,
      pubkey: CREATOR,
      kind: 30005,
      created_at: 300,
      content: '',
      sig: '9'.repeat(128),
      tags: [['d', 'cold-deleted'], ['title', 'Deleted C'], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
    }];
    const relayDeletions: NostrEvent[] = [{
      id: '5'.repeat(64),
      pubkey: CREATOR,
      kind: 5,
      created_at: 350,
      content: '',
      sig: '8'.repeat(128),
      tags: [['e', deletedC]],
    }];

    const cached = createCachedNostr({
      query: async (filters, _opts?: CachedNostrQueryOptions) => {
        const out: NostrEvent[] = [];
        for (const filter of filters) {
          if (filter.kinds?.includes(30005)) {
            out.push(...activeRelayLists);
          }
          if (filter.kinds?.includes(5)) {
            const eTargets = filter['#e'] ?? [];
            for (const del of relayDeletions) {
              if (del.tags.some((tag) => tag[0] === 'e' && eTargets.includes(tag[1]))) {
                out.push(del);
              }
            }
          }
        }
        return out;
      },
      event: async () => {},
    });
    mockQuery.mockImplementation((filters, opts) => cached.query(filters, opts));

    const makeStaleRestResponse = () => ({
      ok: true,
      json: async () => ({
        data: [{
          event_id: restA,
          kind: 30005,
          pubkey: CREATOR,
          d_tag: 'cold-deleted',
          title: 'Stale REST A',
          description: '',
          item_count: 1,
          member_count: 0,
          is_series: true,
          updated_at: 100,
          previews: [],
        }],
        pagination: { has_more: false },
      }),
    });

    // Cold first load: cachedNostr sees C@300 and its owner #e deletion internally, propagates evidence,
    // and Discovery suppresses stale REST A@100 immediately.
    mockFetch.mockResolvedValueOnce(makeStaleRestResponse());
    const load1 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(load1.result.current.isSuccess).toBe(true));
    expect(load1.result.current.series).toEqual([]);

    // Second load still suppresses stale REST A@100.
    mockFetch.mockResolvedValueOnce(makeStaleRestResponse());
    const load2 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(load2.result.current.isSuccess).toBe(true));
    expect(load2.result.current.series).toEqual([]);

    // Control: genuine newer recreation D@400 appears!
    activeRelayLists = [{
      id: recreatedD,
      pubkey: CREATOR,
      kind: 30005,
      created_at: 400,
      content: '',
      sig: '7'.repeat(128),
      tags: [['d', 'cold-deleted'], ['title', 'Recreated D'], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
    }];
    mockFetch.mockResolvedValueOnce(makeStaleRestResponse());
    const load3 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(load3.result.current.isSuccess).toBe(true));
    expect(load3.result.current.series.map((s) => s.title)).toEqual(['Recreated D']);
  });

  it('preserves a newer REST summary when a surviving post-deletion relay revision exists behind REST', async () => {
    const coord = `30005:${CREATOR}:recreated-ahead`;
    const relayRev = '3'.repeat(64);
    const restRev = '4'.repeat(64);

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{
          event_id: restRev,
          kind: 30005,
          pubkey: CREATOR,
          d_tag: 'recreated-ahead',
          title: 'Newest REST Title',
          description: '',
          item_count: 2,
          member_count: 0,
          is_series: true,
          updated_at: 400,
          previews: [],
        }],
        pagination: { has_more: false },
      }),
    });
    // Coordinate deleted at t=250, surviving relay recreation at t=300, REST even newer at t=400.
    mockQuery
      .mockResolvedValueOnce([{
        id: relayRev,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 300,
        content: '',
        sig: '9'.repeat(128),
        tags: [['d', 'recreated-ahead'], ['title', 'Relay Recreation'], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
      }])
      .mockResolvedValueOnce([{
        id: '5'.repeat(64),
        pubkey: CREATOR,
        kind: 5,
        created_at: 250,
        content: '',
        sig: '8'.repeat(128),
        tags: [['a', coord], ['k', '30005']],
      }]);

    const { result } = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.series).toHaveLength(1);
    expect(result.current.series[0]).toMatchObject({
      title: 'Newest REST Title',
      eventId: restRev,
      episodeCount: undefined,
    });
  });

  it('keeps a converted ordinary list suppressed across lagging refreshes until a newer marked series revision exists', async () => {
    const staleId = '2'.repeat(64);
    const convertedId = '4'.repeat(64);
    const reMarkedId = '5'.repeat(64);
    const makeStaleRest = () => ({
      ok: true,
      json: async () => ({
        data: [{
          event_id: staleId,
          kind: 30005,
          pubkey: CREATOR,
          d_tag: 'converted-series',
          title: 'Stale Series',
          description: '',
          item_count: 1,
          member_count: 0,
          is_series: true,
          updated_at: 200,
          previews: [],
        }],
        pagination: { has_more: false },
      }),
    });

    // Pass 1: relay returns ordinary non-series conversion at t=400 -> card hidden!
    mockFetch.mockResolvedValueOnce(makeStaleRest());
    mockQuery
      .mockResolvedValueOnce([{
        id: convertedId,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 400,
        content: '',
        sig: '9'.repeat(128),
        tags: [['d', 'converted-series'], ['title', 'Now Plain'], ['a', `34236:${CREATOR}:ep-1`]],
      }])
      .mockResolvedValueOnce([]);
    const p1 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(p1.result.current.isSuccess).toBe(true));
    expect(p1.result.current.series).toEqual([]);

    // Pass 2: lagging refresh where BOTH REST and relay return stale marked series at t=200 -> MUST stay hidden!
    mockFetch.mockResolvedValueOnce(makeStaleRest());
    mockQuery
      .mockResolvedValueOnce([{
        id: staleId,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 200,
        content: '',
        sig: '9'.repeat(128),
        tags: [['d', 'converted-series'], ['title', 'Stale Series'], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
      }])
      .mockResolvedValueOnce([]);
    const p2 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(p2.result.current.isSuccess).toBe(true));
    expect(p2.result.current.series).toEqual([]);

    // Pass 3: owner re-marks it as a series at t=500 -> appears!
    mockFetch.mockResolvedValueOnce(makeStaleRest());
    mockQuery
      .mockResolvedValueOnce([{
        id: reMarkedId,
        pubkey: CREATOR,
        kind: 30005,
        created_at: 500,
        content: '',
        sig: '9'.repeat(128),
        tags: [['d', 'converted-series'], ['title', 'Back As Series'], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
      }])
      .mockResolvedValueOnce([]);
    const p3 = renderHook(() => useSeriesDiscovery(), {
      wrapper: createWrapper(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
    });
    await waitFor(() => expect(p3.result.current.isSuccess).toBe(true));
    expect(p3.result.current.series.map((s) => s.title)).toEqual(['Back As Series']);
  });

  it('allows circuit breaker recovery after the 30-second cooldown with pure read-only availability checks', () => {
    vi.useFakeTimers();
    try {
      const apiUrl = 'https://api.divine.video';
      recordFunnelcakeFailure(apiUrl, 'err1');
      recordFunnelcakeFailure(apiUrl, 'err2');
      recordFunnelcakeFailure(apiUrl, 'err3');
      expect(isFunnelcakeAvailable(apiUrl)).toBe(false);

      vi.advanceTimersByTime(31_000);
      // Repeated availability checks (e.g. React Query `enabled` + `queryFn`) remain side-effect free.
      expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
      expect(isFunnelcakeAvailable(apiUrl)).toBe(true);

      recordFunnelcakeSuccess(apiUrl);
      expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses checkArchiveMedia default /check-result/{sha256} URL by default and honors explicit moderationService.baseUrl override', async () => {
    const safeSha = '9'.repeat(64);
    const ep1Id = '1'.repeat(64);
    const seenUrls: string[] = [];
    const originalBaseUrl = API_CONFIG.moderationService.baseUrl;

    const runWithOverride = async (overrideBase: string, expectedModerationUrl: string) => {
      seenUrls.length = 0;
      (API_CONFIG.moderationService as { baseUrl: string }).baseUrl = overrideBase;
      mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.includes('/api/v2/lists/discover')) {
          return {
            ok: true,
            json: async () => ({
              data: [{
                event_id: 'a'.repeat(64),
                kind: 30005,
                pubkey: CREATOR,
                d_tag: 'mod-url-series',
                title: 'Mod URL Series',
                description: '',
                item_count: 1,
                member_count: 0,
                is_series: true,
                updated_at: 100,
                previews: [{ id: ep1Id, pubkey: CREATOR, title: 'Ep 1', thumbnail: 'https://media.divine.video/1.jpg' }],
              }],
              pagination: { has_more: false },
            }),
          };
        }
        if (url === expectedModerationUrl) {
          return {
            ok: true,
            json: async () => ({
              sha256: safeSha,
              moderated: true,
              action: 'SAFE',
              status: 'safe',
              blocked: false,
              quarantined: false,
              age_restricted: false,
              needs_review: false,
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      });
      mockQuery
        .mockResolvedValueOnce([{
          id: 'a'.repeat(64),
          pubkey: CREATOR,
          kind: 30005,
          created_at: 100,
          content: '',
          sig: '8'.repeat(128),
          tags: [['d', 'mod-url-series'], ['title', 'Mod URL Series'], ['series', 'true'], ['a', `34236:${CREATOR}:ep-1`]],
        }])
        .mockResolvedValueOnce([
          makeVideoEvent(ep1Id, CREATOR, 'ep-1', 'Ep 1', safeSha),
        ])
        .mockResolvedValueOnce([]);
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result } = renderHook(() => useSeriesDiscovery(), { wrapper: createWrapper(qc) });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(seenUrls).toContain(expectedModerationUrl);
      expect(result.current.series[0]?.previews[0]?.maskThumbnail).toBe(false);
    };

    try {
      await runWithOverride('', `https://moderation-api.divine.video/check-result/${safeSha}`);
      await runWithOverride(
        'https://proxy.example.test',
        `https://proxy.example.test/api/moderation/check-result/${safeSha}`,
      );
    } finally {
      (API_CONFIG.moderationService as { baseUrl: string }).baseUrl = originalBaseUrl;
    }
  });

  it('binds moderation checks to the selected rendition and thumbnail, keeping ambiguous or cross-rendition previews masked', async () => {
    const primaryAgeSha = '1'.repeat(64);
    const alternateSafeSha = '2'.repeat(64);
    const crossThumbAgeSha = '3'.repeat(64);
    const epDivinePrimaryId = 'a'.repeat(64);
    const epExternalNoHashId = 'b'.repeat(64);
    const epCrossThumbId = 'c'.repeat(64);
    const epUnboundFallbackId = 'd'.repeat(64);
    const checkedModerationUrls: string[] = [];

    mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://moderation-api.divine.video/check-result/')) {
        checkedModerationUrls.push(url);
      }
      if (url.includes('/api/v2/lists/discover')) {
        return {
          ok: true,
          json: async () => ({
            data: [{
              event_id: '9'.repeat(64),
              kind: 30005,
              pubkey: CREATOR,
              d_tag: 'multi-rendition-series',
              title: 'Multi Rendition Series',
              description: '',
              item_count: 4,
              member_count: 0,
              is_series: true,
              updated_at: 200,
              previews: [
                { id: epDivinePrimaryId, pubkey: CREATOR, title: 'Primary Age', thumbnail: `https://media.divine.video/${primaryAgeSha}.jpg` },
                { id: epExternalNoHashId, pubkey: CREATOR, title: 'External Unhashed', thumbnail: 'https://cdn.example.test/primary.jpg' },
                { id: epCrossThumbId, pubkey: CREATOR, title: 'Cross Thumb Age', thumbnail: `https://media.divine.video/${crossThumbAgeSha}.jpg` },
                { id: epUnboundFallbackId, pubkey: CREATOR, title: 'Unbound REST Thumb', thumbnail: 'https://external.example.test/unbound.jpg' },
              ],
            }],
            pagination: { has_more: false },
          }),
        };
      }
      if (url === `https://moderation-api.divine.video/check-result/${alternateSafeSha}`) {
        return {
          ok: true,
          json: async () => ({
            sha256: alternateSafeSha,
            moderated: true,
            action: 'SAFE',
            status: 'safe',
            blocked: false,
            quarantined: false,
            age_restricted: false,
            needs_review: false,
          }),
        };
      }
      if (
        url === `https://moderation-api.divine.video/check-result/${primaryAgeSha}`
        || url === `https://moderation-api.divine.video/check-result/${crossThumbAgeSha}`
      ) {
        const sha = url.endsWith(primaryAgeSha) ? primaryAgeSha : crossThumbAgeSha;
        return {
          ok: true,
          json: async () => ({
            sha256: sha,
            moderated: true,
            action: 'AGE_RESTRICTED',
            status: 'age_restricted',
            blocked: false,
            quarantined: false,
            age_restricted: true,
            needs_review: false,
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    // Episode 1: selected Divine MP4 has NO explicit x tag (hash comes from its URL = primaryAgeSha),
    // while a second rendition carries x = alternateSafeSha. Must check primaryAgeSha (NOT alternateSafeSha)!
    const epDivinePrimary: NostrEvent = {
      id: epDivinePrimaryId,
      pubkey: CREATOR,
      kind: 34236,
      created_at: 100,
      content: 'Primary Age',
      sig: '9'.repeat(128),
      tags: [
        ['d', 'ep-1'],
        ['title', 'Primary Age'],
        ['imeta', `url https://media.divine.video/${primaryAgeSha}.mp4`, 'm video/mp4', `image https://media.divine.video/${primaryAgeSha}.jpg`],
        ['imeta', 'url https://cdn.example.test/alt.mp4', 'm video/mp4', `x ${alternateSafeSha}`],
      ],
    };
    // Episode 2: selected external MP4 has NO hash, while a second rendition carries x = alternateSafeSha.
    // Must fail closed (masked), never borrowing alternateSafeSha!
    const epExternalNoHash: NostrEvent = {
      id: epExternalNoHashId,
      pubkey: CREATOR,
      kind: 34236,
      created_at: 100,
      content: 'External Unhashed',
      sig: '9'.repeat(128),
      tags: [
        ['d', 'ep-2'],
        ['title', 'External Unhashed'],
        ['imeta', 'url https://cdn.example.test/primary.mp4', 'm video/mp4', 'image https://cdn.example.test/primary.jpg'],
        ['imeta', 'url https://cdn.example.test/alt.mp4', 'm video/mp4', `x ${alternateSafeSha}`],
      ],
    };
    // Episode 3: selected MP4 is alternateSafeSha (higher-scoring MP4 on media.divine.video with
    // NO image tag), while a lower-priority alternate webm rendition supplies the cross-rendition
    // thumbnail (crossThumbAgeSha = AGE_RESTRICTED). Must check BOTH hashes and keep masked!
    const epCrossThumb: NostrEvent = {
      id: epCrossThumbId,
      pubkey: CREATOR,
      kind: 34236,
      created_at: 100,
      content: 'Cross Thumb Age',
      sig: '9'.repeat(128),
      tags: [
        ['d', 'ep-3'],
        ['title', 'Cross Thumb Age'],
        ['imeta', `url https://media.divine.video/${alternateSafeSha}.mp4`, 'm video/mp4', 'dim 1080x1920', `x ${alternateSafeSha}`],
        ['imeta', 'url https://cdn.example.test/alt.webm', 'm video/webm', `image https://media.divine.video/${crossThumbAgeSha}.jpg`],
      ],
    };
    // Episode 4: single-rendition video passes moderation (alternateSafeSha = SAFE) with NO image
    // inside imeta, while an unbound top-level external image tag supplies the thumbnail ->
    // must fail closed and keep the placeholder!
    const epUnboundFallback: NostrEvent = {
      id: epUnboundFallbackId,
      pubkey: CREATOR,
      kind: 34236,
      created_at: 100,
      content: 'Unbound REST Thumb',
      sig: '9'.repeat(128),
      tags: [
        ['d', 'ep-4'],
        ['title', 'Unbound REST Thumb'],
        ['image', 'https://external.example.test/unbound.jpg'],
        ['imeta', `url https://media.divine.video/${alternateSafeSha}.mp4`, 'm video/mp4', `x ${alternateSafeSha}`],
      ],
    };

    mockQuery
      .mockResolvedValueOnce([{
        id: '9'.repeat(64),
        pubkey: CREATOR,
        kind: 30005,
        created_at: 200,
        content: '',
        sig: '8'.repeat(128),
        tags: [
          ['d', 'multi-rendition-series'],
          ['title', 'Multi Rendition Series'],
          ['series', 'true'],
          ['a', `34236:${CREATOR}:ep-1`],
          ['a', `34236:${CREATOR}:ep-2`],
          ['a', `34236:${CREATOR}:ep-3`],
          ['a', `34236:${CREATOR}:ep-4`],
        ],
      }])
      .mockResolvedValueOnce([epDivinePrimary, epExternalNoHash, epCrossThumb, epUnboundFallback])
      .mockResolvedValueOnce([]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useSeriesDiscovery(), { wrapper: createWrapper(qc) });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    const previews = result.current.series[0]?.previews ?? [];
    // Confirm Episode 3 actually selected the primary safe MP4 while rendering the cross-rendition
    // thumbnail, and that BOTH hashes were checked!
    const ep3Preview = previews.find((p) => p.videoId === epCrossThumbId);
    expect(ep3Preview?.video?.videoUrl).toBe(`https://media.divine.video/${alternateSafeSha}.mp4`);
    expect(ep3Preview?.thumbnailUrl).toBe(`https://media.divine.video/${crossThumbAgeSha}.jpg`);
    expect(checkedModerationUrls).toContain(`https://moderation-api.divine.video/check-result/${alternateSafeSha}`);
    expect(checkedModerationUrls).toContain(`https://moderation-api.divine.video/check-result/${crossThumbAgeSha}`);
    const ep4Preview = previews.find((p) => p.videoId === epUnboundFallbackId);
    expect(ep4Preview?.thumbnailUrl).toBe('https://external.example.test/unbound.jpg');

    expect(previews.map((p) => ({
      id: p.videoId,
      moderationVerified: p.moderationVerified,
      maskThumbnail: p.maskThumbnail,
      ageRestricted: p.video?.ageRestricted ?? false,
    }))).toEqual([
      { id: epDivinePrimaryId, moderationVerified: false, maskThumbnail: true, ageRestricted: true },
      { id: epExternalNoHashId, moderationVerified: false, maskThumbnail: true, ageRestricted: false },
      { id: epCrossThumbId, moderationVerified: false, maskThumbnail: true, ageRestricted: true },
      { id: epUnboundFallbackId, moderationVerified: false, maskThumbnail: true, ageRestricted: false },
    ]);
  });
});
