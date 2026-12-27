import { disabledUntil, updateRateLimits } from '@sentry/core';
import { makeFetchTransport } from '@sentry/react';
import type { DynamicSamplingContext, Envelope, EnvelopeItem, Event, SpanJSON } from '@sentry/core';

import type { RecoveryDecision } from '@/lib/moduleLoadRecovery';
import { getPerformanceRoute } from '@/lib/performanceRoutes';

const measurementNames = ['cls', 'fcp', 'fid', 'fp', 'inp', 'lcp', 'ttfb', 'ttfb.requestTime'];
const measurementUnits = new Set(['', 'none', 'millisecond']);
const outcomes = new Set(['ready', 'empty', 'error', 'timeout', 'cancelled']);
const timingAttributes = ['http.response.status_code', 'http.status_code', 'sentry.exclusive_time', 'ui.item_count',
  'http.response_content_length', 'http.decoded_response_content_length', 'http.encoded_response_content_length'];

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
  return {
    op, origin, span_id, parent_span_id, trace_id, segment_id, is_segment,
    start_timestamp, timestamp, status, exclusive_time,
    description: op,
    data: timingData(span.data, op),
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
