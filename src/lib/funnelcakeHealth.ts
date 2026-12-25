// ABOUTME: Circuit breaker and health monitoring for Funnelcake REST API
// ABOUTME: Tracks failures and provides automatic fallback to WebSocket queries

import { debugLog, debugError } from './debug';
import { addBreadcrumb, Sentry } from './sentry';
import type { FunnelcakeHealthStatus } from '@/types/funnelcake';

// Circuit breaker configuration
const CIRCUIT_BREAKER_THRESHOLD = 3;  // Open circuit after N consecutive failures
const CIRCUIT_BREAKER_RESET_MS = 30000;  // Auto-retry after 30 seconds

/** What went wrong with a request the circuit breaker counted as a failure. */
export type FunnelcakeFailureCategory = 'timeout' | 'network' | 'http' | 'invalid-json' | 'invalid-response';

// In-memory health status (one per API base URL)
const healthStatusByUrl = new Map<string, FunnelcakeHealthStatus>();

// The `lastChecked` each claimed, unanswered half-open probe replaced
const claimedProbes = new Map<string, number>();

/**
 * Get current health status for a Funnelcake API endpoint
 */
export function getFunnelcakeStatus(apiUrl: string): FunnelcakeHealthStatus {
  const existing = healthStatusByUrl.get(apiUrl);
  if (existing) {
    return { ...existing };
  }

  // Default status: available, never checked
  return {
    available: true,
    lastChecked: 0,
    errorCount: 0,
  };
}

/**
 * Whether a Funnelcake request would currently be allowed, without claiming the
 * half-open probe. Use this during render (e.g. a query's `enabled`) and before
 * a `healthReadOnly` request, which would never answer the probe; call
 * `isFunnelcakeAvailable` right before a request that reports its outcome here.
 */
export function canAttemptFunnelcake(apiUrl: string): boolean {
  const status = getFunnelcakeStatus(apiUrl);
  return status.errorCount < CIRCUIT_BREAKER_THRESHOLD
    || Date.now() - status.lastChecked >= CIRCUIT_BREAKER_RESET_MS;
}

/**
 * Check if Funnelcake API is available (circuit is closed)
 * Returns false if circuit is open (too many failures). Once the cooldown has
 * passed, the first caller claims the single half-open probe, so only call this
 * when a request follows that records its outcome or gives the probe back, as
 * `funnelcakeRequest` and the bulk requests do. Anything else should use `canAttemptFunnelcake`.
 */
export function isFunnelcakeAvailable(apiUrl: string): boolean {
  const status = getFunnelcakeStatus(apiUrl);

  // Circuit is open - check if enough time has passed for retry
  if (status.errorCount >= CIRCUIT_BREAKER_THRESHOLD) {
    const now = Date.now();
    const timeSinceLastCheck = now - status.lastChecked;
    if (timeSinceLastCheck < CIRCUIT_BREAKER_RESET_MS) {
      debugLog(`[FunnelcakeHealth] Circuit open for ${apiUrl}, waiting ${Math.round((CIRCUIT_BREAKER_RESET_MS - timeSinceLastCheck) / 1000)}s for retry`);
      return false;
    }
    // Enough time has passed, allow a single half-open probe retry and
    // advance lastChecked so concurrent callers wait for the probe result.
    claimedProbes.set(apiUrl, status.lastChecked);
    healthStatusByUrl.set(apiUrl, {
      ...status,
      lastChecked: now,
    });
    debugLog(`[FunnelcakeHealth] Circuit half-open for ${apiUrl}, allowing retry`);
    return true;
  }

  return status.available;
}

/**
 * Give back a claimed half-open probe whose request was cancelled before it
 * said anything about the API, so the next caller can probe straight away.
 * Requests don't carry an owner, so a cancelled request that never claimed the
 * probe can also give it back. Each such cancellation while the probe is out
 * lets one more request through while recovering.
 */
export function releaseFunnelcakeProbe(apiUrl: string): void {
  const previousLastChecked = claimedProbes.get(apiUrl);
  if (previousLastChecked === undefined) return;

  claimedProbes.delete(apiUrl);
  healthStatusByUrl.set(apiUrl, { ...getFunnelcakeStatus(apiUrl), lastChecked: previousLastChecked });
}

/**
 * Record a successful Funnelcake API call
 * Resets error count and closes circuit
 */
export function recordFunnelcakeSuccess(apiUrl: string): void {
  claimedProbes.delete(apiUrl);
  const status = getFunnelcakeStatus(apiUrl);

  if (status.errorCount > 0) {
    debugLog(`[FunnelcakeHealth] Funnelcake recovered for ${apiUrl}, resetting circuit`);
  }

  healthStatusByUrl.set(apiUrl, {
    available: true,
    lastChecked: Date.now(),
    errorCount: 0,
    lastError: undefined,
  });
}

/**
 * Record a failed Funnelcake API call
 * Increments error count and may open circuit
 */
export function recordFunnelcakeFailure(apiUrl: string, error: string, details?: {
  operation: string;
  failure: FunnelcakeFailureCategory;
  elapsedMs: number;
}): void {
  claimedProbes.delete(apiUrl);
  const status = getFunnelcakeStatus(apiUrl);
  const newErrorCount = status.errorCount + 1;

  const newStatus: FunnelcakeHealthStatus = {
    available: newErrorCount < CIRCUIT_BREAKER_THRESHOLD,
    lastChecked: Date.now(),
    errorCount: newErrorCount,
    lastError: error,
  };

  healthStatusByUrl.set(apiUrl, newStatus);

  // Report only the closed -> open transition. Failures before it, and failures
  // while the circuit is already open, still leave a breadcrumb trail.
  if (status.available && !newStatus.available) {
    debugError(`[FunnelcakeHealth] Circuit opened for ${apiUrl} after ${newErrorCount} failures: ${error}`);
    // No errorCount here: the transition always happens at exactly the threshold.
    addBreadcrumb('Funnelcake circuit breaker opened', 'api', { apiUrl, lastError: error, ...details });
    // Tags can be searched and counted in Sentry; extra can't.
    Sentry.captureMessage('Funnelcake circuit breaker opened', {
      level: 'warning',
      tags: details && { operation: details.operation, failure: details.failure },
      extra: { apiUrl, lastError: error, elapsedMs: details?.elapsedMs },
    });
    return;
  }

  debugLog(`[FunnelcakeHealth] Funnelcake error ${newErrorCount}/${CIRCUIT_BREAKER_THRESHOLD} for ${apiUrl}: ${error}`);
  addBreadcrumb('Funnelcake API error', 'api', { apiUrl, errorCount: newErrorCount, error, ...details });
}

/**
 * Reset circuit breaker state (useful for manual retry or testing)
 */
export function resetFunnelcakeCircuit(apiUrl: string): void {
  healthStatusByUrl.delete(apiUrl);
  claimedProbes.delete(apiUrl);
  debugLog(`[FunnelcakeHealth] Circuit reset for ${apiUrl}`);
}

/**
 * Reset all circuit breaker states
 */
export function resetAllFunnelcakeCircuits(): void {
  healthStatusByUrl.clear();
  claimedProbes.clear();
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
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    const response = await fetch(`${apiUrl}/api/health`, {
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (response.ok) {
      recordFunnelcakeSuccess(apiUrl);
      return true;
    }

    recordFunnelcakeFailure(apiUrl, `Health check returned ${response.status}`);
    return false;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    recordFunnelcakeFailure(apiUrl, `Health check failed: ${message}`);
    return false;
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
