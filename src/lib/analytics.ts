// ABOUTME: Firebase Analytics and Performance Monitoring integration
// ABOUTME: Provides functions for logging analytics events, errors, and performance metrics

import type { FirebaseApp } from 'firebase/app';
import type { Analytics } from 'firebase/analytics';
import type { FirebasePerformance, PerformanceTrace } from 'firebase/performance';

import { debugLog } from '@/lib/debug';
import { looksLikeSecretKey } from '@/lib/searchUtils';

import { onAnalyticsConsentChanged } from './cookieConsent';

// Sim-suppression hard block. Set by divine-brain's virtual-persona
// PR runner via Stagehand `page.addInitScript` BEFORE any document is
// parsed, so this runs before initializeApp ever fires. Without this,
// Firebase auto-tracking (via GTM) emits `page_view` to G-FTDHC8JHYF
// even before the GDPR consent listener gets a chance — verified
// empirically via divine-brain/sim/experiments/smoke-one-persona.ts
// on 2026-05-08 (2 first-visit sessions polluted prod GA4 in a 32s
// headless scroll). In production the flag is set only by
// stripSignInCode, when it removes a sign-in code, and it stays set until
// the page is reloaded or left.
function isSuppressed(): boolean {
  if (typeof window === 'undefined') return false;
  return !!(window as unknown as { __DIVINE_ANALYTICS_DISABLED__?: boolean })
    .__DIVINE_ANALYTICS_DISABLED__;
}

const firebaseConfig = {
  apiKey: "AIzaSyDiq-KGmtI9wHNxSkL-QT4HzRckdS_0vQw",
  authDomain: "divine-web-e8688.firebaseapp.com",
  projectId: "divine-web-e8688",
  storageBucket: "divine-web-e8688.firebasestorage.app",
  messagingSenderId: "799047826829",
  appId: "1:799047826829:web:be117a5ff8973ccdeed1c4",
  measurementId: "G-FTDHC8JHYF"
};

interface FirebaseAnalyticsRuntime {
  logEvent: typeof import('firebase/analytics').logEvent;
  setUserId: typeof import('firebase/analytics').setUserId;
  setAnalyticsCollectionEnabled: typeof import('firebase/analytics').setAnalyticsCollectionEnabled;
  trace: typeof import('firebase/performance').trace;
}

const MAX_PENDING_EVENTS = 50;

let app: FirebaseApp | null = null;
let analytics: Analytics | null = null;
let firebasePerf: FirebasePerformance | null = null;
let runtime: FirebaseAnalyticsRuntime | null = null;
let analyticsEnabled = false;
let consentGranted = false;
let errorHandlersRegistered = false;
let loadingFirebasePromise: Promise<void> | null = null;
// What was tracked while the SDKs load. Firebase applies a user id to whatever it sends
// next, not to each event, so the queue only ever holds events for one account: a user id
// change during the load drops the events queued before it (see setAnalyticsUserId).
let pendingUserId: string | null | undefined = undefined;
// The user id most recently reported by the app, whatever the consent or load state.
let knownUserId: string | null | undefined = undefined;
const pendingEvents: Array<{ eventName: string; params?: Record<string, unknown> }> = [];

function clearPending(): void {
  pendingEvents.length = 0;
  pendingUserId = undefined;
}

type FirebaseModules = [
  typeof import('firebase/app'),
  typeof import('firebase/analytics'),
  typeof import('firebase/performance'),
];

/** Initialize the app, analytics and performance from the loaded SDK modules and turn collection on. */
function startFirebase([firebaseAppMod, firebaseAnalyticsMod, firebasePerfMod]: FirebaseModules): void {
  if (!app) {
    app = firebaseAppMod.initializeApp(firebaseConfig);
    console.log('[Analytics] Firebase App initialized');
  }

  runtime = {
    logEvent: firebaseAnalyticsMod.logEvent,
    setUserId: firebaseAnalyticsMod.setUserId,
    setAnalyticsCollectionEnabled: firebaseAnalyticsMod.setAnalyticsCollectionEnabled,
    trace: firebasePerfMod.trace,
  };

  if (!analytics) {
    analytics = firebaseAnalyticsMod.getAnalytics(app);
  }
  runtime.setAnalyticsCollectionEnabled(analytics, true);
  if (!firebasePerf) {
    firebasePerf = firebasePerfMod.getPerformance(app);
  }
  analyticsEnabled = true;

  console.log('[Analytics] Firebase Analytics enabled (consent granted)');
  console.log('[Performance] Firebase Performance Monitoring enabled');

  if (!errorHandlersRegistered) {
    errorHandlersRegistered = true;
    setupErrorHandlers();
  }
}

/** Send the user id, then the events tracked for it while the SDKs were loading. */
function replayPendingAnalytics(): void {
  if (pendingUserId !== undefined) {
    const queuedUserId = pendingUserId;
    pendingUserId = undefined;
    setAnalyticsUserId(queuedUserId);
  }

  while (pendingEvents.length > 0 && analytics && runtime && analyticsEnabled) {
    const next = pendingEvents.shift();
    if (!next) continue;
    try {
      runtime.logEvent(analytics, next.eventName, next.params);
    } catch (error) {
      console.error('[Analytics] Failed to replay queued event:', next.eventName, error);
    }
  }
}

/** True while consent is granted and the SDKs are loading: the only window the queue covers. */
function isLoadPending(): boolean {
  return consentGranted && loadingFirebasePromise !== null;
}

/** Load the Firebase SDKs once consent is granted, then start them and replay the queue. */
function loadFirebaseAndEnable(): Promise<void> {
  if (loadingFirebasePromise) return loadingFirebasePromise;

  loadingFirebasePromise = Promise.all([
    import('firebase/app'),
    import('firebase/analytics'),
    import('firebase/performance'),
  ])
    .then((modules) => {
      if (isSuppressed() || !consentGranted) return;
      startFirebase(modules);
      replayPendingAnalytics();
    })
    .catch((error) => {
      // Nothing will send what was queued for this load; a later consent grant loads afresh.
      clearPending();
      console.error('[Analytics] Failed to enable analytics:', error);
    })
    .finally(() => {
      loadingFirebasePromise = null;
    });

  return loadingFirebasePromise;
}

/**
 * Register the GDPR consent listener for Firebase Analytics and Performance.
 * Firebase SDKs are dynamically imported only after GDPR consent is granted.
 */
export function initializeAnalytics() {
  try {
    if (typeof window === 'undefined') return;

    // Hard block — never load, initialize Firebase, or listen for consent under the
    // suppression flag. Firebase's auto-tracking + GTM bootstrap (page_view,
    // installations, remoteconfig) fire from initializeApp regardless of
    // consent state, so blocking only enableAnalytics is too late.
    if (isSuppressed()) {
      console.log('[Analytics] Suppressed by __DIVINE_ANALYTICS_DISABLED__');
      return;
    }

    console.log('[Analytics] Consent listener registered (Firebase deferred until consent)');

    onAnalyticsConsentChanged((consented) => {
      consentGranted = consented;
      if (consented) {
        void enableAnalytics();
      } else {
        disableAnalytics();
      }
    });
  } catch (error) {
    console.error('[Analytics] Failed to initialize Firebase:', error);
  }
}

function enableAnalytics() {
  if (isSuppressed() || analyticsEnabled) return;

  if (analytics && runtime) {
    try {
      runtime.setAnalyticsCollectionEnabled(analytics, true);
      analyticsEnabled = true;
      console.log('[Analytics] Firebase Analytics enabled (consent granted)');
    } catch (error) {
      console.error('[Analytics] Failed to enable analytics:', error);
    }
    return;
  }

  void loadFirebaseAndEnable();
}

function disableAnalytics() {
  clearPending();
  if (analytics && runtime) {
    runtime.setAnalyticsCollectionEnabled(analytics, false);
  }
  analyticsEnabled = false;
  console.log('[Analytics] Firebase Analytics disabled (consent revoked)');
}

/**
 * Log a custom analytics event
 */
export function trackEvent(eventName: string, params?: Record<string, unknown>) {
  if (isSuppressed()) return;
  if (!analytics || !runtime || !analyticsEnabled) {
    if (isLoadPending() && pendingEvents.length < MAX_PENDING_EVENTS) {
      pendingEvents.push({ eventName, params });
    }
    return;
  }

  try {
    runtime.logEvent(analytics, eventName, params);
    console.log('[Analytics] Event tracked:', eventName, params);
  } catch (error) {
    console.error('[Analytics] Failed to track event:', error);
  }
}

/**
 * Serialize tracking context for console output — objects passed straight to
 * console end up as "[object Object]" in Sentry's console capture (#459)
 */
function serializeContext(context?: Record<string, unknown>): string {
  if (!context) return '';

  try {
    return JSON.stringify(context);
  } catch {
    return '[unserializable context]';
  }
}

/**
 * Log an error event
 */
export function trackError(error: Error, context?: Record<string, unknown>) {
  if (isSuppressed() || !analytics || !runtime || !analyticsEnabled) return;

  try {
    runtime.logEvent(analytics, 'error', {
      error_message: error.message,
      error_stack: error.stack,
      error_name: error.name,
      ...context,
    });
    console.error('[Analytics] Error tracked:', error.message, serializeContext(context));
  } catch (err) {
    console.error('[Analytics] Failed to track error:', err);
  }
}

/**
 * Log a non-fatal exception event for correlation with Sentry issues.
 * Logs at debug level: Sentry's captureConsoleIntegration captures warn/error,
 * and this echo must not become a second Sentry event for the same incident (#459).
 */
export function trackNonFatalError(error: Error, context?: Record<string, unknown>) {
  if (isSuppressed() || !analytics || !runtime || !analyticsEnabled) return;

  try {
    runtime.logEvent(analytics, 'exception', {
      description: error.message,
      fatal: false,
      error_name: error.name,
      error_stack: error.stack,
      ...context,
    });
    console.debug('[Analytics] Non-fatal error tracked:', error.message, serializeContext(context));
  } catch (err) {
    console.error('[Analytics] Failed to track non-fatal error:', err);
  }
}

/**
 * Set the current user ID for analytics
 */
export function setAnalyticsUserId(userId: string | null) {
  if (isSuppressed()) return;
  const previousUserId = knownUserId;
  knownUserId = userId;
  if (!analytics || !runtime || !analyticsEnabled) {
    if (isLoadPending()) {
      // Another account (or a sign-out) replaces the one the queued events were tracked
      // under: they must not be sent under the new user id, and Firebase can't attach the
      // old id to them.
      if (previousUserId !== undefined && previousUserId !== userId) {
        pendingEvents.length = 0;
      }
      pendingUserId = userId;
    }
    return;
  }

  try {
    if (userId) {
      runtime.setUserId(analytics, userId);
      debugLog('[Analytics] User ID set:', userId);
    } else {
      runtime.setUserId(analytics, null);
      console.log('[Analytics] User ID cleared');
    }
  } catch (error) {
    console.error('[Analytics] Failed to set user ID:', error);
  }
}

/**
 * Set up global error handlers to catch unhandled errors
 */
function setupErrorHandlers() {
  // Catch unhandled errors
  window.addEventListener('error', (event) => {
    trackError(event.error || new Error(event.message), {
      source: 'window.error',
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
    });
  });

  // Catch unhandled promise rejections
  window.addEventListener('unhandledrejection', (event) => {
    trackError(
      event.reason instanceof Error ? event.reason : new Error(String(event.reason)),
      {
        source: 'unhandledrejection',
      }
    );
  });

  console.log('[Analytics] Global error handlers set up');
}

/**
 * Track page view
 */
export function trackPageView(pagePath: string, pageTitle?: string) {
  trackEvent('page_view', {
    page_path: pagePath,
    page_title: pageTitle,
  });
}

/**
 * Track video interaction
 */
export function trackVideoEvent(action: 'play' | 'pause' | 'like' | 'repost' | 'comment', videoId: string) {
  trackEvent('video_interaction', {
    action,
    video_id: videoId,
  });
}

/**
 * Track user interaction
 */
export function trackUserAction(action: string, metadata?: Record<string, unknown>) {
  trackEvent('user_action', {
    action,
    ...metadata,
  });
}

/**
 * Track search query (debounced - call this after user stops typing)
 */
export function trackSearch(query: string, filter?: string, resultCount?: number) {
  if (!query.trim() || looksLikeSecretKey(query)) return;

  trackEvent('search', {
    search_term: query.trim(),
    filter: filter || 'all',
    result_count: resultCount,
  });
}

// Track time to first video playback
let firstVideoPlaybackTracked = false;
const _pageLoadTime = typeof performance !== 'undefined' ? performance.timeOrigin : Date.now();

/**
 * Track time from page load to first video playback
 * Call this when the first video starts playing
 */
export function trackFirstVideoPlayback() {
  if (firstVideoPlaybackTracked) return;
  firstVideoPlaybackTracked = true;

  const timeToFirstVideo = Math.round(window.performance.now());
  logFirstVideoPlayback(timeToFirstVideo);
}

function logFirstVideoPlayback(timeToFirstVideo: number) {
  trackEvent('first_video_playback', {
    time_to_playback_ms: timeToFirstVideo,
    time_to_playback_seconds: Math.round(timeToFirstVideo / 100) / 10, // 1 decimal place
  });

  console.log(`[Analytics] First video playback: ${timeToFirstVideo}ms from page load`);
}

// ============================================================================
// Firebase Performance Monitoring - Custom Traces
// ============================================================================

/**
 * Start a custom performance trace
 * @returns A trace object with stop() method, or null if performance not initialized
 */
export function startTrace(traceName: string): PerformanceTrace | null {
  if (isSuppressed() || !firebasePerf || !runtime || !analyticsEnabled) return null;

  try {
    const customTrace = runtime.trace(firebasePerf, traceName);
    customTrace.start();
    return customTrace;
  } catch (error) {
    console.error('[Performance] Failed to start trace:', error);
    return null;
  }
}

/**
 * Measure an async operation's performance
 * @example
 * const result = await measureAsync('fetch_video_feed', async () => {
 *   return await fetchVideos();
 * });
 */
export async function measureAsync<T>(
  traceName: string,
  operation: () => Promise<T>,
  attributes?: Record<string, string>
): Promise<T> {
  const customTrace = startTrace(traceName);

  if (attributes && customTrace) {
    Object.entries(attributes).forEach(([key, value]) => {
      customTrace.putAttribute(key, value);
    });
  }

  try {
    const result = await operation();
    if (customTrace) {
      customTrace.putAttribute('status', 'success');
      customTrace.stop();
    }
    return result;
  } catch (error) {
    if (customTrace) {
      customTrace.putAttribute('status', 'error');
      customTrace.putAttribute('error_type', error instanceof Error ? error.name : 'unknown');
      customTrace.stop();
    }
    throw error;
  }
}

/**
 * Track a metric within a trace
 */
export function incrementMetric(customTrace: PerformanceTrace | null, metricName: string, value = 1) {
  if (!customTrace) return;

  try {
    customTrace.incrementMetric(metricName, value);
  } catch (error) {
    console.error('[Performance] Failed to increment metric:', error);
  }
}
