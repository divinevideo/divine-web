import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildVideoNavigationUrl, parseVideoNavigationContext, useVideoNavigation } from './useVideoNavigation';
import { parseVideoRouteId } from '@/lib/videoRoute';

const { mockUseVideoEvents, mockBlocklist } = vi.hoisted(() => ({
  mockUseVideoEvents: vi.fn(),
  mockBlocklist: new Set<string>(),
}));

vi.mock('./useVideoEvents', () => ({
  useVideoEvents: mockUseVideoEvents,
}));

vi.mock('@/hooks/usePeopleLists', () => ({
  usePeopleList: () => ({ data: null, isLoading: false }),
}));

vi.mock('@/hooks/usePeopleListVideos', () => ({
  usePeopleListVideos: () => ({ data: null, isLoading: false }),
}));

vi.mock('@/hooks/useFeedBlocklist', () => ({
  useFeedBlocklist: () => mockBlocklist,
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({ config: { relayUrl: 'wss://relay.divine.video' } }),
}));

function createWrapper(path: string) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(MemoryRouter, { initialEntries: [path] }, children);
  };
}

describe('useVideoNavigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBlocklist.clear();
    mockUseVideoEvents.mockReturnValue({
      data: [],
      isLoading: false,
    });
  });

  it('round-trips featured tab context through video navigation urls', () => {
    const url = buildVideoNavigationUrl('video-1', {
      source: 'featured',
      featuredTabId: 'ft_1234abcd',
      currentIndex: 4,
    }, 4);

    const parsed = parseVideoNavigationContext(new URL(url, 'https://divine.video').searchParams);

    expect(parsed).toEqual({
      source: 'featured',
      hashtag: undefined,
      pubkey: undefined,
      listId: undefined,
      featuredTabId: 'ft_1234abcd',
      query: undefined,
      sortMode: undefined,
      currentIndex: 4,
    });
  });

  it('preserves the pinned restoration batch and grid visit in video links', () => {
    const url = buildVideoNavigationUrl('video-1', {
      source: 'restorations', restorationBatch: 1_700_002_800, restorationVisitKey: 'original-visit',
    }, 24);
    expect(parseVideoNavigationContext(new URL(url, 'https://divine.video').searchParams)).toMatchObject({
      source: 'restorations', restorationBatch: 1_700_002_800, restorationVisitKey: 'original-visit', currentIndex: 24,
    });
    expect(parseVideoNavigationContext(new URLSearchParams('source=restorations&batch=invalid'))?.restorationBatch).toBeUndefined();
  });

  it('never substitutes relay neighbors for a pinned restorations list', () => {
    renderHook(() => useVideoNavigation('video-1'), {
      wrapper: createWrapper('/video/video-1?source=restorations&batch=1700002800'),
    });
    expect(mockUseVideoEvents).toHaveBeenCalled();
    expect(mockUseVideoEvents.mock.calls.every(([options]) => options.enabled === false)).toBe(true);
  });

  it('uses an explicit trending context when featured neighbors are unavailable', () => {
    renderHook(
      () => useVideoNavigation('video-1', { context: { source: 'trending' } }),
      { wrapper: createWrapper('/video/video-1?source=featured&featuredTabId=ft_1234abcd&index=0') }
    );

    expect(mockUseVideoEvents).toHaveBeenCalledWith({
      feedType: 'trending',
      hashtag: undefined,
      pubkey: undefined,
      limit: 50,
      enabled: true,
    });
  });

  it('filters blocked authors out of WebSocket navigation candidates before index math', () => {
    const blockedPubkey = 'b'.repeat(64);
    mockBlocklist.add(blockedPubkey);
    mockUseVideoEvents.mockReturnValue({
      data: [
        { id: 'video-1', pubkey: 'a'.repeat(64) },
        { id: 'blocked-video', pubkey: blockedPubkey },
        { id: 'video-2', pubkey: 'c'.repeat(64) },
      ],
      isLoading: false,
    });

    const { result } = renderHook(
      () => useVideoNavigation('video-1'),
      { wrapper: createWrapper('/video/video-1?source=trending&index=0') }
    );

    expect(result.current.videos?.map((video) => video.id)).toEqual(['video-1', 'video-2']);
    expect(result.current.hasNext).toBe(true);
  });

  it('adds one navigation entry when both legacy lookups return the same video', () => {
    const videoId = 'c'.repeat(64);
    const author = 'a'.repeat(64);
    mockUseVideoEvents.mockReturnValue({
      data: [{ id: videoId, pubkey: author, vineId: videoId }],
      isLoading: false,
    });
    const { result } = renderHook(
      () => useVideoNavigation(videoId, { routeTarget: parseVideoRouteId(videoId, author) }),
      { wrapper: createWrapper(`/video/${videoId}?author=${author}`) },
    );

    expect(result.current.videos?.map(video => video.id)).toEqual([videoId]);
    expect(result.current.hasNext).toBe(false);
  });

  describe('with an author-named video address', () => {
    const author = 'a'.repeat(64);
    const sharedDTag = 'c'.repeat(64);
    const address = { kind: 34236, pubkey: author, dTag: sharedDTag };

    it('looks the video up by its author and d tag instead of by event id', () => {
      renderHook(
        () => useVideoNavigation(sharedDTag, { address }),
        { wrapper: createWrapper(`/video/34236:${author}:${sharedDTag}`) }
      );

      expect(mockUseVideoEvents).toHaveBeenCalledWith({
        filter: { kinds: [34236], authors: [author], '#d': [sharedDTag] },
        limit: 1,
        feedType: 'discovery',
        enabled: true,
      });
    });

    it("picks the named author's video and never another author's with the same d tag", () => {
      mockUseVideoEvents.mockReturnValue({
        data: [
          { id: 'other-event', pubkey: 'b'.repeat(64), vineId: sharedDTag },
          { id: 'author-event', pubkey: author, vineId: sharedDTag },
        ],
        isLoading: false,
      });

      const { result } = renderHook(
        () => useVideoNavigation(sharedDTag, { address }),
        { wrapper: createWrapper(`/video/34236:${author}:${sharedDTag}`) }
      );

      expect(result.current.currentVideo?.id).toBe('author-event');
    });

    it("finds nothing when only another author's video carries the d tag", () => {
      mockUseVideoEvents.mockReturnValue({
        data: [{ id: 'other-event', pubkey: 'b'.repeat(64), vineId: sharedDTag }],
        isLoading: false,
      });

      const { result } = renderHook(
        () => useVideoNavigation(sharedDTag, { address }),
        { wrapper: createWrapper(`/video/34236:${author}:${sharedDTag}`) }
      );

      expect(result.current.currentVideo).toBeNull();
    });
  });
});
