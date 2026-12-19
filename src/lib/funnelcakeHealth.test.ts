import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  isFunnelcakeAvailable,
  recordFunnelcakeFailure,
  recordFunnelcakeSuccess,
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

  it('allows the next lookup after the cooldown and recovers on success', () => {
    vi.useFakeTimers();
    try {
      recordFunnelcakeFailure(apiUrl, 'timeout 1');
      recordFunnelcakeFailure(apiUrl, 'timeout 2');
      recordFunnelcakeFailure(apiUrl, 'timeout 3');
      expect(isFunnelcakeAvailable(apiUrl)).toBe(false);

      vi.advanceTimersByTime(30000);
      expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
      recordFunnelcakeSuccess(apiUrl);
      recordFunnelcakeFailure(apiUrl, 'new outage 1');
      expect(isFunnelcakeAvailable(apiUrl)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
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
});
