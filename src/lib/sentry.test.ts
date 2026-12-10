import { stringMatchesSomePattern } from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserClient, defaultStackParser, eventFiltersIntegration, makeFetchTransport } from '@sentry/react';

const sentryMocks = vi.hoisted(() => ({
  init: vi.fn(),
  replayIntegration: vi.fn(() => ({})),
  withScope: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock('@sentry/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sentry/react')>();
  return {
    ...actual,
    init: sentryMocks.init,
    replayIntegration: sentryMocks.replayIntegration,
    withScope: sentryMocks.withScope,
    captureException: sentryMocks.captureException,
  };
});

import {
  captureNonFatalError,
  initializeSentry,
  isAbortedAggregateErrorEvent,
  isAllowedProductionSentryHostname,
  shouldDropBenignSubtitleVttEvent,
} from './sentry';

const originalLocation = window.location;

function stubHostname(hostname: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...originalLocation,
      hostname,
      pathname: originalLocation.pathname,
    },
  });
}

describe('initializeSentry', () => {
  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    sentryMocks.init.mockClear();
    sentryMocks.replayIntegration.mockClear();
    sentryMocks.withScope.mockClear();
    sentryMocks.captureException.mockClear();
  });

  it('drops the browser pageContext error while keeping other missing feature errors', () => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    const filter = eventFiltersIntegration();
    const client = new BrowserClient({
      ignoreErrors: sentryMocks.init.mock.calls[0][0].ignoreErrors,
      integrations: [filter],
      stackParser: defaultStackParser,
      transport: makeFetchTransport,
    });
    const browserError = { exception: { values: [{ type: 'Error', value: 'feature named `pageContext` was not found' }] } };
    const otherError = { exception: { values: [{ type: 'Error', value: 'feature named `player` was not found' }] } };

    expect(filter.processEvent?.(browserError, {}, client)).toBeNull();
    expect(filter.processEvent?.(otherError, {}, client)).toEqual(otherError);
  });

  it('skips Sentry.init when VITE_SENTRY_DSN is empty or whitespace', () => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', '   ');

    initializeSentry();

    expect(sentryMocks.init).not.toHaveBeenCalled();
  });

  it('initializes Sentry with the trimmed DSN and masked replay defaults', () => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', ' https://public@example.ingest.sentry.io/1 ');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    expect(sentryMocks.init).toHaveBeenCalledTimes(1);
    expect(sentryMocks.init.mock.calls[0][0]).toMatchObject({
      dsn: 'https://public@example.ingest.sentry.io/1',
      replaysSessionSampleRate: 0,
    });
    expect(sentryMocks.replayIntegration).toHaveBeenCalledWith(
      expect.objectContaining({
        maskAllText: true,
        blockAllMedia: true,
      }),
    );
  });

  it('disables error session replay in production builds on allowed Divine hostnames', () => {
    stubHostname('divine.video');
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    expect(sentryMocks.init).toHaveBeenCalledTimes(1);
    expect(sentryMocks.init.mock.calls[0][0]).toMatchObject({
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
    });
    expect(sentryMocks.replayIntegration).not.toHaveBeenCalled();
  });

  it.each([
    'divine-web.edgecompute.app',
    'preview-123.divine-web.pages.dev',
    'evildivine.video',
    'proxy.example.com',
    'localhost',
  ])('skips Sentry.init in production on non-Divine hostname %s', (hostname) => {
    stubHostname(hostname);
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');

    initializeSentry();

    expect(sentryMocks.init).not.toHaveBeenCalled();
  });

  it.each([
    'divine.video',
    'www.divine.video',
    'alice.divine.video',
    'dvine.video',
    'sub.dvine.video',
  ])('initializes Sentry in production on allowed hostname %s', (hostname) => {
    stubHostname(hostname);
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    expect(sentryMocks.init).toHaveBeenCalledTimes(1);
  });

  it.each([
    'The object can not be found here.',
    "Can't find variable: EmptyRanges",
    '[ImageFilter]: Failed to load image: https://example.com/photo.jpg',
    'ObjectMultiplex - malformed chunk without name',
    'ucConfig is not defined',
    '[Banished ClickHijack] blocked navigation',
    'Failed to get ServiceWorkerRegistration objects: The document is in an invalid state',
    'Blocked by scraper security policy',
    'Invalid or expired refresh token',
  ])('ignores known browser/extension/handled noise error "%s"', (message) => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    const filter = eventFiltersIntegration();
    const client = new BrowserClient({
      ignoreErrors: sentryMocks.init.mock.calls[0][0].ignoreErrors,
      integrations: [filter],
      stackParser: defaultStackParser,
      transport: makeFetchTransport,
    });
    const event = { exception: { values: [{ type: 'Error', value: message }] } };

    expect(filter.processEvent?.(event, {}, client)).toBeNull();
  });

  it('normalizes fingerprint for kept HTTP client events in beforeSend without overwriting explicit fingerprints', () => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    const { beforeSend } = sentryMocks.init.mock.calls[0][0];
    const sha = 'a'.repeat(64);
    const httpEvent = {
      message: 'HTTP Client Error with status code: 416',
      request: { url: `https://media.divine.video/${sha}/downloads/default.mp4`, method: 'GET' },
      contexts: { response: { status_code: 416 } },
      exception: {
        values: [{ value: 'HTTP Client Error with status code: 416', mechanism: { type: 'auto.http.client.fetch' } }],
      },
    };

    const result = beforeSend(httpEvent, {});
    expect(result?.fingerprint).toEqual([
      'http-client',
      'GET',
      'media.divine.video',
      '/:sha256/downloads/default.mp4',
      '416',
    ]);

    const customFingerprinted = { ...httpEvent, fingerprint: ['custom-group'] };
    expect(beforeSend(customFingerprinted, {})?.fingerprint).toEqual(['custom-group']);
  });

  it('drops handled service auth/verifier, third-party NIP-05, and aborted AggregateError events in beforeSend', () => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    const { beforeSend } = sentryMocks.init.mock.calls[0][0];

    expect(beforeSend({
      request: { url: 'https://login.divine.video/api/user/account', method: 'GET' },
      contexts: { response: { status_code: 401 } },
      exception: { values: [{ value: 'HTTP Client Error with status code: 401', mechanism: { type: 'auto.http.client.fetch' } }] },
    }, {})).toBeNull();

    expect(beforeSend({
      request: { url: 'https://example.com/.well-known/nostr.json?name=alice', method: 'GET' },
      contexts: { response: { status_code: 404 } },
      exception: { values: [{ value: 'HTTP Client Error with status code: 404', mechanism: { type: 'auto.http.client.fetch' } }] },
    }, {})).toBeNull();

    expect(beforeSend({
      exception: {
        values: [
          { type: 'DOMException', value: 'The signal has been aborted' },
          { type: 'AggregateError', value: 'All promises were rejected' },
        ],
      },
    }, {})).toBeNull();
  });

  it.each([
    ['TypeError: Failed to fetch', true],
    ['TypeError: Failed to fetch dynamically imported module: https://example.test/assets/page.js', false],
  ])('sets Sentry filtering for %s', (message, ignored) => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    expect(stringMatchesSomePattern(message, sentryMocks.init.mock.calls[0][0].ignoreErrors)).toBe(ignored);
  });
});

describe('shouldDropBenignSubtitleVttEvent', () => {
  it('drops media subtitle /vtt 422 events', () => {
    const event = {
      request: {
        url: 'https://media.divine.video/f423713bd22dc6ff6e28cd1767a13a85cd4013397a592dbc55060808cf84824c/vtt',
      },
      contexts: {
        response: {
          status_code: 422,
        },
      },
    };

    expect(shouldDropBenignSubtitleVttEvent(event)).toBe(true);
  });

  it('drops media subtitle /vtt 404 events', () => {
    const event = {
      request: {
        url: 'https://media.divine.video/example-hash/vtt',
      },
      contexts: {
        response: {
          status_code: '404',
        },
      },
    };

    expect(shouldDropBenignSubtitleVttEvent(event)).toBe(true);
  });

  it('keeps non-benign /vtt errors', () => {
    const event = {
      request: {
        url: 'https://media.divine.video/example-hash/vtt',
      },
      contexts: {
        response: {
          status_code: 500,
        },
      },
    };

    expect(shouldDropBenignSubtitleVttEvent(event)).toBe(false);
  });

  it('keeps 422 errors for non-subtitle URLs', () => {
    const event = {
      request: {
        url: 'https://api.divine.video/api/videos',
      },
      contexts: {
        response: {
          status_code: 422,
        },
      },
    };

    expect(shouldDropBenignSubtitleVttEvent(event)).toBe(false);
  });
});

describe('isAllowedProductionSentryHostname', () => {
  it.each([
    'divine.video',
    'www.divine.video',
    'staging.divine.video',
    'alice.divine.video',
    'DIVINE.VIDEO',
    'dvine.video',
    'sub.dvine.video',
  ])('allows Divine hostname %s', (hostname) => {
    expect(isAllowedProductionSentryHostname(hostname)).toBe(true);
  });

  it.each([
    '',
    'localhost',
    '127.0.0.1',
    'evildivine.video',
    'notdvine.video',
    'divine.video.evil.com',
    'foo.edgecompute.app',
    'divine-web.pages.dev',
    '.divine.video',
    'a..divine.video',
  ])('rejects non-Divine or spoofed hostname %s', (hostname) => {
    expect(isAllowedProductionSentryHostname(hostname)).toBe(false);
  });
});

describe('isAbortedAggregateErrorEvent', () => {
  it('returns true when AggregateError has a chained AbortError', () => {
    expect(isAbortedAggregateErrorEvent({
      exception: {
        values: [
          { type: 'AbortError', value: 'The user aborted a request.' },
          { type: 'AggregateError', value: 'All promises were rejected' },
        ],
      },
    })).toBe(true);
  });

  it.each([
    'The signal has been aborted',
    'Fetch is aborted',
    'The operation was aborted',
  ])('returns true when AggregateError has chained abort message "%s"', (message) => {
    expect(isAbortedAggregateErrorEvent({
      exception: {
        values: [
          { type: 'DOMException', value: message },
          { type: 'AggregateError', value: 'All promises were rejected' },
        ],
      },
    })).toBe(true);
  });

  it('returns false for non-aborted AggregateError', () => {
    expect(isAbortedAggregateErrorEvent({
      exception: {
        values: [
          { type: 'TypeError', value: 'Cannot read properties of undefined' },
          { type: 'AggregateError', value: 'All promises were rejected' },
        ],
      },
    })).toBe(false);
  });

  it('returns false when there is no AggregateError', () => {
    expect(isAbortedAggregateErrorEvent({
      exception: {
        values: [{ type: 'AbortError', value: 'Fetch is aborted' }],
      },
    })).toBe(false);
  });
});

describe('captureNonFatalError', () => {
  afterEach(() => {
    sentryMocks.withScope.mockClear();
    sentryMocks.captureException.mockClear();
  });

  it('applies optional fingerprint to the Sentry scope while keeping backwards compatibility', () => {
    const scope = {
      setLevel: vi.fn(),
      setTag: vi.fn(),
      setExtras: vi.fn(),
      setFingerprint: vi.fn(),
    };
    sentryMocks.withScope.mockImplementation((callback: (s: typeof scope) => void) => callback(scope));

    const error = new Error('fallback');
    captureNonFatalError(error, { source: 'useAuthor' }, { fingerprint: ['funnelcake-fallback', 'useAuthor'] });

    expect(scope.setLevel).toHaveBeenCalledWith('warning');
    expect(scope.setTag).toHaveBeenCalledWith('error_type', 'non_fatal');
    expect(scope.setExtras).toHaveBeenCalledWith({ source: 'useAuthor' });
    expect(scope.setFingerprint).toHaveBeenCalledWith(['funnelcake-fallback', 'useAuthor']);
    expect(sentryMocks.captureException).toHaveBeenCalledWith(error);

    scope.setFingerprint.mockClear();
    captureNonFatalError(error, { source: 'legacy' });
    expect(scope.setFingerprint).not.toHaveBeenCalled();
  });
});
