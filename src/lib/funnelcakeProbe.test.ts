// ABOUTME: Tests that the client and the circuit breaker agree on who holds the recovery probe
// ABOUTME: Uses the real breaker: a probe claimed for a request that is never sent must be given back

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkFunnelcakeAvailable, fetchUserProfile } from './funnelcakeClient';
import { isFunnelcakeAvailable, recordFunnelcakeFailure, resetAllFunnelcakeCircuits } from './funnelcakeHealth';

vi.mock('./debug', () => ({ debugLog: vi.fn(), debugError: vi.fn() }));

const API_URL = 'https://api.example';
const PUBKEY = 'a'.repeat(64);

describe('recovery probe', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    global.fetch = vi.fn();
    for (let i = 0; i < 3; i += 1) recordFunnelcakeFailure(API_URL, 'down');
    vi.advanceTimersByTime(30_000);
  });

  afterEach(() => {
    resetAllFunnelcakeCircuits();
    vi.useRealTimers();
  });

  // Callers gate a profile request on the users class, the class it answers to
  it('is given back when the caller was cancelled before asking for a profile', async () => {
    expect(isFunnelcakeAvailable(API_URL, 'users')).toBe(true);
    await expect(fetchUserProfile(API_URL, PUBKEY, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });

    expect(isFunnelcakeAvailable(API_URL, 'users')).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('is given back when the caller is cancelled before the request is sent', async () => {
    expect(isFunnelcakeAvailable(API_URL, 'users')).toBe(true);
    const controller = new AbortController();
    const request = fetchUserProfile(API_URL, PUBKEY, controller.signal);
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);

    expect(isFunnelcakeAvailable(API_URL, 'users')).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('is not claimed by a check that sends nothing', async () => {
    await expect(checkFunnelcakeAvailable(API_URL)).resolves.toBe(true);
    expect(isFunnelcakeAvailable(API_URL)).toBe(true);
  });
});
