import { disabledUntil, updateRateLimits } from '@sentry/core';
import { makeFetchTransport } from '@sentry/react';
import type { DynamicSamplingContext, Envelope, EnvelopeItem, Event, SpanJSON } from '@sentry/core';

import type { RecoveryDecision } from '@/lib/moduleLoadRecovery';
import { getPerformanceRoute } from '@/lib/performanceRoutes';
import { normalizeHttpClientPathSegment, normalizePathname } from '@/lib/sentryHttpClientFilter';

const measurementNames = ['cls', 'fcp', 'fid', 'fp', 'inp', 'lcp', 'ttfb', 'ttfb.requestTime'];
const measurementUnits = new Set(['', 'none', 'millisecond']);
const outcomes = new Set(['ready', 'empty', 'error', 'timeout', 'cancelled']);
const timingAttributes = ['http.response.status_code', 'http.status_code', 'sentry.exclusive_time', 'ui.item_count',
  'http.response_content_length', 'http.decoded_response_content_length', 'http.encoded_response_content_length'];

// Allowlist of first-party public API/media hostnames whose parameterized paths
// are safe to retain on http.client spans. Auth/names/wallet hosts and all
// third-party hosts stay completely scrubbed.
const ALLOWLISTED_HTTP_SPAN_HOSTS = new Set([
  'api.divine.video',
  'api.staging.divine.video',
  'media.divine.video',
  'media-bunny.divine.video',
  'cdn.divine.video',
  'relay.divine.video',
  'relay.staging.divine.video',
  'divine.video',
  'www.divine.video',
]);
const ALLOWLISTED_HTTP_SPAN_METHODS = new Set(['GET', 'HEAD', 'POST']);

// Public first-party route templates whose shape may be reported on http.client
// spans. `:id` matches any one segment and is reported as a placeholder, never
// verbatim; `:sha256` matches only a 64-hex segment, followed by exactly the
// extension written in the template (`:sha256.jpg`). A path matching no template
// is reported as `/:unmatched`, so unknown, auth and wallet routes (including
// Lightning address lookups that carry a recipient name, and the signing and
// verification RPCs, whose origins are configurable and may share an
// allowlisted host) never leak a segment.
// Static templates are listed before dynamic ones that would also match them.
const HTTP_SPAN_ROUTE_TEMPLATES = [
  '/api/analytics/events/anonymous',
  '/api/categories',
  '/api/event/:id',
  '/api/featured-tabs',
  '/api/featured-tabs/:id/videos',
  '/api/hashtags',
  '/api/hashtags/trending',
  '/api/health',
  '/api/leaderboard/creators',
  '/api/leaderboard/videos',
  '/api/polls/:id/results',
  '/api/search',
  '/api/search/profiles',
  '/api/stats',
  '/api/viners',
  '/api/bunny-playback/:id',
  '/api/users/bulk',
  '/api/users/top',
  '/api/users/:id',
  '/api/users/:id/collabs',
  '/api/users/:id/events/:id',
  '/api/users/:id/feed',
  '/api/users/:id/followers',
  '/api/users/:id/following',
  '/api/users/:id/recommendations',
  '/api/users/:id/social',
  '/api/users/:id/videos',
  '/api/v2/videos',
  '/api/v2/videos/:id',
  '/api/videos',
  '/api/videos/bulk',
  '/api/videos/recent-restorations',
  '/api/videos/stats/bulk',
  '/api/videos/:id',
  '/api/videos/:id/stats',
  '/api/videos/:id/zaps',
  '/.well-known/nostr.json',
  '/u/:id',
  '/profile/:id',
  '/t/:id',
  '/:sha256',
  '/:sha256.jpg',
  '/:sha256.mp4',
  '/:sha256/480p.mp4',
  '/:sha256/720p.mp4',
  '/:sha256/downloads/default.mp4',
  '/:sha256/hls/master.m3u8',
  '/:sha256/hls/stream_480p.m3u8',
  '/:sha256/hls/stream_720p.m3u8',
  '/:sha256/hls/:id',
  '/:sha256/manifest/video.m3u8',
  '/:sha256/manifest/:id',
  '/:sha256/vtt',
].map(template => template.split('/').filter(Boolean));

const HEX_64_SEGMENT_RE = /^[a-f0-9]{64}$/i;

// Every result is either the template's own constant text or a fixed
// placeholder, so no part of the requested segment is ever reported.
function matchHttpSpanTemplateSegment(templateSegment: string, segment: string): string | null {
  if (templateSegment.startsWith(':sha256')) {
    const extension = templateSegment.slice(':sha256'.length);
    return HEX_64_SEGMENT_RE.test(segment.slice(0, 64)) && segment.slice(64).toLowerCase() === extension
      ? templateSegment
      : null;
  }
  if (templateSegment === ':id') {
    if (HEX_64_SEGMENT_RE.test(segment)) return ':sha256';
    return normalizeHttpClientPathSegment(segment) === ':nostr_id' ? ':nostr_id' : ':id';
  }
  return templateSegment === segment ? templateSegment : null;
}

function normalizeHttpSpanPath(pathname: string): string {
  const path = normalizePathname(pathname);
  if (path === '/') return '/';
  // An empty segment must neither fill an :id slot nor collapse into a different route.
  if (path.includes('//')) return '/:unmatched';
  const segments = path.slice(1).split('/');

  for (const template of HTTP_SPAN_ROUTE_TEMPLATES) {
    if (template.length !== segments.length) continue;
    const normalized: string[] = [];
    for (const [index, segment] of segments.entries()) {
      const match = matchHttpSpanTemplateSegment(template[index], segment);
      if (match === null) break;
      normalized.push(match);
    }
    if (normalized.length === segments.length) return `/${normalized.join('/')}`;
  }
  return '/:unmatched';
}

function sanitizeHttpClientSpan(span: SpanJSON): {
  description: string;
  host: string;
  method: string;
  path: string;
} | null {
  if (span.op !== 'http.client') return null;

  const data = span.data;
  const descriptionParts = typeof span.description === 'string'
    ? span.description.trim().split(/\s+/, 2)
    : [];
  const rawMethod = (
    typeof data?.['http.request.method'] === 'string'
      ? data['http.request.method']
      : typeof data?.['http.method'] === 'string'
        ? data['http.method']
        : descriptionParts.length === 2
          ? descriptionParts[0]
          : undefined
  )?.trim().toUpperCase();

  if (!rawMethod || !ALLOWLISTED_HTTP_SPAN_METHODS.has(rawMethod)) {
    return null;
  }

  const rawUrl = (
    typeof data?.['url.full'] === 'string'
      ? data['url.full']
      : typeof data?.['http.url'] === 'string'
        ? data['http.url']
        : descriptionParts.length === 2
          ? descriptionParts[1]
          : undefined
  )?.trim();

  if (!rawUrl) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  // The reported description names the canonical https origin, so only that
  // exact origin (https on the default port) may keep attribution.
  if (!ALLOWLISTED_HTTP_SPAN_HOSTS.has(host) || parsed.protocol !== 'https:' || parsed.port !== '') {
    return null;
  }

  const path = normalizeHttpSpanPath(parsed.pathname);
  return {
    description: `${rawMethod} https://${host}${path}`,
    host,
    method: rawMethod,
    path,
  };
}

function routeName(value: unknown): string {
  if (value === 'user_list_dialog') return value;
  if (typeof value !== 'string') return '/:unmatched';
  try {
    return getPerformanceRoute(value);
  } catch {
    return '/:unmatched';
  }
}

function timingMeasurements(measurements: Event['measurements']): Event['measurements'] {
  if (!measurements) return undefined;
  return Object.fromEntries(measurementNames.flatMap(name => {
    const measurement = measurements[name];
    return measurement && Number.isFinite(measurement.value)
      && typeof measurement.unit === 'string' && measurementUnits.has(measurement.unit)
      ? [[name, { value: measurement.value, unit: measurement.unit }]]
      : [];
  }));
}

function timingData(data: SpanJSON['data'] | undefined, op: string | undefined): SpanJSON['data'] {
  if (!data) return {};
  const result: SpanJSON['data'] = { 'sentry.op': op };
  for (const key of timingAttributes) {
    const value = data[key];
    if (typeof value === 'number' && Number.isFinite(value)) result[key] = value;
  }
  for (const key of ['content.outcome', 'playback.outcome']) {
    const value = data[key];
    if (typeof value === 'string' && outcomes.has(value)) result[key] = value;
  }
  const navigation = data['navigation.type'];
  if (navigation === 'pageload' || navigation === 'navigation') result['navigation.type'] = navigation;
  if (typeof data['route.name'] === 'string') result['route.name'] = routeName(data['route.name']);
  if (typeof data.transaction === 'string') result.transaction = routeName(data.transaction);
  return result;
}

function timingSpan(span: SpanJSON): SpanJSON {
  const { op, origin, span_id, parent_span_id, trace_id, segment_id, is_segment,
    start_timestamp, timestamp, status, exclusive_time } = span;
  const data = timingData(span.data, op);
  const httpInfo = sanitizeHttpClientSpan(span);
  if (httpInfo) {
    data['server.address'] = httpInfo.host;
    data['url.domain'] = httpInfo.host;
    data['http.request.method'] = httpInfo.method;
    data['url.path'] = httpInfo.path;
  }
  return {
    op, origin, span_id, parent_span_id, trace_id, segment_id, is_segment,
    start_timestamp, timestamp, status, exclusive_time,
    description: httpInfo ? httpInfo.description : op,
    data,
    measurements: timingMeasurements(span.measurements),
  };
}

function timingTransaction(event: Event): Event {
  const { event_id, type, platform, release, environment, start_timestamp, timestamp, sdk, transaction_info } = event;
  const trace = event.contexts?.trace;
  return {
    event_id, type, platform, release, environment, start_timestamp, timestamp, sdk, transaction_info,
    transaction: routeName(event.transaction),
    request: { headers: { 'User-Agent': navigator.userAgent } },
    contexts: trace && {
      trace: {
        op: trace.op, origin: trace.origin, status: trace.status, trace_id: trace.trace_id,
        span_id: trace.span_id, parent_span_id: trace.parent_span_id, data: timingData(trace.data, trace.op),
      },
    },
    measurements: timingMeasurements(event.measurements),
    spans: event.spans?.map(timingSpan),
  };
}

function timingEnvelope(envelope: Envelope, sendPerformance: boolean): Envelope | null {
  const headers = envelope[0];
  const items: readonly EnvelopeItem[] = envelope[1];
  if (!items.some(([item]) => item.type === 'transaction' || item.type === 'span')) return envelope;
  if (!sendPerformance) return null;

  const trace = headers.trace as Partial<DynamicSamplingContext> | undefined;
  const timings = items.flatMap<EnvelopeItem>(([item, payload]) => {
    if (item.type === 'transaction') return [[{ type: 'transaction' }, timingTransaction(payload as Event)]];
    if (item.type !== 'span' || item.content_type) return [];
    const span = timingSpan(payload as SpanJSON);
    span.data.release = trace?.release;
    span.data.environment = trace?.environment;
    span.data['user_agent.original'] = navigator.userAgent;
    return [[{ type: 'span' }, span]];
  });
  if (!timings.length) return null;

  return [{
    event_id: headers.event_id, sent_at: headers.sent_at, sdk: headers.sdk, dsn: headers.dsn,
    trace: trace && {
      trace_id: trace.trace_id, public_key: trace.public_key, release: trace.release, environment: trace.environment,
      sample_rate: trace.sample_rate, sample_rand: trace.sample_rand, sampled: trace.sampled,
      transaction: typeof trace.transaction === 'string' ? routeName(trace.transaction) : undefined,
    },
  }, timings] as Envelope;
}

// A beforeSend promise would keep the SDK polling during every visibility
// flush while offline. Wait in the transport, outside its processing counter
// and fetch buffer. The SDK puts the same scrubbed event into the envelope.
const pendingReports = new WeakMap<Event, Promise<RecoveryDecision | undefined>>();

export function deferModuleReport(event: Event, decision: Promise<RecoveryDecision | undefined>) {
  pendingReports.set(event, decision);
}

// An online event can land us on a captive portal. Retry the same scrubbed
// envelope once on the next connection, with no persistent storage.
function retryOnReconnect(send: () => Promise<unknown>, blockedUntil: () => number, reconnected: boolean, expiresAt: number) {
  if (Date.now() >= expiresAt) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    window.removeEventListener('online', retry);
    clearTimeout(timer);
    clearTimeout(expiry);
  };
  const retry = () => {
    if (Date.now() >= expiresAt) return stop();
    if (!navigator.onLine) return;
    clearTimeout(timer);
    const delay = blockedUntil() - Date.now();
    if (delay > 0) {
      timer = setTimeout(retry, Math.min(delay, 10 * 60_000));
      return;
    }
    stop();
    void send().catch(() => { /* One best-effort retry. */ });
  };
  const expiry = setTimeout(stop, expiresAt - Date.now());
  window.addEventListener('online', retry);
  if (reconnected) retry();
}

export function makeSentryPerformanceTransport(options: Parameters<typeof makeFetchTransport>[0], sendPerformance: boolean) {
  const transport = makeFetchTransport({
    ...options,
    fetchOptions: { ...options.fetchOptions, referrerPolicy: 'no-referrer' },
  });
  // Mirror the fetch transport's SDK backoff across responses, including
  // rate limits received on other envelopes while a retry is pending.
  let limits = {};
  const blockedUntil = () => disabledUntil(limits, 'error');
  const send = async (envelope: Envelope) => {
    const result = await transport.send(envelope);
    limits = updateRateLimits(limits, result);
    return result;
  };
  return {
    ...transport,
    async send(envelope: Envelope) {
      const sanitized = timingEnvelope(envelope, sendPerformance);
      if (!sanitized) return {};
      const event = sanitized[1].find(([item]) => item.type === 'event')?.[1] as Event | undefined;
      const decision = event && pendingReports.get(event);
      if (!event || !decision) return send(sanitized);
      // As in the SDK's offline transport, sent_at describes transmission.
      // Preserve the event timestamp and the original envelope on every send.
      const transmit = () => send([{ ...sanitized[0], sent_at: new Date().toISOString() }, sanitized[1]] as Envelope);
      const recovery = await decision;
      if (!recovery) return transmit();
      const { outcome: moduleRecovery, expiresAt } = recovery;
      if (Date.now() >= expiresAt) return {};
      event.extra = { ...event.extra, moduleRecovery };
      let reconnected = false;
      const onReconnect = () => { reconnected = true; };
      const sendRecovery = async (firstAttempt = false) => {
        while (Date.now() < expiresAt && blockedUntil() < expiresAt) {
          const delay = blockedUntil() - Date.now();
          if (delay > 0) {
            await new Promise(resolve => setTimeout(resolve, delay));
            continue;
          }
          // A reconnect during backoff precedes the request. Only count a
          // reconnect while the first transmission is actually in flight.
          reconnected = false;
          if (firstAttempt) window.addEventListener('online', onReconnect, { once: true });
          const result = await transmit().finally(() => window.removeEventListener('online', onReconnect));
          // A concurrent response can update the SDK before its promise
          // reaches our mirror. An empty result during backoff means no
          // request went out. Wait for the new limit on either attempt.
          if (result.statusCode !== undefined || blockedUntil() <= Date.now()) return result;
        }
        return { statusCode: undefined };
      };
      let failed = true;
      try {
        const result = await sendRecovery(true);
        failed = (result.statusCode ?? 0) >= 500;
        return result;
      } finally {
        if (failed) retryOnReconnect(sendRecovery, blockedUntil, reconnected, expiresAt);
      }
    },
  };
}
