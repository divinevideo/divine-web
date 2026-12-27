import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/analytics', () => ({
  trackNonFatalError: vi.fn(),
}));

vi.mock('@/lib/sentry', () => ({
  addBreadcrumb: vi.fn(),
  captureNonFatalError: vi.fn(),
}));

describe('reportFunnelcakeFallback', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('reports a breadcrumb and non-fatal errors to both backends', async () => {
    const { reportFunnelcakeFallback } = await import('./funnelcakeFallbackReporting');
    const analytics = await import('@/lib/analytics');
    const sentry = await import('@/lib/sentry');

    reportFunnelcakeFallback({
      source: 'useAuthor',
      apiUrl: 'https://api.divine.video',
      reason: 'REST returned no profile',
      context: { pubkey: 'abc123' },
    });

    expect(sentry.addBreadcrumb).toHaveBeenCalledWith(
      'Funnelcake fallback to WebSocket',
      'api',
      expect.objectContaining({
        source: 'useAuthor',
        apiUrl: 'https://api.divine.video',
        reason: 'REST returned no profile',
        pubkey: 'abc123',
      }),
    );

    expect(sentry.captureNonFatalError).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'FunnelcakeFallbackError',
        message: 'Funnelcake fallback to WebSocket in useAuthor: REST returned no profile',
      }),
      expect.objectContaining({
        source: 'useAuthor',
        apiUrl: 'https://api.divine.video',
        reason: 'REST returned no profile',
        pubkey: 'abc123',
      }),
      { fingerprint: ['funnelcake-fallback', 'useAuthor', 'no-result'] },
    );

    expect(analytics.trackNonFatalError).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'FunnelcakeFallbackError',
      }),
      expect.objectContaining({
        source: 'useAuthor',
        apiUrl: 'https://api.divine.video',
        reason: 'REST returned no profile',
        pubkey: 'abc123',
      }),
    );
  });

  it('silently skips reporting when the underlying error is an AbortError', async () => {
    const { reportFunnelcakeFallback } = await import('./funnelcakeFallbackReporting');
    const analytics = await import('@/lib/analytics');
    const sentry = await import('@/lib/sentry');

    reportFunnelcakeFallback({
      source: 'useSearchUsers',
      apiUrl: 'https://api.divine.video',
      reason: 'signal is aborted without reason',
      error: new DOMException('signal is aborted without reason', 'AbortError'),
    });

    expect(sentry.addBreadcrumb).not.toHaveBeenCalled();
    expect(sentry.captureNonFatalError).not.toHaveBeenCalled();
    expect(analytics.trackNonFatalError).not.toHaveBeenCalled();
  });

  it('silently skips all reporting for browser abort messages even without an error object', async () => {
    const { reportFunnelcakeFallback } = await import('./funnelcakeFallbackReporting');
    const analytics = await import('@/lib/analytics');
    const sentry = await import('@/lib/sentry');

    reportFunnelcakeFallback({
      source: 'useSearchUsers',
      apiUrl: 'https://api.divine.video',
      reason: 'Fetch is aborted',
    });

    expect(sentry.addBreadcrumb).not.toHaveBeenCalled();
    expect(sentry.captureNonFatalError).not.toHaveBeenCalled();
    expect(analytics.trackNonFatalError).not.toHaveBeenCalled();
  });

  it('keeps breadcrumbs and analytics on timeouts while skipping Sentry capture', async () => {
    const { reportFunnelcakeFallback } = await import('./funnelcakeFallbackReporting');
    const analytics = await import('@/lib/analytics');
    const sentry = await import('@/lib/sentry');

    const safariTimeout = Object.assign(new Error('Fetch is aborted'), { isTimeout: true });

    reportFunnelcakeFallback({
      source: 'useSearchUsers',
      apiUrl: 'https://api.divine.video',
      reason: 'Fetch is aborted',
      error: safariTimeout,
    });
    reportFunnelcakeFallback({
      source: 'useAuthor',
      apiUrl: 'https://api.divine.video',
      reason: 'The operation timed out',
    });

    expect(sentry.addBreadcrumb).toHaveBeenCalledTimes(2);
    expect(analytics.trackNonFatalError).toHaveBeenCalledTimes(2);
    expect(sentry.captureNonFatalError).not.toHaveBeenCalled();
  });

  it('keeps breadcrumbs and analytics on client network errors while skipping Sentry capture (#823)', async () => {
    const { reportFunnelcakeFallback } = await import('./funnelcakeFallbackReporting');
    const analytics = await import('@/lib/analytics');
    const sentry = await import('@/lib/sentry');

    const chromeNetworkError = Object.assign(new Error('Failed to fetch'), {
      name: 'FunnelcakeApiError',
      statusCode: null,
    });

    reportFunnelcakeFallback({
      source: 'useAuthor',
      apiUrl: 'https://api.divine.video',
      reason: 'Failed to fetch',
      error: chromeNetworkError,
    });
    reportFunnelcakeFallback({
      source: 'useAuthor',
      apiUrl: 'https://api.divine.video',
      reason: 'Load failed',
      error: new TypeError('Load failed'),
    });
    reportFunnelcakeFallback({
      source: 'useSearchUsers',
      apiUrl: 'https://api.divine.video',
      reason: 'NetworkError when attempting to fetch resource.',
    });

    expect(sentry.addBreadcrumb).toHaveBeenCalledTimes(3);
    expect(analytics.trackNonFatalError).toHaveBeenCalledTimes(3);
    expect(sentry.captureNonFatalError).not.toHaveBeenCalled();
  });

  it('still reports genuine errors with coarse reason buckets in the fingerprint', async () => {
    const { reportFunnelcakeFallback } = await import('./funnelcakeFallbackReporting');
    const sentry = await import('@/lib/sentry');

    reportFunnelcakeFallback({
      source: 'useSearchUsers',
      apiUrl: 'https://api.divine.video',
      reason: 'Funnelcake API error: 500 Internal Server Error',
      error: new Error('Funnelcake API error: 500 Internal Server Error'),
    });

    expect(sentry.captureNonFatalError).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'FunnelcakeFallbackError' }),
      expect.objectContaining({ source: 'useSearchUsers' }),
      { fingerprint: ['funnelcake-fallback', 'useSearchUsers', 'http-500'] },
    );

    reportFunnelcakeFallback({
      source: 'useSearchUsers',
      apiUrl: 'https://api.divine.video',
      reason: 'Funnelcake unavailable or circuit breaker open',
    });

    expect(sentry.captureNonFatalError).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'FunnelcakeFallbackError' }),
      expect.objectContaining({ source: 'useSearchUsers' }),
      { fingerprint: ['funnelcake-fallback', 'useSearchUsers', 'unavailable'] },
    );
  });

  it('deduplicates repeated reports within the window', async () => {
    const { reportFunnelcakeFallback } = await import('./funnelcakeFallbackReporting');
    const analytics = await import('@/lib/analytics');

    reportFunnelcakeFallback({
      source: 'useVideoProvider',
      reason: 'Funnelcake unavailable or circuit breaker open',
      dedupeKey: 'provider-fallback',
    });

    reportFunnelcakeFallback({
      source: 'useVideoProvider',
      reason: 'Funnelcake unavailable or circuit breaker open',
      dedupeKey: 'provider-fallback',
    });

    expect(analytics.trackNonFatalError).toHaveBeenCalledTimes(1);
  });
});

describe('isAbortError', () => {
  it('detects DOMException AbortError', async () => {
    const { isAbortError } = await import('./funnelcakeFallbackReporting');
    expect(isAbortError(new DOMException('signal is aborted without reason', 'AbortError'))).toBe(true);
  });

  it('detects plain errors renamed to AbortError', async () => {
    const { isAbortError } = await import('./funnelcakeFallbackReporting');
    const error = new Error('The user aborted a request.');
    error.name = 'AbortError';
    expect(isAbortError(error)).toBe(true);
  });

  it('does not flag timeouts as aborts so hooks can still fall back to WebSocket', async () => {
    const { isAbortError } = await import('./funnelcakeFallbackReporting');
    expect(isAbortError(new DOMException('signal timed out', 'TimeoutError'))).toBe(false);
    expect(isAbortError(new Error('The operation timed out'))).toBe(false);

    // Safari reports timeouts as "Fetch is aborted"; FunnelcakeApiError marks them with isTimeout: true.
    const safariTimeoutError = Object.assign(new Error('Fetch is aborted'), {
      name: 'FunnelcakeApiError',
      isTimeout: true,
    });
    expect(isAbortError(safariTimeoutError)).toBe(false);
    expect(isAbortError(safariTimeoutError, 'Fetch is aborted')).toBe(false);
  });

  it.each([
    'Fetch is aborted',
    'The signal has been aborted',
    'The operation was aborted',
  ])('detects browser abort message "%s" on error.message and reason', async (message) => {
    const { isAbortError } = await import('./funnelcakeFallbackReporting');
    expect(isAbortError(new TypeError(message))).toBe(true);
    expect(isAbortError(undefined, message)).toBe(true);
  });

  it('does not flag ordinary errors or non-errors', async () => {
    const { isAbortError } = await import('./funnelcakeFallbackReporting');
    expect(isAbortError(new Error('Funnelcake API error: 500'))).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
  });
});

describe('isTimeoutError', () => {
  it('detects DOMException TimeoutError and FunnelcakeApiError with isTimeout: true', async () => {
    const { isTimeoutError } = await import('./funnelcakeFallbackReporting');
    expect(isTimeoutError(new DOMException('signal timed out', 'TimeoutError'))).toBe(true);
    const safariTimeoutError = Object.assign(new Error('Fetch is aborted'), {
      name: 'FunnelcakeApiError',
      isTimeout: true,
    });
    expect(isTimeoutError(safariTimeoutError)).toBe(true);
  });

  it.each([
    'The operation timed out',
    'signal timed out',
  ])('detects timeout message "%s" on error.message and reason', async (message) => {
    const { isTimeoutError } = await import('./funnelcakeFallbackReporting');
    expect(isTimeoutError(new Error(message))).toBe(true);
    expect(isTimeoutError(undefined, message)).toBe(true);
  });

  it('does not flag ordinary errors', async () => {
    const { isTimeoutError } = await import('./funnelcakeFallbackReporting');
    expect(isTimeoutError(new Error('Funnelcake API error: 500'))).toBe(false);
    expect(isTimeoutError(undefined)).toBe(false);
  });
});

describe('isClientNetworkError', () => {
  it.each([
    'Failed to fetch',
    'Load failed',
    'NetworkError when attempting to fetch resource.',
    'Network request failed',
  ])('detects client network error "%s" on error.message and reason', async (message) => {
    const { isClientNetworkError } = await import('./funnelcakeFallbackReporting');
    expect(isClientNetworkError(new TypeError(message))).toBe(true);
    expect(isClientNetworkError(Object.assign(new Error(message), { statusCode: null }))).toBe(true);
    expect(isClientNetworkError(undefined, message)).toBe(true);
  });

  it('does not suppress HTTP status responses or invalid JSON responses', async () => {
    const { isClientNetworkError } = await import('./funnelcakeFallbackReporting');
    expect(
      isClientNetworkError(
        Object.assign(new Error('Funnelcake API error: 500 Internal Server Error'), { statusCode: 500 }),
        'Funnelcake API error: 500 Internal Server Error',
      ),
    ).toBe(false);
    expect(
      isClientNetworkError(
        Object.assign(new Error('Load failed'), { statusCode: 502 }),
        'Load failed',
      ),
    ).toBe(false);
    expect(
      isClientNetworkError(
        Object.assign(new Error('Unexpected token'), { statusCode: 200, isInvalidJson: true }),
      ),
    ).toBe(false);
  });
});
