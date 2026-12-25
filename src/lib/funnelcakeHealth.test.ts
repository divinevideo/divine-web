import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockAddBreadcrumb = vi.fn();
const mockCaptureMessage = vi.fn();
const mockDebugError = vi.fn();

vi.mock('./debug', () => ({
  debugLog: vi.fn(),
  debugError: (...args: unknown[]) => mockDebugError(...args),
}));

vi.mock('./sentry', () => ({
  addBreadcrumb: (...args: unknown[]) => mockAddBreadcrumb(...args),
  Sentry: {
    captureMessage: (...args: unknown[]) => mockCaptureMessage(...args),
  },
}));

import {
  canAttemptFunnelcake,
  getFunnelcakeStatus,
  isFunnelcakeAvailable,
  recordFunnelcakeFailure,
  recordFunnelcakeSuccess,
  releaseFunnelcakeProbe,
  resetAllFunnelcakeCircuits,
} from './funnelcakeHealth';

describe('funnelcakeHealth circuit breaker Sentry reporting', () => {
  const apiUrl = 'https://api.divine.video';

  beforeEach(() => {
    resetAllFunnelcakeCircuits();
    mockAddBreadcrumb.mockReset();
    mockCaptureMessage.mockReset();
    mockDebugError.mockReset();
  });

  it('reports circuit breaker open to Sentry only once per closed -> open transition', () => {
    recordFunnelcakeFailure(apiUrl, 'timeout 1');
    recordFunnelcakeFailure(apiUrl, 'timeout 2');
    expect(mockCaptureMessage).not.toHaveBeenCalled();

    // 3rd failure opens the circuit -> report once
    recordFunnelcakeFailure(apiUrl, 'timeout 3');
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    expect(mockCaptureMessage).toHaveBeenCalledWith('Funnelcake circuit breaker opened', {
      level: 'warning',
      extra: { apiUrl, lastError: 'timeout 3' },
    });

    // Subsequent failures while already open must not spam Sentry
    recordFunnelcakeFailure(apiUrl, 'timeout 4');
    recordFunnelcakeFailure(apiUrl, 'timeout 5');
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    expect(mockDebugError).toHaveBeenCalledTimes(1);

    // After recovery, a fresh outage reports once again
    recordFunnelcakeSuccess(apiUrl);
    recordFunnelcakeFailure(apiUrl, 'new outage 1');
    recordFunnelcakeFailure(apiUrl, 'new outage 2');
    recordFunnelcakeFailure(apiUrl, 'new outage 3');
    expect(mockCaptureMessage).toHaveBeenCalledTimes(2);
  });

  it('leaves only the circuit-opened breadcrumb for the failure that opens the circuit', () => {
    recordFunnelcakeFailure(apiUrl, 'timeout 1');
    recordFunnelcakeFailure(apiUrl, 'timeout 2');
    mockAddBreadcrumb.mockReset();

    recordFunnelcakeFailure(apiUrl, 'timeout 3');

    expect(mockAddBreadcrumb).toHaveBeenCalledTimes(1);
    expect(mockAddBreadcrumb).toHaveBeenCalledWith('Funnelcake circuit breaker opened', 'api', {
      apiUrl,
      lastError: 'timeout 3',
    });
  });

  it('keeps a breadcrumb for each failure while the circuit is already open', () => {
    recordFunnelcakeFailure(apiUrl, 'timeout 1');
    recordFunnelcakeFailure(apiUrl, 'timeout 2');
    recordFunnelcakeFailure(apiUrl, 'timeout 3');
    mockAddBreadcrumb.mockReset();

    recordFunnelcakeFailure(apiUrl, 'HTTP 502');

    expect(mockAddBreadcrumb).toHaveBeenCalledTimes(1);
    expect(mockAddBreadcrumb).toHaveBeenCalledWith('Funnelcake API error', 'api', {
      apiUrl,
      errorCount: 4,
      error: 'HTTP 502',
    });
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
  });

  it('sends the failed operation with every breadcrumb and tags the alert with it', () => {
    const details = { operation: 'userVideos', failure: 'timeout', elapsedMs: 5001 } as const;
    recordFunnelcakeFailure(apiUrl, 'deadline', details);
    expect(mockAddBreadcrumb).toHaveBeenLastCalledWith('Funnelcake API error', 'api', {
      apiUrl, errorCount: 1, error: 'deadline', ...details,
    });

    recordFunnelcakeFailure(apiUrl, 'deadline', details);
    recordFunnelcakeFailure(apiUrl, 'deadline', details);

    expect(mockAddBreadcrumb).toHaveBeenLastCalledWith('Funnelcake circuit breaker opened', 'api', {
      apiUrl, lastError: 'deadline', ...details,
    });
    expect(mockCaptureMessage).toHaveBeenCalledWith('Funnelcake circuit breaker opened', {
      level: 'warning',
      tags: { operation: 'userVideos', failure: 'timeout' },
      extra: { apiUrl, lastError: 'deadline', elapsedMs: 5001 },
    });
  });
});

describe('funnelcakeHealth circuit breaker half-open recovery (#815)', () => {
  const apiUrl = 'https://api.divine.video';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    resetAllFunnelcakeCircuits();
    mockAddBreadcrumb.mockReset();
    mockCaptureMessage.mockReset();
    mockDebugError.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows a single half-open probe after cooldown and recovers on success', () => {
    recordFunnelcakeFailure(apiUrl, '500 #1');
    recordFunnelcakeFailure(apiUrl, '500 #2');
    recordFunnelcakeFailure(apiUrl, '500 #3');
    expect(isFunnelcakeAvailable(apiUrl)).toBe(false);

    // Still open just before the 30s cooldown elapses
    vi.advanceTimersByTime(29_999);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(false);

    // Cooldown elapsed -> allow one half-open probe retry
    vi.advanceTimersByTime(1);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(true);

    // Concurrent callers while the probe is in flight stay off Funnelcake
    expect(isFunnelcakeAvailable(apiUrl)).toBe(false);

    // Probe succeeds -> circuit closes and stays available
    recordFunnelcakeSuccess(apiUrl);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
    expect(getFunnelcakeStatus(apiUrl)).toMatchObject({
      available: true,
      errorCount: 0,
    });
  });

  it('lets render-time checks look without using up the half-open probe', () => {
    for (let i = 1; i <= 3; i += 1) recordFunnelcakeFailure(apiUrl, `500 #${i}`);
    expect(canAttemptFunnelcake(apiUrl)).toBe(false);

    vi.advanceTimersByTime(30_000);
    expect(canAttemptFunnelcake(apiUrl)).toBe(true);
    expect(canAttemptFunnelcake(apiUrl)).toBe(true);

    // The request itself still gets the probe, and only one request does
    expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
    expect(canAttemptFunnelcake(apiUrl)).toBe(false);
  });

  it('lets the next caller probe at once when a probe is cancelled before it answers', () => {
    for (let i = 1; i <= 3; i += 1) recordFunnelcakeFailure(apiUrl, `500 #${i}`);
    vi.advanceTimersByTime(30_000);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(false);

    releaseFunnelcakeProbe(apiUrl);

    expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(false);
  });

  it('does not shorten the cooldown when a request without a probe is cancelled', () => {
    for (let i = 1; i <= 3; i += 1) recordFunnelcakeFailure(apiUrl, `500 #${i}`);
    vi.advanceTimersByTime(30_000);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
    recordFunnelcakeFailure(apiUrl, '503 probe failed');

    releaseFunnelcakeProbe(apiUrl);

    expect(isFunnelcakeAvailable(apiUrl)).toBe(false);
  });

  it('re-opens cleanly for another cooldown without duplicate Sentry warnings when a half-open probe fails', () => {
    recordFunnelcakeFailure(apiUrl, '500 #1');
    recordFunnelcakeFailure(apiUrl, '500 #2');
    recordFunnelcakeFailure(apiUrl, '500 #3');
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);

    // Advance past cooldown -> probe allowed
    vi.advanceTimersByTime(30_000);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(true);

    // Probe fails -> remains open for another full 30s, no duplicate Sentry message
    recordFunnelcakeFailure(apiUrl, '503 probe failed');
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(false);

    vi.advanceTimersByTime(29_999);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(false);

    vi.advanceTimersByTime(1);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
  });
});
