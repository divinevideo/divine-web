import { afterAll, expect, it, vi } from 'vitest';

import { initializeSentry, Sentry } from './sentry';

const privateHost = 'synthetic-person.example.test';
const privatePath = 'synthetic-private-id';
const privateQuery = 'synthetic-search-value';
const privateFragment = 'synthetic-fragment';
const privateUser = 'synthetic-user';
const pagePath = `/profile/${privatePath}?q=${privateQuery}#${privateFragment}`;
const resourceUrl = `https://${privateHost}${pagePath}`;
const removalUrl = 'https://names.example/api/lightning/wallet';
const privateRecipient = 'synthetic-recipient';
const privateTabId = 'synthetic-tab-id';
const privateDTag = 'synthetic-d-tag';
const privateWalletPath = 'synthetic-wallet-route';
const privateLiteral = 'syntheticliteral';
const privateSuffix = 'syntheticsuffix';

function httpSpan(method: string, url: string, spanId: string) {
  return {
    op: 'http.client', description: `${method} ${url}`,
    span_id: spanId.padEnd(16, spanId), trace_id: 'a'.repeat(32),
    parent_span_id: 'b'.repeat(16), start_timestamp: 1, timestamp: 2,
    data: { 'url.full': url, 'http.request.method': method, 'http.response.status_code': 200 },
  };
}

afterAll(async () => {
  await Sentry.close(1_000);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

it('keeps only route templates and measurement data in outgoing Sentry performance envelopes', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  vi.stubEnv('VITE_SENTRY_DEV_ENABLED', 'true');
  vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.invalid/1');
  vi.stubEnv('VITE_SENTRY_ENVIRONMENT', 'production');
  vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
  vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', 'https://names.example');
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  window.history.replaceState(null, '', pagePath);
  initializeSentry();
  expect(Sentry.getClient()?.getIntegrationByName('Replay')).toBeUndefined();

  Sentry.withScope(scope => {
    scope.setUser({ id: privateUser });
    scope.addBreadcrumb({ category: 'fetch', message: resourceUrl });
    scope.addAttachment({ filename: privatePath, data: privateHost });
    Sentry.captureEvent({
      type: 'transaction',
      transaction: pagePath,
      transaction_info: { source: 'url' },
      request: { url: resourceUrl, headers: { Referer: resourceUrl } },
      measurements: { lcp: { value: 321, unit: 'millisecond' } },
      sdkProcessingMetadata: {
        dynamicSamplingContext: { transaction: pagePath },
      },
      contexts: {
        trace: {
          op: 'pageload', trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16),
          data: { 'url.full': resourceUrl },
        },
      },
      spans: [{
        op: 'http.client', description: `GET ${resourceUrl}`,
        span_id: 'c'.repeat(16), trace_id: 'a'.repeat(32),
        parent_span_id: 'b'.repeat(16), start_timestamp: 1, timestamp: 2,
        data: { 'url.full': resourceUrl, 'http.response.status_code': 200 },
      }, {
        op: 'http.client', description: `DELETE ${removalUrl}`,
        span_id: 'd'.repeat(16), trace_id: 'a'.repeat(32),
        parent_span_id: 'b'.repeat(16), start_timestamp: 1, timestamp: 2,
        data: { 'url.full': removalUrl, 'http.request.method': 'DELETE', 'http.response.status_code': 503 },
      }, {
        op: 'http.client', description: `GET https://api.divine.video/api/users/${'a'.repeat(64)}?q=${privateQuery}#${privateFragment}`,
        span_id: 'e'.repeat(16), trace_id: 'a'.repeat(32),
        parent_span_id: 'b'.repeat(16), start_timestamp: 1, timestamp: 2,
        data: {
          'url.full': `https://api.divine.video/api/users/${'a'.repeat(64)}?q=${privateQuery}#${privateFragment}`,
          'http.request.method': 'GET',
          'http.response.status_code': 200,
        },
      }, {
        op: 'http.client', description: `GET https://media.divine.video/${'f'.repeat(64)}/480p.mp4`,
        span_id: 'f'.repeat(16), trace_id: 'a'.repeat(32),
        parent_span_id: 'b'.repeat(16), start_timestamp: 1, timestamp: 2,
        data: {
          'url.full': `https://media.divine.video/${'f'.repeat(64)}/480p.mp4`,
          'http.request.method': 'GET',
          'http.response.status_code': 206,
        },
      },
      httpSpan('GET', `https://divine.video/.well-known/lnurlp/${privateRecipient}`, '1'),
      httpSpan('GET', `https://api.divine.video/api/featured-tabs/${privateTabId}/videos`, '2'),
      httpSpan('GET', `https://api.divine.video/api/videos/${privateDTag}`, '3'),
      httpSpan('GET', 'https://api.divine.video/api/videos/recent-restorations', '4'),
      httpSpan('GET', `https://api.divine.video/api/${privateWalletPath}/${privateRecipient}`, '5'),
      httpSpan('DELETE', `https://api.divine.video/api/videos/${privateDTag}`, '6'),
      httpSpan('GET', `https://names.divine.video/api/users/${privateRecipient}`, '7'),
      httpSpan('GET', `https://media.divine.video/:sha256${privateLiteral}`, '8'),
      httpSpan('GET', `https://api.divine.video/api/videos/${'9'.repeat(64)}.${privateSuffix}`, '9'),
      // A login origin configured onto an allowlisted host still keeps its signing RPC unnamed.
      httpSpan('POST', 'https://api.divine.video/api/nostr', '0'),
      httpSpan('GET', `https://media.divine.video/${'8'.repeat(64)}.jpg`, 'a'),
      httpSpan('GET', 'https://api.divine.video/api/users/bulk', 'a1'),
      httpSpan('GET', 'https://api.divine.video/api//users/bulk', 'a2'),
      httpSpan('GET', 'https://api.divine.video/api/users//videos', 'a3'),
      httpSpan('GET', 'https://api.divine.video/api/users/person/analytics', 'a4'),
      httpSpan('GET', 'https://api.divine.video/api/users/person/notifications', 'a5'),
      httpSpan('POST', 'https://api.divine.video/api/users/person/notifications/read', 'a6'),
      httpSpan('GET', 'https://api.divine.video/api/users/person/status', 'a7'),
      httpSpan('GET', 'https://api.divine.video/api/notifications', 'a8'),
      httpSpan('POST', 'https://api.divine.video/api/analytics/events', 'a9'),
      httpSpan('POST', 'https://api.divine.video/api/report', 'ab'),
      // Only the canonical HTTPS origin may carry production attribution.
      httpSpan('HEAD', `https://media.divine.video/${'7'.repeat(64)}/hls/master.m3u8`, '12'),
      httpSpan('HEAD', `http://media.divine.video/${'7'.repeat(64)}/hls/master.m3u8`, '34'),
      httpSpan('HEAD', `https://media.divine.video:8443/${'7'.repeat(64)}/hls/master.m3u8`, '56'),
      httpSpan('HEAD', `https://media.divine.video:443/${'7'.repeat(64)}/hls/master.m3u8`, '78')],
    });
  });

  Sentry.startInactiveSpan({
    name: pagePath, op: 'ui.content_ready', forceTransaction: true,
    attributes: { 'route.name': pagePath, 'content.outcome': 'ready', 'navigation.type': 'pageload' },
  }).end();

  const inp = Sentry.startInactiveSpan({
    name: `button#${privatePath}`,
    attributes: {
      'sentry.op': 'ui.interaction.click', 'sentry.origin': 'auto.http.browser.inp',
      transaction: pagePath, user: privateUser, 'url.full': resourceUrl,
    },
    experimental: { standalone: true },
  });
  inp.addEvent('inp', { 'sentry.measurement_unit': 'millisecond', 'sentry.measurement_value': 45 });
  inp.end();

  expect(await Sentry.flush(1_000)).toBe(true);
  const sent = fetch.mock.calls.map(([, options]) => {
    const body = options?.body;
    return {
      body: body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body),
      referrerPolicy: options?.referrerPolicy,
    };
  }).filter(request => /"type":"(?:transaction|span)"/.test(request.body));
  expect(sent).toHaveLength(3);
  expect(sent.map(request => request.referrerPolicy)).toEqual(Array(3).fill('no-referrer'));
  const performance = sent.map(request => request.body).join('\n');
  for (const value of [privateHost, privatePath, privateQuery, privateFragment, privateUser, removalUrl, 'DELETE', 'a'.repeat(64), 'f'.repeat(64),
    privateRecipient, privateTabId, privateDTag, privateWalletPath, 'lnurlp', 'names.divine.video',
    privateLiteral, privateSuffix, '9'.repeat(64), '8'.repeat(64), '/api/nostr']) {
    expect(performance).not.toContain(value);
  }
  expect(performance).toContain('"transaction":"/profile/:npub"');
  expect(performance).toContain('"lcp":{"value":321,"unit":"millisecond"}');
  expect(performance).toContain('"inp":{"value":45,"unit":"millisecond"}');
  expect(performance).toContain('"http.response.status_code":200');
  expect(performance).toContain('"content.outcome":"ready"');
  expect(performance).toContain('"description":"GET https://api.divine.video/api/users/:sha256"');
  expect(performance).toContain('"server.address":"api.divine.video"');
  expect(performance).toContain('"description":"GET https://media.divine.video/:sha256/480p.mp4"');
  expect(performance).toContain('"server.address":"media.divine.video"');
  expect(performance).toContain('"description":"GET https://divine.video/:unmatched"');
  expect(performance).toContain('"description":"GET https://api.divine.video/api/featured-tabs/:id/videos"');

  expect(performance).toContain('"description":"GET https://api.divine.video/api/videos/recent-restorations"');
  expect(performance).toContain('"description":"GET https://api.divine.video/:unmatched"');
  expect(performance).toContain('"url.path":"/:unmatched"');
  expect(performance).toContain('"description":"GET https://media.divine.video/:unmatched"');
  expect(performance).toContain('"description":"GET https://api.divine.video/api/videos/:id"');
  expect(performance).toContain('"description":"POST https://api.divine.video/:unmatched"');
  expect(performance).toContain('"description":"GET https://media.divine.video/:sha256.jpg"');
  const sentSpans = sent.flatMap(request => request.body.split('\n').map(line => JSON.parse(line)))
    .flatMap(item => item.spans ?? []);
  const spanDescription = (id: string) => sentSpans.find(span => span.span_id === id.padEnd(16, id))?.description;
  for (const [id, method, path] of [
    ['a1', 'GET', '/api/users/bulk'],
    ['a2', 'GET', '/:unmatched'],
    ['a3', 'GET', '/:unmatched'],
    ['a4', 'GET', '/:unmatched'],
    ['a5', 'GET', '/:unmatched'],
    ['a6', 'POST', '/:unmatched'],
    ['a7', 'GET', '/:unmatched'],
    ['a8', 'GET', '/:unmatched'],
    ['a9', 'POST', '/:unmatched'],
    ['ab', 'POST', '/:unmatched'],
  ]) {
    expect(spanDescription(id)).toBe(`${method} https://api.divine.video${path}`);
    expect(sentSpans.find(span => span.span_id === id.repeat(8))?.data['url.path']).toBe(path);
  }
  expect(spanDescription('9')).toBe('GET https://api.divine.video/api/videos/:id');
  expect(spanDescription('12')).toBe('HEAD https://media.divine.video/:sha256/hls/master.m3u8');
  expect(spanDescription('78')).toBe('HEAD https://media.divine.video/:sha256/hls/master.m3u8');
  expect(spanDescription('34')).toBe('http.client');
  expect(spanDescription('56')).toBe('http.client');
  expect(sentSpans.find(span => span.span_id === '56'.padEnd(16, '56'))?.data).not.toHaveProperty('url.path');

  const earlierId = Sentry.captureMessage('Earlier browser diagnostic');
  const removalId = Sentry.captureEvent({
    type: undefined,
    message: 'HTTP Client Error with status code: 503',
    request: { url: removalUrl, method: 'DELETE' },
    contexts: { response: { status_code: 503 } },
  });
  expect(await Sentry.flush(1_000)).toBe(true);
  const laterId = Sentry.captureMessage('Later browser diagnostic');
  expect(await Sentry.flush(1_000)).toBe(true);

  const bodies = fetch.mock.calls.map(([, options]) => {
    const body = options?.body;
    return body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body);
  });
  const removal = bodies.find((body) => body.startsWith(`{"event_id":"${removalId}"`));
  const later = bodies.find((body) => body.startsWith(`{"event_id":"${laterId}"`));
  expect(removal).toContain(removalUrl);
  expect(removal).toContain('"status_code":503');
  expect(later).toContain('Later browser diagnostic');
  expect(later).toContain(earlierId);
  expect(later).not.toContain(removalId);
});
