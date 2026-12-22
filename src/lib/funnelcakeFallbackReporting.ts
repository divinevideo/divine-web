// ABOUTME: Shared reporting for Funnelcake REST fallbacks to WebSocket/NIP-50
// ABOUTME: Logs breadcrumbs plus non-fatal reports to Sentry and Firebase analytics

import { trackNonFatalError } from '@/lib/analytics';
import { addBreadcrumb, captureNonFatalError } from '@/lib/sentry';

interface FunnelcakeFallbackReportOptions {
  source: string;
  reason: string;
  apiUrl?: string;
  fallbackTo?: 'websocket';
  context?: Record<string, unknown>;
  dedupeKey?: string;
  /** The caught error that triggered the fallback; aborts are silently skipped */
  error?: unknown;
}

const ABORT_MESSAGE_RE =
  /fetch is aborted|the signal has been aborted|signal is aborted|the operation was aborted/i;
const TIMEOUT_MESSAGE_RE =
  /the operation timed out|signal timed out/i;
const NETWORK_MESSAGE_RE =
  /failed to fetch|load failed|networkerror when attempting to fetch resource|network request failed/i;
const HTTP_STATUS_RE = /\b([45]\d{2})\b/;

/**
 * Detect cancelled requests (user typed again, navigated away, component
 * unmounted). These are normal cancellations, never backend failures, and
 * must neither fall back to WebSocket nor reach Sentry (#459).
 *
 * Intentionally returns false for timeouts (including Safari timeouts that
 * surface as "Fetch is aborted" wrapped in FunnelcakeApiError with
 * isTimeout: true) so hooks that rethrow on isAbortError still fall back to
 * WebSocket when Funnelcake REST times out.
 */
export function isAbortError(error: unknown, reason?: string): boolean {
  if (error && typeof error === 'object') {
    const record = error as { isTimeout?: unknown; name?: unknown; message?: unknown };
    if (record.isTimeout === true) {
      return false;
    }
    if (record.name === 'AbortError') {
      return true;
    }
    if (typeof record.message === 'string' && ABORT_MESSAGE_RE.test(record.message)) {
      return true;
    }
  }

  if (typeof reason === 'string' && ABORT_MESSAGE_RE.test(reason)) {
    return true;
  }

  return false;
}

/**
 * Detect browser signal/request timeouts (including FunnelcakeApiError with
 * isTimeout: true). Callers still fall back to WebSocket and emit breadcrumbs
 * and Firebase analytics, while reportFunnelcakeFallback skips Sentry capture.
 */
export function isTimeoutError(error: unknown, reason?: string): boolean {
  if (error && typeof error === 'object') {
    const record = error as { isTimeout?: unknown; name?: unknown; message?: unknown };
    if (record.isTimeout === true) {
      return true;
    }
    if (record.name === 'TimeoutError') {
      return true;
    }
    if (typeof record.message === 'string' && TIMEOUT_MESSAGE_RE.test(record.message)) {
      return true;
    }
  }

  if (typeof reason === 'string' && TIMEOUT_MESSAGE_RE.test(reason)) {
    return true;
  }

  return false;
}

/**
 * Detect browser/client transport failures (offline, DNS failure, connection
 * reset, ad/privacy blocker). Callers still fall back to WebSocket and emit
 * breadcrumbs and Firebase analytics, while reportFunnelcakeFallback skips
 * Sentry capture so client connectivity drops don't flood Sentry (#823).
 */
export function isClientNetworkError(error: unknown, reason?: string): boolean {
  if (error && typeof error === 'object') {
    const record = error as { statusCode?: unknown; isInvalidJson?: unknown; message?: unknown };
    if (typeof record.statusCode === 'number' || record.isInvalidJson === true) {
      return false;
    }
    if (typeof record.message === 'string' && NETWORK_MESSAGE_RE.test(record.message)) {
      return true;
    }
  }

  if (typeof reason === 'string' && NETWORK_MESSAGE_RE.test(reason)) {
    return true;
  }

  return false;
}

/**
 * Map a Funnelcake fallback reason into a coarse fingerprint bucket so a new
 * HTTP 5xx outage creates its own Sentry issue instead of merging into routine
 * no-result or unavailable fallbacks.
 */
export function classifyFunnelcakeFallbackReason(reason: string): string {
  const statusMatch = reason.match(HTTP_STATUS_RE);
  if (statusMatch) {
    return `http-${statusMatch[1]}`;
  }
  const normalized = reason.toLowerCase();
  if (normalized.includes('unavailable') || normalized.includes('circuit breaker')) {
    return 'unavailable';
  }
  if (normalized.includes('returned no') || normalized.includes('not found') || normalized.includes('empty')) {
    return 'no-result';
  }
  if (normalized.includes('network') || normalized.includes('failed to fetch') || normalized.includes('load failed')) {
    return 'network';
  }
  return 'other';
}

const reportedFallbacks = new Map<string, number>();
const DEDUPE_WINDOW_MS = 60_000;

function shouldSkipDuplicateReport(dedupeKey?: string): boolean {
  if (!dedupeKey) return false;

  const now = Date.now();
  const lastReportedAt = reportedFallbacks.get(dedupeKey);
  if (lastReportedAt && now - lastReportedAt < DEDUPE_WINDOW_MS) {
    return true;
  }

  reportedFallbacks.set(dedupeKey, now);

  for (const [key, timestamp] of reportedFallbacks.entries()) {
    if (now - timestamp >= DEDUPE_WINDOW_MS) {
      reportedFallbacks.delete(key);
    }
  }

  return false;
}

export function reportFunnelcakeFallback({
  source,
  reason,
  apiUrl,
  fallbackTo = 'websocket',
  context,
  dedupeKey,
  error: cause,
}: FunnelcakeFallbackReportOptions) {
  if (isAbortError(cause, reason)) {
    return;
  }

  if (shouldSkipDuplicateReport(dedupeKey)) {
    return;
  }

  const metadata = {
    source,
    reason,
    apiUrl,
    fallbackTo,
    ...context,
  };

  addBreadcrumb('Funnelcake fallback to WebSocket', 'api', metadata);

  const error = new Error(`Funnelcake fallback to WebSocket in ${source}: ${reason}`);
  error.name = 'FunnelcakeFallbackError';

  if (!isTimeoutError(cause, reason) && !isClientNetworkError(cause, reason)) {
    captureNonFatalError(error, metadata, {
      fingerprint: ['funnelcake-fallback', source, classifyFunnelcakeFallbackReason(reason)],
    });
  }
  trackNonFatalError(error, metadata);
}
