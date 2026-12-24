// ABOUTME: Tests that the client and the circuit breaker agree on who holds the recovery probe
// ABOUTME: Uses the real breaker: a probe claimed for a request that is never sent must be given back

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkFunnelcakeAvailable, fetchBulkUsers, fetchUserProfile, fetchVideoStats } from './funnelcakeClient';
import { getFunnelcakeStatus, isFunnelcakeAvailable, recordFunnelcakeFailure, resetAllFunnelcakeCircuits } from './funnelcakeHealth';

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

  it.each([null, {}, { pubkey: 42 }, { pubkey: 'b'.repeat(64) }])('reopens on an unusable user row (%#)', async row => {
    expect(isFunnelcakeAvailable(API_URL)).toBe(true);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ users: [row], missing: [] }));
    await expect(fetchBulkUsers(API_URL, [PUBKEY])).rejects.toThrow('Invalid bulk users response');
    expect(getFunnelcakeStatus(API_URL).errorCount).toBe(4);
    expect(isFunnelcakeAvailable(API_URL)).toBe(false);
    vi.advanceTimersByTime(30_000);
    expect(isFunnelcakeAvailable(API_URL)).toBe(true);
  });

  it('is given back when the caller was cancelled before asking for a profile', async () => {
    expect(isFunnelcakeAvailable(API_URL)).toBe(true);
    await expect(fetchUserProfile(API_URL, PUBKEY, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });

    expect(isFunnelcakeAvailable(API_URL)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('is given back when the caller is cancelled before the request is sent', async () => {
    expect(isFunnelcakeAvailable(API_URL)).toBe(true);
    const controller = new AbortController();
    const request = fetchUserProfile(API_URL, PUBKEY, controller.signal);
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);

    expect(isFunnelcakeAvailable(API_URL)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps optional counters from opening or resetting the feed circuit', async () => {
    resetAllFunnelcakeCircuits();
    vi.mocked(fetch).mockRejectedValue(new DOMException('deadline', 'TimeoutError'));
    for (let i = 0; i < 3; i++) {
      await expect(fetchVideoStats(API_URL, PUBKEY)).rejects.toMatchObject({ isTimeout: true });
    }
    expect(getFunnelcakeStatus(API_URL).errorCount).toBe(0);
    recordFunnelcakeFailure(API_URL, 'feed timeout');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ views: 10 }));
    expect(await fetchVideoStats(API_URL, PUBKEY)).toMatchObject({ views: 10 });
    expect(getFunnelcakeStatus(API_URL).errorCount).toBe(1);
  });

  it('is not claimed by a check that sends nothing', async () => {
    await expect(checkFunnelcakeAvailable(API_URL)).resolves.toBe(true);
    expect(isFunnelcakeAvailable(API_URL)).toBe(true);
  });
});
