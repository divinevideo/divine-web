// ABOUTME: Tests for analytics error-tracking console behavior (#459)
// ABOUTME: Ensures non-fatal tracking never emits warn/error console lines that Sentry re-captures

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SYNTHETIC_NSEC } from '@/test/secretKeyFixture';

const mockInitializeApp = vi.fn<(...args: unknown[]) => Record<string, never>>(() => ({}));
const mockGetAnalytics = vi.fn<(...args: unknown[]) => Record<string, never>>(() => ({}));
const mockLogEvent = vi.fn();
const mockSetUserId = vi.fn();
const mockSetAnalyticsCollectionEnabled = vi.fn();
const mockGetPerformance = vi.fn<(...args: unknown[]) => Record<string, never>>(() => ({}));
let consentCallback: ((consented: boolean) => void) | null = null;
let autoGrantConsent = true;

vi.mock('firebase/app', () => ({
  initializeApp: (...args: unknown[]) => mockInitializeApp(...args),
}));

vi.mock('firebase/analytics', () => ({
  getAnalytics: (...args: unknown[]) => mockGetAnalytics(...args),
  logEvent: (...args: unknown[]) => mockLogEvent(...args),
  setUserId: (...args: unknown[]) => mockSetUserId(...args),
  setAnalyticsCollectionEnabled: (...args: unknown[]) => mockSetAnalyticsCollectionEnabled(...args),
}));

vi.mock('firebase/performance', () => ({
  getPerformance: (...args: unknown[]) => mockGetPerformance(...args),
  trace: vi.fn(),
}));

vi.mock('./cookieConsent', () => ({
  onAnalyticsConsentChanged: (callback: (consented: boolean) => void) => {
    consentCallback = callback;
    if (autoGrantConsent) {
      callback(true);
    }
    return () => {
      if (consentCallback === callback) {
        consentCallback = null;
      }
    };
  },
}));

async function loadEnabledAnalytics() {
  autoGrantConsent = true;
  const mod = await import('./analytics');
  mod.initializeAnalytics();
  await vi.waitFor(() => {
    expect(mockSetAnalyticsCollectionEnabled).toHaveBeenCalledWith(expect.anything(), true);
  });
  return mod;
}

describe('lazy Firebase loading behind consent', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    consentCallback = null;
    autoGrantConsent = false;
  });

  it('defers Firebase initialization until analytics consent is granted', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const mod = await import('./analytics');

    mod.initializeAnalytics();

    expect(mockInitializeApp).not.toHaveBeenCalled();
    expect(mockGetAnalytics).not.toHaveBeenCalled();
    expect(mockGetPerformance).not.toHaveBeenCalled();

    consentCallback?.(true);

    await vi.waitFor(() => {
      expect(mockSetAnalyticsCollectionEnabled).toHaveBeenCalledWith(expect.anything(), true);
    });
    expect(mockInitializeApp).toHaveBeenCalledTimes(1);
    expect(mockGetAnalytics).toHaveBeenCalledTimes(1);
    expect(mockGetPerformance).toHaveBeenCalledTimes(1);

    mod.trackEvent('video_play', { id: 'abc' });
    expect(mockLogEvent).toHaveBeenCalledWith(expect.anything(), 'video_play', { id: 'abc' });

    log.mockRestore();
  });

  it('stops tracking events when consent is revoked', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const mod = await loadEnabledAnalytics();

    consentCallback?.(false);
    expect(mockSetAnalyticsCollectionEnabled).toHaveBeenCalledWith(expect.anything(), false);

    mockLogEvent.mockClear();
    mod.trackEvent('after_revoke', { foo: 'bar' });
    expect(mockLogEvent).not.toHaveBeenCalled();

    log.mockRestore();
  });

  it('preserves the first playback and latest identity while consented Firebase starts', async () => {
    const mod = await import('./analytics');
    mod.initializeAnalytics();
    consentCallback?.(true);

    mod.setAnalyticsUserId('first-user');
    mod.setAnalyticsUserId('current-user');
    mod.trackFirstVideoPlayback();
    mod.trackFirstVideoPlayback();

    expect(mockLogEvent).not.toHaveBeenCalled();
    expect(mockSetUserId).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mockLogEvent).toHaveBeenCalledTimes(1));
    expect(mockLogEvent).toHaveBeenCalledWith(expect.anything(), 'first_video_playback', {
      time_to_playback_ms: expect.any(Number),
      time_to_playback_seconds: expect.any(Number),
    });
    expect(mockSetUserId).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'current-user');
  });

  it('discards pending playback and identity if consent is revoked during startup', async () => {
    const mod = await import('./analytics');
    mod.initializeAnalytics();
    consentCallback?.(true);
    mod.setAnalyticsUserId('previous-user');
    mod.trackFirstVideoPlayback();
    consentCallback?.(false);
    consentCallback?.(true);

    await vi.waitFor(() => expect(mockSetAnalyticsCollectionEnabled).toHaveBeenCalledWith(expect.anything(), true));
    expect(mockLogEvent).not.toHaveBeenCalled();
    expect(mockSetUserId).not.toHaveBeenCalled();
  });
});

describe('trackNonFatalError console echo', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('still logs the exception event to Firebase', async () => {
    const mod = await loadEnabledAnalytics();

    mod.trackNonFatalError(new Error('Funnelcake fallback to WebSocket in useAuthor: HTTP 500'), {
      source: 'useAuthor',
    });

    expect(mockLogEvent).toHaveBeenCalledWith(
      expect.anything(),
      'exception',
      expect.objectContaining({
        description: 'Funnelcake fallback to WebSocket in useAuthor: HTTP 500',
        fatal: false,
        source: 'useAuthor',
      }),
    );
  });

  it('does not emit console.warn or console.error (Sentry captures those levels)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mod = await loadEnabledAnalytics();

    mod.trackNonFatalError(new Error('Funnelcake fallback'), { source: 'useAuthor' });

    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    warn.mockRestore();
    error.mockRestore();
  });

  it('never serializes context as [object Object]', async () => {
    const spies = (['debug', 'log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const mod = await loadEnabledAnalytics();

    mod.trackNonFatalError(new Error('Funnelcake fallback'), { source: 'useAuthor', reason: 'HTTP 500' });
    mod.trackError(new Error('boom'), { source: 'window.error' });

    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        expect(call.map(String).join(' ')).not.toContain('[object Object]');
      }
      spy.mockRestore();
    }
  });
});

describe('setAnalyticsUserId', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('uses the full public key for analytics and local diagnostics', async () => {
    const publicKey = '1'.repeat(64);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const mod = await loadEnabledAnalytics();

    mod.setAnalyticsUserId(publicKey);

    expect(mockSetUserId).toHaveBeenCalledWith(expect.anything(), publicKey);
    expect(log).toHaveBeenCalledWith('[Analytics] User ID set:', publicKey);
    expect(log).not.toHaveBeenCalledWith('[Analytics] User ID set:', expect.stringContaining('...'));
    log.mockRestore();
  });
});

describe('trackSearch', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('records an ordinary search term', async () => {
    const mod = await loadEnabledAnalytics();

    mod.trackSearch('funny cats', 'all', 3);

    expect(mockLogEvent).toHaveBeenCalledWith(
      expect.anything(),
      'search',
      expect.objectContaining({ search_term: 'funny cats' }),
    );
  });

  it('records nothing for a search that looks like a secret key', async () => {
    const mod = await loadEnabledAnalytics();

    mod.trackSearch(`cats ${SYNTHETIC_NSEC}`, 'all', 0);

    expect(mockLogEvent).not.toHaveBeenCalledWith(expect.anything(), 'search', expect.anything());
    expect(JSON.stringify(mockLogEvent.mock.calls).toLowerCase()).not.toContain('nsec1');
  });
});
