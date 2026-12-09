// ABOUTME: Tests for consent-gated loading of the Firebase SDKs and the queue that covers the load
// ABOUTME: Nothing may load or be sent before consent, and early events replay once the SDK is ready

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  imported: vi.fn(),
  initializeApp: vi.fn(() => ({})),
  logEvent: vi.fn(),
  setUserId: vi.fn(),
}));

const consent = vi.hoisted(() => ({
  listener: null as ((consented: boolean) => void) | null,
}));

vi.mock('firebase/app', () => {
  sdk.imported('firebase/app');
  return { initializeApp: sdk.initializeApp };
});

vi.mock('firebase/analytics', () => {
  sdk.imported('firebase/analytics');
  return {
    getAnalytics: vi.fn(() => ({})),
    logEvent: sdk.logEvent,
    setUserId: sdk.setUserId,
    setAnalyticsCollectionEnabled: vi.fn(),
  };
});

vi.mock('firebase/performance', () => {
  sdk.imported('firebase/performance');
  return { getPerformance: vi.fn(() => ({})), trace: vi.fn() };
});

vi.mock('./cookieConsent', () => ({
  onAnalyticsConsentChanged: (listener: (consented: boolean) => void) => {
    consent.listener = listener;
    return () => {};
  },
}));

async function loadAnalytics() {
  const mod = await import('./analytics');
  mod.initializeAnalytics();
  return mod;
}

function setConsent(consented: boolean) {
  if (!consent.listener) throw new Error('initializeAnalytics did not register a consent listener');
  consent.listener(consented);
}

async function settle() {
  await vi.dynamicImportSettled();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function loggedEventNames(): string[] {
  return sdk.logEvent.mock.calls.map((call) => call[1] as string);
}

describe('analytics consent gate', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    consent.listener = null;
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads no Firebase SDK and sends nothing before consent', async () => {
    const mod = await loadAnalytics();
    mod.trackEvent('before_consent');
    mod.setAnalyticsUserId('user-before-consent');
    await settle();

    expect(sdk.imported).not.toHaveBeenCalled();
    expect(sdk.initializeApp).not.toHaveBeenCalled();
    expect(sdk.logEvent).not.toHaveBeenCalled();
  });

  it('drops events tracked before consent instead of replaying them later', async () => {
    const mod = await loadAnalytics();
    mod.trackEvent('before_consent');
    setConsent(true);
    await settle();

    expect(sdk.initializeApp).toHaveBeenCalledTimes(1);
    expect(loggedEventNames()).not.toContain('before_consent');
  });

  it('replays events and the user id tracked while the SDK loads', async () => {
    const mod = await loadAnalytics();
    setConsent(true);
    mod.trackEvent('during_load', { step: 1 });
    mod.setAnalyticsUserId('user-1');
    await settle();

    expect(sdk.logEvent).toHaveBeenCalledWith(expect.anything(), 'during_load', { step: 1 });
    expect(sdk.setUserId).toHaveBeenCalledWith(expect.anything(), 'user-1');
  });

  it('keeps at most 50 events queued during the load', async () => {
    const mod = await loadAnalytics();
    setConsent(true);
    for (let i = 0; i < 60; i += 1) mod.trackEvent(`event_${i}`);
    await settle();

    expect(loggedEventNames()).toHaveLength(50);
    expect(loggedEventNames()[49]).toBe('event_49');
  });

  it('discards the queue and skips initialization when consent is revoked mid-load', async () => {
    const mod = await loadAnalytics();
    setConsent(true);
    mod.trackEvent('queued_then_revoked');
    mod.setAnalyticsUserId('user-revoked');
    setConsent(false);
    await settle();

    expect(sdk.initializeApp).not.toHaveBeenCalled();
    expect(sdk.logEvent).not.toHaveBeenCalled();
    expect(sdk.setUserId).not.toHaveBeenCalled();

    // Granting consent again must not resurrect what was queued under the earlier grant.
    setConsent(true);
    await settle();

    expect(sdk.initializeApp).toHaveBeenCalledTimes(1);
    expect(loggedEventNames()).not.toContain('queued_then_revoked');
    expect(sdk.setUserId).not.toHaveBeenCalledWith(expect.anything(), 'user-revoked');
  });
});
