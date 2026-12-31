// ABOUTME: First-party analytics consent state backed by localStorage
// ABOUTME: Gates Firebase Analytics behind explicit user consent without third-party scripts

type ConsentCallback = (consented: boolean) => void;

const STORAGE_KEY = 'divine_analytics_consent';

let analyticsConsented: boolean | null = null;
const listeners: ConsentCallback[] = [];
let initialized = false;

/**
 * Register a callback for when analytics consent changes.
 * Fires immediately if consent state is already known (return visitor).
 */
export function onAnalyticsConsentChanged(callback: ConsentCallback): () => void {
  listeners.push(callback);

  if (analyticsConsented !== null) {
    callback(analyticsConsented);
  }

  return () => {
    const index = listeners.indexOf(callback);
    if (index >= 0) {
      listeners.splice(index, 1);
    }
  };
}

/** Current analytics consent state. null = not yet determined. */
export function getAnalyticsConsent(): boolean | null {
  return analyticsConsented;
}

/**
 * Persist and broadcast an explicit user analytics consent choice.
 */
export function setAnalyticsConsent(consented: boolean): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, consented ? 'granted' : 'denied');
    } catch {
      // Ignore storage errors (private browsing / restricted storage)
    }
  }
  updateConsent(consented);
}

/**
 * Load any previously stored first-party analytics consent choice.
 * Defaults to null when no prior choice is stored.
 */
export function initCookieConsent(): void {
  if (typeof window === 'undefined') return;
  if (initialized) return;
  initialized = true;

  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'granted') updateConsent(true);
    else if (saved === 'denied') updateConsent(false);
  } catch {
    // Ignore storage errors
  }
}

function updateConsent(consented: boolean): void {
  const changed = analyticsConsented !== consented;
  analyticsConsented = consented;

  if (changed) {
    for (const listener of listeners) {
      try {
        listener(consented);
      } catch (err) {
        console.error('[CookieConsent] Listener error:', err);
      }
    }
  }
}

/** Reset module state (for tests only). */
export function _resetForTesting(): void {
  analyticsConsented = null;
  listeners.length = 0;
  initialized = false;
}
