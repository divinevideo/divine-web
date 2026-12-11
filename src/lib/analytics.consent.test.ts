// ABOUTME: Tests for consent-gated loading of the Firebase SDKs and the queue that covers the load
// ABOUTME: Nothing may load or be sent before consent, and early events replay once the SDK is ready

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => {
  const mocks = {
    imported: vi.fn(),
    initializeApp: vi.fn(() => ({})),
    logEvent: vi.fn(),
    setUserId: vi.fn(),
  };
  const analyticsModule = () => {
    mocks.imported('firebase/analytics');
    return {
      getAnalytics: vi.fn(() => ({})),
      logEvent: mocks.logEvent,
      setUserId: mocks.setUserId,
      setAnalyticsCollectionEnabled: vi.fn(),
    };
  };
  return { ...mocks, analyticsModule };
});

const consent = vi.hoisted(() => ({
  listener: null as ((consented: boolean) => void) | null,
}));

vi.mock('firebase/app', () => {
  sdk.imported('firebase/app');
  return { initializeApp: sdk.initializeApp };
});

vi.mock('firebase/analytics', sdk.analyticsModule);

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
    sdk.logEvent.mockReset();
    consent.listener = null;
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.doMock('firebase/analytics', sdk.analyticsModule);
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

  it('drops events queued under an earlier account when the user id changes during the load', async () => {
    // Firebase applies a user id to whatever it sends next, not per event, so an event
    // queued under one account can't be replayed safely once another account signs in.
    const calls: string[] = [];
    sdk.logEvent.mockImplementation((_analytics: unknown, name: string) => { calls.push(`event:${name}`); });
    sdk.setUserId.mockImplementation((_analytics: unknown, id: string | null) => { calls.push(`user:${id}`); });
    const mod = await loadAnalytics();
    setConsent(true);
    mod.setAnalyticsUserId('user-a');
    mod.trackEvent('tracked_as_a');
    mod.setAnalyticsUserId('user-b');
    mod.trackEvent('tracked_as_b');
    await settle();

    expect(calls).toEqual(['user:user-b', 'event:tracked_as_b']);
  });

  it('drops events queued for an account identified before consent when another signs in mid-load', async () => {
    const mod = await loadAnalytics();
    mod.setAnalyticsUserId('user-a');
    setConsent(true);
    mod.trackEvent('tracked_as_a');
    mod.setAnalyticsUserId('user-b');
    mod.trackEvent('tracked_as_b');
    await settle();

    expect(loggedEventNames()).toEqual(['tracked_as_b']);
    expect(sdk.setUserId).toHaveBeenCalledWith(expect.anything(), 'user-b');
  });

  it('drops events queued under an account that signs out during the load', async () => {
    const mod = await loadAnalytics();
    setConsent(true);
    mod.setAnalyticsUserId('user-a');
    mod.trackEvent('tracked_as_a');
    mod.setAnalyticsUserId(null);
    mod.trackEvent('tracked_signed_out');
    await settle();

    expect(loggedEventNames()).toEqual(['tracked_signed_out']);
    expect(sdk.setUserId).toHaveBeenCalledWith(expect.anything(), null);
  });

  it('keeps at most 50 events queued during the load', async () => {
    const mod = await loadAnalytics();
    setConsent(true);
    for (let i = 0; i < 60; i += 1) mod.trackEvent(`event_${i}`);
    await settle();

    expect(loggedEventNames()).toHaveLength(50);
    expect(loggedEventNames()[49]).toBe('event_49');
  });

  it('keeps replaying the queue after one queued event fails to send', async () => {
    sdk.logEvent.mockImplementationOnce(() => { throw new Error('send failed'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const mod = await loadAnalytics();
    setConsent(true);
    mod.trackEvent('fails_to_send');
    mod.trackEvent('sent_after_failure');
    await settle();

    expect(loggedEventNames()).toEqual(['fails_to_send', 'sent_after_failure']);
  });

  it('drops the queue when the SDK fails to load instead of holding it for a later load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.doMock('firebase/analytics', () => {
      throw new TypeError('Failed to fetch dynamically imported module: https://divine.video/assets/index-abc123.js');
    });
    const mod = await loadAnalytics();
    setConsent(true);
    mod.trackEvent('queued_before_failure');
    mod.setAnalyticsUserId('user-before-failure');
    await settle();
    mod.trackEvent('tracked_after_failure');

    // The consent banner reports the same choice again later; this load succeeds.
    vi.doMock('firebase/analytics', sdk.analyticsModule);
    setConsent(true);
    await settle();

    expect(sdk.initializeApp).toHaveBeenCalledTimes(1);
    expect(loggedEventNames()).toEqual([]);
    expect(sdk.setUserId).not.toHaveBeenCalled();
  });

  it('discards the queue and skips initialization when consent is revoked mid-load', async () => {
    const mod = await loadAnalytics();
    setConsent(true);
    mod.trackEvent('queued_then_revoked');
    mod.setAnalyticsUserId('user-revoked');
    setConsent(false);
    // Still mid-load: tracked without consent, so it must never be sent.
    mod.trackEvent('tracked_while_revoked');
    await settle();

    expect(sdk.initializeApp).not.toHaveBeenCalled();
    expect(sdk.logEvent).not.toHaveBeenCalled();
    expect(sdk.setUserId).not.toHaveBeenCalled();

    // Granting consent again must not resurrect what was queued under the earlier grant.
    setConsent(true);
    await settle();

    expect(sdk.initializeApp).toHaveBeenCalledTimes(1);
    expect(loggedEventNames()).not.toContain('queued_then_revoked');
    expect(loggedEventNames()).not.toContain('tracked_while_revoked');
    expect(sdk.setUserId).not.toHaveBeenCalledWith(expect.anything(), 'user-revoked');
  });
});
