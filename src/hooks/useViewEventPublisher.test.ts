// ABOUTME: Tests for useViewEventPublisher hook
// ABOUTME: Verifies Kind 22236 event structure, validation, and publishing

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useViewEventQueueOwner } from './useViewEventQueueOwner';
import { useViewEventPublisher } from './useViewEventPublisher';
import {
  resetViewEventPublishQueue,
  viewEventPublishQueue,
  VIEW_EVENT_BASE_BACKOFF_MS,
  VIEW_EVENT_MAX_QUEUE_SIZE,
  VIEW_EVENT_MIN_INTERVAL_MS,
} from '@/lib/viewEventQueue';
import { VIEW_EVENT_KIND, type ParsedVideoData } from '@/types/video';

const mockPublishEvent = vi.fn().mockResolvedValue(undefined);
let currentPublisher = mockPublishEvent;

vi.mock('@/hooks/useNostrPublish', () => ({
  useNostrPublishEvent: () => currentPublisher,
}));

const currentUser = vi.hoisted(() => ({ value: { pubkey: 'userpubkey123' } as { pubkey: string } | undefined }));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: currentUser.value }),
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: { relayUrl: 'wss://relay.divine.video' },
  }),
}));

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
}));

const makeVideo = (overrides?: Partial<ParsedVideoData>): ParsedVideoData => ({
  id: 'event-id-abc',
  pubkey: 'author-pubkey-xyz',
  vineId: 'vine-123',
  videoUrl: 'https://cdn.example.com/video.mp4',
  thumbnailUrl: '',
  title: 'Test',
  content: '',
  createdAt: 1700000000,
  kind: 34236 as const,
  hashtags: [],
  fallbackVideoUrls: [],
  reposts: [],
  isVineMigrated: false,
  ...overrides,
});

describe('useViewEventPublisher', () => {
  function renderOwner() {
    return renderHook(({ renewing }: { renewing: boolean }) => useViewEventQueueOwner({
      user: currentUser.value,
      signer: undefined,
      isRenewingSession: renewing,
    }), { initialProps: { renewing: false } });
  }

  let owner: ReturnType<typeof renderOwner>;

  beforeEach(() => {
    vi.clearAllMocks();
    resetViewEventPublishQueue();
    currentUser.value = { pubkey: 'userpubkey123' };
    currentPublisher = mockPublishEvent;
    owner = renderOwner();
  });

  afterEach(() => {
    resetViewEventPublishQueue();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('publishes Kind 22236 with correct tag structure', async () => {
    const { result } = renderHook(() => useViewEventPublisher());
    const video = makeVideo();

    let success: boolean = false;
    await act(async () => {
      success = await result.current.publishViewEvent({
        video,
        startSeconds: 0,
        endSeconds: 5,
        source: 'discovery',
      });
    });

    expect(success).toBe(true);
    expect(mockPublishEvent).toHaveBeenCalledTimes(1);

    const call = mockPublishEvent.mock.calls[0][0];
    expect(call.kind).toBe(VIEW_EVENT_KIND);
    expect(call.expectedPubkey).toBe('userpubkey123');
    expect(call.kind).toBe(22236);
    expect(call.content).toBe('');

    // Analytics fields follow the mobile format with a per-observation ID for acknowledgements.
    const tags = call.tags as string[][];
    expect(tags).toEqual([
      ['a', '34236:author-pubkey-xyz:vine-123', 'wss://relay.divine.video'],
      ['e', 'event-id-abc', 'wss://relay.divine.video'],
      ['viewed', '0', '5'],
      ['source', 'discovery'],
      ['client', 'divine-web/1.0'],
      ['view_id', expect.any(String)],
    ]);
  });

  it('publishes zero-length viewed ranges for sub-second playback', async () => {
    const { result } = renderHook(() => useViewEventPublisher());

    let success: boolean = false;
    await act(async () => {
      success = await result.current.publishViewEvent({
        video: makeVideo(),
        startSeconds: 0,
        endSeconds: 0,
      });
    });

    expect(success).toBe(true);
    expect(mockPublishEvent).toHaveBeenCalledTimes(1);
    const tags = mockPublishEvent.mock.calls[0][0].tags as string[][];
    expect(tags).toContainEqual(['viewed', '0', '0']);
  });

  it('skips publishing when endSeconds is before startSeconds', async () => {
    const { result } = renderHook(() => useViewEventPublisher());

    let success: boolean = true;
    await act(async () => {
      success = await result.current.publishViewEvent({
        video: makeVideo(),
        startSeconds: 5,
        endSeconds: 3,
      });
    });

    expect(success).toBe(false);
    expect(mockPublishEvent).not.toHaveBeenCalled();
  });

  it('skips publishing when video has no vineId', async () => {
    const { result } = renderHook(() => useViewEventPublisher());

    let success: boolean = true;
    await act(async () => {
      success = await result.current.publishViewEvent({
        video: makeVideo({ vineId: undefined }),
        startSeconds: 0,
        endSeconds: 5,
      });
    });

    expect(success).toBe(false);
    expect(mockPublishEvent).not.toHaveBeenCalled();
  });

  it('does not publish a Divine view event for an addressable video of another kind', async () => {
    const { result } = renderHook(() => useViewEventPublisher());

    await act(async () => {
      await expect(result.current.publishViewEvent({
        video: makeVideo({ kind: 34235 }),
        startSeconds: 0,
        endSeconds: 5,
      })).resolves.toBe(false);
    });

    expect(mockPublishEvent).not.toHaveBeenCalled();
  });

  it('defaults source to unknown when not specified', async () => {
    const { result } = renderHook(() => useViewEventPublisher());

    await act(async () => {
      await result.current.publishViewEvent({
        video: makeVideo(),
        startSeconds: 0,
        endSeconds: 5,
      });
    });

    const tags = mockPublishEvent.mock.calls[0][0].tags as string[][];
    const sourceTag = tags.find((t: string[]) => t[0] === 'source');
    expect(sourceTag).toEqual(['source', 'unknown']);
  });

  it('reports isAuthenticated correctly', () => {
    const { result } = renderHook(() => useViewEventPublisher());
    expect(result.current.isAuthenticated).toBe(true);
  });

  it('returns false when publish throws and never calls console.error', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockPublishEvent.mockRejectedValueOnce(new Error('relay error'));
    const { result } = renderHook(() => useViewEventPublisher());

    let success: boolean = true;
    await act(async () => {
      success = await result.current.publishViewEvent({
        video: makeVideo(),
        startSeconds: 0,
        endSeconds: 5,
      });
    });

    expect(success).toBe(false);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('paces view publishes across separate hook instances during rapid scrolling', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const firstHook = renderHook(() => useViewEventPublisher());
    const secondHook = renderHook(() => useViewEventPublisher());

    let firstResult!: Promise<boolean>;
    let secondResult!: Promise<boolean>;

    await act(async () => {
      firstResult = firstHook.result.current.publishViewEvent({
        video: makeVideo({ id: 'video-1', vineId: 'vine-1' }),
        startSeconds: 0,
        endSeconds: 3,
      });
      secondResult = secondHook.result.current.publishViewEvent({
        video: makeVideo({ id: 'video-2', vineId: 'vine-2' }),
        startSeconds: 0,
        endSeconds: 4,
      });

      await expect(firstResult).resolves.toBe(true);
      expect(mockPublishEvent).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(VIEW_EVENT_MIN_INTERVAL_MS - 1);
      expect(mockPublishEvent).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await expect(secondResult).resolves.toBe(true);
      expect(mockPublishEvent).toHaveBeenCalledTimes(2);
    });
  });

  it('gives identical views in the same hidden-page burst distinct publish IDs', async () => {
    const { result } = renderHook(() => useViewEventPublisher());
    const segment = { video: makeVideo(), startSeconds: 0, endSeconds: 2 };

    await expect(result.current.publishViewEvent(segment)).resolves.toBe(true);
    const waiting = [result.current.publishViewEvent(segment), result.current.publishViewEvent(segment)];

    viewEventPublishQueue.setPageHidden(true);
    await expect(Promise.all(waiting)).resolves.toEqual([true, true]);
    const ids = mockPublishEvent.mock.calls.slice(1).map(([event]) =>
      (event.tags as string[][]).find(([name]) => name === 'view_id')?.[1],
    );
    expect(ids).toEqual([expect.any(String), expect.any(String)]);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('bounds rapid-scroll queue by dropping oldest pending view events', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    let releaseFirst!: () => void;
    mockPublishEvent.mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        releaseFirst = resolve;
      }),
    );

    const { result } = renderHook(() => useViewEventPublisher());
    const totalCalls = VIEW_EVENT_MAX_QUEUE_SIZE + 3;
    const promises: Promise<boolean>[] = [];

    await act(async () => {
      for (let i = 0; i < totalCalls; i += 1) {
        promises.push(
          result.current.publishViewEvent({
            video: makeVideo({ id: `video-${i}`, vineId: `vine-${i}` }),
            startSeconds: 0,
            endSeconds: 2,
          }),
        );
      }

      // Calls 1 and 2 were evicted while call 0 was in flight
      await expect(promises[1]).resolves.toBe(false);
      await expect(promises[2]).resolves.toBe(false);

      releaseFirst();
      await expect(promises[0]).resolves.toBe(true);

      await vi.advanceTimersByTimeAsync(VIEW_EVENT_MIN_INTERVAL_MS * VIEW_EVENT_MAX_QUEUE_SIZE);
      const outcomes = await Promise.all(promises);
      expect(outcomes).toEqual([
        true,
        false,
        false,
        ...Array(VIEW_EVENT_MAX_QUEUE_SIZE).fill(true),
      ]);
    });

    const publishedIds = mockPublishEvent.mock.calls.map(([event]) =>
      (event.tags as string[][]).find((tag) => tag[0] === 'e')?.[1],
    );
    expect(publishedIds).toEqual([
      'video-0',
      ...Array.from({ length: VIEW_EVENT_MAX_QUEUE_SIZE }, (_, i) => `video-${i + 3}`),
    ]);
  });

  it('keeps waiting views when another player mounts before its session has resolved', async () => {
    vi.useFakeTimers();
    const first = renderHook(() => useViewEventPublisher());
    const view = { video: makeVideo(), startSeconds: 0, endSeconds: 2 };
    await act(async () => {
      await expect(first.result.current.publishViewEvent(view)).resolves.toBe(true);
    });
    const waiting = first.result.current.publishViewEvent(view);

    currentUser.value = undefined;
    const second = renderHook(() => useViewEventPublisher());
    await act(async () => {
      await expect(second.result.current.publishViewEvent(view)).resolves.toBe(false);
      await vi.advanceTimersByTimeAsync(VIEW_EVENT_MIN_INTERVAL_MS);
      await expect(waiting).resolves.toBe(true);
    });
  });

  it('sends an unmounted player’s queued view with the renewed signer', async () => {
    vi.useFakeTimers();
    const player = renderHook(() => useViewEventPublisher());
    const view = { video: makeVideo(), startSeconds: 0, endSeconds: 2 };

    await expect(player.result.current.publishViewEvent(view)).resolves.toBe(true);
    const waiting = player.result.current.publishViewEvent(view);
    player.unmount();

    currentUser.value = undefined;
    owner.rerender({ renewing: true });
    await vi.advanceTimersByTimeAsync(VIEW_EVENT_MIN_INTERVAL_MS);
    expect(mockPublishEvent).toHaveBeenCalledTimes(1);

    const renewedPublisher = vi.fn().mockResolvedValue(undefined);
    currentPublisher = renewedPublisher;
    currentUser.value = { pubkey: 'userpubkey123' };
    owner.rerender({ renewing: false });

    await expect(waiting).resolves.toBe(true);
    expect(mockPublishEvent).toHaveBeenCalledTimes(1);
    expect(renewedPublisher).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      kind: VIEW_EVENT_KIND,
      expectedPubkey: 'userpubkey123',
    }));
  });

  it('backs off after relay rate-limit error and resumes after cooldown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mockPublishEvent.mockRejectedValueOnce(
      new AggregateError(
        [new Error('rate-limited: too many events, slow down')],
        'All promises were rejected',
      ),
    );

    const { result } = renderHook(() => useViewEventPublisher());

    await act(async () => {
      await expect(
        result.current.publishViewEvent({
          video: makeVideo({ id: 'video-1', vineId: 'vine-1' }),
          startSeconds: 0,
          endSeconds: 2,
        }),
      ).resolves.toBe(false);

      // Dropped during backoff window without calling publishEvent again
      await vi.advanceTimersByTimeAsync(VIEW_EVENT_BASE_BACKOFF_MS - 1);
      await expect(
        result.current.publishViewEvent({
          video: makeVideo({ id: 'video-2', vineId: 'vine-2' }),
          startSeconds: 0,
          endSeconds: 2,
        }),
      ).resolves.toBe(false);
      expect(mockPublishEvent).toHaveBeenCalledTimes(1);

      // Allowed again after cooldown expires
      await vi.advanceTimersByTimeAsync(1);
      await expect(
        result.current.publishViewEvent({
          video: makeVideo({ id: 'video-3', vineId: 'vine-3' }),
          startSeconds: 0,
          endSeconds: 2,
        }),
      ).resolves.toBe(true);
      expect(mockPublishEvent).toHaveBeenCalledTimes(2);
    });

    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });
});
