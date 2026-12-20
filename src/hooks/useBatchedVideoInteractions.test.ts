// ABOUTME: Tests for useBatchedVideoInteractions
// ABOUTME: A page-wide read updates each video's own record, unless that record is newer

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

import { useBatchedVideoInteractions } from './useBatchedVideoInteractions';
import { resetRecentLikeActions } from '@/lib/recentLikeActions';
import { videoUserInteractionsKey } from '@/lib/videoUserInteractions';

const { read, source } = vi.hoisted(() => {
  const read = vi.fn();
  const nostr = {
    query: vi.fn(),
    relay: () => ({
      async *req(filters: unknown) {
        for (const event of await read(filters)) yield ['EVENT', 'sub', event];
        yield ['EOSE', 'sub'];
      },
    }),
  };
  return { read, source: { nostr, mainRelayUrl: 'wss://main.example', otherRelayUrls: [], builtInRelayUrls: [] } };
});

vi.mock('@/hooks/useInteractionSource', () => ({ useInteractionSource: () => source }));
vi.mock('@/lib/debug', () => ({ debugLog: vi.fn() }));

const VIEWER = 'd2'.repeat(32);
const VIDEO = { id: '01'.repeat(32), pubkey: 'c1'.repeat(32), vineId: 'v1' };
const KEY = videoUserInteractionsKey(VIDEO.id, VIEWER);
const NOT_LIKED = { hasLiked: false, hasReposted: false, likeEventId: null, repostEventId: null };
const LIKE = { id: 'like-1', kind: 7, pubkey: VIEWER, content: '+', tags: [['e', VIDEO.id]], created_at: 1, sig: 's' };

describe('useBatchedVideoInteractions', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    resetRecentLikeActions();
    read.mockReset().mockImplementation(async ([filter]) => (filter.kinds.includes(7) ? [LIKE] : []));
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  afterEach(() => queryClient.clear());

  function renderBatch() {
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);
    return renderHook(() => useBatchedVideoInteractions([VIDEO], VIEWER), { wrapper });
  }

  it('replaces an older answer kept for a video', async () => {
    queryClient.setQueryData(KEY, NOT_LIKED, { updatedAt: Date.now() - 240_000 });
    const { result } = renderBatch();

    await waitFor(() => expect(result.current.interactions.get(VIDEO.id)).toMatchObject({ hasLiked: true }));
    expect(queryClient.getQueryData(KEY)).toMatchObject({ hasLiked: true, likeEventId: 'like-1' });
  });

  it('keeps what changed while it was reading', async () => {
    const newer = { hasLiked: false, hasReposted: true, likeEventId: null, repostEventId: 'r1' };
    read.mockImplementation(async ([filter]) => {
      queryClient.setQueryData(KEY, newer, { updatedAt: Date.now() + 1_000 });
      return filter.kinds.includes(7) ? [LIKE] : [];
    });
    const { result } = renderBatch();

    await waitFor(() => expect(result.current.interactions.size).toBe(1));
    expect(queryClient.getQueryData(KEY)).toEqual(newer);
  });
});
