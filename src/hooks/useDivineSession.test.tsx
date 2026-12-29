import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDivineSession } from './useDivineSession';

const { mockMsUntilRenewal, mockRefreshDivineSession, mockSetJwtCookie } = vi.hoisted(() => ({
  mockMsUntilRenewal: vi.fn<() => number | null>(),
  mockRefreshDivineSession: vi.fn<() => Promise<string | null>>(),
  mockSetJwtCookie: vi.fn(),
}));

vi.mock('@/lib/crossSubdomainAuth', () => ({ setJwtCookie: mockSetJwtCookie }));

vi.mock('@/lib/divineLogin', () => ({
  RENEWAL_WAIT_MS: 10_000,
  msUntilDivineRenewal: mockMsUntilRenewal,
  refreshDivineSession: mockRefreshDivineSession,
}));

function encodeBase64Url(value: string): string {
  return btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

function createToken(expiresAtSeconds: number): string {
  const header = encodeBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = encodeBase64Url(JSON.stringify({ exp: expiresAtSeconds, sub: 'user-123' }));
  return `${header}.${payload}.signature`;
}

describe('useDivineSession', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
      clear: () => {
        data.clear();
      },
    };

    vi.stubGlobal('localStorage', storage);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mockRefreshDivineSession.mockReset();
    mockRefreshDivineSession.mockResolvedValue(null);
    mockMsUntilRenewal.mockReset();
    mockMsUntilRenewal.mockReturnValue(null);
    mockSetJwtCookie.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps an oauth session even when no email is available', async () => {
    const token = createToken(Math.floor(Date.now() / 1000) + 3600);
    const { result } = renderHook(() => useDivineSession());

    act(() => {
      result.current.saveSession(token, null, false);
    });

    await waitFor(() => {
      expect(result.current.session?.token).toBe(token);
    });

    expect(result.current.session?.email).toBeUndefined();
    expect(result.current.getValidToken()).toBe(token);
  });

  it.each([
    ['missing', null],
    ['saved as null', 'null'],
    ['the text "undefined"', 'undefined'],
  ])('has a session whenever it has a valid token, also when the start time is %s', (_name, savedStart) => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const token = createToken(expiresAt);
    localStorage.setItem('keycast_jwt_token', JSON.stringify(token));
    localStorage.setItem('keycast_jwt_expiration', JSON.stringify(expiresAt * 1000));
    if (savedStart !== null) localStorage.setItem('keycast_session_start', savedStart);

    const { result } = renderHook(() => useDivineSession());

    expect(result.current.getValidToken()).toBe(token);
    expect(result.current.session).toMatchObject({ token, expiresAt: expiresAt * 1000 });
    expect(result.current.needsReauth).toBe(false);
  });

  it('keeps the session when another tab removes its start time', () => {
    const token = createToken(Math.floor(Date.now() / 1000) + 3600);
    const { result } = renderHook(() => useDivineSession());
    act(() => result.current.saveSession(token, null, false));

    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'keycast_session_start', newValue: null }));
    });

    expect(result.current.getValidToken()).toBe(token);
    expect(result.current.session?.token).toBe(token);
  });

  const renew = (hook: ReturnType<typeof useDivineSession>) => hook.refreshSession(createToken(4102444800));
  const addBunkerLink = (hook: ReturnType<typeof useDivineSession>) => hook.saveBunkerUrl('bunker://new');
  it.each([
    ['a renewed token', 'saved', renew],
    ['a renewed token', 'missing', renew],
    ['a bunker link', 'saved', addBunkerLink],
    ['a bunker link', 'missing', addBunkerLink],
  ])('shares %s with other subdomains when the start time is %s', (_name, start, change) => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    localStorage.setItem('keycast_jwt_token', '"saved-token"');
    localStorage.setItem('keycast_jwt_expiration', String(now + 3600_000));
    if (start === 'saved') localStorage.setItem('keycast_session_start', '1000');
    const { result } = renderHook(() => useDivineSession());

    act(() => change(result.current));

    expect(mockSetJwtCookie).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionStart: start === 'saved' ? 1000 : now }),
    );
  });

  it('syncs a saved session across hook instances in the same tab', async () => {
    const token = createToken(Math.floor(Date.now() / 1000) + 3600);
    const first = renderHook(() => useDivineSession());
    const second = renderHook(() => useDivineSession());

    act(() => {
      first.result.current.saveSession(token, null, false);
    });

    await waitFor(() => {
      expect(second.result.current.session?.token).toBe(token);
    });

    expect(second.result.current.getValidToken()).toBe(token);
  });

  it('proactively renews the access token before it expires', async () => {
    // expires in 30s — inside the 60s refresh lead, so refresh is attempted on mount
    const token = createToken(Math.floor(Date.now() / 1000) + 30);
    const renewed = createToken(Math.floor(Date.now() / 1000) + 3600);
    mockRefreshDivineSession.mockResolvedValue(renewed);

    const { result } = renderHook(() => useDivineSession());

    act(() => {
      result.current.saveSession(token, null, false);
    });

    await waitFor(() => {
      expect(result.current.session?.token).toBe(renewed);
    });
    expect(mockRefreshDivineSession).toHaveBeenCalled();
  });

  it('leaves the session unchanged when refresh is unavailable', async () => {
    const token = createToken(Math.floor(Date.now() / 1000) + 30);
    mockRefreshDivineSession.mockResolvedValue(null);

    const { result } = renderHook(() => useDivineSession());

    act(() => {
      result.current.saveSession(token, null, false);
    });

    await waitFor(() => {
      expect(result.current.session?.token).toBe(token);
    });
    // give the refresh microtask a chance to run, then confirm no change
    await act(async () => { await Promise.resolve(); });
    expect(result.current.session?.token).toBe(token);
  });

  it('re-attempts refresh when the tab becomes visible near expiry', async () => {
    // near expiry (inside the 60s lead): on-mount attempt fires once
    const token = createToken(Math.floor(Date.now() / 1000) + 30);
    const renewed = createToken(Math.floor(Date.now() / 1000) + 3600);
    // first (on-mount) attempt yields nothing; the visibility-triggered one renews
    mockRefreshDivineSession.mockResolvedValueOnce(null).mockResolvedValue(renewed);

    const { result } = renderHook(() => useDivineSession());

    act(() => {
      result.current.saveSession(token, null, false);
    });

    await waitFor(() => {
      expect(mockRefreshDivineSession).toHaveBeenCalled();
    });
    expect(result.current.session?.token).toBe(token); // first attempt was a no-op

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.session?.token).toBe(renewed);
    });
  });

  it('tries again by itself once a failed renewal has rested', async () => {
    const token = createToken(Math.floor(Date.now() / 1000) + 30);
    const renewed = createToken(Math.floor(Date.now() / 1000) + 3600);
    mockRefreshDivineSession.mockResolvedValueOnce(null).mockResolvedValue(renewed);
    mockMsUntilRenewal.mockReturnValue(60_000);
    vi.useFakeTimers();

    try {
      const { result } = renderHook(() => useDivineSession());
      act(() => result.current.saveSession(token, null, false));
      await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
      expect(mockRefreshDivineSession).toHaveBeenCalledTimes(1);

      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(result.current.session?.token).toBe(renewed);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tries again later when the login SDK still hands back the expired token', async () => {
    // With a fast device clock the page sees the expiry before the SDK does.
    const token = createToken(Math.floor(Date.now() / 1000) - 10);
    const renewed = createToken(Math.floor(Date.now() / 1000) + 3600);
    mockRefreshDivineSession.mockResolvedValue(token);
    mockMsUntilRenewal.mockReturnValue(0);
    vi.useFakeTimers();

    try {
      const { result } = renderHook(() => useDivineSession());
      act(() => result.current.saveSession(token, null, false));
      // Let the first answer settle, so the wait below starts from it
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
      expect(result.current.isRenewing).toBe(false);
      expect(mockRefreshDivineSession.mock.calls.length).toBeLessThanOrEqual(2);

      mockRefreshDivineSession.mockResolvedValue(renewed);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(result.current.session?.token).toBe(renewed);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not report a renewal for an expired session that cannot be renewed', async () => {
    const token = createToken(Math.floor(Date.now() / 1000) - 10);
    const { result } = renderHook(() => useDivineSession());

    act(() => result.current.saveSession(token, null, false));

    expect(result.current.session?.token).toBe(token);
    expect(result.current.isRenewing).toBe(false);
    await act(async () => { await Promise.resolve(); });
  });

  it('stops waiting for a renewal that gets no answer, but still takes a late one', async () => {
    vi.useFakeTimers();
    try {
      const token = createToken(Math.floor(Date.now() / 1000) - 10);
      const renewed = createToken(Math.floor(Date.now() / 1000) + 3600);
      let answer!: (token: string) => void;
      mockRefreshDivineSession.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      mockMsUntilRenewal.mockReturnValue(0);
      const { result } = renderHook(() => useDivineSession());
      act(() => result.current.saveSession(token, null, false));

      await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
      expect(result.current.isRenewing).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(result.current.isRenewing).toBe(false);

      await act(async () => answer(renewed));
      expect(result.current.session?.token).toBe(renewed);
    } finally {
      vi.useRealTimers();
    }
  });

  it('getValidToken returns null on expiry without destroying the stored session', async () => {
    const token = createToken(Math.floor(Date.now() / 1000) - 10); // already expired
    const { result } = renderHook(() => useDivineSession());

    act(() => {
      result.current.saveSession(token, null, false);
    });

    await waitFor(() => {
      expect(result.current.session?.token).toBe(token);
    });

    let returned: string | null = 'unset';
    await act(async () => {
      returned = result.current.getValidToken();
      await Promise.resolve();
    });
    expect(returned).toBeNull();
    // session is NOT cleared — a later refresh can still renew it
    expect(result.current.session?.token).toBe(token);
  });
});
