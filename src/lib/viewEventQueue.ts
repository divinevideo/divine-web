// ABOUTME: Rate-limited publish queue for best-effort Kind 22236 video view events
// ABOUTME: Enforces pacing, a bounded backlog, and backoff when the relay throttles

import { debugLog } from '@/lib/debug';

export const VIEW_EVENT_MIN_INTERVAL_MS = 2_000;
export const VIEW_EVENT_MAX_QUEUE_SIZE = 10;
/** The most views in one burst when the page is hidden. Likes and comments share the relay's burst allowance. */
export const VIEW_EVENT_MAX_BURST_SIZE = 5;
export const VIEW_EVENT_BASE_BACKOFF_MS = 30_000;
export const VIEW_EVENT_MAX_BACKOFF_MS = 300_000;
export const VIEW_EVENT_FAILURE_PAUSE_MS = 5_000;
/** Longer than a signer prompt plus a publish; a publish that never settles must not block the rest. */
export const VIEW_EVENT_TASK_DEADLINE_MS = 75_000;

const THROTTLE_ERROR_PATTERN = /rate[- ]?limit|too many|banned|slow down|\b429\b/i;

export interface ViewEventPublishQueueOptions {
  minIntervalMs?: number;
  maxQueueSize?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  failurePauseMs?: number;
  taskDeadlineMs?: number;
  isDocumentHidden?: () => boolean;
}

/** The signal aborts when the publish must not go out any more: too late, throttled or another account. */
type PublishTask = (signal: AbortSignal) => Promise<void>;

interface PendingPublish {
  task: PublishTask;
  resolve: (published: boolean) => void;
}

function collectErrorText(error: unknown, seen = new Set<unknown>(), depth = 0): string[] {
  if (error == null || depth > 4 || seen.has(error)) {
    return [];
  }
  if (typeof error === 'string') {
    return [error];
  }
  if (typeof error !== 'object') {
    return [];
  }

  seen.add(error);
  const parts: string[] = [];
  const record = error as {
    name?: unknown;
    message?: unknown;
    errors?: unknown;
    cause?: unknown;
  };

  if (typeof record.name === 'string' && record.name.length > 0) {
    parts.push(record.name);
  }
  if (typeof record.message === 'string' && record.message.length > 0) {
    parts.push(record.message);
  }
  if (Array.isArray(record.errors)) {
    for (const nested of record.errors) {
      parts.push(...collectErrorText(nested, seen, depth + 1));
    }
  }
  if (record.cause !== undefined) {
    parts.push(...collectErrorText(record.cause, seen, depth + 1));
  }

  return parts;
}

export function isRelayThrottleError(error: unknown): boolean {
  return collectErrorText(error).some((text) => THROTTLE_ERROR_PATTERN.test(text));
}

/** Settles as soon as the controller aborts, even if the task never does. */
async function runWithDeadline(task: PublishTask, controller: AbortController, deadlineMs: number): Promise<void> {
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(new Error('View event publish never settled')), deadlineMs);
  const aborted = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  try {
    await Promise.race([task(signal), aborted]);
  } finally {
    clearTimeout(timer);
  }
}

export class ViewEventPublishQueue {
  private readonly minIntervalMs: number;
  private readonly maxQueueSize: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly failurePauseMs: number;
  private readonly taskDeadlineMs: number;
  private readonly isDocumentHidden?: () => boolean;

  private owner: string | null = null;
  private pending: PendingPublish[] = [];
  /** Publishes under way. One that is cancelled leaves at once, and its outcome no longer counts. */
  private readonly active = new Set<AbortController>();
  private nextAllowedAt = 0;
  private backoffUntil = 0;
  private consecutiveThrottles = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pageHidden = false;
  private paused = false;

  constructor(options: ViewEventPublishQueueOptions = {}) {
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? VIEW_EVENT_MIN_INTERVAL_MS);
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? VIEW_EVENT_MAX_QUEUE_SIZE);
    this.baseBackoffMs = Math.max(0, options.baseBackoffMs ?? VIEW_EVENT_BASE_BACKOFF_MS);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? VIEW_EVENT_MAX_BACKOFF_MS);
    this.failurePauseMs = Math.max(0, options.failurePauseMs ?? VIEW_EVENT_FAILURE_PAUSE_MS);
    this.taskDeadlineMs = options.taskDeadlineMs ?? VIEW_EVENT_TASK_DEADLINE_MS;
    this.isDocumentHidden = options.isDocumentHidden;
  }

  /**
   * Views of one account are dropped once another is current, also those still
   * being signed. Pacing and any pause stay: the relay sees the same connection.
   */
  setOwner(owner: string | null): void {
    if (owner === this.owner) return;
    this.cancelActive();
    this.dropPending();
    this.owner = owner;
  }

  /** Keep pending views while the current account renews its signer. */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.clearTimer();
    else if (this.pageHidden) this.flush();
    else this.scheduleNext();
  }

  enqueue(task: PublishTask, owner: string | null = this.owner): Promise<boolean> {
    if (owner !== this.owner) {
      debugLog('[ViewEventQueue] Skipping view event from a previous account');
      return Promise.resolve(false);
    }
    if (this.isBackingOff()) {
      debugLog('[ViewEventQueue] Skipping view event during backoff cooldown');
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      while (this.pending.length >= this.maxQueueSize) {
        this.pending.shift()?.resolve(false);
        debugLog('[ViewEventQueue] Dropped oldest queued view event due to queue limit');
      }

      this.pending.push({ task, resolve });
      if (this.pageHidden) {
        this.flush();
      } else {
        this.scheduleNext();
      }
    });
  }

  /**
   * Call once every player has reported the view it was holding. Until then those
   * only wait, so the first to report can't use up the burst meant for the newest.
   */
  setPageHidden(hidden: boolean): void {
    this.pageHidden = hidden;
    if (hidden) this.flush();
    else this.scheduleNext();
  }

  /**
   * Send the newest of the backlog now instead of pacing it, as far as the burst
   * allowance goes. For a page being hidden, which may never run another timer.
   * The rest stays paced, after the gaps this skipped.
   */
  flush(): void {
    if (this.paused) return;
    if (this.isBackingOff()) {
      this.dropPending();
      return;
    }
    const count = Math.min(this.burstAllowance(), this.pending.length);
    const newest = this.pending.splice(this.pending.length - count);
    if (newest.length > 0) this.clearTimer();
    newest.forEach((item) => void this.execute(item));
    this.scheduleNext();
  }

  /** Sends in flight use up the burst, and so do finished ones until the pace has caught up with them. */
  private burstAllowance(): number {
    const owedMs = Math.max(0, this.nextAllowedAt - Date.now());
    const aheadOfPace = this.minIntervalMs > 0 ? Math.ceil(owedMs / this.minIntervalMs) : 0;
    return Math.max(0, VIEW_EVENT_MAX_BURST_SIZE - this.active.size - aheadOfPace);
  }

  /**
   * Counted when a send ends, not when it starts: signing can take many seconds,
   * and what the relay limits is when events arrive.
   */
  private chargePace(sends: number): void {
    this.nextAllowedAt = Math.max(this.nextAllowedAt, Date.now()) + sends * this.minIntervalMs;
  }

  private cancelActive(): void {
    const controllers = [...this.active];
    if (controllers.length === 0) return;
    this.active.clear();
    // Some may have reached the relay already
    this.chargePace(controllers.length);
    controllers.forEach((controller) => controller.abort());
  }

  reset(): void {
    this.clearTimer();
    this.owner = null;
    this.cancelActive();
    this.nextAllowedAt = 0;
    this.backoffUntil = 0;
    this.consecutiveThrottles = 0;
    this.pageHidden = false;
    this.paused = false;
    this.dropPending();
  }

  private isBackingOff(): boolean {
    return Date.now() < this.backoffUntil;
  }

  private scheduleNext(): void {
    // During visibilitychange the document reports hidden before the window
    // listener flushes the views collected from every player.
    if (this.paused || (!this.pageHidden && this.isDocumentHidden?.())) return;
    if (this.active.size > 0 || this.timer !== null || this.pending.length === 0) {
      return;
    }

    const delay = this.nextAllowedAt - Date.now();
    if (delay > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.scheduleNext();
      }, delay);
      return;
    }

    const next = this.pending.shift();
    if (next) void this.execute(next);
  }

  private async execute(item: PendingPublish): Promise<void> {
    const controller = new AbortController();
    this.active.add(controller);

    let published = false;
    let failure: unknown;
    try {
      await runWithDeadline(item.task, controller, this.taskDeadlineMs);
      published = true;
    } catch (error) {
      failure = error;
      debugLog('[ViewEventQueue] View event publish failed:', error);
    }

    if (this.active.delete(controller)) {
      this.chargePace(1);
      this.recordOutcome(published, failure);
      this.scheduleNext();
    }
    item.resolve(published);
  }

  private recordOutcome(published: boolean, failure: unknown): void {
    if (published) {
      this.consecutiveThrottles = 0;
    } else if (isRelayThrottleError(failure)) {
      const backoffMs = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** this.consecutiveThrottles);
      this.consecutiveThrottles += 1;
      this.clearTimer();
      // Sends flushed together are throttled together, which counts as one throttle
      this.cancelActive();
      this.dropPending();
      this.backoffUntil = Date.now() + backoffMs;
      this.nextAllowedAt = Math.max(this.nextAllowedAt, this.backoffUntil);
      debugLog('[ViewEventQueue] Relay is throttling view events, pausing', { backoffMs });
    } else {
      this.nextAllowedAt = Math.max(this.nextAllowedAt, Date.now() + this.failurePauseMs);
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private dropPending(): void {
    this.pending.splice(0).forEach((item) => item.resolve(false));
  }
}

export const viewEventPublishQueue = new ViewEventPublishQueue({
  isDocumentHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
});

if (typeof window !== 'undefined') {
  viewEventPublishQueue.setPageHidden(document.visibilityState === 'hidden');
  // On window, so it runs after the players' own listeners on document.
  window.addEventListener('visibilitychange', () => {
    viewEventPublishQueue.setPageHidden(document.visibilityState === 'hidden');
  });
}

export function resetViewEventPublishQueue(): void {
  viewEventPublishQueue.reset();
}
