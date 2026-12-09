// ABOUTME: Tests for usePlatformStats hook
// ABOUTME: Verifies /api/stats fetch is deferred until idle by default to avoid competing with Video #1

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePlatformStats } from './usePlatformStats';

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

describe('usePlatformStats', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ total_events: 100, total_videos: 50, vine_videos: 25 }),
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('defers fetching /api/stats until idle timeout by default', async () => {
    vi.useFakeTimers();
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;

    const { result } = renderHook(() => usePlatformStats(), {
      wrapper: createWrapper(),
    });

    expect(fetchMock).not.toHaveBeenCalled();

    // First act commits setReady(true) and initiates the fetch; second act
    // flushes the resolved fetch promise and TanStack Query's notify timer.
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data?.vine_videos).toBe(25);
  });

  it('uses requestIdleCallback when available and cancels it on unmount', async () => {
    let scheduledCb: IdleRequestCallback | null = null;
    const requestIdleCallbackMock = vi.fn((cb: IdleRequestCallback) => {
      scheduledCb = cb;
      return 7;
    });
    const cancelIdleCallbackMock = vi.fn();
    vi.stubGlobal('requestIdleCallback', requestIdleCallbackMock);
    vi.stubGlobal('cancelIdleCallback', cancelIdleCallbackMock);

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const { unmount } = renderHook(() => usePlatformStats(), {
      wrapper: createWrapper(),
    });

    expect(requestIdleCallbackMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    unmount();
    expect(cancelIdleCallbackMock).toHaveBeenCalledWith(7);

    const { result } = renderHook(() => usePlatformStats(), {
      wrapper: createWrapper(),
    });
    expect(fetchMock).not.toHaveBeenCalled();

    act(() => {
      scheduledCb?.({ didTimeout: false, timeRemaining: () => 50 });
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('cancels the deferred fetch if unmounted before idle', () => {
    vi.useFakeTimers();
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;

    const { unmount } = renderHook(() => usePlatformStats(), {
      wrapper: createWrapper(),
    });

    unmount();
    act(() => {
      vi.advanceTimersByTime(3000);
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches immediately when defer is false', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;

    const { result } = renderHook(() => usePlatformStats({ defer: false }), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
