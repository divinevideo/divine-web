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

/**
 * Detect cancelled requests (user typed again, navigated away, component
 * unmounted). These are normal cancellations, never backend failures, and
 * must neither fall back to WebSocket nor reach Sentry (#459).
 *
 * Intentionally returns false for timeouts so hooks that rethrow on
 * isAbortError still fall back to WebSocket when Funnelcake REST times out.
 */
export function isAbortError(error: unknown, reason?: string): boolean {
  if (error && typeof error === 'object') {
    const record = error as { name?: unknown; message?: unknown };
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
 * Detect browser signal/request timeouts. Callers still fall back to WebSocket
 * on timeouts, while reportFunnelcakeFallback suppresses Sentry alert noise.
 */
export function isTimeoutError(error: unknown, reason?: string): boolean {
  if (error && typeof error === 'object') {
    const record = error as { name?: unknown; message?: unknown };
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
  if (isAbortError(cause, reason) || isTimeoutError(cause, reason)) {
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

  captureNonFatalError(error, metadata, {
    fingerprint: ['funnelcake-fallback', source],
  });
  trackNonFatalError(error, metadata);
}
