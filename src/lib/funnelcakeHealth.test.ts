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
  captureNonFatalError: vi.fn(),
  Sentry: {
    captureMessage: (...args: unknown[]) => mockCaptureMessage(...args),
  },
}));

import {
  canAttemptFunnelcake,
  checkFunnelcakeHealth,
  getFunnelcakeCircuitScope,
  getFunnelcakeStatus,
  isFunnelcakeAvailable,
  recordFunnelcakeFailure,
  recordFunnelcakeSuccess,
  releaseFunnelcakeProbe,
  resetAllFunnelcakeCircuits,
  resetFunnelcakeCircuit,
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
    const details = { operation: 'userVideos', failure: 'http', elapsedMs: 412 } as const;
    recordFunnelcakeFailure(apiUrl, 'HTTP 503', 'users', details);
    expect(mockAddBreadcrumb).toHaveBeenLastCalledWith('Funnelcake API error', 'api', {
      apiUrl, scope: 'users', errorCount: 1, error: 'HTTP 503', ...details,
    });

    recordFunnelcakeFailure(apiUrl, 'HTTP 503', 'users', details);
    recordFunnelcakeFailure(apiUrl, 'HTTP 503', 'users', details);

    expect(mockAddBreadcrumb).toHaveBeenLastCalledWith('Funnelcake circuit breaker opened', 'api', {
      apiUrl, scope: 'users', lastError: 'HTTP 503', ...details,
    });
    expect(mockCaptureMessage).toHaveBeenCalledWith('Funnelcake circuit breaker opened', {
      level: 'warning',
      tags: { operation: 'userVideos', failure: 'http' },
      extra: { apiUrl, scope: 'users', lastError: 'HTTP 503', elapsedMs: 412 },
    });
  });

  it.each([
    ['network', 'Failed to fetch (api.divine.video)'],
    ['timeout', 'signal timed out'],
  ] as const)(
    'opens the circuit and leaves breadcrumbs without alerting Sentry on %s failures',
    (failure, message) => {
      const details = { operation: 'userProfile', failure, elapsedMs: 5001 } as const;
      recordFunnelcakeFailure(apiUrl, message, 'users', details);
      recordFunnelcakeFailure(apiUrl, message, 'users', details);
      recordFunnelcakeFailure(apiUrl, message, 'users', details);

      expect(getFunnelcakeStatus(apiUrl, 'users').available).toBe(false);
      expect(mockDebugError).toHaveBeenCalledTimes(1);
      expect(mockAddBreadcrumb).toHaveBeenLastCalledWith('Funnelcake circuit breaker opened', 'api', {
        apiUrl, scope: 'users', lastError: message, ...details,
      });
      expect(mockCaptureMessage).not.toHaveBeenCalled();
    },
  );

  it.each(['http', 'invalid-json', 'invalid-response'] as const)(
    'still alerts Sentry when the circuit opens on %s failures',
    (failure) => {
      const details = { operation: 'categories', failure, elapsedMs: 250 } as const;
      for (let i = 0; i < 3; i += 1) {
        recordFunnelcakeFailure(apiUrl, `backend ${failure}`, 'feeds', details);
      }

      expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
      expect(mockCaptureMessage).toHaveBeenCalledWith('Funnelcake circuit breaker opened', {
        level: 'warning',
        tags: { operation: 'categories', failure },
        extra: { apiUrl, scope: 'feeds', lastError: `backend ${failure}`, elapsedMs: 250 },
      });
    },
  );

  it.each([
    'Health check failed: Failed to fetch',
    'Health check failed: Load failed',
    'Health check failed: NetworkError when attempting to fetch resource.',
    'Health check failed: signal timed out',
    'Health check failed: The operation timed out.',
  ])('skips Sentry for unstructured client network/timeout message %s', (message) => {
    for (let i = 0; i < 3; i += 1) {
      recordFunnelcakeFailure(apiUrl, message);
    }

    expect(getFunnelcakeStatus(apiUrl).available).toBe(false);
    expect(mockAddBreadcrumb).toHaveBeenLastCalledWith('Funnelcake circuit breaker opened', 'api', {
      apiUrl,
      lastError: message,
    });
    expect(mockCaptureMessage).not.toHaveBeenCalled();
  });

  it('still alerts Sentry with backend tags when a mixed streak ends on timeout or network', () => {
    const httpDetails = { operation: 'userVideos', failure: 'http', elapsedMs: 310 } as const;
    const timeoutDetails = { operation: 'userVideos', failure: 'timeout', elapsedMs: 5001 } as const;

    recordFunnelcakeFailure(apiUrl, 'HTTP 503', 'users', httpDetails);
    recordFunnelcakeFailure(apiUrl, 'HTTP 503', 'users', httpDetails);
    recordFunnelcakeFailure(apiUrl, 'signal timed out', 'users', timeoutDetails);

    expect(getFunnelcakeStatus(apiUrl, 'users').available).toBe(false);
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    expect(mockCaptureMessage).toHaveBeenCalledWith('Funnelcake circuit breaker opened', {
      level: 'warning',
      tags: { operation: 'userVideos', failure: 'http' },
      extra: {
        apiUrl,
        scope: 'users',
        lastError: 'signal timed out',
        reportableError: 'HTTP 503',
        elapsedMs: 310,
      },
    });
  });

  it('alerts Sentry on a subsequent backend outage after recovering from a suppressed timeout streak', () => {
    const timeoutDetails = { operation: 'userProfile', failure: 'timeout', elapsedMs: 5001 } as const;
    for (let i = 0; i < 3; i += 1) {
      recordFunnelcakeFailure(apiUrl, 'signal timed out', 'users', timeoutDetails);
    }
    expect(mockCaptureMessage).not.toHaveBeenCalled();

    recordFunnelcakeSuccess(apiUrl, 'users');

    const httpDetails = { operation: 'userProfile', failure: 'http', elapsedMs: 180 } as const;
    for (let i = 0; i < 3; i += 1) {
      recordFunnelcakeFailure(apiUrl, 'HTTP 502', 'users', httpDetails);
    }
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    expect(mockCaptureMessage).toHaveBeenCalledWith('Funnelcake circuit breaker opened', {
      level: 'warning',
      tags: { operation: 'userProfile', failure: 'http' },
      extra: { apiUrl, scope: 'users', lastError: 'HTTP 502', elapsedMs: 180 },
    });
  });

  it('classifies checkFunnelcakeHealth aborts as timeout (suppressed) and 503s as http (reported)', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      fetchSpy.mockImplementation((_input, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new DOMException('signal is aborted without reason', 'AbortError');
          reject(abortErr);
        });
      }));

      for (let i = 0; i < 3; i += 1) {
        const pending = checkFunnelcakeHealth(apiUrl, 5000);
        await vi.advanceTimersByTimeAsync(5000);
        await expect(pending).resolves.toBe(false);
      }

      expect(getFunnelcakeStatus(apiUrl).available).toBe(false);
      expect(mockCaptureMessage).not.toHaveBeenCalled();

      resetAllFunnelcakeCircuits();
      fetchSpy.mockResolvedValue(new Response(null, { status: 503 }));

      for (let i = 0; i < 3; i += 1) {
        await expect(checkFunnelcakeHealth(apiUrl, 5000)).resolves.toBe(false);
      }

      expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
      expect(mockCaptureMessage).toHaveBeenCalledWith('Funnelcake circuit breaker opened', {
        level: 'warning',
        tags: { operation: 'health', failure: 'http' },
        extra: { apiUrl, lastError: 'Health check returned 503', elapsedMs: 0 },
      });
    } finally {
      fetchSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the failed operation on the host-wide record when a scoped probe fails', () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 3; i += 1) recordFunnelcakeFailure(apiUrl, 'HTTP 503');
      vi.advanceTimersByTime(30_000);
      expect(isFunnelcakeAvailable(apiUrl, 'users')).toBe(true);

      const details = { operation: 'userVideos', failure: 'timeout', elapsedMs: 5001 } as const;
      recordFunnelcakeFailure(apiUrl, 'deadline', 'users', details);

      expect(mockAddBreadcrumb).toHaveBeenLastCalledWith('Funnelcake API error', 'api', {
        apiUrl, errorCount: 4, error: 'deadline', ...details,
      });
    } finally {
      vi.useRealTimers();
    }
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

describe('funnelcakeHealth endpoint-class scoping', () => {
  const apiUrl = 'https://api.divine.video';

  beforeEach(() => {
    resetAllFunnelcakeCircuits();
    mockAddBreadcrumb.mockReset();
    mockCaptureMessage.mockReset();
    mockDebugError.mockReset();
  });

  it('classifies search, hashtag feeds, users, videos, feeds, and social endpoints into separate scopes', () => {
    expect(getFunnelcakeCircuitScope('/api/search')).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/search/profiles')).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/videos', { tag: 'comedy' })).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/v2/videos', { tag: 'music' })).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/videos', { sort: 'trending' })).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/v2/videos', { sort: 'recent' })).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/videos/recent-restorations')).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/viners')).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/hashtags', { limit: 100 })).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/hashtags', { limit: 100, q: undefined })).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/hashtags/trending', { limit: 20, q: 'cat' })).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/hashtags/trending', { limit: 100 })).toBe('feeds');
    // A query string in the endpoint is sent too, so it classifies the same as params
    expect(getFunnelcakeCircuitScope('/api/videos?tag=music')).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/v2/videos?sort=recent&tag=music')).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/hashtags/trending?q=ca&limit=20')).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/hashtags/trending?limit=100')).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/videos?tag=')).toBe('feeds');
    // Params only add to the URL when set, as buildUrl does
    expect(getFunnelcakeCircuitScope('/api/videos?tag=music', { tag: '' })).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/videos?sort=recent', { tag: 'music' })).toBe('search');
    // A fragment is never sent, so it does not change the class
    expect(getFunnelcakeCircuitScope('/api/videos#section')).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/videos#section', { tag: 'music' })).toBe('search');
    expect(getFunnelcakeCircuitScope('/api/users/abc123/recommendations')).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/users/abc123/feed')).toBe('feeds');
    expect(getFunnelcakeCircuitScope('/api/users/abc123')).toBe('users');
    expect(getFunnelcakeCircuitScope('/api/users/bulk')).toBe('users');
    expect(getFunnelcakeCircuitScope('/api/videos/abc123')).toBe('videos');
    expect(getFunnelcakeCircuitScope('/api/videos/abc123/stats')).toBe('videos');
    expect(getFunnelcakeCircuitScope('/api/videos/bulk')).toBe('videos');
    expect(getFunnelcakeCircuitScope('/api/polls/abc123')).toBe('social');
    expect(getFunnelcakeCircuitScope('/api/health')).toBe('default');
  });

  it('isolates search/hashtag outages so user profiles and single-video pages stay on REST', () => {
    recordFunnelcakeFailure(apiUrl, 'HTTP 504', 'search');
    recordFunnelcakeFailure(apiUrl, 'HTTP 504', 'search');
    recordFunnelcakeFailure(apiUrl, 'HTTP 504', 'search');

    expect(isFunnelcakeAvailable(apiUrl, 'search')).toBe(false);
    expect(canAttemptFunnelcake(apiUrl, 'search')).toBe(false);

    // Unrelated endpoint classes stay closed and healthy
    expect(isFunnelcakeAvailable(apiUrl, 'users')).toBe(true);
    expect(canAttemptFunnelcake(apiUrl, 'users')).toBe(true);
    expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(true);
    expect(isFunnelcakeAvailable(apiUrl, 'feeds')).toBe(true);
    expect(isFunnelcakeAvailable(apiUrl, 'social')).toBe(true);
    expect(isFunnelcakeAvailable(apiUrl)).toBe(true);

    expect(mockCaptureMessage).toHaveBeenCalledWith('Funnelcake circuit breaker opened', {
      level: 'warning',
      extra: { apiUrl, scope: 'search', lastError: 'HTTP 504' },
    });
  });

  it('resets all scopes for an apiUrl when resetFunnelcakeCircuit is called without a scope', () => {
    for (let i = 0; i < 3; i += 1) {
      recordFunnelcakeFailure(apiUrl, 'HTTP 503', 'search');
      recordFunnelcakeFailure(apiUrl, 'HTTP 503', 'feeds');
    }
    expect(isFunnelcakeAvailable(apiUrl, 'search')).toBe(false);
    expect(isFunnelcakeAvailable(apiUrl, 'feeds')).toBe(false);

    resetFunnelcakeCircuit(apiUrl);
    expect(isFunnelcakeAvailable(apiUrl, 'search')).toBe(true);
    expect(isFunnelcakeAvailable(apiUrl, 'feeds')).toBe(true);
  });

  it('blocks every scope while the host-wide circuit is open', () => {
    for (let i = 0; i < 3; i += 1) recordFunnelcakeFailure(apiUrl, 'HTTP 503');

    for (const scope of ['search', 'feeds', 'users', 'videos', 'social'] as const) {
      expect(canAttemptFunnelcake(apiUrl, scope)).toBe(false);
      expect(isFunnelcakeAvailable(apiUrl, scope)).toBe(false);
    }
  });

  it.each([
    ['success', () => recordFunnelcakeSuccess(apiUrl, 'users'), 0, true],
    ['failure', () => recordFunnelcakeFailure(apiUrl, 'HTTP 503', 'users'), 4, false],
  ] as const)(
    'lets a scoped request that claimed the host-wide probe answer it with a %s',
    (_outcome, answer, expectedErrorCount, expectedAvailable) => {
      vi.useFakeTimers();
      try {
        for (let i = 0; i < 3; i += 1) recordFunnelcakeFailure(apiUrl, 'HTTP 503');
        vi.advanceTimersByTime(30_000);

        expect(isFunnelcakeAvailable(apiUrl, 'users')).toBe(true);
        // The probe is out, so another scope waits for its answer
        expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(false);

        answer();

        expect(getFunnelcakeStatus(apiUrl).errorCount).toBe(expectedErrorCount);
        expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(expectedAvailable);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('gives the host-wide probe back when the scoped request that claimed it is cancelled', () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 3; i += 1) recordFunnelcakeFailure(apiUrl, 'HTTP 503');
      vi.advanceTimersByTime(30_000);
      expect(isFunnelcakeAvailable(apiUrl, 'users')).toBe(true);
      expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(false);

      releaseFunnelcakeProbe(apiUrl, 'users');

      expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the host-wide circuit open through its cooldown when a scoped request succeeds late', () => {
    for (let i = 0; i < 3; i += 1) recordFunnelcakeFailure(apiUrl, 'HTTP 503');

    // A users request admitted before the host-wide circuit opened answers now
    recordFunnelcakeSuccess(apiUrl, 'users');

    expect(getFunnelcakeStatus(apiUrl).errorCount).toBe(3);
    expect(canAttemptFunnelcake(apiUrl, 'videos')).toBe(false);
    expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(false);
  });

  it('lets only the scope that claimed the host-wide probe answer or give it back', () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 3; i += 1) recordFunnelcakeFailure(apiUrl, 'HTTP 503');
      vi.advanceTimersByTime(30_000);
      expect(isFunnelcakeAvailable(apiUrl, 'users')).toBe(true);

      // Search requests did not claim the probe, so they cannot settle it
      recordFunnelcakeFailure(apiUrl, 'HTTP 504', 'search');
      releaseFunnelcakeProbe(apiUrl, 'search');
      recordFunnelcakeSuccess(apiUrl, 'search');

      expect(getFunnelcakeStatus(apiUrl).errorCount).toBe(3);
      expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(false);

      recordFunnelcakeSuccess(apiUrl, 'users');

      expect(getFunnelcakeStatus(apiUrl).errorCount).toBe(0);
      expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['success', () => recordFunnelcakeSuccess(apiUrl)],
    ['failure', () => recordFunnelcakeFailure(apiUrl, 'HTTP 503')],
    ['cancellation', () => releaseFunnelcakeProbe(apiUrl)],
  ] as const)(
    'leaves the host-wide probe a users request claimed alone on a host-wide %s',
    (_outcome, answer) => {
      vi.useFakeTimers();
      try {
        for (let i = 0; i < 3; i += 1) recordFunnelcakeFailure(apiUrl, 'HTTP 503');
        vi.advanceTimersByTime(30_000);
        expect(isFunnelcakeAvailable(apiUrl, 'users')).toBe(true);

        answer();

        expect(getFunnelcakeStatus(apiUrl).errorCount).toBe(3);
        expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(false);

        recordFunnelcakeSuccess(apiUrl, 'users');

        expect(getFunnelcakeStatus(apiUrl).errorCount).toBe(0);
        expect(isFunnelcakeAvailable(apiUrl, 'videos')).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('does not consume the default half-open probe when the requested scope is still cooling down', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      // Trip host-wide default circuit at t=0
      for (let i = 0; i < 3; i += 1) {
        recordFunnelcakeFailure(apiUrl, 'HTTP 503');
      }

      // Trip search scope at t=15s so search is still cooling down at t=30s
      vi.advanceTimersByTime(15_000);
      for (let i = 0; i < 3; i += 1) {
        recordFunnelcakeFailure(apiUrl, 'HTTP 504', 'search');
      }

      // At t=30s, default is half-open, but search still has 15s left in cooldown
      vi.advanceTimersByTime(15_000);
      expect(isFunnelcakeAvailable(apiUrl, 'search')).toBe(false);

      // The default half-open probe must still be available for an unaffected scope
      expect(isFunnelcakeAvailable(apiUrl, 'users')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
