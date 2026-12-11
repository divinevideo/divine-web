import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prefetchWhenIdle } from './prefetchWhenIdle';

describe('prefetchWhenIdle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('waits for the page to settle before loading anything', async () => {
    const load = vi.fn(() => Promise.resolve());
    prefetchWhenIdle([load]);

    await vi.advanceTimersByTimeAsync(2999);
    expect(load).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('waits for an idle main thread where the browser can say so', async () => {
    const idleCallbacks: Array<() => void> = [];
    const requestIdleCallback = vi.fn((callback: () => void) => idleCallbacks.push(callback));
    vi.stubGlobal('requestIdleCallback', requestIdleCallback);
    const load = vi.fn(() => Promise.resolve());
    prefetchWhenIdle([load]);

    await vi.advanceTimersByTimeAsync(3000);
    expect(load).not.toHaveBeenCalled();
    // A busy main thread must not hold the prefetch back forever.
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 5000 });

    idleCallbacks.forEach((callback) => callback());
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('schedules each loader once however many times it is asked', async () => {
    const shared = vi.fn(() => Promise.resolve());
    const other = vi.fn(() => Promise.resolve());
    prefetchWhenIdle([shared]);
    prefetchWhenIdle([shared, other]);
    prefetchWhenIdle([shared, other]);

    await vi.advanceTimersByTimeAsync(3000);
    expect(shared).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('prefetches nothing when the browser asks to save data', async () => {
    vi.stubGlobal('navigator', { ...navigator, connection: { saveData: true } });
    const load = vi.fn(() => Promise.resolve());
    prefetchWhenIdle([load]);

    await vi.advanceTimersByTimeAsync(10000);
    expect(load).not.toHaveBeenCalled();
  });

  it('swallows a failed load so it never surfaces as an unhandled rejection', async () => {
    const failing = vi.fn(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
    const next = vi.fn(() => Promise.resolve());
    prefetchWhenIdle([failing, next]);

    await vi.advanceTimersByTimeAsync(3000);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
