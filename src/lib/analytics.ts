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

type FirebaseAnalyticsModule = typeof import('firebase/analytics');
type FirebasePerformanceModule = typeof import('firebase/performance');

let app: FirebaseApp | null = null;
let analytics: Analytics | null = null;
let analyticsMod: FirebaseAnalyticsModule | null = null;
let firebasePerf: FirebasePerformance | null = null;
let performanceMod: FirebasePerformanceModule | null = null;
let analyticsEnabled = false;
let consentGranted = false;
let enablePromise: Promise<void> | null = null;
let errorHandlersSetUp = false;
let pendingUserId: string | null | undefined;
let pendingFirstPlaybackTime: number | undefined;

/**
 * Register the GDPR consent listener for Firebase Analytics and Performance.
 * Firebase modules are dynamically imported only after consent is granted.
 */
export function initializeAnalytics() {
  try {
    if (typeof window === 'undefined') return;

    // Hard block — never initialize Firebase or listen for consent under the
    // suppression flag. Firebase's auto-tracking + GTM bootstrap (page_view,
    // installations, remoteconfig) fire from initializeApp regardless of
    // consent state, so blocking only enableAnalytics is too late.
    if (isSuppressed()) {
      console.log('[Analytics] Suppressed by __DIVINE_ANALYTICS_DISABLED__');
      return;
    }

    console.log('[Analytics] Consent listener registered (Firebase deferred until consent)');

    onAnalyticsConsentChanged((consented) => {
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

async function enableAnalytics(): Promise<void> {
  if (isSuppressed() || analyticsEnabled) return;
  consentGranted = true;

  if (analytics && analyticsMod) {
    analyticsMod.setAnalyticsCollectionEnabled(analytics, true);
    analyticsEnabled = true;
    console.log('[Analytics] Firebase Analytics enabled (consent granted)');
    return;
  }

  if (enablePromise) {
    return enablePromise;
  }

  enablePromise = (async () => {
    try {
      const [appMod, nextAnalyticsMod, nextPerfMod] = await Promise.all([
        import('firebase/app'),
        import('firebase/analytics'),
        import('firebase/performance'),
      ]);

      // Consent may have been revoked or analytics suppressed while modules loaded.
      if (!consentGranted || isSuppressed()) {
        return;
      }

      if (!app) {
        app = appMod.initializeApp(firebaseConfig);
        console.log('[Analytics] Firebase App initialized');
      }

      analyticsMod = nextAnalyticsMod;
      performanceMod = nextPerfMod;
      analytics = analyticsMod.getAnalytics(app);
      analyticsMod.setAnalyticsCollectionEnabled(analytics, true);
      firebasePerf = performanceMod.getPerformance(app);
      analyticsEnabled = true;

      if (pendingUserId !== undefined) setAnalyticsUserId(pendingUserId);
      if (pendingFirstPlaybackTime !== undefined) logFirstVideoPlayback(pendingFirstPlaybackTime);

      console.log('[Analytics] Firebase Analytics enabled (consent granted)');
      console.log('[Performance] Firebase Performance Monitoring enabled');

      if (!errorHandlersSetUp) {
        setupErrorHandlers();
        errorHandlersSetUp = true;
      }
    } catch (error) {
      console.error('[Analytics] Failed to enable analytics:', error);
    } finally {
      pendingUserId = undefined;
      pendingFirstPlaybackTime = undefined;
      enablePromise = null;
    }
  })();

  return enablePromise;
}

function disableAnalytics() {
  consentGranted = false;
  pendingUserId = undefined;
  pendingFirstPlaybackTime = undefined;
  if (analytics && analyticsMod) {
    analyticsMod.setAnalyticsCollectionEnabled(analytics, false);
  }
  analyticsEnabled = false;
  console.log('[Analytics] Firebase Analytics disabled (consent revoked)');
}

/**
 * Log a custom analytics event
 */
export function trackEvent(eventName: string, params?: Record<string, unknown>) {
  if (isSuppressed() || !analytics || !analyticsMod || !analyticsEnabled) return;

  try {
    analyticsMod.logEvent(analytics, eventName, params);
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
  if (isSuppressed() || !analytics || !analyticsMod || !analyticsEnabled) return;

  try {
    analyticsMod.logEvent(analytics, 'error', {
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
  if (isSuppressed() || !analytics || !analyticsMod || !analyticsEnabled) return;

  try {
    analyticsMod.logEvent(analytics, 'exception', {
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
  if (consentGranted && enablePromise && !analyticsEnabled) {
    pendingUserId = userId;
    return;
  }
  if (!analytics || !analyticsMod || !analyticsEnabled) return;

  try {
    if (userId) {
      analyticsMod.setUserId(analytics, userId);
      debugLog('[Analytics] User ID set:', userId);
    } else {
      analyticsMod.setUserId(analytics, null);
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

  if (!isSuppressed() && consentGranted && enablePromise && !analyticsEnabled) {
    pendingFirstPlaybackTime = timeToFirstVideo;
    return;
  }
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
  if (isSuppressed() || !firebasePerf || !performanceMod || !analyticsEnabled) return null;

  try {
    const customTrace = performanceMod.trace(firebasePerf, traceName);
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
