// ABOUTME: Tests for useBatchedVideoInteractions
// ABOUTME: A page-wide read updates each video's own record, unless that record is newer

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

import { useBatchedVideoInteractions } from './useBatchedVideoInteractions';
import { resetRecentLikeActions, setRecentLikeAction } from '@/lib/recentLikeActions';
import { videoUserInteractionsKey, videoUserInteractionsQuery, type InteractionSource } from '@/lib/videoUserInteractions';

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

  it('keeps a repost the relay does not serve yet', async () => {
    const reposted = { ...NOT_LIKED, hasReposted: true, repostEventId: 'r1' };
    const updatedAt = Date.now() - 10_000;
    queryClient.setQueryData(KEY, reposted, { updatedAt });
    const { result } = renderBatch();

    await waitFor(() => expect(result.current.interactions.size).toBe(1));
    expect(queryClient.getQueryData(KEY)).toEqual({ ...reposted, hasLiked: true, likeEventId: 'like-1' });
    // Neither older nor newer than it was: a card reads for itself when it would have anyway.
    expect(queryClient.getQueryState(KEY)).toMatchObject({ dataUpdatedAt: updatedAt, isInvalidated: false });
  });

  it.each([
    ['made', { hasReposted: false, repostEventId: null }, { hasReposted: true, repostEventId: 'r1' }],
    ['removed', { hasReposted: true, repostEventId: 'r1' }, { hasReposted: false, repostEventId: null }],
  ])('lets a card read again and see a repost %s on the video page', async (_, before, after) => {
    const repost = { ...LIKE, id: 'r1', kind: 16, content: '', tags: [['a', `34236:${VIDEO.pubkey}:${VIDEO.vineId}`]] };
    read.mockImplementation(async ([filter]) => (filter.kinds.includes(7) && after.hasReposted ? [repost] : []));
    queryClient.setQueryData(KEY, { ...NOT_LIKED, ...before });
    await queryClient.invalidateQueries({ queryKey: KEY }); // as the video page does after either
    const { result } = renderBatch();
    await waitFor(() => expect(result.current.interactions.size).toBe(1));

    // What a card does when it appears: read only if the record is stale.
    await queryClient.fetchQuery(videoUserInteractionsQuery(source as unknown as InteractionSource, VIDEO, VIEWER));
    expect(queryClient.getQueryData(KEY)).toEqual({ ...NOT_LIKED, ...after });
  });

  it('keeps a repost made while it was reading, and still adds the like it found', async () => {
    read.mockImplementation(async ([filter]) => {
      queryClient.setQueryData(KEY, { ...NOT_LIKED, hasReposted: true, repostEventId: 'r1' }, { updatedAt: Date.now() + 1_000 });
      return filter.kinds.includes(7) ? [LIKE] : [];
    });
    const { result } = renderBatch();

    await waitFor(() => expect(result.current.interactions.size).toBe(1));
    expect(queryClient.getQueryData(KEY)).toEqual({
      hasLiked: true, likeEventId: 'like-1', hasReposted: true, repostEventId: 'r1',
    });
  });

  it('does not bring back a like taken back while it was reading', async () => {
    queryClient.setQueryData(KEY, { ...NOT_LIKED, hasLiked: true, likeEventId: 'like-1' });
    read.mockImplementation(async ([filter]) => {
      setRecentLikeAction(VIEWER, `34236:${VIDEO.pubkey}:${VIDEO.vineId}`, {
        hasLiked: false, likeEventId: null, removedLikeIds: ['like-1'],
      });
      queryClient.setQueryData(KEY, NOT_LIKED, { updatedAt: Date.now() + 1_000 });
      return filter.kinds.includes(7) ? [LIKE] : [];
    });
    const { result } = renderBatch();

    await waitFor(() => expect(result.current.interactions.size).toBe(1));
    expect(queryClient.getQueryData(KEY)).toEqual(NOT_LIKED);
  });

  it('keeps a like another read found while this one found none', async () => {
    const liked = { ...NOT_LIKED, hasLiked: true, likeEventId: 'elsewhere' };
    read.mockImplementation(async () => {
      queryClient.setQueryData(KEY, liked, { updatedAt: Date.now() + 1_000 });
      return [];
    });
    const { result } = renderBatch();

    await waitFor(() => expect(result.current.interactions.size).toBe(1));
    expect(queryClient.getQueryData(KEY)).toEqual(liked);
  });
});
