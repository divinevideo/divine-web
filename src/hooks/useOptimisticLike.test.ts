// ABOUTME: Tests for optimistic like cache updates and Nostr publish calls
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import React from 'react';
import { getEventHash } from 'nostr-tools';

import { useOptimisticRepost } from './useOptimisticRepost';
import { useBatchedVideoInteractions } from './useBatchedVideoInteractions';
import type { VideoSocialMetrics } from '@/hooks/useVideoSocialMetrics';
import type { UserInteractions } from '@/types/video';
import { getRecentLikeAction, resetRecentLikeActions } from '@/lib/recentLikeActions';
import { readVideoInteractions, videoUserInteractionsQuery, type InteractionSource } from '@/lib/videoUserInteractions';

const repostAsync = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/usePublishVideo', () => ({ useRepostVideo: () => ({ mutateAsync: repostAsync }) }));

const publishAsync = vi.hoisted(() => vi.fn());
const toastFn = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useNostrPublish', () => ({
  useNostrPublish: () => ({
    mutateAsync: publishAsync,
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({
    toast: toastFn,
  }),
}));

const { mainRelay, nostrQuery, source } = vi.hoisted(() => {
  const mainRelay = { read: vi.fn() };
  const nostrQuery = vi.fn();
  const nostr = {
    query: nostrQuery,
    relay: () => ({
      async *req(filters: unknown) {
        for (const event of await mainRelay.read(filters)) yield ['EVENT', 'sub', event];
        yield ['EOSE', 'sub'];
      },
    }),
  };
  return { mainRelay, nostrQuery, source: { nostr, mainRelayUrl: 'wss://main.example' as string | null, otherRelayUrls: [] as string[], builtInRelayUrls: [] as string[] } };
});

vi.mock('@/hooks/useInteractionSource', () => ({
  useInteractionSource: () => source,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
}));

const VIDEO_ID = '01' + 'ab'.repeat(31);
const AUTHOR_PK = 'c1' + 'ab'.repeat(31);
const VIEWER_PK = 'd2' + 'ab'.repeat(31);
const VINE_ID = 'vine-xyz';

function metricsKey(vineId: string | null) {
  return ['video-social-metrics', VIDEO_ID, AUTHOR_PK, vineId] as const;
}

function interactionsKey() {
  return ['video-user-interactions', VIDEO_ID, VIEWER_PK] as const;
}

function createHarness() {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });
  function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  }
  return { queryClient, Wrapper };
}

describe('useOptimisticLike', () => {
  let useOptimisticLike: typeof import('./useOptimisticLike').useOptimisticLike;

  beforeEach(async () => {
    vi.clearAllMocks();
    publishAsync.mockReset().mockResolvedValue({ id: 'signed-like-id' });
    mainRelay.read.mockReset().mockResolvedValue([]);
    nostrQuery.mockReset().mockResolvedValue([]);
    source.mainRelayUrl = 'wss://main.example';
    source.otherRelayUrls = [];
    source.builtInRelayUrls = [];
    resetRecentLikeActions();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const mod = await import('./useOptimisticLike');
    useOptimisticLike = mod.useOptimisticLike;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('unlikes optimistically and publishes kind 5 delete when like event id exists', async () => {
    const { queryClient, Wrapper } = createHarness();
    const mKey = metricsKey(VINE_ID);
    const iKey = interactionsKey();

    const previousMetrics: VideoSocialMetrics = {
      likeCount: 3,
      repostCount: 0,
      viewCount: 10,
      loopCount: 0,
      commentCount: 1,
      likes: [],
      reposts: [],
    };
    const previousInteractions: UserInteractions = {
      hasLiked: true,
      hasReposted: false,
      likeEventId: 'like-event-hex',
      repostEventId: null,
    };

    queryClient.setQueryData(mKey, previousMetrics);
    queryClient.setQueryData(iKey, previousInteractions);

    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    expect(queryClient.getQueryData(mKey)).toMatchObject({ likeCount: 2 });
    expect(queryClient.getQueryData(iKey)).toMatchObject({
      hasLiked: false,
      likeEventId: null,
    });

    expect(publishAsync).toHaveBeenCalledWith({
      kind: 5,
      content: 'Unliked',
      tags: [['e', 'like-event-hex'], ['k', '7']],
      expectedPubkey: VIEWER_PK,
    });
    expect(toastFn).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'videoPage.unlikedTitle',
      })
    );
  });

  it('leaves a record that was due for another read due, since a like says nothing about the repost', async () => {
    const { queryClient, Wrapper } = createHarness();
    const updatedAt = Date.now() - 10_000;
    queryClient.setQueryData(
      interactionsKey(),
      { hasLiked: false, hasReposted: false, likeEventId: null, repostEventId: null },
      { updatedAt },
    );
    await queryClient.invalidateQueries({ queryKey: interactionsKey() });
    const pendingRead = queryClient.fetchQuery({
      queryKey: interactionsKey(),
      queryFn: () => new Promise<UserInteractions>(() => {}),
    }).catch(() => undefined);
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID, videoPubkey: AUTHOR_PK, vineId: VINE_ID, userPubkey: VIEWER_PK,
      });
    });

    expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: true, likeEventId: 'signed-like-id' });
    await queryClient.cancelQueries({ queryKey: interactionsKey() });
    await pendingRead;
    expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: true, likeEventId: 'signed-like-id' });
    expect(queryClient.getQueryState(interactionsKey())?.dataUpdatedAt).toBeLessThanOrEqual(Date.now() - 30_000);
  });

  it('does not publish when unliking without a stored like event id', async () => {
    const { queryClient, Wrapper } = createHarness();
    const mKey = metricsKey(VINE_ID);
    const iKey = interactionsKey();

    queryClient.setQueryData(mKey, {
      likeCount: 1,
      repostCount: 0,
      viewCount: 0,
      commentCount: 0,
      likes: [],
      reposts: [],
    });
    queryClient.setQueryData(iKey, {
      hasLiked: true,
      hasReposted: false,
      likeEventId: null,
      repostEventId: null,
    });

    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    expect(publishAsync).not.toHaveBeenCalled();
  });

  it('decrements the like delta when unliking an already-counted like and restores it on relike', async () => {
    const { queryClient, Wrapper } = createHarness();
    const mKey = metricsKey(VINE_ID);
    const iKey = interactionsKey();

    queryClient.setQueryData(mKey, {
      likeCount: 0,
      repostCount: 0,
      viewCount: 1,
      commentCount: 0,
      likes: [],
      reposts: [],
    });
    queryClient.setQueryData(iKey, {
      hasLiked: true,
      hasReposted: false,
      likeEventId: 'orphan-like',
      repostEventId: null,
    });

    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    expect(queryClient.getQueryData(mKey)).toMatchObject({ likeCount: -1 });
    expect(publishAsync).toHaveBeenCalledWith(expect.objectContaining({ kind: 5 }));

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    expect(queryClient.getQueryData(mKey)).toMatchObject({ likeCount: 0 });
    expect(publishAsync).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 7 }));
  });

  it('likes optimistically without an addressable tag when vineId is missing', async () => {
    const { queryClient, Wrapper } = createHarness();
    const mKey = metricsKey(null);
    const iKey = interactionsKey();

    publishAsync.mockResolvedValueOnce({ id: 'relay-like-id' });

    queryClient.setQueryData(mKey, {
      likeCount: 0,
      repostCount: 0,
      viewCount: 5,
      commentCount: 0,
      likes: [],
      reposts: [],
    });
    queryClient.setQueryData(iKey, {
      hasLiked: false,
      hasReposted: false,
      likeEventId: null,
      repostEventId: null,
    });

    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: null,
        userPubkey: VIEWER_PK,
      });
    });

    expect(publishAsync).toHaveBeenCalledWith({
      kind: 7,
      content: '+',
      tags: [
        ['e', VIDEO_ID],
        ['p', AUTHOR_PK],
        ['k', '34236'],
      ],
      expectedPubkey: VIEWER_PK,
    });

    expect(queryClient.getQueryData(iKey)).toMatchObject({
      hasLiked: true,
      likeEventId: 'relay-like-id',
    });
    expect(queryClient.getQueryData(mKey)).toMatchObject({ likeCount: 1 });
  });

  it('likes with the video coordinate so the reaction survives an edit', async () => {
    const { Wrapper } = createHarness();

    publishAsync.mockResolvedValueOnce({ id: 'relay-like-id' });

    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    expect(publishAsync).toHaveBeenCalledWith({
      kind: 7,
      content: '+',
      tags: [
        ['e', VIDEO_ID],
        ['a', `34236:${AUTHOR_PK}:${VINE_ID}`],
        ['p', AUTHOR_PK],
        ['k', '34236'],
      ],
      expectedPubkey: VIEWER_PK,
    });
  });

  it('rolls back cache when publish fails', async () => {
    const { queryClient, Wrapper } = createHarness();
    const mKey = metricsKey(VINE_ID);
    const iKey = interactionsKey();

    const metricsBefore: VideoSocialMetrics = {
      likeCount: 2,
      repostCount: 1,
      viewCount: 7,
      loopCount: 0,
      commentCount: 0,
      likes: [],
      reposts: [],
    };
    const interactionsBefore: UserInteractions = {
      hasLiked: false,
      hasReposted: true,
      likeEventId: null,
      repostEventId: 'rp1',
    };

    queryClient.setQueryData(mKey, metricsBefore);
    queryClient.setQueryData(iKey, interactionsBefore);

    publishAsync.mockRejectedValueOnce(new Error('relay error'));

    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    expect(queryClient.getQueryData(mKey)).toEqual(metricsBefore);
    expect(queryClient.getQueryData(iKey)).toEqual(interactionsBefore);
    expect(toastFn).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'destructive',
        title: 'videoPage.errorTitle',
      })
    );
  });

  it('rolls back cache when unlike publish fails', async () => {
    const { queryClient, Wrapper } = createHarness();
    const mKey = metricsKey(VINE_ID);
    const iKey = interactionsKey();

    const metricsBefore: VideoSocialMetrics = {
      likeCount: 5,
      repostCount: 0,
      viewCount: 1,
      loopCount: 0,
      commentCount: 0,
      likes: [],
      reposts: [],
    };
    const interactionsBefore: UserInteractions = {
      hasLiked: true,
      hasReposted: false,
      likeEventId: 'lk-del',
      repostEventId: null,
    };

    queryClient.setQueryData(mKey, metricsBefore);
    queryClient.setQueryData(iKey, interactionsBefore);

    publishAsync.mockRejectedValueOnce(new Error('delete failed'));

    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    expect(queryClient.getQueryData(mKey)).toEqual(metricsBefore);
    expect(queryClient.getQueryData(iKey)).toEqual(interactionsBefore);
    expect(toastFn).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'destructive',
        description: 'videoPage.unlikeFailedDescription',
      })
    );
  });

  it('ignores an unlike tap while a like publish is still in flight and never publishes ["e", "pending"]', async () => {
    const { queryClient, Wrapper } = createHarness();
    const mKey = metricsKey(VINE_ID);
    const iKey = interactionsKey();

    queryClient.setQueryData(mKey, {
      likeCount: 2,
      repostCount: 0,
      viewCount: 10,
      loopCount: 0,
      commentCount: 0,
      likes: [],
      reposts: [],
    });
    queryClient.setQueryData(iKey, {
      hasLiked: false,
      hasReposted: false,
      likeEventId: null,
      repostEventId: null,
    });

    let resolveLike!: (value: { id: string }) => void;
    publishAsync
      .mockImplementationOnce(
        () => new Promise<{ id: string }>((resolve) => {
          resolveLike = resolve;
        })
      )
      .mockResolvedValueOnce({ id: 'delete-event-id' });

    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    let likePromise!: Promise<void>;
    act(() => {
      likePromise = result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    expect(queryClient.getQueryData(iKey)).toMatchObject({
      hasLiked: true,
      likeEventId: null,
    });
    expect(queryClient.getQueryData(mKey)).toMatchObject({ likeCount: 3 });

    // Second tap arrives while the like publish is still in flight
    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    // Must never publish a kind 5 delete referencing 'pending' or corrupt optimistic state
    expect(publishAsync).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(iKey)).toMatchObject({
      hasLiked: true,
      likeEventId: null,
    });
    expect(queryClient.getQueryData(mKey)).toMatchObject({ likeCount: 3 });

    // Once the like resolves, the real event id is stored and unliking works normally
    await act(async () => {
      resolveLike({ id: 'real-like-event-id' });
      await likePromise;
    });

    expect(queryClient.getQueryData(iKey)).toMatchObject({
      hasLiked: true,
      likeEventId: 'real-like-event-id',
    });

    await act(async () => {
      await result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    expect(publishAsync).toHaveBeenCalledTimes(2);
    expect(publishAsync).toHaveBeenNthCalledWith(2, {
      kind: 5,
      content: 'Unliked',
      tags: [['e', 'real-like-event-id'], ['k', '7']],
      expectedPubkey: VIEWER_PK,
    });
  });

  it('ignores rapid duplicate like taps while the first like publish is in flight', async () => {
    const { queryClient, Wrapper } = createHarness();
    const mKey = metricsKey(VINE_ID);
    const iKey = interactionsKey();

    queryClient.setQueryData(mKey, {
      likeCount: 0,
      repostCount: 0,
      viewCount: 1,
      loopCount: 0,
      commentCount: 0,
      likes: [],
      reposts: [],
    });
    queryClient.setQueryData(iKey, {
      hasLiked: false,
      hasReposted: false,
      likeEventId: null,
      repostEventId: null,
    });

    let resolveLike!: (value: { id: string }) => void;
    publishAsync.mockImplementationOnce(
      () => new Promise<{ id: string }>((resolve) => {
        resolveLike = resolve;
      })
    );

    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    let firstPromise!: Promise<void>;
    let secondPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
      secondPromise = result.current.toggleLike({
        videoId: VIDEO_ID,
        videoPubkey: AUTHOR_PK,
        vineId: VINE_ID,
        userPubkey: VIEWER_PK,
      });
    });

    await waitFor(() => expect(publishAsync).toHaveBeenCalledTimes(1));
    await act(async () => {
      resolveLike({ id: 'single-like-id' });
      await Promise.all([firstPromise, secondPromise]);
    });

    expect(publishAsync).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(mKey)).toMatchObject({ likeCount: 1 });
    expect(queryClient.getQueryData(iKey)).toMatchObject({
      hasLiked: true,
      likeEventId: 'single-like-id',
    });
  });

  const TAP = { videoId: VIDEO_ID, videoPubkey: AUTHOR_PK, vineId: VINE_ID, userPubkey: VIEWER_PK };
  const NOT_LIKED: UserInteractions = { hasLiked: false, hasReposted: false, likeEventId: null, repostEventId: null };
  const likeOnRelay = {
    id: 'earlier-like', kind: 7, pubkey: VIEWER_PK, content: '+', tags: [['e', VIDEO_ID]], created_at: 1, sig: 's',
  };
  const ofKind = (kind: number, events: unknown[]) => async ([filter]: { kinds: number[] }[]) =>
    filter.kinds.includes(kind) ? events : [];

  it('likes and unlikes the video without deleting a reaction to a comment', async () => {
    const { Wrapper } = createHarness();
    mainRelay.read.mockImplementation(ofKind(7, [{
      ...likeOnRelay,
      tags: [['e', VIDEO_ID], ['a', `34236:${AUTHOR_PK}:${VINE_ID}`], ['e', 'comment'], ['k', '1111']],
    }]));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });
    await act(async () => { await result.current.toggleLike(TAP); });

    expect(publishAsync).toHaveBeenCalledTimes(2);
    expect(publishAsync).toHaveBeenNthCalledWith(1, expect.objectContaining({ kind: 7 }));
    expect(publishAsync).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 5, tags: [['e', 'signed-like-id'], ['k', '7']],
    }));
  });

  it('publishes one like when two buttons for the same video are tapped together', async () => {
    const { queryClient, Wrapper } = createHarness();
    queryClient.setQueryData(interactionsKey(), NOT_LIKED);
    const card = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });
    const fullscreen = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => {
      await Promise.all([card.result.current.toggleLike(TAP), fullscreen.result.current.toggleLike(TAP)]);
    });

    expect(publishAsync).toHaveBeenCalledTimes(1);
  });

  it('does not use a cached answer to publish with every relay disabled', async () => {
    source.mainRelayUrl = null;
    const { queryClient, Wrapper } = createHarness();
    queryClient.setQueryData(interactionsKey(), NOT_LIKED);
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });

    expect(mainRelay.read).not.toHaveBeenCalled();
    expect(publishAsync).not.toHaveBeenCalled();
  });

  it('checks first when it is not known whether the video is liked, then likes it', async () => {
    const { queryClient, Wrapper } = createHarness();
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });

    expect(mainRelay.read).toHaveBeenCalled();
    expect(publishAsync).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: true, likeEventId: 'signed-like-id' });
  });

  it.each(['+', ''])('fills in the heart without republishing an existing %j like', async (content) => {
    const { queryClient, Wrapper } = createHarness();
    mainRelay.read.mockImplementation(ofKind(7, [{ ...likeOnRelay, content }]));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });

    expect(publishAsync).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: true, likeEventId: 'earlier-like' });
  });

  it('checks the relay again after a failed page-wide refresh of an empty heart', async () => {
    const { queryClient, Wrapper } = createHarness();
    const videos = [{ id: VIDEO_ID, pubkey: AUTHOR_PK, vineId: VINE_ID }];
    const batch = renderHook(() => useBatchedVideoInteractions(videos, VIEWER_PK), { wrapper: Wrapper });
    await waitFor(() => expect(batch.result.current.interactions.get(VIDEO_ID)?.hasLiked).toBe(false));

    mainRelay.read.mockRejectedValueOnce(new Error('refresh failed'));
    await act(() => queryClient.refetchQueries({ queryKey: ['batched-video-interactions'] }));
    mainRelay.read.mockImplementation(ofKind(7, [likeOnRelay]));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });
    const knownInteractions = batch.result.current.interactions.get(VIDEO_ID);
    await act(async () => { await result.current.toggleLike({ ...TAP, knownInteractions }); });

    expect(publishAsync).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ likeEventId: likeOnRelay.id });
  });

  it.each([true, false])('rechecks the empty heart after a failed refresh and repost (success %s)', async (success) => {
    const { queryClient, Wrapper } = createHarness();
    const queryKey = interactionsKey();
    queryClient.setQueryData(queryKey, NOT_LIKED);
    await expect(queryClient.fetchQuery({
      queryKey, queryFn: async () => { throw new Error('refresh failed'); },
    })).rejects.toThrow('refresh failed');
    if (success) repostAsync.mockResolvedValueOnce({ id: 'repost' });
    else repostAsync.mockRejectedValueOnce(new Error('repost failed'));
    const repost = renderHook(() => useOptimisticRepost(), { wrapper: Wrapper });
    await act(async () => {
      await repost.result.current.toggleRepost({ ...TAP, isCurrentlyReposted: false, currentRepostEventId: null });
    });
    mainRelay.read.mockImplementation(ofKind(7, [likeOnRelay]));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });
    await act(async () => { await result.current.toggleLike(TAP); });

    expect(publishAsync).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(queryKey)).toMatchObject({ likeEventId: likeOnRelay.id });
  });

  it.each(['failed', 'liked', 'empty'])('rechecks a negative result after a failed refresh (%s)', async (answer) => {
    const { queryClient, Wrapper } = createHarness();
    const queryKey = interactionsKey();
    queryClient.setQueryData(queryKey, NOT_LIKED, { updatedAt: Date.now() - 45_000 });
    await expect(queryClient.fetchQuery({
      queryKey, queryFn: async () => { throw new Error('refresh failed'); },
    })).rejects.toThrow('refresh failed');
    if (answer === 'failed') mainRelay.read.mockRejectedValueOnce(new Error('still offline'));
    if (answer === 'liked') mainRelay.read.mockImplementation(ofKind(7, [likeOnRelay]));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike({ ...TAP, knownInteractions: NOT_LIKED }); });

    expect(mainRelay.read).toHaveBeenCalled();
    expect(publishAsync).toHaveBeenCalledTimes(answer === 'empty' ? 1 : 0);
    if (answer === 'liked') expect(queryClient.getQueryData(queryKey)).toMatchObject({ likeEventId: likeOnRelay.id });
  });

  it('publishes nothing and says so when the check fails, and works on the next tap', async () => {
    const { queryClient, Wrapper } = createHarness();
    mainRelay.read.mockRejectedValueOnce(new Error('relay down'));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });
    expect(publishAsync).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(interactionsKey())).toBeUndefined();
    expect(toastFn).toHaveBeenCalledWith(expect.objectContaining({
      variant: 'destructive', description: 'videoPage.likeFailedDescription',
    }));

    await act(async () => { await result.current.toggleLike(TAP); });
    expect(publishAsync).toHaveBeenCalledTimes(1);
  });

  it("rechecks the caller's empty heart and restores the caller's repost on failure", async () => {
    const { queryClient, Wrapper } = createHarness();
    publishAsync.mockRejectedValueOnce(new Error('relay error'));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });
    const knownInteractions = { ...NOT_LIKED, hasReposted: true, repostEventId: 'r1' };

    await act(async () => { await result.current.toggleLike({ ...TAP, knownInteractions }); });

    expect(mainRelay.read).toHaveBeenCalled();
    expect(queryClient.getQueryData(interactionsKey())).toEqual(knownInteractions);
  });

  it('keeps showing a like the relay does not serve yet, in single and page-wide reads', async () => {
    const { queryClient, Wrapper } = createHarness();
    queryClient.setQueryData(interactionsKey(), NOT_LIKED);
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });
    const readAgain = async () => (await readVideoInteractions(
      source as unknown as InteractionSource,
      VIEWER_PK,
      [{ id: VIDEO_ID, pubkey: AUTHOR_PK, vineId: VINE_ID }],
      new AbortController().signal,
    )).get(VIDEO_ID);

    await act(async () => { await result.current.toggleLike(TAP); });
    await expect(readAgain()).resolves.toMatchObject({ hasLiked: true, likeEventId: 'signed-like-id' });

    // And the other way round: an unlike the relay has not applied yet
    mainRelay.read.mockImplementation(ofKind(7, [{ ...likeOnRelay, id: 'signed-like-id' }]));
    await act(async () => { await result.current.toggleLike(TAP); });
    await expect(readAgain()).resolves.toMatchObject({ hasLiked: false, likeEventId: null });
  });

  it('forgets a like whose publish failed', async () => {
    const { queryClient, Wrapper } = createHarness();
    queryClient.setQueryData(interactionsKey(), NOT_LIKED);
    publishAsync.mockRejectedValueOnce(new Error('relay error'));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });

    expect(getRecentLikeAction(VIEWER_PK, `34236:${AUTHOR_PK}:${VINE_ID}`)).toBeUndefined();
  });

  it('keeps accounts apart', async () => {
    const { queryClient, Wrapper } = createHarness();
    const OTHER_PK = 'e3' + 'ab'.repeat(31);
    queryClient.setQueryData(interactionsKey(), NOT_LIKED);
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });
    await act(async () => { await result.current.toggleLike({ ...TAP, userPubkey: OTHER_PK }); });

    expect(publishAsync.mock.calls.map(([event]) => [event.kind, event.expectedPubkey]))
      .toEqual([[7, VIEWER_PK], [7, OTHER_PK]]);
  });

  describe('when the feed loaded no counts for the video', () => {
    it('still moves the like count', async () => {
      const { queryClient, Wrapper } = createHarness();
      queryClient.setQueryData(interactionsKey(), NOT_LIKED);
      const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

      await act(async () => { await result.current.toggleLike(TAP); });

      expect(queryClient.getQueryData(metricsKey(VINE_ID))).toMatchObject({ likeCount: 1, viewCount: 0, likes: [] });
    });

    it('moves it back when the publish fails', async () => {
      const { queryClient, Wrapper } = createHarness();
      queryClient.setQueryData(interactionsKey(), NOT_LIKED);
      publishAsync.mockRejectedValueOnce(new Error('relay error'));
      const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

      await act(async () => { await result.current.toggleLike(TAP); });

      expect(queryClient.getQueryData(metricsKey(VINE_ID))).toMatchObject({ likeCount: 0 });
    });
  });

  it.each([
    ['the button passes nothing', false],
    ['the button passes that same record, as the cards do', true],
  ])('checks first when only the repost state is known and %s', async (_name, passesRecord) => {
    const { queryClient, Wrapper } = createHarness();
    const repostOnly = { hasReposted: true, repostEventId: 'r1' };
    queryClient.setQueryData(interactionsKey(), repostOnly);
    mainRelay.read.mockImplementation(ofKind(7, [likeOnRelay]));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike({ ...TAP, ...(passesRecord && { knownInteractions: repostOnly }) }); });

    expect(publishAsync).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(interactionsKey())).toEqual({
      hasLiked: true, likeEventId: 'earlier-like', hasReposted: true, repostEventId: 'r1',
    });
  });

  it('checks once, without the retries a background read gets', async () => {
    const { queryClient, Wrapper } = createHarness();
    queryClient.setDefaultOptions({ queries: { retry: 3, retryDelay: 0 } });
    mainRelay.read.mockRejectedValue(new Error('relay down'));
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });

    expect(mainRelay.read).toHaveBeenCalledTimes(1);
    expect(toastFn).toHaveBeenCalledTimes(1);
  });

  it('keeps counts that loaded while a failing like was being published', async () => {
    const { queryClient, Wrapper } = createHarness();
    queryClient.setQueryData(interactionsKey(), NOT_LIKED);
    publishAsync.mockImplementationOnce(async () => {
      queryClient.setQueryData(metricsKey(VINE_ID), { likeCount: 0, repostCount: 1, viewCount: 500, loopCount: 90 });
      throw new Error('relay error');
    });
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });

    expect(queryClient.getQueryData(metricsKey(VINE_ID)))
      .toEqual({ likeCount: 0, repostCount: 1, viewCount: 500, loopCount: 90 });
  });

  it('trusts the like it found over a "not liked" that arrived while it was looking', async () => {
    const { queryClient, Wrapper } = createHarness();
    mainRelay.read.mockImplementation(async (filters) => {
      queryClient.setQueryData(interactionsKey(), { ...NOT_LIKED, hasReposted: true, repostEventId: 'r1' });
      return ofKind(7, [likeOnRelay])(filters);
    });
    const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

    await act(async () => { await result.current.toggleLike(TAP); });

    expect(publishAsync).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(interactionsKey())).toEqual({
      hasLiked: true, likeEventId: 'earlier-like', hasReposted: true, repostEventId: 'r1',
    });
  });

  describe('when an edited video is on screen in two versions', () => {
    const EDITED_ID = '02' + 'ab'.repeat(31);
    const editedKey = ['video-user-interactions', EDITED_ID, VIEWER_PK];

    function setUp() {
      const { queryClient, Wrapper } = createHarness();
      queryClient.setQueryData(interactionsKey(), NOT_LIKED);
      queryClient.setQueryData(editedKey, NOT_LIKED);
      const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });
      const tap = (videoId: string, vineId: string | null = VINE_ID) =>
        act(async () => { await result.current.toggleLike({ ...TAP, videoId, vineId }); });
      return { queryClient, result, tap, Wrapper };
    }

    it('publishes one like when both are tapped together', async () => {
      const { result } = setUp();
      await act(async () => {
        await Promise.all([result.current.toggleLike(TAP), result.current.toggleLike({ ...TAP, videoId: EDITED_ID })]);
      });
      expect(publishAsync).toHaveBeenCalledTimes(1);
    });

    it('only fills in the other heart when that one is tapped later, and can then unlike', async () => {
      const { queryClient, tap } = setUp();
      await tap(VIDEO_ID);
      await tap(EDITED_ID);
      expect(publishAsync).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryData(editedKey)).toMatchObject({ hasLiked: true, likeEventId: 'signed-like-id' });

      await tap(EDITED_ID);
      expect(publishAsync).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 5, tags: [['e', 'signed-like-id'], ['k', '7']] }));
      // The first version still shows the like that is now gone
      await tap(VIDEO_ID);
      expect(publishAsync).toHaveBeenCalledTimes(2);
      expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: false, likeEventId: null });
    });

    const readEdited = async () => (await readVideoInteractions(
      source as unknown as InteractionSource,
      VIEWER_PK,
      [{ id: EDITED_ID, pubkey: AUTHOR_PK, vineId: VINE_ID }],
      new AbortController().signal,
    )).get(EDITED_ID)!;

    it.each([
      ['goes through', true],
      ['fails', false],
    ])('does not show a like on the other version until it %s', async (_name, succeeds) => {
      const { queryClient, tap } = setUp();
      publishAsync.mockImplementationOnce(async () => {
        queryClient.setQueryData(editedKey, await readEdited());
        if (!succeeds) throw new Error('relay error');
        return { id: 'signed-like-id' };
      });

      await tap(VIDEO_ID);

      expect(queryClient.getQueryData(editedKey)).toEqual(NOT_LIKED);
      await expect(readEdited()).resolves.toMatchObject({ hasLiked: succeeds, likeEventId: succeeds ? 'signed-like-id' : null });
    });

    it.each(['single', 'batch'])('finds an ID-only like loaded on the original before liking an edit (%s)', async mode => {
      const { queryClient, tap, Wrapper } = setUp();
      const video = { id: VIDEO_ID, pubkey: AUTHOR_PK, vineId: VINE_ID };
      mainRelay.read.mockImplementation(ofKind(7, [likeOnRelay]));
      if (mode === 'single') {
        await queryClient.fetchQuery({
          ...videoUserInteractionsQuery(source as unknown as InteractionSource, video, VIEWER_PK), staleTime: 0,
        });
      } else {
        renderHook(() => useBatchedVideoInteractions([video], VIEWER_PK), { wrapper: Wrapper });
      }
      await waitFor(() => expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: true }));
      mainRelay.read.mockResolvedValue([]);
      await tap(EDITED_ID);
      expect(publishAsync).not.toHaveBeenCalled();
      expect(queryClient.getQueryData(editedKey)).toMatchObject({ hasLiked: true, likeEventId: 'earlier-like' });
      await tap(EDITED_ID);
      await tap(VIDEO_ID);
      expect(publishAsync).toHaveBeenCalledTimes(1);
      expect(publishAsync).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 5, tags: [['e', 'earlier-like'], ['k', '7']] }));
    });

    it.each([false, true])('checks for a deletion on another device before restoring a like (coordinate %s)', async coordinate => {
      const { queryClient, tap } = setUp();
      const video = { id: VIDEO_ID, pubkey: AUTHOR_PK, vineId: VINE_ID };
      const like = coordinate
        ? { ...likeOnRelay, tags: [['e', VIDEO_ID], ['a', `34236:${AUTHOR_PK}:${VINE_ID}`]] }
        : likeOnRelay;
      mainRelay.read.mockImplementation(ofKind(7, [like]));
      await queryClient.fetchQuery({
        ...videoUserInteractionsQuery(source as unknown as InteractionSource, video, VIEWER_PK), staleTime: 0,
      });
      mainRelay.read.mockClear().mockImplementation(async ([filter]) => filter.kinds.includes(5) ? [{
        ...likeOnRelay, id: 'deletion', kind: 5, tags: [['e', likeOnRelay.id], ['k', '7']],
      }] : coordinate ? [like] : []);
      await tap(EDITED_ID);
      expect(mainRelay.read).toHaveBeenCalledWith([expect.objectContaining({ kinds: [5], '#e': [likeOnRelay.id] })]);
      expect(publishAsync).toHaveBeenCalledWith(expect.objectContaining({ kind: 7 }));
      expect(queryClient.getQueryData(editedKey)).toMatchObject({ likeEventId: 'signed-like-id' });
    });

    it.each(['read', 'tap'])('keeps an observed ID-only like beyond cache and action expiry (%s)', async origin => {
      vi.useFakeTimers();
      const { queryClient, tap } = setUp();
      const video = { id: VIDEO_ID, pubkey: AUTHOR_PK, vineId: VINE_ID };
      const query = videoUserInteractionsQuery(source as unknown as InteractionSource, video, VIEWER_PK);
      const stop = new QueryObserver(queryClient, { ...query, enabled: false }).subscribe(() => {});
      try {
        mainRelay.read.mockImplementation(ofKind(7, [likeOnRelay]));
        if (origin === 'read') await queryClient.fetchQuery({ ...query, staleTime: 0 });
        else await tap(VIDEO_ID);
        await vi.advanceTimersByTimeAsync(600_001);
        expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: true });
        mainRelay.read.mockResolvedValue([]);
        await tap(EDITED_ID);
        expect(publishAsync).not.toHaveBeenCalled();
        expect(queryClient.getQueryData(editedKey)).toMatchObject({ likeEventId: 'earlier-like' });
      } finally {
        stop();
        vi.useRealTimers();
      }
    });

    it('does not reuse a deleted event ID when liking again within the same second', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(1700000000100);
      try {
        const { result } = setUp();
        const ids: string[] = [];
        publishAsync.mockImplementation(async template => {
          const id = getEventHash({ pubkey: VIEWER_PK, created_at: Math.floor(Date.now() / 1000), ...template });
          if (template.kind === 7) ids.push(id);
          return { id };
        });
        await act(async () => {
          await result.current.toggleLike(TAP);
          await result.current.toggleLike(TAP);
          const relike = result.current.toggleLike(TAP);
          await vi.advanceTimersByTimeAsync(1000);
          await relike;
        });
        expect(ids).toHaveLength(2);
        expect(ids[1]).not.toEqual(ids[0]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps two videos without a coordinate apart', async () => {
      const { tap } = setUp();
      await tap(VIDEO_ID, null);
      await tap(EDITED_ID, null);
      expect(publishAsync).toHaveBeenCalledTimes(2);
    });
  });

  describe('when likes are also sent to built-in relays that feeds do not read', () => {
    function setUp() {
      const { queryClient, Wrapper } = createHarness();
      source.builtInRelayUrls = ['wss://built-in.example'];
      queryClient.setQueryData(interactionsKey(), NOT_LIKED);
      queryClient.setQueryData(metricsKey(VINE_ID), { likeCount: 4 });
      const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });
      return { queryClient, tap: () => act(async () => { await result.current.toggleLike(TAP); }) };
    }

    it('asks them before liking, and only fills in the heart when one has the like', async () => {
      nostrQuery.mockImplementation(ofKind(7, [likeOnRelay]));
      const { queryClient, tap } = setUp();
      await tap();

      expect(nostrQuery.mock.calls[0][1]).toMatchObject({ relays: ['wss://built-in.example'] });
      expect(publishAsync).not.toHaveBeenCalled();
      expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: true, likeEventId: 'earlier-like' });
      expect(queryClient.getQueryData(metricsKey(VINE_ID))).toMatchObject({ likeCount: 4 });
    });

    it('likes when the one they have was deleted, even if only the main relay knows', async () => {
      nostrQuery.mockImplementation(ofKind(7, [likeOnRelay]));
      mainRelay.read.mockImplementation(ofKind(5, [{ ...likeOnRelay, id: 'deletion', kind: 5, tags: [['e', 'earlier-like'], ['k', '7']] }]));
      const { tap } = setUp();
      await tap();
      expect(publishAsync).toHaveBeenCalledTimes(1);
    });

    it('publishes nothing and says so when one has a like but the main relay cannot say if it was deleted', async () => {
      nostrQuery.mockImplementation(ofKind(7, [likeOnRelay]));
      mainRelay.read.mockRejectedValue(new Error('relay down'));
      const { queryClient, tap } = setUp();
      await tap();

      expect(publishAsync).not.toHaveBeenCalled();
      expect(queryClient.getQueryData(interactionsKey())).toEqual(NOT_LIKED);
      expect(queryClient.getQueryData(metricsKey(VINE_ID))).toMatchObject({ likeCount: 4 });
      expect(toastFn).toHaveBeenCalledWith(expect.objectContaining({ description: 'videoPage.likeFailedDescription' }));
    });

    it('likes when they fail, and shows the like while it asks', async () => {
      const { queryClient, tap } = setUp();
      nostrQuery.mockImplementation(async () => {
        expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: true });
        throw new Error('down');
      });
      await tap();
      expect(nostrQuery).toHaveBeenCalled();
      expect(publishAsync).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['single', VINE_ID],
      ['batch', VINE_ID],
      ['single', null],
    ] as const)('keeps a confirmed like found by a concurrent %s read during an unknown-heart tap (vineId: %s)', async (mode, vineId) => {
      const { queryClient, Wrapper } = createHarness();
      source.builtInRelayUrls = ['wss://built-in.example'];
      queryClient.setQueryData(metricsKey(vineId), { likeCount: 4 });
      const video = { id: VIDEO_ID, pubkey: AUTHOR_PK, vineId };
      const tapParams = { ...TAP, vineId };

      // Initial check on tap sees no like yet; concurrent read later receives the existing like.
      let mainReads = 0;
      mainRelay.read.mockImplementation(async ([filter]) => {
        if (filter.kinds.includes(7)) {
          mainReads += 1;
          return mainReads === 1 ? [] : [likeOnRelay];
        }
        return [];
      });

      let releaseBuiltIn!: () => void;
      nostrQuery.mockImplementationOnce(
        () => new Promise<unknown[]>((resolve) => {
          releaseBuiltIn = () => resolve([]);
        }),
      );

      const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

      let tapPromise!: Promise<void>;
      act(() => {
        tapPromise = result.current.toggleLike(tapParams);
      });

      await waitFor(() => expect(nostrQuery).toHaveBeenCalledTimes(1));
      // Pending optimistic like is recorded with likeEventId: null while built-in check waits.
      expect(queryClient.getQueryData(interactionsKey())).toMatchObject({ hasLiked: true, likeEventId: null });

      // Concurrent read on the same video receives the existing kind 7 from the main relay.
      if (mode === 'single') {
        await act(async () => {
          await queryClient.fetchQuery({
            ...videoUserInteractionsQuery(source as unknown as InteractionSource, video, VIEWER_PK),
            staleTime: 0,
          });
        });
      } else {
        renderHook(() => useBatchedVideoInteractions([video], VIEWER_PK), { wrapper: Wrapper });
        await waitFor(() => expect(queryClient.getQueryData(interactionsKey())).toMatchObject({
          hasLiked: true,
          likeEventId: likeOnRelay.id,
        }));
      }

      expect(queryClient.getQueryData(interactionsKey())).toMatchObject({
        hasLiked: true,
        likeEventId: likeOnRelay.id,
      });

      await act(async () => {
        releaseBuiltIn();
        await tapPromise;
      });

      expect(publishAsync).not.toHaveBeenCalled();
      expect(queryClient.getQueryData(interactionsKey())).toMatchObject({
        hasLiked: true,
        likeEventId: likeOnRelay.id,
      });
      expect(queryClient.getQueryData(metricsKey(vineId))).toMatchObject({ likeCount: 4 });

      // Unliking afterwards deletes the confirmed like id.
      await act(async () => {
        await result.current.toggleLike(tapParams);
      });
      expect(publishAsync).toHaveBeenCalledTimes(1);
      expect(publishAsync).toHaveBeenCalledWith(expect.objectContaining({
        kind: 5,
        tags: [['e', likeOnRelay.id], ['k', '7']],
      }));
    });

    it('still publishes when a concurrently cached same-video like was already deleted on the main relay', async () => {
      const { queryClient, Wrapper } = createHarness();
      source.builtInRelayUrls = ['wss://built-in.example'];
      queryClient.setQueryData(metricsKey(VINE_ID), { likeCount: 4 });
      const video = { id: VIDEO_ID, pubkey: AUTHOR_PK, vineId: VINE_ID };

      let mainKind7Reads = 0;
      let sawDeletion = false;
      mainRelay.read.mockImplementation(async ([filter]) => {
        if (filter.kinds.includes(7)) {
          mainKind7Reads += 1;
          return mainKind7Reads === 1 ? [] : [likeOnRelay];
        }
        if (filter.kinds.includes(5) && sawDeletion) {
          return [{ ...likeOnRelay, id: 'del-1', kind: 5, tags: [['e', likeOnRelay.id], ['k', '7']] }];
        }
        return [];
      });

      let releaseBuiltIn!: () => void;
      nostrQuery.mockImplementationOnce(
        () => new Promise<unknown[]>((resolve) => {
          releaseBuiltIn = () => resolve([]);
        }),
      );

      const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

      let tapPromise!: Promise<void>;
      act(() => {
        tapPromise = result.current.toggleLike(TAP);
      });

      await waitFor(() => expect(nostrQuery).toHaveBeenCalledTimes(1));
      await act(async () => {
        await queryClient.fetchQuery({
          ...videoUserInteractionsQuery(source as unknown as InteractionSource, video, VIEWER_PK),
          staleTime: 0,
        });
      });

      // Now main relay reports a deletion for that cached like id before findLikeBeforePublish finishes.
      sawDeletion = true;
      await act(async () => {
        releaseBuiltIn();
        await tapPromise;
      });

      expect(publishAsync).toHaveBeenCalledTimes(1);
      expect(publishAsync).toHaveBeenCalledWith(expect.objectContaining({ kind: 7 }));
      expect(queryClient.getQueryData(interactionsKey())).toMatchObject({
        hasLiked: true,
        likeEventId: 'signed-like-id',
      });
    });

    it.each([false, true])(
      'rechecks a live like cached while checking deletion of a preset like (newLikeDeleted: %s)',
      async (newLikeDeleted) => {
        const { queryClient, Wrapper } = createHarness();
        source.builtInRelayUrls = ['wss://built-in.example'];
        queryClient.setQueryData(metricsKey(VINE_ID), { likeCount: 4 });
        const video = { id: VIDEO_ID, pubkey: AUTHOR_PK, vineId: VINE_ID };
        const deletedPresetLike = { ...likeOnRelay, id: 'deleted-preset-like' };
        const concurrentLiveLike = { ...likeOnRelay, id: 'concurrent-live-like' };

        // Built-in preset returns an older deleted reaction `A`.
        nostrQuery.mockImplementation(async ([filter]) =>
          filter.kinds?.includes(7) ? [deletedPresetLike] : [],
        );

        let releaseDeletionCheck!: () => void;
        let deletionCheckStarted!: () => void;
        const waitingOnDeletionCheck = new Promise<void>((resolve) => {
          deletionCheckStarted = resolve;
        });

        let mainKind7Reads = 0;
        let checkedNewLikeDeletion = false;
        mainRelay.read.mockImplementation(async ([filter]) => {
          if (filter.kinds.includes(7)) {
            mainKind7Reads += 1;
            // Tap's initial read returns empty; concurrent refresh later sees `B`.
            return mainKind7Reads === 1 ? [] : [concurrentLiveLike];
          }
          if (filter.kinds.includes(5)) {
            const ids: string[] = filter['#e'] ?? [];
            if (ids.includes(deletedPresetLike.id)) {
              deletionCheckStarted();
              await new Promise<void>((resolve) => {
                releaseDeletionCheck = resolve;
              });
              return [{
                ...likeOnRelay,
                id: 'del-preset-like',
                kind: 5,
                tags: [['e', deletedPresetLike.id], ['k', '7']],
              }];
            }
            if (ids.includes(concurrentLiveLike.id)) {
              // First kind-5 read is from the concurrent refresh (not deleted yet);
              // second is from findLikeBeforePublish rechecking `B`.
              const isRecheck = checkedNewLikeDeletion;
              checkedNewLikeDeletion = true;
              if (isRecheck && newLikeDeleted) {
                return [{
                  ...likeOnRelay,
                  id: 'del-live-like',
                  kind: 5,
                  tags: [['e', concurrentLiveLike.id], ['k', '7']],
                }];
              }
            }
          }
          return [];
        });

        const { result } = renderHook(() => useOptimisticLike(), { wrapper: Wrapper });

        let tapPromise!: Promise<void>;
        act(() => {
          tapPromise = result.current.toggleLike(TAP);
        });

        // Wait until findLikeBeforePublish is in flight inside withoutDeleted([A]).
        await waitingOnDeletionCheck;

        // While withoutDeleted([A]) is in flight, a background refresh caches live like `B`.
        await act(async () => {
          await queryClient.fetchQuery({
            ...videoUserInteractionsQuery(source as unknown as InteractionSource, video, VIEWER_PK),
            staleTime: 0,
          });
        });
        expect(queryClient.getQueryData(interactionsKey())).toMatchObject({
          hasLiked: true,
          likeEventId: concurrentLiveLike.id,
        });

        // Now withoutDeleted([A]) resolves showing `A` was deleted.
        await act(async () => {
          releaseDeletionCheck();
          await tapPromise;
        });

        if (newLikeDeleted) {
          expect(publishAsync).toHaveBeenCalledTimes(1);
          expect(publishAsync).toHaveBeenCalledWith(expect.objectContaining({ kind: 7 }));
          expect(queryClient.getQueryData(interactionsKey())).toMatchObject({
            hasLiked: true,
            likeEventId: 'signed-like-id',
          });
        } else {
          expect(publishAsync).not.toHaveBeenCalled();
          expect(queryClient.getQueryData(interactionsKey())).toMatchObject({
            hasLiked: true,
            likeEventId: concurrentLiveLike.id,
          });
          expect(queryClient.getQueryData(metricsKey(VINE_ID))).toMatchObject({ likeCount: 4 });
        }
      },
    );
  });
});
