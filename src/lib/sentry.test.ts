import { beginRecoveryReport, getRecoveryOutcome } from './moduleLoadRecovery';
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
    makeFetchTransport: vi.fn(actual.makeFetchTransport),
    init: sentryMocks.init,
    replayIntegration: sentryMocks.replayIntegration,
    withScope: sentryMocks.withScope,
    captureException: sentryMocks.captureException,
  };
});

import {
  captureNonFatalError,
  getAggregateErrorFingerprint,
  initializeSentry,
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

  it.each(['navigated', 'reloading'])('respects SDK backoff without blocking recovery (%s)', async outcome => {
    vi.useFakeTimers();
    try {
      const sdk = await vi.importActual<typeof import('@sentry/react')>('@sentry/react');
      const { deferModuleReport, makeSentryPerformanceTransport } = await import('./sentryPerformanceTransport');
      const network = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '30' } }))
        .mockResolvedValue(new Response(null, { status: 200 }));
      vi.mocked(makeFetchTransport).mockImplementationOnce(options => sdk.makeFetchTransport(options, network));
      const recordDroppedEvent = vi.fn();
      const transport = makeSentryPerformanceTransport({ url: 'https://example.org', recordDroppedEvent }, false);
      const headers = { event_id: 'a'.repeat(32), sent_at: new Date().toISOString() };
      await transport.send([headers, [[{ type: 'event' }, { event_id: headers.event_id }]]]);
      const event = { event_id: 'b'.repeat(32) };
      const { reloadAfterModuleLoadFailure } = await import('./moduleLoadRecovery');
      const error = new TypeError('Failed to fetch dynamically imported module');
      const finish = beginRecoveryReport(error);
      deferModuleReport(event, getRecoveryOutcome(error));
      const pending = transport.send([{ ...headers, ...event }, [[{ type: 'event' }, event]]]);
      if (outcome === 'reloading') {
        const reload = vi.fn();
        const decision = reloadAfterModuleLoadFailure(error, {
          navigator: { onLine: true },
          sessionStorage: { getItem: () => null, setItem: vi.fn() },
          location: { reload },
        });
        expect(reload).toHaveBeenCalledOnce();
        expect(decision).toBe('reloading');
        finish(decision!);
        await vi.advanceTimersByTimeAsync(0);
        // Reload replaces the document before its backoff timer can run.
        expect(network).toHaveBeenCalledOnce();
        vi.clearAllTimers();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(network).toHaveBeenCalledOnce();
        return;
      }
      finish(outcome);
      await vi.advanceTimersByTimeAsync(29999);
      expect(network).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(network).toHaveBeenCalledTimes(2);
      expect(recordDroppedEvent).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a recovery report when the envelope arrives after its decision expired', async () => {
    vi.useFakeTimers();
    try {
      const { deferModuleReport, makeSentryPerformanceTransport } = await import('./sentryPerformanceTransport');
      const send = vi.fn().mockResolvedValue({ statusCode: 200 });
      vi.mocked(makeFetchTransport).mockReturnValueOnce({ send, flush: async () => true });
      const transport = makeSentryPerformanceTransport({ url: 'https://example.org', recordDroppedEvent: vi.fn() }, false);
      const event = { event_id: 'a'.repeat(32) };
      const error = new TypeError('Failed to fetch dynamically imported module');
      beginRecoveryReport(error)('navigated');
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      deferModuleReport(event, getRecoveryOutcome(error));
      await transport.send([{ ...event, sent_at: new Date().toISOString() }, [[{ type: 'event' }, event]]]);
      window.dispatchEvent(new Event('online'));
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('filters only the automatic same-origin manifest probe error', () => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    initializeSentry();
    const { beforeSend } = sentryMocks.init.mock.calls[0][0];
    const probe = '/manifest.webmanifest?module-recovery=1';
    const report = (url: string, method = 'GET', type = 'auto.http.client.fetch') => beforeSend({
      request: { url, method },
      exception: { values: [{ value: 'HTTP Client Error with status code: 503', mechanism: { type } }] },
    });
    expect(report(probe)).toBeNull();
    expect(report(location.origin + probe)).toBeNull();
    expect(report('https://example.org' + probe)).not.toBeNull();
    expect(report('/manifest.webmanifest')).not.toBeNull();
    expect(report(probe, 'POST')).not.toBeNull();
    expect(report(probe, 'GET', 'generic')).not.toBeNull();
  });

  it.each([200, 503, 0])('remembers reconnects before a pending send settles (%i)', async statusCode => {
    const { deferModuleReport, makeSentryPerformanceTransport } = await import('./sentryPerformanceTransport');
    let finish!: () => void;
    const send = vi.fn().mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => statusCode ? resolve({ statusCode }) : reject(new TypeError('Disconnected'));
    })).mockResolvedValue({ statusCode: 200 });
    vi.mocked(makeFetchTransport).mockReturnValueOnce({ send, flush: async () => true });
    const transport = makeSentryPerformanceTransport({ url: 'https://example.org', recordDroppedEvent: vi.fn() }, false);
    const event = { event_id: 'a'.repeat(32) };
    deferModuleReport(event, Promise.resolve({ outcome: 'navigated', expiresAt: Date.now() + 10 * 60_000 }));
    const pending = transport.send([{ event_id: event.event_id, sent_at: new Date().toISOString() }, [[{ type: 'event' }, event]]]);
    await Promise.resolve();
    expect(send).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    finish();
    if (statusCode) await pending;
    else await expect(pending).rejects.toThrow('Disconnected');
    expect(send).toHaveBeenCalledTimes(statusCode === 200 ? 1 : 2);
    window.dispatchEvent(new Event('online'));
    expect(send).toHaveBeenCalledTimes(statusCode === 200 ? 1 : 2);
  });

  it('sends after backoff when a concurrent 429 reaches the SDK just before the recovery decision', async () => {
    vi.useFakeTimers();
    try {
      const sdk = await vi.importActual<typeof import('@sentry/react')>('@sentry/react');
      const { deferModuleReport, makeSentryPerformanceTransport } = await import('./sentryPerformanceTransport');
      const network = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '1' } }))
        .mockResolvedValue(new Response(null, { status: 200 }));
      vi.mocked(makeFetchTransport).mockImplementationOnce(options => sdk.makeFetchTransport(options, network));
      const transport = makeSentryPerformanceTransport({ url: 'https://example.org', recordDroppedEvent: vi.fn() }, false);
      const event = { event_id: 'b'.repeat(32) };
      const error = new TypeError('Failed to fetch dynamically imported module');
      const finish = beginRecoveryReport(error);
      deferModuleReport(event, getRecoveryOutcome(error));
      const headers = { event_id: 'a'.repeat(32), sent_at: new Date().toISOString() };
      const recovery = transport.send([{ ...headers, ...event }, [[{ type: 'event' }, event]]]);
      const first = transport.send([headers, [[{ type: 'event' }, { event_id: headers.event_id }]]]);
      // Let the SDK consume the fetch response while the outer send is pending.
      await Promise.resolve();
      finish('navigated');
      await first;
      await vi.advanceTimersByTimeAsync(999);
      expect(network).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await recovery;
      expect(network).toHaveBeenCalledTimes(2);
      expect(network.mock.calls[1][1].body).toContain(event.event_id);
    } finally {
      vi.useRealTimers();
    }
  });

  it('timestamps each transmission while preserving the original failure time and ID', async () => {
    vi.useFakeTimers();
    try {
      const { deferModuleReport, makeSentryPerformanceTransport } = await import('./sentryPerformanceTransport');
      const send = vi.fn().mockResolvedValueOnce({ statusCode: 503 }).mockResolvedValue({ statusCode: 200 });
      vi.mocked(makeFetchTransport).mockReturnValueOnce({ send, flush: async () => true });
      const transport = makeSentryPerformanceTransport({ url: 'https://example.org', recordDroppedEvent: vi.fn() }, false);
      const event_id = 'a'.repeat(32);
      const timestamp = Date.now() / 1000;
      const event = { event_id, timestamp };
      const error = new TypeError('Failed to fetch dynamically imported module');
      const finish = beginRecoveryReport(error);
      deferModuleReport(event, getRecoveryOutcome(error));
      const pending = transport.send([{ event_id, sent_at: new Date().toISOString() }, [[{ type: 'event' }, event]]]);
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      finish('navigated');
      await pending;
      const first = new Date().toISOString();
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      window.dispatchEvent(new Event('online'));
      expect(send).toHaveBeenCalledTimes(2);
      for (const [index, sent_at] of [first, new Date().toISOString()].entries()) {
        expect(send.mock.calls[index][0]).toEqual([
          { event_id, sent_at },
          [[{ type: 'event' }, { event_id, timestamp, extra: { moduleRecovery: 'navigated' } }]],
        ]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([30, 700])('honors a %i second Sentry backoff and the ten-minute report expiry', async seconds => {
    vi.useFakeTimers();
    try {
      const { deferModuleReport, makeSentryPerformanceTransport } = await import('./sentryPerformanceTransport');
      const send = vi.fn().mockResolvedValueOnce({ statusCode: 503, headers: { 'retry-after': String(seconds) } })
        .mockResolvedValue({ statusCode: 200 });
      vi.mocked(makeFetchTransport).mockReturnValueOnce({ send, flush: async () => true });
      const transport = makeSentryPerformanceTransport({ url: 'https://example.org', recordDroppedEvent: vi.fn() }, false);
      const event = { event_id: 'a'.repeat(32) };
      deferModuleReport(event, Promise.resolve({ outcome: 'navigated', expiresAt: Date.now() + 10 * 60_000 }));
      await transport.send([{ event_id: event.event_id, sent_at: new Date().toISOString() }, [[{ type: 'event' }, event]]]);
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
      expect(send).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      window.dispatchEvent(new Event('online'));
      expect(send).toHaveBeenCalledTimes(seconds < 600 ? 2 : 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('delivers one decision after React logs an offline rejection, including after Back and Forward', async () => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    const sdk = await vi.importActual<typeof import('@sentry/react')>('@sentry/react');
    const { ErrorBoundary } = await import('@/components/ErrorBoundary');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    initializeSentry();
    const { beforeSend, dsn, transport } = sentryMocks.init.mock.calls[0][0];
    const send = vi.fn(async (_envelope: import('@sentry/core').Envelope) => ({ statusCode: 200 }));
    vi.mocked(makeFetchTransport).mockReturnValueOnce({ send, flush: async () => true });
    const client = new BrowserClient({
      dsn, beforeSend, stackParser: defaultStackParser,
      integrations: [sdk.captureConsoleIntegration({ levels: ['error', 'warn'] }), sdk.dedupeIntegration()],
      transport,
    });
    const scope = sdk.getCurrentScope();
    const previous = scope.getClient();
    scope.setClient(client);
    client.init();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ short_name: 'Divine' }));
    const url = window.location.href;
    try {
      vi.spyOn(Object.getPrototypeOf(window.sessionStorage), 'getItem').mockReturnValue('1');
      // Console instrumentation is installed once by the SDK. Exercise all
      // navigation paths with the same client, as in a running app.
      for (const action of ['stay', 'revisit', 'leave', 'portal']) {
        const error = new TypeError(`Failed to fetch dynamically imported module: /${action}.js`);
        const boundary = new ErrorBoundary({ children: null });
        vi.spyOn(boundary, 'setState').mockImplementation(() => undefined);
        online.mockReturnValue(false);
        send.mockClear();
        try {
          console.error(error);
          boundary.componentDidCatch(error, { componentStack: 'Page' });
          await Promise.resolve();
          if (action !== 'stay') {
            history.replaceState(null, '', '/previous');
            window.dispatchEvent(new Event('popstate'));
            if (action === 'revisit') {
              history.replaceState(null, '', url);
              console.error(error);
              boundary.componentDidCatch(error, { componentStack: 'Page' });
            }
          }
          expect.soft(await client.flush(100)).toBe(true);
          expect(send).not.toHaveBeenCalled();
          if (action === 'portal') send.mockRejectedValueOnce(new TypeError('Offline'));
          online.mockReturnValue(true);
          window.dispatchEvent(new Event('online'));
          await client.flush(1000);
          expect(send).toHaveBeenCalledOnce();
          if (action === 'portal') {
            window.dispatchEvent(new Event('online'));
            await client.flush(1000);
            expect(send).toHaveBeenCalledTimes(2);
            const [headers, items] = send.mock.calls[0][0];
            const [retryHeaders, retryItems] = send.mock.calls[1][0];
            expect(retryItems).toBe(items);
            expect(retryHeaders).toEqual({ ...headers, sent_at: expect.any(String) });
            window.dispatchEvent(new Event('online'));
            expect(send).toHaveBeenCalledTimes(2);
          }
          const moduleRecovery = ['leave', 'portal'].includes(action) ? 'navigated' : 'already-tried';
          expect(send.mock.calls[0][0][1][0][1]).toMatchObject({ extra: { moduleRecovery } });
        } finally {
          history.replaceState(null, '', url);
          boundary.componentWillUnmount();
        }
      }
    } finally {
      scope.setClient(previous);
      await client.close();
    }
  });

  it('records no breadcrumb for the removal of a Lightning address registration', () => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
    vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', 'https://names.divine.video');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    const { beforeBreadcrumb } = sentryMocks.init.mock.calls[0][0];
    const request = (method: string) => ({
      category: 'fetch',
      type: 'http',
      data: { method, url: 'https://names.divine.video/api/lightning/wallet', status_code: 200 },
    });
    expect(beforeBreadcrumb(request('DELETE'))).toBeNull();
    expect(beforeBreadcrumb(request('PUT'))).toMatchObject({ category: 'fetch' });
  });

  it('reports unexpected Lightning address removal failures without account or session data', () => {
    vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.ingest.sentry.io/1');
    vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
    vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', 'https://names.divine.video');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    initializeSentry();

    const { beforeSend } = sentryMocks.init.mock.calls[0][0];
    const pubkey = 'a'.repeat(64);
    const url = 'https://names.divine.video/api/lightning/wallet';
    const event = (method: string, status: number, origin = url) => ({
      message: `HTTP Client Error with status code: ${status}`,
      request: { method, url: `${origin}?account=${pubkey}`, headers: { Authorization: 'test-signature' } },
      contexts: { response: { status_code: status }, trace: { trace_id: 'test-trace' } },
      breadcrumbs: [{ data: { url: `https://divine.video/profile/${pubkey}` } }],
      transaction: `/profile/${pubkey}`,
      user: { id: pubkey },
    });

    const result = beforeSend(event('DELETE', 503), {});
    expect(result).toMatchObject({
      message: 'HTTP Client Error with status code: 503',
      request: { method: 'DELETE', url },
      contexts: { response: { status_code: 503 } },
      fingerprint: ['http-client', 'DELETE', 'names.divine.video', '/api/lightning/wallet', '503'],
    });
    expect(result).not.toHaveProperty('user');
    expect(result).not.toHaveProperty('breadcrumbs');
    expect(result).not.toHaveProperty('contexts.trace');
    expect(result).not.toHaveProperty('transaction');
    expect(result).not.toHaveProperty('request.headers');
    expect(beforeSend(event('DELETE', 401), {})).toBeNull();
    expect(beforeSend(event('DELETE', 429), {})).toBeNull();
    expect(beforeSend(event('PUT', 503), {})).toHaveProperty('user.id', pubkey);
    expect(beforeSend(event('DELETE', 503, 'https://other.example/api/lightning/wallet'), {}))
      .toHaveProperty('user.id', pubkey);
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
  ])('ignores known browser/extension/scraper noise error "%s"', (message) => {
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

  it('does not ignore Invalid or expired refresh token so refresh races remain visible', () => {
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
    const event = { exception: { values: [{ type: 'Error', value: 'Invalid or expired refresh token' }] } };

    expect(filter.processEvent?.(event, {}, client)).not.toBeNull();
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

  it('drops handled service and third-party NIP-05 events while keeping and grouping AggregateError aborts', () => {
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

    // Failed relay publishes/reports can produce an AggregateError containing an
    // AbortError from AbortSignal.timeout; keep the event and group it cleanly.
    const aggregateResult = beforeSend({
      exception: {
        values: [
          { type: 'DOMException', value: 'The signal has been aborted' },
          { type: 'AggregateError', value: 'All promises were rejected' },
        ],
      },
    }, {});
    expect(aggregateResult).not.toBeNull();
    expect(aggregateResult?.fingerprint).toEqual(['aggregate-error', 'aborted']);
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

describe('getAggregateErrorFingerprint', () => {
  it('groups AggregateError events containing a chained AbortError without dropping them', () => {
    expect(getAggregateErrorFingerprint({
      exception: {
        values: [
          { type: 'AbortError', value: 'The user aborted a request.' },
          { type: 'AggregateError', value: 'All promises were rejected' },
        ],
      },
    })).toEqual(['aggregate-error', 'aborted']);
  });

  it.each([
    'The signal has been aborted',
    'Fetch is aborted',
    'The operation was aborted',
  ])('groups AggregateError with chained abort message "%s"', (message) => {
    expect(getAggregateErrorFingerprint({
      exception: {
        values: [
          { type: 'DOMException', value: message },
          { type: 'AggregateError', value: 'All promises were rejected' },
        ],
      },
    })).toEqual(['aggregate-error', 'aborted']);
  });

  it('returns null for non-aborted AggregateError so default stack grouping applies', () => {
    expect(getAggregateErrorFingerprint({
      exception: {
        values: [
          { type: 'TypeError', value: 'Cannot read properties of undefined' },
          { type: 'AggregateError', value: 'All promises were rejected' },
        ],
      },
    })).toBeNull();
  });

  it('returns null when there is no AggregateError', () => {
    expect(getAggregateErrorFingerprint({
      exception: {
        values: [{ type: 'AbortError', value: 'Fetch is aborted' }],
      },
    })).toBeNull();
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
