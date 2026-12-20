import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getSessionWithRefresh = vi.fn();
const useRealSdk = vi.hoisted(() => ({ value: false }));

vi.mock('@divinevideo/login', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@divinevideo/login')>();
  return {
    ...actual,
    createDivineClient: (config: Parameters<typeof actual.createDivineClient>[0]) => useRealSdk.value
      ? actual.createDivineClient(config)
      : { oauth: { getSession: () => null, getSessionWithRefresh }, createRpc: () => null },
  };
});

import { msUntilDivineRenewal, refreshDivineSession } from './divineLogin';

describe('refreshDivineSession', () => {
  beforeEach(() => {
    getSessionWithRefresh.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the refreshed access token', async () => {
    getSessionWithRefresh.mockResolvedValue({ bunkerUrl: 'bunker://x', accessToken: 'fresh-token', expiresAt: 123 });
    await expect(refreshDivineSession()).resolves.toBe('fresh-token');
  });

  it('returns null when there is no session / refresh failed', async () => {
    getSessionWithRefresh.mockResolvedValue(null);
    await expect(refreshDivineSession()).resolves.toBeNull();
  });

  it('returns null when the refreshed credentials have no access token', async () => {
    getSessionWithRefresh.mockResolvedValue({ bunkerUrl: 'bunker://x' });
    await expect(refreshDivineSession()).resolves.toBeNull();
  });

  it('singleflights concurrent calls into one refresh (the single-use token is consumed once)', async () => {
    // Resolve on a deferred so all parallel callers overlap in the in-flight window.
    let resolve!: (v: { accessToken: string }) => void;
    getSessionWithRefresh.mockReturnValue(new Promise((r) => { resolve = r; }));

    const calls = [
      refreshDivineSession(),
      refreshDivineSession(),
      refreshDivineSession(),
      refreshDivineSession(),
      refreshDivineSession(),
    ];
    resolve({ accessToken: 'fresh-token' });
    const results = await Promise.all(calls);

    // ~55 mounted useDivineSession instances must not each race the rotating
    // single-use refresh token — exactly one POST, shared by every caller.
    expect(getSessionWithRefresh).toHaveBeenCalledTimes(1);
    expect(results).toEqual(['fresh-token', 'fresh-token', 'fresh-token', 'fresh-token', 'fresh-token']);
  });

  it('clears the in-flight slot so a later renewal still refreshes', async () => {
    getSessionWithRefresh.mockResolvedValueOnce({ accessToken: 'token-1' });
    await expect(refreshDivineSession()).resolves.toBe('token-1');

    // A subsequent renewal (e.g. the next pre-expiry window) must hit the server again.
    getSessionWithRefresh.mockResolvedValueOnce({ accessToken: 'token-2' });
    await expect(refreshDivineSession()).resolves.toBe('token-2');
    expect(getSessionWithRefresh).toHaveBeenCalledTimes(2);
  });
});

describe('refreshDivineSession against the real SDK (#818)', () => {
  const data = new Map<string, string>();
  let sessionKey: string;

  const storedSession = (refreshToken: string, accessToken = 'old-token') => JSON.stringify({
    bunkerUrl: 'bunker://x', accessToken, refreshToken, expiresAt: Date.now() - 1000,
  });
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  beforeEach(() => {
    useRealSdk.value = true;
    data.clear();
    sessionKey = '';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {
      // Learn the SDK's private session key from the first read
      getItem: (key: string) => {
        sessionKey ||= key;
        return data.get(key) ?? null;
      },
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    });
  });

  afterEach(() => {
    useRealSdk.value = false;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function seedSession(refreshToken: string) {
    await refreshDivineSession(vi.fn());
    expect(sessionKey).not.toBe('');
    data.set(sessionKey, storedSession(refreshToken));
  }

  it.each([400, 401])('forgets the stored session when the refresh token is refused with %i', async (status) => {
    await seedSession('dead');
    const fetchMock = vi.fn().mockResolvedValue(reply(status, { error_description: 'Invalid or expired refresh token' }));

    await expect(refreshDivineSession(fetchMock)).resolves.toBeNull();
    expect(data.has(sessionKey)).toBe(false);

    // Nothing left to send, so the dead token is never posted again
    await expect(refreshDivineSession(fetchMock)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the refresh token through network failures and server errors, and spaces out retries', async () => {
    await seedSession('still-good');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const offline = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
      await expect(refreshDivineSession(offline)).resolves.toBeNull();
      await expect(refreshDivineSession(offline)).resolves.toBeNull();
      expect(offline).toHaveBeenCalledTimes(1);

      vi.setSystemTime(Date.now() + 60_000);
      await expect(refreshDivineSession(vi.fn().mockResolvedValue(reply(503, { error: 'down' })))).resolves.toBeNull();

      // Each failure in a row doubles the wait
      const tooEarly = vi.fn();
      vi.setSystemTime(Date.now() + 119_999);
      await expect(refreshDivineSession(tooEarly)).resolves.toBeNull();
      expect(tooEarly).not.toHaveBeenCalled();

      vi.setSystemTime(Date.now() + 1);
      await expect(refreshDivineSession(vi.fn().mockResolvedValue(reply(200, {
        bunker_url: 'bunker://x', access_token: 'renewed', refresh_token: 'next', expires_in: 3600,
      })))).resolves.toBe('renewed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says when the session can be renewed', async () => {
    await refreshDivineSession(vi.fn());
    expect(msUntilDivineRenewal()).toBeNull();

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await seedSession('timed');
      expect(msUntilDivineRenewal()).toBe(0);

      const failing = refreshDivineSession(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
      expect(msUntilDivineRenewal()).toBe(0);
      await failing;
      expect(msUntilDivineRenewal()).toBe(60_000);

      vi.setSystemTime(Date.now() + 60_000);
      expect(msUntilDivineRenewal()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not count an attempt that has nothing to send as a renewal', async () => {
    const withoutRefreshToken = refreshDivineSession(vi.fn());
    expect(msUntilDivineRenewal()).toBeNull();
    await withoutRefreshToken;

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await seedSession('resting');
      await refreshDivineSession(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
      const whileResting = refreshDivineSession(vi.fn());
      expect(msUntilDivineRenewal()).toBe(60_000);
      await whileResting;
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits at most ten minutes between attempts', async () => {
    await seedSession('long-outage');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const waits: Array<number | null> = [];
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await refreshDivineSession(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
        const wait = msUntilDivineRenewal();
        waits.push(wait);
        vi.setSystemTime(Date.now() + (wait ?? 0));
      }
      expect(waits).toEqual([60_000, 120_000, 240_000, 480_000, 600_000, 600_000]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('no longer counts on a renewal that has had no answer for ten seconds', async () => {
    await seedSession('hanging');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let fail!: (error: Error) => void;
      const hanging = refreshDivineSession(vi.fn().mockReturnValue(new Promise((_, reject) => { fail = reject; })));
      vi.setSystemTime(Date.now() + 9_999);
      expect(msUntilDivineRenewal()).toBe(0);
      vi.setSystemTime(Date.now() + 1);
      expect(msUntilDivineRenewal()).toBeNull();
      fail(new TypeError('Failed to fetch'));
      await hanging;
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets tabs take turns, so the second one uses the session the first one renewed', async () => {
    await seedSession('two-tabs');
    let queue: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, _options: LockOptions, run: () => Promise<unknown>) => {
          const turn = queue.then(run);
          queue = turn.catch(() => undefined);
          return turn;
        },
      },
    });
    vi.resetModules();
    const otherTab = await import('./divineLogin');
    const first = vi.fn().mockImplementation(async () => reply(200, {
      bunker_url: 'bunker://x', access_token: 'winner', refresh_token: 'rotated', expires_in: 3600,
    }));
    const second = vi.fn().mockImplementation(async () => reply(400, { error: 'invalid_grant' }));

    await expect(Promise.all([refreshDivineSession(first), otherTab.refreshDivineSession(second)]))
      .resolves.toEqual(['winner', 'winner']);
    expect(second).not.toHaveBeenCalled();
    expect(data.get(sessionKey)).toContain('rotated');
  });

  it('stops waiting for its turn after ten seconds when another tab is stuck', async () => {
    await seedSession('stuck-tab');
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, { signal }: LockOptions) => new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason));
        }),
      },
    });
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn().mockImplementation(async () => reply(200, {
        bunker_url: 'bunker://x', access_token: 'renewed', refresh_token: 'next', expires_in: 3600,
      }));
      const renewal = refreshDivineSession(fetchMock);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(fetchMock).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await expect(renewal).resolves.toBe('renewed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('renews a new sign-in at once even if the previous one is waiting to retry', async () => {
    await seedSession('first-sign-in');
    await refreshDivineSession(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    data.set(sessionKey, storedSession('second-sign-in'));
    await expect(refreshDivineSession(vi.fn().mockResolvedValue(reply(200, {
      bunker_url: 'bunker://x', access_token: 'renewed', refresh_token: 'next', expires_in: 3600,
    })))).resolves.toBe('renewed');
  });

  it('uses the session another tab renewed when it loses the refresh race', async () => {
    await seedSession('shared');
    const fetchMock = vi.fn().mockImplementation(async () => {
      data.set(sessionKey, storedSession('rotated', 'from-other-tab'));
      return reply(400, { error: 'invalid_grant' });
    });

    await expect(refreshDivineSession(fetchMock)).resolves.toBe('from-other-tab');
    expect(data.has(sessionKey)).toBe(true);
  });

  it('keeps the session another tab is renewing when this tab is refused first', async () => {
    await seedSession('raced');
    vi.resetModules();
    const otherTab = await import('./divineLogin');
    let answerOtherTab!: (response: Response) => void;
    const otherRenewal = otherTab.refreshDivineSession(
      vi.fn().mockReturnValue(new Promise<Response>((resolve) => { answerOtherTab = resolve; })),
    );

    await expect(refreshDivineSession(
      vi.fn().mockResolvedValue(reply(400, { error: 'invalid_grant' })),
    )).resolves.toBeNull();

    answerOtherTab(reply(200, {
      bunker_url: 'bunker://x', access_token: 'winner', refresh_token: 'rotated', expires_in: 3600,
    }));
    await expect(otherRenewal).resolves.toBe('winner');
    expect(data.get(sessionKey)).toContain('rotated');
  });
});
