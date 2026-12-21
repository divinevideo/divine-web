// ABOUTME: Runs the session, account and minor-status hooks together when a token expired while the tab slept
// ABOUTME: Checks that the account on screen waits for the renewal and only gives way once that fails

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const HOSTED = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const HOUR_MS = 60 * 60 * 1000;

const { logins } = vi.hoisted(() => ({ logins: [] as Array<{ id: string; type: string; pubkey: string }> }));

vi.mock('@nostrify/react/login', () => ({ useNostrLogin: () => ({ logins }) }));
vi.mock('@/lib/nostrLogin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/nostrLogin')>()),
  createUserFromLogin: ({ pubkey }: { pubkey: string }) => ({ pubkey, method: 'nsec', signer: {} }),
  getSafeUserSigner: (user?: { signer?: unknown }) => user?.signer,
}));
vi.mock('@/hooks/useAuthor.ts', () => ({ useAuthor: () => ({ data: {} }) }));
vi.mock('@/lib/DivineJWTSigner', () => ({
  DivineJWTSigner: vi.fn(function () {
    return { getPublicKey: async () => HOSTED };
  }),
}));

import { refreshDivineSession } from '@/lib/divineLogin';
import { useCurrentUser } from './useCurrentUser';
import { useProtectedMinorStatus } from './useProtectedMinorStatus';

function hostedToken(expiresAt: number, nonce: string): string {
  const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
  return `${encode({ alg: 'none' })}.${encode({ aud: 'did:key:hosted', exp: expiresAt / 1000, nnc: nonce })}.sig`;
}

describe('waking a page whose hosted token expired', () => {
  const start = new Date('2026-01-01T00:00:00Z').getTime();
  let answerRenewal: (response: Response) => void;
  let failRenewal: (error: Error) => void;
  let renewals: number;
  let stored: Map<string, string>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    logins.length = 0;
    renewals = 0;
    failRenewal = () => {};

    const token = hostedToken(start + HOUR_MS, 'first');
    const data = new Map<string, string>([
      ['keycast_jwt_token', JSON.stringify(token)],
      ['keycast_jwt_expiration', JSON.stringify(start + HOUR_MS)],
      ['keycast_session_start', JSON.stringify(start)],
      ['divine_session', JSON.stringify({
        bunkerUrl: 'bunker://x', accessToken: token, refreshToken: `refresh-${Math.random()}`, expiresAt: start + HOUR_MS,
      })],
    ]);
    stored = data;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    });
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      if (!String(input).includes('/api/oauth/token')) {
        return Promise.resolve(new Response(JSON.stringify({ verified_minor: false }), { status: 200 }));
      }
      renewals += 1;
      return new Promise<Response>((resolve, reject) => {
        answerRenewal = resolve;
        failRenewal = reject;
      });
    }));
  });

  afterEach(async () => {
    // Renewals are shared by the whole page, so one left open would leak into the next test.
    await act(async () => failRenewal(new TypeError('Test ended')));
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function renderAccount() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seen: string[] = [];
    const hook = renderHook(() => {
      useProtectedMinorStatus();
      const { user, isAuthPending, isRenewingSession } = useCurrentUser();
      let state = 'signed out';
      if (user) state = user.pubkey === HOSTED ? 'hosted account' : 'other account';
      else if (isRenewingSession) state = 'renewing';
      else if (isAuthPending) state = 'signing in';
      if (seen[seen.length - 1] !== state) seen.push(state);
      return state;
    }, {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    return { ...hook, seen };
  }

  async function wakeAfterExpiry(event: 'focus' | 'visibilitychange') {
    vi.setSystemTime(start + 2 * HOUR_MS);
    await act(async () => {
      if (event === 'focus') window.dispatchEvent(new Event('focus'));
      else document.dispatchEvent(new Event('visibilitychange'));
    });
  }

  async function signInAndWake(event: 'focus' | 'visibilitychange') {
    const hook = renderAccount();
    await waitFor(() => expect(hook.result.current).toBe('hosted account'));
    hook.seen.length = 0;
    await wakeAfterExpiry(event);
    await waitFor(() => expect(renewals).toBe(1));
    return hook;
  }

  const renewedSession = () => new Response(JSON.stringify({
    access_token: hostedToken(start + 3 * HOUR_MS, 'second'),
    bunker_url: 'bunker://x',
    refresh_token: 'refresh-next',
    expires_in: 3600,
  }), { status: 200 });

  it.each([
    ['focus', 'without another login'],
    ['focus', 'with another saved login'],
    ['visibilitychange', 'without another login'],
    ['visibilitychange', 'with another saved login'],
  ] as const)('keeps waiting for the same account after %s, %s', async (event, other) => {
    if (other === 'with another saved login') logins.push({ id: 'other', type: 'nsec', pubkey: OTHER });
    const { result, seen } = await signInAndWake(event);
    expect(result.current).toBe('renewing');

    await act(async () => answerRenewal(renewedSession()));

    await waitFor(() => expect(result.current).toBe('hosted account'));
    expect(seen).toEqual(['renewing', 'hosted account']);
    expect(renewals).toBe(1);
  });

  it('waits for the renewal even if an earlier attempt failed before the token expired', async () => {
    logins.push({ id: 'other', type: 'nsec', pubkey: OTHER });
    const { result, seen } = renderAccount();
    await waitFor(() => expect(result.current).toBe('hosted account'));

    vi.setSystemTime(start + HOUR_MS - 30_000);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => failRenewal(new TypeError('Failed to fetch')));
    expect(result.current).toBe('hosted account');
    seen.length = 0;

    await wakeAfterExpiry('visibilitychange');
    await waitFor(() => expect(renewals).toBe(2));
    expect(result.current).toBe('renewing');
    await act(async () => answerRenewal(renewedSession()));
    await waitFor(() => expect(result.current).toBe('hosted account'));
    expect(seen).toEqual(['renewing', 'hosted account']);
  });

  it('still waits for a later renewal after another tab renewed the session', async () => {
    logins.push({ id: 'other', type: 'nsec', pubkey: OTHER });
    const { result } = renderAccount();
    await waitFor(() => expect(result.current).toBe('hosted account'));

    // The other tab's token and its expiry arrive as two events, and the page
    // can redraw in between, here just after the old token expired.
    vi.setSystemTime(start + HOUR_MS + 1000);
    const token = hostedToken(start + 3 * HOUR_MS, 'other-tab');
    stored.set('divine_session', JSON.stringify({
      bunkerUrl: 'bunker://x', accessToken: token, refreshToken: 'other-tab-refresh', expiresAt: start + 3 * HOUR_MS,
    }));
    const receive = async (key: string, value: unknown) => {
      stored.set(key, JSON.stringify(value));
      await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key, newValue: JSON.stringify(value) })); });
    };
    await receive('keycast_jwt_token', token);
    await receive('keycast_jwt_expiration', start + 3 * HOUR_MS);
    await waitFor(() => expect(result.current).toBe('hosted account'));
    expect(renewals).toBe(0);

    vi.setSystemTime(start + 4 * HOUR_MS);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(renewals).toBe(1));
    expect(result.current).toBe('renewing');
  });

  it('does not show another account in a component that mounts during the renewal', async () => {
    logins.push({ id: 'other', type: 'nsec', pubkey: OTHER });
    await signInAndWake('visibilitychange');

    const late = renderAccount();
    expect(late.seen).toEqual(['signing in']);

    await act(async () => answerRenewal(renewedSession()));
    await waitFor(() => expect(late.result.current).toBe('hosted account'));
    expect(late.seen).toEqual(['signing in', 'hosted account']);
  });

  it.each([
    ['the connection fails', () => failRenewal(new TypeError('Failed to fetch'))],
    ['the server refuses', () => answerRenewal(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }))],
  ])('uses the other saved login once %s', async (_, settle) => {
    logins.push({ id: 'other', type: 'nsec', pubkey: OTHER });
    const { result, seen } = await signInAndWake('visibilitychange');

    await act(async () => settle());

    await waitFor(() => expect(result.current).toBe('other account'));
    expect(seen).toEqual(['renewing', 'other account']);
  });

  it.each([
    ['there is no refresh token', 'other account'],
    ['there is no refresh token', 'signed out'],
    ['the last attempt just failed', 'other account'],
    ['the last attempt just failed', 'signed out'],
  ] as const)('does not flash a renewal on mount when %s (%s)', async (reason, expected) => {
    if (expected === 'other account') logins.push({ id: 'other', type: 'nsec', pubkey: OTHER });
    vi.setSystemTime(start + 2 * HOUR_MS);
    if (reason === 'there is no refresh token') {
      stored.delete('divine_session');
    } else {
      const attempt = refreshDivineSession();
      await waitFor(() => expect(renewals).toBe(1));
      failRenewal(new TypeError('Failed to fetch'));
      await attempt;
    }
    const sent = renewals;

    const { result, seen } = renderAccount();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(result.current).toBe(expected);
    expect(seen).toEqual([expected]);
    expect(renewals).toBe(sent);
  });

  it('is signed out once the renewal fails and there is no other login', async () => {
    const { result } = await signInAndWake('visibilitychange');

    await act(async () => failRenewal(new TypeError('Failed to fetch')));

    await waitFor(() => expect(result.current).toBe('signed out'));
  });
});
