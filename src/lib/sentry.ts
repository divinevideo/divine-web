// ABOUTME: Sentry error tracking and performance monitoring for web app
// ABOUTME: Provides crash reporting with stack traces, issue grouping, and performance metrics

import * as Sentry from '@sentry/react';
import { useEffect } from 'react';
import { createRoutesFromChildren, matchRoutes, useLocation, useNavigationType } from 'react-router-dom';

import { getLightningAddressApiUrl } from '@/config/wallet';
import { isModuleLoadFailure, getRecoveryOutcome, RECOVERY_PROBE_PATH } from '@/lib/moduleLoadRecovery';
import { getPerformanceRoute } from '@/lib/performanceRoutes';
import {
  getHttpClientEventFingerprint,
  getLightningAddressRemovalHttpClientDetails,
  isAllowedProductionSentryHostname,
  shouldDropHandledKeyExportHttpClientEvent,
  shouldDropHandledServiceHttpClientEvent,
  shouldDropKeyExportBreadcrumb,
  shouldDropLightningAddressRemovalBreadcrumb,
  shouldDropKeyExportReplayEvent,
  shouldDropFunnelcakeHttpClientEvent,
  shouldDropHandledMediaHttpClientEvent,
  shouldDropThirdPartyNip05HttpClientEvent,
} from '@/lib/sentryHttpClientFilter';
import { deferModuleReport, makeSentryPerformanceTransport } from '@/lib/sentryPerformanceTransport';

export { isAllowedProductionSentryHostname };

const BENIGN_SUBTITLE_VTT_STATUS_CODES = new Set([404, 410, 422]);
const ABORTED_AGGREGATE_EXCEPTION_VALUE_RE =
  /signal has been aborted|Fetch is aborted|operation was aborted/i;

// A one-time sign-in code that /app/callback can be opened with. stripSignInCode
// removes it from the address bar, but the browser's navigation timing entry
// keeps the address the page was opened with, and Sentry names page-load spans
// and Replay entries from that entry.
// For this scrub, a name is a whole run of URL-unreserved characters plus
// `%`, `*` and `+`, which is enough to spell any encoding of
// `oauth_confirm`. Any other character (`?`, `&`, `(`, `:`, `=`, ...) ends
// a name. The first group matches that character, or the start of the
// text, so a match never begins inside a run: that keeps
// `prefixoauth_confirm` apart from `oauth_confirm`, and keeps the scan
// linear on a long run. The `=` after a name is checked with a lookahead
// and not consumed, so it can also be the character before the next name,
// as in `x=oauth_confirm=`.
// There is no lookbehind: older Safari can't parse one, and a parse error
// here would stop the app from booting.
const PARAMETER_NAME_RE = /(^|[^A-Za-z0-9%._~*+-])([A-Za-z0-9%._~*+-]+)(?==)/g;
const PARAMETER_VALUE_RE = /^[^&#\s"'<>]*/;
const SIGNIN_CODE_FILTERED = '[Filtered]';
// rrweb's custom event type, which carries Replay's breadcrumbs and
// performance entries. Page content events are left alone: the page never
// shows the code, and walking every DOM snapshot would slow every page.
const REPLAY_CUSTOM_EVENT_TYPE = 5;

function toObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null) {
    return value as Record<string, unknown>;
  }
  return null;
}

function toStatusCode(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function looksLikeSubtitleVttUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'media.divine.video' && parsed.pathname.endsWith('/vtt');
  } catch {
    return url.includes('media.divine.video') && /\/vtt(?:$|\?|#)/.test(url);
  }
}

function extractStatusFromMessage(text: string): number | null {
  const match = text.match(/\b(4\d{2}|5\d{2})\b/);
  if (!match) return null;
  return Number.parseInt(match[1], 10);
}

function extractHttpStatusCode(event: unknown): number | null {
  const eventObject = toObject(event);
  if (!eventObject) return null;

  const contexts = toObject(eventObject.contexts);
  const responseContext = contexts ? toObject(contexts.response) : null;
  const contextStatus = responseContext ? toStatusCode(responseContext.status_code) : null;
  if (contextStatus !== null) return contextStatus;

  const tags = toObject(eventObject.tags);
  const tagStatus = tags
    ? toStatusCode(tags['http.status_code'] ?? tags.status_code)
    : null;
  if (tagStatus !== null) return tagStatus;

  const extra = toObject(eventObject.extra);
  const extraStatus = extra
    ? toStatusCode(extra.status_code ?? extra.status ?? extra['http.status_code'])
    : null;
  if (extraStatus !== null) return extraStatus;

  const message = typeof eventObject.message === 'string' ? eventObject.message : '';
  const exception = toObject(eventObject.exception);
  const values = Array.isArray(exception?.values) ? exception?.values : [];
  const exceptionText = values
    .map((value) => {
      const obj = toObject(value);
      return typeof obj?.value === 'string' ? obj.value : '';
    })
    .join(' ');

  return extractStatusFromMessage(`${message} ${exceptionText}`);
}

function extractEventUrl(event: unknown): string | null {
  const eventObject = toObject(event);
  if (!eventObject) return null;

  const request = toObject(eventObject.request);
  if (request && typeof request.url === 'string') {
    return request.url;
  }

  const message = typeof eventObject.message === 'string' ? eventObject.message : '';
  const urlMatch = message.match(/https?:\/\/\S+/);
  return urlMatch?.[0] ?? null;
}

export function shouldDropBenignSubtitleVttEvent(event: unknown): boolean {
  const url = extractEventUrl(event);
  if (!url || !looksLikeSubtitleVttUrl(url)) return false;

  const statusCode = extractHttpStatusCode(event);
  if (statusCode === null) return false;

  return BENIGN_SUBTITLE_VTT_STATUS_CODES.has(statusCode);
}

/**
 * Returns a stable fingerprint for AggregateError events that include a chained
 * abort exception (for example multi-relay Promise.any failures where a relay
 * hit AbortSignal.timeout in useNostrPublish). Keeping these events preserves
 * failed publish/report visibility while avoiding per-event alert sprawl.
 */
export function getAggregateErrorFingerprint(event: unknown): string[] | null {
  const eventObject = toObject(event);
  const exception = eventObject ? toObject(eventObject.exception) : null;
  const values = Array.isArray(exception?.values) ? exception.values : [];
  if (values.length === 0) {
    return null;
  }

  let hasAggregateError = false;
  let hasAbortedException = false;

  for (const item of values) {
    const entry = toObject(item);
    if (!entry) continue;

    const type = typeof entry.type === 'string' ? entry.type : '';
    const value = typeof entry.value === 'string' ? entry.value : '';

    if (type === 'AggregateError') {
      hasAggregateError = true;
    }

    if (type === 'AbortError' || ABORTED_AGGREGATE_EXCEPTION_VALUE_RE.test(value)) {
      hasAbortedException = true;
    }
  }

  return hasAggregateError && hasAbortedException ? ['aggregate-error', 'aborted'] : null;
}

function isPlainData(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return Array.isArray(value) || proto === Object.prototype || proto === null;
}

/**
 * Replaces values whose decoded parameter name is `oauth_confirm` inside strings,
 * changing objects and arrays in place, and returns `value`. Only plain
 * objects and arrays are walked: what Sentry sends is plain data, while the
 * class instances it attaches (scopes, the client) are not sent.
 */
export function scrubSignInCode<T>(value: T): T {
  return scrubSignInCodeData(value, new WeakSet<object>());
}

function scrubSignInCodeText(text: string): string {
  let result = '';
  let cursor = 0;
  for (const match of text.matchAll(PARAMETER_NAME_RE)) {
    const nameStart = match.index + match[1].length;
    // A match inside a value already replaced would add a second [Filtered].
    if (nameStart < cursor || !new URLSearchParams(`${match[2]}=`).has('oauth_confirm')) continue;
    const valueStart = nameStart + match[2].length + 1;
    const valueLength = text.slice(valueStart).match(PARAMETER_VALUE_RE)?.[0].length ?? 0;
    result += text.slice(cursor, valueStart) + SIGNIN_CODE_FILTERED;
    cursor = valueStart + valueLength;
  }
  return result + text.slice(cursor);
}

function scrubSignInCodeData<T>(value: T, seen: WeakSet<object>): T {
  if (typeof value === 'string') {
    return scrubSignInCodeText(value) as T;
  }
  if (typeof value !== 'object' || value === null || seen.has(value) || !isPlainData(value)) return value;
  seen.add(value);
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor?.writable) continue;
    const scrubbed = scrubSignInCodeData(descriptor.value, seen);
    if (scrubbed !== descriptor.value) record[key] = scrubbed;
  }
  return value;
}

/**
 * Initialize Sentry error tracking
 * Call this as early as possible in the app lifecycle
 */
export function initializeSentry() {
  // Only initialize in browser environment
  if (typeof window === 'undefined') return;

  // Skip in development unless explicitly enabled
  const isDev = import.meta.env.DEV;
  if (isDev && !import.meta.env.VITE_SENTRY_DEV_ENABLED) {
    console.log('[Sentry] Skipped initialization in development');
    return;
  }

  if (!isDev && !isAllowedProductionSentryHostname(window.location.hostname)) {
    return;
  }

  const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
  const environment = import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE;
  if (!dsn || environment === 'preview') {
    return;
  }
  const sendPerformance = isDev || ['divine.video', 'www.divine.video'].includes(window.location.hostname);
  const recordReplay = isDev && !getLightningAddressApiUrl();

  const lightningRemovalReports = new WeakSet<object>();
  Sentry.init({
    dsn,
    transport: options => makeSentryPerformanceTransport(options, sendPerformance),

    // Environment tagging
    environment,

    // Release tracking - uses build time as version
    release: `divine-web@${__BUILD_DATE__}`,

    // Performance monitoring
    tracesSampleRate: sendPerformance ? (isDev ? 1.0 : 0.3) : 0,
    tracePropagationTargets: [],

    // Session replay for debugging: keep off in production until private surfaces
    // (DMs, settings, age review) have explicit unmasking policies, and default to
    // masking all text and blocking all media whenever replay is enabled.
    replaysSessionSampleRate: 0, // Don't record normal sessions
    replaysOnErrorSampleRate: recordReplay ? 1.0 : 0,

    // Integrations
    integrations: [
      Sentry.reactRouterV6BrowserTracingIntegration({
        useEffect, useLocation, useNavigationType, createRoutesFromChildren, matchRoutes,
        beforeStartSpan(options) {
          return { ...options, name: getPerformanceRoute(options.name ?? window.location.pathname) };
        },
      }),
      ...(recordReplay
        ? [
            Sentry.replayIntegration({
              maskAllText: true,
              blockAllMedia: true,
              beforeAddRecordingEvent(event) {
                if (shouldDropKeyExportReplayEvent(event)) return null;
                return event.type === REPLAY_CUSTOM_EVENT_TYPE ? scrubSignInCode(event) : event;
              },
            }),
          ]
        : []),
      Sentry.httpClientIntegration({ failedRequestStatusCodes: [[400, 599]] }),
      Sentry.captureConsoleIntegration({ levels: ['error', 'warn'] }),
    ],

    beforeBreadcrumb(breadcrumb, hint) {
      if (shouldDropKeyExportBreadcrumb(breadcrumb)) return null;
      if (shouldDropLightningAddressRemovalBreadcrumb(breadcrumb)) return null;
      if (breadcrumb.category === 'sentry.event' && lightningRemovalReports.has(hint?.event)) return null;
      const data = breadcrumb.data ? { ...breadcrumb.data } : undefined;
      if (data) {
        for (const key of ['url', 'from', 'to']) {
          if (typeof data[key] === 'string') data[key] = scrubSignInCode(data[key]);
        }
      }
      return { ...breadcrumb, message: scrubSignInCode(breadcrumb.message), data };
    },

    beforeSendTransaction(event) {
      return scrubSignInCode(event);
    },

    // Filter out noise - browser environment errors we can't fix
    ignoreErrors: [
      // Browser extensions injecting scripts
      /^chrome-extension:\/\//,
      /^moz-extension:\/\//,
      "Can't find variable: DarkReader",
      '__firefox__',
      'runtime.sendMessage',
      "Can't find variable: CONFIG",
      "Can't find variable: logMutedMessage",
      // Network errors that are expected
      'Network request failed',
      /Failed to fetch(?! dynamically imported module(?::|$))/,
      'Load failed',
      // User aborted requests
      'AbortError',
      'The operation was aborted',
      'signal timed out',
      // Video playback errors (common, usually not actionable)
      'The play() request was interrupted',
      'NotAllowedError: The request is not allowed',
      'NotSupportedError: The operation is not supported',
      // iOS WebKit errors (WKWebView lifecycle)
      'The WKWebView was deallocated',
      // React DOM errors caused by browser extensions modifying the DOM
      "Failed to execute 'removeChild' on 'Node'",
      "Failed to execute 'insertBefore' on 'Node'",
      // IndexedDB/storage errors (privacy mode, iOS Safari, cross-origin)
      "Failed to execute 'transaction' on 'IDBDatabase'",
      'IDBFactory.open() called in an invalid security context',
      "Failed to read the 'localStorage' property from 'Window'",
      "The user denied permission to access the database",
      "Can't find variable: indexedDB",
      'Unable to open database file on disk',
      'Database deleted by request of the user',
      'The operation is insecure',
      // Firebase errors from browser extensions
      /^FirebaseError: Installations/,
      // Service worker errors in restricted contexts
      'newestWorker is null',
      'Cannot update a null/nonexistent service worker registration',
      'invalid origin',
      // Generic SW registration rejections (old browsers, restricted contexts)
      /Failed to (?:register|update) a ServiceWorker/,
      'Script https://divine.video/sw.js load failed',
      'Service Worker script execution timed out',
      // IDB internal errors (browser-level, not actionable)
      'An internal error was encountered in the Indexed Database server',
      'Attempt to delete range from database without an in-progress transaction',
      "The transaction is inactive or finished",
      // Cross-origin frame access (browser extension iframes)
      "Blocked a frame with origin",
      // Android WebView Java bridge errors
      'Java bridge method invocation error',
      // Browser user-script bridge errors
      'feature named `performanceMetrics` was not found',
      /^feature named `pageContext` was not found$/,
      // WebKit / iOS Chrome / browser extension DOM & script noise
      'The object can not be found here.',
      "Can't find variable: EmptyRanges",
      /^\[ImageFilter\]: Failed to load image:/,
      'ObjectMultiplex',
      'ucConfig is not defined',
      '[Banished ClickHijack]',
      'Failed to get ServiceWorkerRegistration objects: The document is in an invalid state',
      // Third-party headless scrapers (e.g. Quillbot) shim window.WebSocket with a
      // constructor that throws this message from an anonymous script frame.
      'Blocked by scraper security policy',
    ],

    // Don't send PII
    beforeSend(event, hint) {
      // The original import error records the outcome of these handled probes.
      if (event.request?.method === 'GET'
        && (event.request.url === RECOVERY_PROBE_PATH || event.request.url === window.location.origin + RECOVERY_PROBE_PATH)
        && event.exception?.values?.some(value => value.mechanism?.type === 'auto.http.client.fetch')) {
        return null;
      }
      if (shouldDropHandledKeyExportHttpClientEvent(event)) {
        return null;
      }

      if (shouldDropHandledServiceHttpClientEvent(event)) {
        return null;
      }

      const removal = getLightningAddressRemovalHttpClientDetails(event);
      if (removal) {
        const { request, statusCode } = removal;
        const report = {
          type: event.type,
          event_id: event.event_id,
          timestamp: event.timestamp,
          environment: event.environment,
          release: event.release,
          platform: event.platform,
          level: 'error' as const,
          message: statusCode === null ? 'Lightning address removal failed' : `HTTP Client Error with status code: ${statusCode}`,
          request,
          contexts: statusCode === null ? undefined : { response: { status_code: statusCode } },
          fingerprint: getHttpClientEventFingerprint(event) ?? undefined,
        };
        lightningRemovalReports.add(report);
        return report;
      }

      if (shouldDropHandledMediaHttpClientEvent(event)) {
        return null;
      }

      // Funnelcake REST failures are reported once as FunnelcakeFallbackError;
      // drop the duplicate raw HTTP Client Error (#459)
      if (shouldDropFunnelcakeHttpClientEvent(event)) {
        return null;
      }

      if (shouldDropThirdPartyNip05HttpClientEvent(event)) {
        return null;
      }

      if (shouldDropBenignSubtitleVttEvent(event)) {
        return null;
      }

      if (!event.fingerprint || event.fingerprint.length === 0) {
        const httpClientFingerprint = getHttpClientEventFingerprint(event);
        if (httpClientFingerprint) {
          event.fingerprint = httpClientFingerprint;
        } else {
          const aggregateFingerprint = getAggregateErrorFingerprint(event);
          if (aggregateFingerprint) {
            event.fingerprint = aggregateFingerprint;
          }
        }
      }

      // Scrub any potential PII from the event
      if (event.user) {
        // Only keep anonymized user ID (pubkey is already pseudonymous)
        delete event.user.email;
        delete event.user.ip_address;
      }
      const original = hint?.originalException;
      if (isModuleLoadFailure(original)) {
        deferModuleReport(event, getRecoveryOutcome(original));
      }
      return scrubSignInCode(event);
    },
  });

  console.log('[Sentry] Initialized');
}

/**
 * Set the current user for Sentry (use pubkey, not personal info)
 */
export function setSentryUser(pubkey: string | null) {
  if (pubkey) {
    Sentry.setUser({ id: pubkey });
  } else {
    Sentry.setUser(null);
  }
}

/**
 * Capture an exception manually
 */
export function captureException(error: Error, context?: Record<string, unknown>) {
  Sentry.captureException(error, {
    extra: context,
  });
}

export interface CaptureNonFatalErrorOptions {
  fingerprint?: string[];
}

/**
 * Capture a warning-level non-fatal exception manually
 */
export function captureNonFatalError(
  error: Error,
  context?: Record<string, unknown>,
  options?: CaptureNonFatalErrorOptions,
) {
  Sentry.withScope((scope) => {
    scope.setLevel('warning');
    scope.setTag('error_type', 'non_fatal');
    if (context) {
      scope.setExtras(context);
    }
    if (options?.fingerprint && options.fingerprint.length > 0) {
      scope.setFingerprint(options.fingerprint);
    }
    Sentry.captureException(error);
  });
}

/**
 * Add breadcrumb for debugging context
 */
export function addBreadcrumb(
  message: string,
  category: 'navigation' | 'user' | 'video' | 'api' | 'nostr',
  data?: Record<string, unknown>
) {
  Sentry.addBreadcrumb({
    message,
    category,
    data,
    level: 'info',
  });
}

// Re-export Sentry for direct usage (e.g., ErrorBoundary)
export { Sentry };
