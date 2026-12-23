// ABOUTME: Tests for ViewEventPublishQueue pacing, bounded backlog, and backoff behavior
// ABOUTME: Covers overflow, throttle cooldowns, stuck publishes, hidden pages, and account changes

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isRelayThrottleError,
  resetViewEventPublishQueue,
  viewEventPublishQueue,
  ViewEventPublishQueue,
} from '@/lib/viewEventQueue';

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
}));

describe('isRelayThrottleError', () => {
  it('detects rate-limit, ban, and 429 errors, including those inside AggregateError', () => {
    expect(isRelayThrottleError(new Error('rate-limited: too many events, slow down'))).toBe(true);
    expect(isRelayThrottleError(new Error('banned: too many rate-limit violations, try again later'))).toBe(true);
    expect(isRelayThrottleError(new Error('HTTP 429 Too Many Requests'))).toBe(true);
    expect(isRelayThrottleError(new AggregateError(
      [new Error('rate-limited: too many events, slow down')],
      'All promises were rejected',
    ))).toBe(true);
    expect(isRelayThrottleError(Object.assign(new Error('publish failed'), {
      cause: new Error('rate-limited: slow down'),
    }))).toBe(true);
  });

  it('does not treat timeouts, aborts, or other failures as the relay throttling', () => {
    expect(isRelayThrottleError(new Error('Request timeout: Failed to sign event'))).toBe(false);
    expect(isRelayThrottleError(new DOMException('The signal has been aborted', 'AbortError'))).toBe(false);
    expect(isRelayThrottleError(new Error('relay error'))).toBe(false);
    expect(isRelayThrottleError(null)).toBe(false);
    expect(isRelayThrottleError(undefined)).toBe(false);

    const cyclic: Record<string, unknown> = { message: 'generic failure' };
    cyclic.cause = cyclic;
    expect(isRelayThrottleError(cyclic)).toBe(false);
  });
});

describe('ViewEventPublishQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('enforces minimum interval pacing between consecutive publishes', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 2_000, maxQueueSize: 5 });
    const runTimes: number[] = [];

    const first = queue.enqueue(async () => {
      runTimes.push(Date.now());
    });
    const second = queue.enqueue(async () => {
      runTimes.push(Date.now());
    });
    const third = queue.enqueue(async () => {
      runTimes.push(Date.now());
    });

    await expect(first).resolves.toBe(true);
    expect(runTimes).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_999);
    expect(runTimes).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(second).resolves.toBe(true);
    expect(runTimes).toHaveLength(2);
    expect(runTimes[1] - runTimes[0]).toBeGreaterThanOrEqual(2_000);

    await vi.advanceTimersByTimeAsync(2_000);
    await expect(third).resolves.toBe(true);
    expect(runTimes).toHaveLength(3);
    expect(runTimes[2] - runTimes[1]).toBeGreaterThanOrEqual(2_000);
  });

  it('enforces concurrency = 1 when an in-flight publish is slow', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 2_000, maxQueueSize: 5 });
    let activeCount = 0;
    let maxConcurrent = 0;
    let releaseFirst!: () => void;

    const first = queue.enqueue(async () => {
      activeCount += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCount);
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      activeCount -= 1;
    });

    const second = queue.enqueue(async () => {
      activeCount += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCount);
      activeCount -= 1;
    });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(maxConcurrent).toBe(1);
    expect(activeCount).toBe(1);

    // The gap runs from when the slow publish ended, which is when it reached the relay
    releaseFirst();
    await expect(first).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(second).resolves.toBe(true);
    expect(maxConcurrent).toBe(1);
  });

  it('drops oldest pending items when rapid scrolling exceeds maxQueueSize', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 1_000, maxQueueSize: 2 });
    const executed: string[] = [];
    let releaseFirst!: () => void;

    const p1 = queue.enqueue(async () => {
      executed.push('v1');
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
    });

    const p2 = queue.enqueue(async () => { executed.push('v2'); });
    const p3 = queue.enqueue(async () => { executed.push('v3'); });
    const p4 = queue.enqueue(async () => { executed.push('v4'); });
    const p5 = queue.enqueue(async () => { executed.push('v5'); });

    // v2 and v3 were evicted as v4 and v5 arrived while v1 was in flight
    await expect(p2).resolves.toBe(false);
    await expect(p3).resolves.toBe(false);

    releaseFirst();
    await expect(p1).resolves.toBe(true);

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(p4).resolves.toBe(true);

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(p5).resolves.toBe(true);

    expect(executed).toEqual(['v1', 'v4', 'v5']);
  });

  it('applies exponential backoff on relay rate-limit/ban errors, drops queued events, and recovers after success', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const queue = new ViewEventPublishQueue({
      minIntervalMs: 1_000,
      maxQueueSize: 5,
      baseBackoffMs: 10_000,
      maxBackoffMs: 25_000,
    });

    const executed: string[] = [];
    let rejectFirst!: (err: unknown) => void;

    const p1 = queue.enqueue(async () => {
      executed.push('v1');
      await new Promise<void>((_resolve, reject) => {
        rejectFirst = reject;
      });
    });
    const pQueued = queue.enqueue(async () => {
      executed.push('vQueued');
    });

    rejectFirst(
      new AggregateError(
        [new Error('rate-limited: too many events, slow down')],
        'All promises were rejected',
      ),
    );

    await expect(p1).resolves.toBe(false);
    await expect(pQueued).resolves.toBe(false);
    expect(executed).toEqual(['v1']);

    // Dropped immediately during first 10s cooldown
    await vi.advanceTimersByTimeAsync(9_999);
    await expect(queue.enqueue(async () => { executed.push('during-cooldown-1'); })).resolves.toBe(false);
    expect(executed).toEqual(['v1']);

    // Cooldown elapsed -> second attempt fails with ban error -> backoff doubles to 20s
    await vi.advanceTimersByTimeAsync(1);
    const p2 = queue.enqueue(async () => {
      executed.push('v2');
      throw new Error('banned: too many rate-limit violations, try again later');
    });
    await expect(p2).resolves.toBe(false);
    expect(executed).toEqual(['v1', 'v2']);

    await vi.advanceTimersByTimeAsync(19_999);
    await expect(queue.enqueue(async () => { executed.push('during-cooldown-2'); })).resolves.toBe(false);
    expect(executed).toEqual(['v1', 'v2']);

    // Third failure -> capped at maxBackoffMs (25s instead of 40s)
    await vi.advanceTimersByTimeAsync(1);
    const p3 = queue.enqueue(async () => {
      executed.push('v3');
      throw new Error('rate-limited: slow down');
    });
    await expect(p3).resolves.toBe(false);

    await vi.advanceTimersByTimeAsync(24_999);
    await expect(queue.enqueue(async () => { executed.push('during-cooldown-3'); })).resolves.toBe(false);

    // After 25s cap, publish succeeds and resets exponential backoff
    await vi.advanceTimersByTimeAsync(1);
    const p4 = queue.enqueue(async () => {
      executed.push('v4');
    });
    await expect(p4).resolves.toBe(true);
    expect(executed).toEqual(['v1', 'v2', 'v3', 'v4']);

    // Another throttle error after recovery starts back at baseBackoffMs (10s)
    await vi.advanceTimersByTimeAsync(1_000);
    const p5 = queue.enqueue(async () => {
      executed.push('v5');
      throw new Error('rate-limited: slow down');
    });
    await expect(p5).resolves.toBe(false);

    await vi.advanceTimersByTimeAsync(10_000);
    const p6 = queue.enqueue(async () => {
      executed.push('v6');
    });
    await expect(p6).resolves.toBe(true);
    expect(executed).toEqual(['v1', 'v2', 'v3', 'v4', 'v5', 'v6']);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('pauses briefly after any other failure and keeps the backlog', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 1_000, failurePauseMs: 5_000 });
    const second = vi.fn().mockResolvedValue(undefined);

    const p1 = queue.enqueue(async () => { throw new Error('Request timeout: Failed to sign event'); });
    const p2 = queue.enqueue(second);
    await expect(p1).resolves.toBe(false);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(second).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(p2).resolves.toBe(true);
  });

  it('moves on when a publish never settles', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 0, taskDeadlineMs: 10_000, failurePauseMs: 1_000 });

    const stuck = queue.enqueue(() => new Promise<void>(() => {}));
    const next = queue.enqueue(async () => {});

    await vi.advanceTimersByTimeAsync(10_000);
    await expect(stuck).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(next).resolves.toBe(true);
  });

  it('sends the backlog at once on flush, and owes the skipped gaps afterwards', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 2_000 });
    const sent: number[] = [];
    const results = [1, 2, 3].map((n) => queue.enqueue(async () => { sent.push(n); }));

    queue.flush();
    await expect(Promise.all(results)).resolves.toEqual([true, true, true]);
    expect(sent).toEqual([1, 2, 3]);

    const later = queue.enqueue(async () => { sent.push(4); });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(sent).toEqual([1, 2, 3]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(later).resolves.toBe(true);
  });

  it('shares one burst of five between a flush and views added after it, and paces the rest', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 2_000 });
    const sent: number[] = [];
    const add = (n: number) => queue.enqueue(async () => { sent.push(n); });
    const results = [0, 1, 2, 3, 4, 5, 6, 7].map(add);

    // The one already sent counts towards the five
    queue.flush();
    expect(sent).toEqual([0, 4, 5, 6, 7]);
    results.push(add(8));
    queue.flush();
    expect(sent).toHaveLength(5);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(sent).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1 + 3 * 2_000);
    await expect(Promise.all(results)).resolves.toEqual(Array(9).fill(true));
    expect(sent).toEqual([0, 4, 5, 6, 7, 1, 2, 3, 8]);
  });

  it('counts sends still in flight towards the burst', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 2_000 });
    const start = vi.fn(() => new Promise<void>(() => {}));
    for (let i = 0; i < 9; i += 1) void queue.enqueue(start);

    queue.flush();
    await vi.advanceTimersByTimeAsync(20_000);
    queue.flush();
    expect(start).toHaveBeenCalledTimes(5);
  });

  describe('when signing is slow', () => {
    /** Adds views that reach the relay only once `sign` is called. */
    function slowSigner(queue: ViewEventPublishQueue) {
      const sent: number[] = [];
      const signers: Array<() => void> = [];
      const add = (n: number, reply: () => void = () => {}) => queue.enqueue(async (signal) => {
        await new Promise<void>((resolve) => { signers.push(resolve); });
        signal.throwIfAborted();
        sent.push(n);
        reply();
      });
      return { sent, add, signAll: () => signers.splice(0).forEach((sign) => sign()), signers };
    }

    it('keeps the pace after a burst that arrives late', async () => {
      const queue = new ViewEventPublishQueue({ minIntervalMs: 2_000 });
      const { sent, add, signAll, signers } = slowSigner(queue);
      for (let i = 0; i < 6; i += 1) void add(i);
      queue.flush();

      await vi.advanceTimersByTimeAsync(15_000);
      signAll();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toHaveLength(5);

      // Neither the waiting view nor another flush may join the five that just arrived
      queue.flush();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(signers).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(signers).toHaveLength(1);
    });

    it('cancels views still being signed when the relay throttles one of them', async () => {
      const queue = new ViewEventPublishQueue({ baseBackoffMs: 30_000 });
      const { sent, add, signAll, signers } = slowSigner(queue);
      const results = [
        add(0, () => { throw new Error('rate-limited: slow down'); }),
        ...[1, 2, 3, 4].map((n) => add(n)),
      ];
      queue.flush();

      signers.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
      signAll();
      await expect(Promise.all(results)).resolves.toEqual(Array(5).fill(false));
      expect(sent).toEqual([0]);

      // One throttle: a single base pause, and then views go out again
      await vi.advanceTimersByTimeAsync(30_000);
      void add(9);
      signAll();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([0, 9]);
    });

    it('cancels a view still being signed when the account changes, without a failure pause', async () => {
      const queue = new ViewEventPublishQueue({ minIntervalMs: 2_000, failurePauseMs: 60_000 });
      queue.setOwner('alice');
      const { sent, add, signAll } = slowSigner(queue);
      const old = add(1);

      queue.setOwner('bob');
      await expect(old).resolves.toBe(false);
      void add(2);
      await vi.advanceTimersByTimeAsync(2_000);
      signAll();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([2]);
    });
  });

  it('cancels a publish that misses its deadline', async () => {
    const queue = new ViewEventPublishQueue({ taskDeadlineMs: 10_000 });
    let signal: AbortSignal | undefined;
    const stuck = queue.enqueue((given) => {
      signal = given;
      return new Promise<void>(() => {});
    });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await expect(stuck).resolves.toBe(false);
  });

  it('keeps a rate-limit pause when the account changes', async () => {
    const queue = new ViewEventPublishQueue({ baseBackoffMs: 10_000 });
    queue.setOwner('alice');
    await queue.enqueue(async () => { throw new Error('rate-limited: slow down'); }, 'alice');

    queue.setOwner('bob');
    await vi.advanceTimersByTimeAsync(9_999);
    await expect(queue.enqueue(async () => {}, 'bob')).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(queue.enqueue(async () => {}, 'bob')).resolves.toBe(true);
  });

  it('counts throttling of sends flushed together once, and gives up on the rest', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 0, baseBackoffMs: 10_000 });
    let settleFirst!: () => void;
    const first = queue.enqueue(() => new Promise<void>((resolve) => { settleFirst = resolve; }));
    const throttled = [1, 2].map(() => queue.enqueue(async () => { throw new Error('rate-limited: slow down'); }));

    queue.flush();
    await expect(Promise.all(throttled)).resolves.toEqual([false, false]);
    await expect(first).resolves.toBe(false);
    settleFirst();

    await vi.advanceTimersByTimeAsync(9_999);
    await expect(queue.enqueue(async () => {})).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(queue.enqueue(async () => {})).resolves.toBe(true);
  });

  it('drops views waiting for an account that is no longer current', async () => {
    const queue = new ViewEventPublishQueue();
    queue.setOwner('alice');
    await expect(queue.enqueue(async () => {}, 'alice')).resolves.toBe(true);
    const alicesView = vi.fn().mockResolvedValue(undefined);
    const waiting = queue.enqueue(alicesView, 'alice');

    queue.setOwner('bob');
    await expect(waiting).resolves.toBe(false);
    await expect(queue.enqueue(alicesView, 'alice')).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(alicesView).not.toHaveBeenCalled();

    await expect(queue.enqueue(async () => {}, 'bob')).resolves.toBe(true);
  });

  it('reset cancels pending items and isolates in-flight tasks from previous generation', async () => {
    const queue = new ViewEventPublishQueue({ minIntervalMs: 5_000, maxQueueSize: 5 });
    let rejectOld!: (err: unknown) => void;

    const pOld = queue.enqueue(async () => {
      await new Promise<void>((_resolve, reject) => {
        rejectOld = reject;
      });
    });
    const pQueued = queue.enqueue(async () => {});

    queue.reset();
    await expect(pQueued).resolves.toBe(false);

    // Rejecting the old in-flight task with a rate-limit error must not poison the reset queue
    rejectOld(new Error('banned: too many rate-limit violations'));
    await expect(pOld).resolves.toBe(false);

    const pFresh = queue.enqueue(async () => {});
    await expect(pFresh).resolves.toBe(true);
  });
});

describe('viewEventPublishQueue when the page is hidden', () => {
  afterEach(() => {
    resetViewEventPublishQueue();
    vi.restoreAllMocks();
  });

  it('sends waiting views, and any added while hidden, without pacing them', async () => {
    await viewEventPublishQueue.enqueue(async () => {});
    const waiting = viewEventPublishQueue.enqueue(async () => {});

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));

    await expect(waiting).resolves.toBe(true);
    await expect(viewEventPublishQueue.enqueue(async () => {})).resolves.toBe(true);
  });

  it.each([
    ['nothing waiting', 0],
    ['a full backlog', 10],
  ])('sends the view of the newest of many players, with %s', async (_name, waiting) => {
    const sent: string[] = [];
    const add = (name: string) => viewEventPublishQueue.enqueue(async () => { sent.push(name); });
    for (let i = 0; i < waiting; i += 1) void add(`waiting-${i}`);
    // Every mounted player reports from its own listener, in the order they mounted
    const players = [...Array(7).keys()].map((i) => () => { void add(`player-${i}`); });
    players.forEach((report) => document.addEventListener('visibilitychange', report));

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    players.forEach((report) => document.removeEventListener('visibilitychange', report));

    expect(sent).toEqual([
      waiting ? 'waiting-0' : 'player-2',
      'player-3', 'player-4', 'player-5', 'player-6',
    ]);
  });

  it('paces views again once the page is back', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));

    const send = vi.fn(async () => {});
    void viewEventPublishQueue.enqueue(send);
    void viewEventPublishQueue.enqueue(send);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
