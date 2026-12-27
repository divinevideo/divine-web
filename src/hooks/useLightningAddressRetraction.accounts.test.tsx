// The mark and the current account come from different places: the mark from
// the hosted session kept in this browser, the account from whichever login
// can be used. These tests run the real hooks together, so a removal is never
// sent for an account the mark was not read for.
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';

const OTHER_SECRET = generateSecretKey();
const OTHER_PUBKEY = getPublicKey(OTHER_SECRET);

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock('@nostrify/react/login', async () => {
  const actual = await vi.importActual<typeof import('@nostrify/react/login')>('@nostrify/react/login');
  return {
    ...actual,
    // Another person's key login, kept in the same browser.
    useNostrLogin: () => ({
      logins: [{
        id: 'nsec:other',
        type: 'nsec',
        pubkey: OTHER_PUBKEY,
        createdAt: new Date().toISOString(),
        data: { nsec: nip19.nsecEncode(OTHER_SECRET) },
      }],
    }),
  };
});
vi.mock('./useAuthor.ts', () => ({ useAuthor: () => ({ data: {} }) }));
vi.mock('@/lib/divineLogin', () => ({
  RENEWAL_WAIT_MS: 10_000,
  msUntilDivineRenewal: () => null,
  refreshDivineSession: async () => null,
}));
vi.mock('@/config/wallet', () => ({
  getLightningAddressApiUrl: () => 'https://names.example',
  isCashuWalletEnabled: () => true,
}));

import { useCurrentUser } from './useCurrentUser';
import { useLightningAddressRetraction } from './useLightningAddressRetraction';
import { useProtectedMinorStatus } from './useProtectedMinorStatus';

function unsignedJwt(payload: object): string {
  const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
  return `${encode({ alg: 'none' })}.${encode(payload)}.sig`;
}

let requests: Array<{ url: string; method?: string }>;

beforeEach(() => {
  requests = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(url), method: init?.method });
    // The hosted session can no longer be checked.
    if (String(url).includes('/api/user/account')) return new Response('{}', { status: 401 });
    return Response.json({ ok: true, removed: true });
  }));
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('a marked hosted account whose session has expired, beside another login', () => {
  it('removes nothing: the account now in use is not the one that was marked', async () => {
    // The hosted account was seen as marked earlier, and its session has since expired.
    localStorage.setItem('keycast_jwt_token', JSON.stringify(unsignedJwt({ sub: 'hosted-account', aud: 'did:hosted', exp: 1 })));
    localStorage.setItem('keycast_jwt_expiration', JSON.stringify(Date.now() - 60_000));
    localStorage.setItem('keycast_session_start', JSON.stringify(Date.now() - 3_600_000));
    localStorage.setItem('keycast_remember_me', 'false');
    localStorage.setItem('protected_minor_sticky_hosted-account', 'protected');

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(() => {
      const minor = useProtectedMinorStatus();
      useLightningAddressRetraction(minor.isKnown && minor.state === 'protected');
      return { current: useCurrentUser(), minor };
    }, { wrapper });

    // The state this guards against: the app has fallen back to the other
    // login while the mark is still remembered.
    await waitFor(() => expect(result.current.minor).toMatchObject({ isKnown: true, state: 'protected' }));
    await waitFor(() => expect(result.current.current.user?.pubkey).toBe(OTHER_PUBKEY));
    expect(result.current.current.isHostedAccount).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(requests.filter((request) => request.method === 'DELETE')).toEqual([]);
  });
});
