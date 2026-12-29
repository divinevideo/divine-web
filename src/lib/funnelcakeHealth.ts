// ABOUTME: Circuit breaker and health monitoring for Funnelcake REST API
// ABOUTME: Tracks failures per endpoint class and provides automatic fallback to WebSocket queries

import { debugLog, debugError } from './debug';
import { isClientNetworkError, isTimeoutError } from './funnelcakeFallbackReporting';
import { addBreadcrumb, Sentry } from './sentry';
import type { FunnelcakeHealthStatus } from '@/types/funnelcake';
import {
  getFunnelcakeCircuitScope,
  type FunnelcakeCircuitScope,
} from './funnelcakeCircuitScope';

export { getFunnelcakeCircuitScope, type FunnelcakeCircuitScope };

// Circuit breaker configuration
const CIRCUIT_BREAKER_THRESHOLD = 3;  // Open circuit after N consecutive failures
const CIRCUIT_BREAKER_RESET_MS = 30000;  // Auto-retry after 30 seconds

export type FunnelcakeFailureCategory = 'timeout' | 'network' | 'http' | 'invalid-json' | 'invalid-response';
type FailureDetails = {
  operation: string;
  failure: FunnelcakeFailureCategory;
  elapsedMs: number;
};

// In-memory health status (keyed by API base URL + endpoint class)
const healthStatusByKey = new Map<string, FunnelcakeHealthStatus>();

// Each claimed, unanswered half-open probe: the `lastChecked` it replaced and
// the endpoint class whose request claimed it
const claimedProbes = new Map<string, { previousLastChecked: number; claimant: FunnelcakeCircuitScope }>();

// Most recent reportable (backend) failure recorded during the current closed
// failure streak per bucket, so a mixed streak (e.g. HTTP 503, HTTP 503,
// timeout) still alerts Sentry with the backend failure's tags instead of
// being silently suppressed by a trailing timeout/network error.
const reportableFailureByKey = new Map<string, { error: string; details?: FailureDetails }>();

function circuitKey(apiUrl: string, scope: FunnelcakeCircuitScope = 'default'): string {
  return scope === 'default' ? apiUrl : `${apiUrl}::${scope}`;
}

function getBucketStatus(key: string): FunnelcakeHealthStatus {
  const existing = healthStatusByKey.get(key);
  if (existing) {
    return { ...existing };
  }

  return {
    available: true,
    lastChecked: 0,
    errorCount: 0,
  };
}

function canAttemptBucket(key: string): boolean {
  const status = getBucketStatus(key);
  return status.errorCount < CIRCUIT_BREAKER_THRESHOLD
    || Date.now() - status.lastChecked >= CIRCUIT_BREAKER_RESET_MS;
}

function isBucketAvailable(key: string, label: string, claimant: FunnelcakeCircuitScope): boolean {
  const status = getBucketStatus(key);

  if (status.errorCount >= CIRCUIT_BREAKER_THRESHOLD) {
    const now = Date.now();
    const timeSinceLastCheck = now - status.lastChecked;
    if (timeSinceLastCheck < CIRCUIT_BREAKER_RESET_MS) {
      debugLog(`[FunnelcakeHealth] Circuit open for ${label}, waiting ${Math.round((CIRCUIT_BREAKER_RESET_MS - timeSinceLastCheck) / 1000)}s for retry`);
      return false;
    }
    claimedProbes.set(key, { previousLastChecked: status.lastChecked, claimant });
    healthStatusByKey.set(key, {
      ...status,
      lastChecked: now,
    });
    debugLog(`[FunnelcakeHealth] Circuit half-open for ${label}, allowing retry`);
    return true;
  }

  return status.available;
}

function releaseBucketProbe(key: string): void {
  const probe = claimedProbes.get(key);
  if (probe === undefined) return;

  claimedProbes.delete(key);
  healthStatusByKey.set(key, { ...getBucketStatus(key), lastChecked: probe.previousLastChecked });
}

/**
 * Whether a request of this endpoint class claimed the host-wide probe. Only
 * that class's outcomes settle it, so a late or unrelated response cannot
 * close the host-wide circuit or let a second probe through.
 */
function hostProbeClaimedBy(apiUrl: string, scope: FunnelcakeCircuitScope): boolean {
  return claimedProbes.get(apiUrl)?.claimant === scope;
}

/**
 * Whether another endpoint class holds the host-wide probe. A host-wide
 * (`default`) outcome then leaves the host bucket alone until that probe answers.
 */
function hostProbeClaimedByAnotherClass(apiUrl: string, scope: FunnelcakeCircuitScope): boolean {
  const probe = claimedProbes.get(apiUrl);
  return probe !== undefined && probe.claimant !== scope;
}

function resetBucketToHealthy(key: string, label: string): void {
  claimedProbes.delete(key);
  reportableFailureByKey.delete(key);
  const status = getBucketStatus(key);

  if (status.errorCount > 0) {
    debugLog(`[FunnelcakeHealth] Funnelcake recovered for ${label}, resetting circuit`);
  }

  healthStatusByKey.set(key, {
    available: true,
    lastChecked: Date.now(),
    errorCount: 0,
    lastError: undefined,
  });
}

/**
 * Skip Sentry capture for client-side transport failures (`network`) and
 * browser timeouts (`timeout`), matching `reportFunnelcakeFallback` (#823, #861)
 * and `sentry.ts`'s `ignoreErrors`. The circuit breaker still opens and leaves
 * breadcrumbs so fallback to WebSocket works identically, while real backend
 * failures (`http`, `invalid-json`, `invalid-response`) still alert Sentry.
 */
function isReportableCircuitFailure(error: string, details?: FailureDetails): boolean {
  if (details) {
    return details.failure !== 'network' && details.failure !== 'timeout';
  }
  return !isClientNetworkError(undefined, error) && !isTimeoutError(undefined, error);
}

function recordBucketFailure(
  key: string,
  apiUrl: string,
  scope: FunnelcakeCircuitScope,
  error: string,
  details?: FailureDetails,
): void {
  claimedProbes.delete(key);
  const status = getBucketStatus(key);
  const newErrorCount = status.errorCount + 1;

  if (status.available && isReportableCircuitFailure(error, details)) {
    reportableFailureByKey.set(key, { error, details });
  }

  const newStatus: FunnelcakeHealthStatus = {
    available: newErrorCount < CIRCUIT_BREAKER_THRESHOLD,
    lastChecked: Date.now(),
    errorCount: newErrorCount,
    lastError: error,
  };

  healthStatusByKey.set(key, newStatus);

  const label = scope === 'default' ? apiUrl : `${apiUrl} (${scope})`;
  const scopeMeta = scope === 'default' ? {} : { scope };

  // Report only the closed -> open transition. Failures before it, and failures
  // while the circuit is already open, still leave a breadcrumb trail.
  if (status.available && !newStatus.available) {
    debugError(`[FunnelcakeHealth] Circuit opened for ${label} after ${newErrorCount} failures: ${error}`);
    // No errorCount here: the transition always happens at exactly the threshold.
    addBreadcrumb('Funnelcake circuit breaker opened', 'api', { apiUrl, ...scopeMeta, lastError: error, ...details });
    const reportable = reportableFailureByKey.get(key);
    reportableFailureByKey.delete(key);
    if (reportable) {
      const reportDetails = reportable.details;
      const extra: Record<string, unknown> = {
        apiUrl,
        ...scopeMeta,
        lastError: error,
        elapsedMs: reportDetails?.elapsedMs ?? details?.elapsedMs,
      };
      if (reportable.error !== error) {
        extra.reportableError = reportable.error;
      }
      Sentry.captureMessage('Funnelcake circuit breaker opened', {
        level: 'warning',
        tags: reportDetails && { operation: reportDetails.operation, failure: reportDetails.failure },
        extra,
      });
    }
    return;
  }

  debugLog(`[FunnelcakeHealth] Funnelcake error ${newErrorCount}/${CIRCUIT_BREAKER_THRESHOLD} for ${label}: ${error}`);
  addBreadcrumb('Funnelcake API error', 'api', { apiUrl, ...scopeMeta, errorCount: newErrorCount, error, ...details });
}

/**
 * Get current health status for a Funnelcake API endpoint class
 */
export function getFunnelcakeStatus(
  apiUrl: string,
  scope: FunnelcakeCircuitScope = 'default',
): FunnelcakeHealthStatus {
  return getBucketStatus(circuitKey(apiUrl, scope));
}

/**
 * Whether a Funnelcake request would currently be allowed, without claiming the
 * half-open probe. Use this during render (e.g. a query's `enabled`) and before
 * a `healthReadOnly` request, which would never answer the probe; call
 * `isFunnelcakeAvailable` right before a request that reports its outcome here.
 */
export function canAttemptFunnelcake(
  apiUrl: string,
  scope: FunnelcakeCircuitScope = 'default',
): boolean {
  if (scope !== 'default' && !canAttemptBucket(apiUrl)) {
    return false;
  }
  return canAttemptBucket(circuitKey(apiUrl, scope));
}

/**
 * Check if Funnelcake API is available (circuit is closed)
 * Returns false if circuit is open (too many failures). Once the cooldown has
 * passed, the first caller claims the single half-open probe, so only call this
 * when a request follows that records its outcome or gives the probe back, as
 * `funnelcakeRequest` (without `healthReadOnly`) and the bulk requests do.
 * Anything else should use `canAttemptFunnelcake`.
 */
export function isFunnelcakeAvailable(
  apiUrl: string,
  scope: FunnelcakeCircuitScope = 'default',
): boolean {
  const key = circuitKey(apiUrl, scope);
  if (scope !== 'default') {
    if (!canAttemptBucket(key)) {
      return false;
    }
    if (getBucketStatus(apiUrl).errorCount >= CIRCUIT_BREAKER_THRESHOLD) {
      if (!isBucketAvailable(apiUrl, apiUrl, scope)) {
        return false;
      }
    }
  }
  const label = scope === 'default' ? apiUrl : `${apiUrl} (${scope})`;
  return isBucketAvailable(key, label, scope);
}

/**
 * Give back a claimed half-open probe whose request was cancelled before it
 * said anything about the API, so the next caller can probe straight away.
 * Requests don't carry an owner, so a cancelled request that never claimed the
 * probe can also give it back. Each such cancellation while the probe is out
 * lets one more request through while recovering. The host-wide probe records
 * which endpoint class claimed it, so only that class can give it back.
 */
export function releaseFunnelcakeProbe(
  apiUrl: string,
  scope: FunnelcakeCircuitScope = 'default',
): void {
  if (scope === 'default' && hostProbeClaimedByAnotherClass(apiUrl, scope)) return;
  releaseBucketProbe(circuitKey(apiUrl, scope));
  if (scope !== 'default' && hostProbeClaimedBy(apiUrl, scope)) {
    releaseBucketProbe(apiUrl);
  }
}

/**
 * Record a successful Funnelcake API call
 * Resets error count and closes circuit
 */
export function recordFunnelcakeSuccess(
  apiUrl: string,
  scope: FunnelcakeCircuitScope = 'default',
): void {
  if (scope === 'default' && hostProbeClaimedByAnotherClass(apiUrl, scope)) return;
  const key = circuitKey(apiUrl, scope);
  const label = scope === 'default' ? apiUrl : `${apiUrl} (${scope})`;
  resetBucketToHealthy(key, label);

  if (scope === 'default') return;

  // A closed host-wide circuit's failure count resets on any answer, but an
  // open one only closes through the probe its own class claimed.
  const hostErrorCount = getBucketStatus(apiUrl).errorCount;
  if (
    hostProbeClaimedBy(apiUrl, scope)
    || (hostErrorCount > 0 && hostErrorCount < CIRCUIT_BREAKER_THRESHOLD)
  ) {
    resetBucketToHealthy(apiUrl, apiUrl);
  }
}

/**
 * Record a failed Funnelcake API call
 * Increments error count and may open circuit
 */
export function recordFunnelcakeFailure(
  apiUrl: string,
  error: string,
  scope: FunnelcakeCircuitScope = 'default',
  details?: FailureDetails,
): void {
  if (scope === 'default' && hostProbeClaimedByAnotherClass(apiUrl, scope)) return;
  const key = circuitKey(apiUrl, scope);
  recordBucketFailure(key, apiUrl, scope, error, details);

  if (scope !== 'default' && hostProbeClaimedBy(apiUrl, scope)) {
    recordBucketFailure(apiUrl, apiUrl, 'default', error, details);
  }
}

/**
 * Reset circuit breaker state (useful for manual retry or testing)
 */
export function resetFunnelcakeCircuit(apiUrl: string, scope?: FunnelcakeCircuitScope): void {
  if (scope) {
    const key = circuitKey(apiUrl, scope);
    healthStatusByKey.delete(key);
    claimedProbes.delete(key);
    reportableFailureByKey.delete(key);
    debugLog(`[FunnelcakeHealth] Circuit reset for ${apiUrl} (${scope})`);
    return;
  }

  const prefix = `${apiUrl}::`;
  for (const key of Array.from(healthStatusByKey.keys())) {
    if (key === apiUrl || key.startsWith(prefix)) {
      healthStatusByKey.delete(key);
    }
  }
  for (const key of Array.from(claimedProbes.keys())) {
    if (key === apiUrl || key.startsWith(prefix)) {
      claimedProbes.delete(key);
    }
  }
  for (const key of Array.from(reportableFailureByKey.keys())) {
    if (key === apiUrl || key.startsWith(prefix)) {
      reportableFailureByKey.delete(key);
    }
  }
  debugLog(`[FunnelcakeHealth] Circuit reset for ${apiUrl}`);
}

/**
 * Reset all circuit breaker states
 */
export function resetAllFunnelcakeCircuits(): void {
  healthStatusByKey.clear();
  claimedProbes.clear();
  reportableFailureByKey.clear();
  debugLog(`[FunnelcakeHealth] All circuits reset`);
}

/**
 * Perform an active health check on Funnelcake API
 * @param apiUrl - Base URL of the Funnelcake API
 * @param timeout - Request timeout in milliseconds (default: 5000)
 * @returns Promise resolving to true if healthy, false otherwise
 */
export async function checkFunnelcakeHealth(
  apiUrl: string,
  timeout: number = 5000
): Promise<boolean> {
  const startedAt = Date.now();
  let timedOut = false;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);

  try {
    const response = await fetch(`${apiUrl}/api/health`, {
      signal: controller.signal,
    });

    if (response.ok) {
      recordFunnelcakeSuccess(apiUrl);
      return true;
    }

    recordFunnelcakeFailure(apiUrl, `Health check returned ${response.status}`, 'default', {
      operation: 'health',
      failure: 'http',
      elapsedMs: Date.now() - startedAt,
    });
    return false;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    recordFunnelcakeFailure(apiUrl, `Health check failed: ${message}`, 'default', {
      operation: 'health',
      failure: timedOut ? 'timeout' : 'network',
      elapsedMs: Date.now() - startedAt,
    });
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Determine if an error should trigger fallback to WebSocket
 * Some errors (like 4xx) indicate bad requests that won't succeed via WebSocket either
 */
export function shouldFallbackToWebSocket(statusCode: number | null, error: Error | null): boolean {
  // Network errors - always fallback
  if (error) {
    const message = error.message.toLowerCase();
    if (message.includes('timeout') ||
        message.includes('network') ||
        message.includes('fetch') ||
        message.includes('abort')) {
      return true;
    }
  }

  // HTTP status codes
  if (statusCode !== null) {
    // 5xx server errors - fallback
    if (statusCode >= 500) {
      return true;
    }

    // 4xx client errors - don't fallback (bad request won't work either way)
    if (statusCode >= 400 && statusCode < 500) {
      return false;
    }
  }

  // Default: don't fallback for unknown errors
  return false;
}
