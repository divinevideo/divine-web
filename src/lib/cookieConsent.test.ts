import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  initCookieConsent,
  setAnalyticsConsent,
  onAnalyticsConsentChanged,
  getAnalyticsConsent,
  _resetForTesting,
} from './cookieConsent';

describe('cookieConsent', () => {
  beforeEach(() => {
    _resetForTesting();
    window.localStorage.clear();
  });

  it('defaults to null consent when no prior choice is stored', () => {
    initCookieConsent();
    expect(getAnalyticsConsent()).toBeNull();
  });

  it('restores saved granted consent on init', () => {
    window.localStorage.setItem('divine_analytics_consent', 'granted');
    initCookieConsent();

    expect(getAnalyticsConsent()).toBe(true);
  });

  it('restores saved denied consent on init', () => {
    window.localStorage.setItem('divine_analytics_consent', 'denied');
    initCookieConsent();

    expect(getAnalyticsConsent()).toBe(false);
  });

  it('is idempotent - second init does not re-read or duplicate callbacks', () => {
    const callback = vi.fn();
    onAnalyticsConsentChanged(callback);

    window.localStorage.setItem('divine_analytics_consent', 'granted');
    initCookieConsent();
    initCookieConsent();

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(true);
  });

  it('fires callback and persists when consent is granted or denied', () => {
    initCookieConsent();

    const callback = vi.fn();
    onAnalyticsConsentChanged(callback);

    setAnalyticsConsent(true);
    expect(callback).toHaveBeenCalledWith(true);
    expect(getAnalyticsConsent()).toBe(true);
    expect(window.localStorage.getItem('divine_analytics_consent')).toBe('granted');

    setAnalyticsConsent(false);
    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenNthCalledWith(2, false);
    expect(getAnalyticsConsent()).toBe(false);
    expect(window.localStorage.getItem('divine_analytics_consent')).toBe('denied');
  });

  it('fires callback immediately if consent is already known', () => {
    initCookieConsent();
    setAnalyticsConsent(true);

    const callback = vi.fn();
    onAnalyticsConsentChanged(callback);

    expect(callback).toHaveBeenCalledWith(true);
  });

  it('does not fire callback when consent value is unchanged', () => {
    initCookieConsent();

    const callback = vi.fn();
    onAnalyticsConsentChanged(callback);

    setAnalyticsConsent(true);
    setAnalyticsConsent(true);

    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('notifies multiple listeners and isolates listener errors', () => {
    initCookieConsent();

    const errorCallback = vi.fn(() => { throw new Error('boom'); });
    const goodCallback = vi.fn();
    onAnalyticsConsentChanged(errorCallback);
    onAnalyticsConsentChanged(goodCallback);

    setAnalyticsConsent(true);

    expect(errorCallback).toHaveBeenCalled();
    expect(goodCallback).toHaveBeenCalledWith(true);
  });
});
