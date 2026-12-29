import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { getCookieDomain, getLoginCookie, setLoginCookie, clearLoginCookie, hydrateLoginFromCookie, setJwtCookie, getJwtCookie, clearJwtCookie, isValidBunkerData } from './crossSubdomainAuth';

// Mock localStorage for Node.js environment. Like a browser's, it stores text only.
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => { store[key] = String(value); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (index: number) => Object.keys(store)[index] || null,
  };
})();

Object.defineProperty(global, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

const originalLocation = window.location;
let cookieJar = '';
const originalCookieDescriptor = Object.getOwnPropertyDescriptor(document, 'cookie') ??
  Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!;

function setHostname(hostname: string) {
  Object.defineProperty(window, 'location', {
    value: { ...originalLocation, hostname },
    writable: true,
    configurable: true,
  });
}

let fetchMock: Mock;

beforeEach(() => {
  cookieJar = '';
  Object.defineProperty(document, 'cookie', {
    get: () => cookieJar,
    set: (v: string) => {
      if (v.includes('max-age=0')) {
        // Remove the cookie by name
        const name = v.split('=')[0];
        const existing = cookieJar.split('; ').filter(c => !c.startsWith(name + '='));
        cookieJar = existing.filter(Boolean).join('; ');
      } else {
        const name = v.split('=')[0];
        const existing = cookieJar.split('; ').filter(c => !c.startsWith(name + '='));
        const newValue = v.split(';')[0]; // just name=value part
        existing.push(newValue);
        cookieJar = existing.filter(Boolean).join('; ');
      }
    },
    configurable: true,
  });

  localStorageMock.clear();
  setHostname('divine.video');

  fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
});

afterEach(() => {
  Object.defineProperty(window, 'location', {
    value: originalLocation,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(document, 'cookie', originalCookieDescriptor);
});

describe('isValidBunkerData', () => {
  it('accepts a well-formed bunker data object', () => {
    expect(isValidBunkerData({
      bunkerPubkey: 'abc',
      clientNsec: 'nsec1examplekey',
      relays: ['wss://relay.example'],
    })).toBe(true);
  });

  it('rejects a raw bunker:// URI string', () => {
    expect(isValidBunkerData('bunker://pub?relay=wss://r&secret=s')).toBe(false);
  });

  it('rejects an object missing clientNsec', () => {
    expect(isValidBunkerData({ bunkerPubkey: 'abc', relays: ['wss://r'] })).toBe(false);
  });

  it('rejects an object with empty relays', () => {
    expect(isValidBunkerData({ bunkerPubkey: 'abc', clientNsec: 'nsec1x', relays: [] })).toBe(false);
  });

  it('rejects an object whose relays contains a non-string', () => {
    expect(isValidBunkerData({ bunkerPubkey: 'abc', clientNsec: 'nsec1x', relays: [123] })).toBe(false);
  });

  it('rejects null/undefined', () => {
    expect(isValidBunkerData(null)).toBe(false);
    expect(isValidBunkerData(undefined)).toBe(false);
  });
});

describe('getCookieDomain', () => {
  it('returns .divine.video for divine.video', () => {
    setHostname('divine.video');
    expect(getCookieDomain()).toBe('.divine.video');
  });

  it('returns .divine.video for sub.divine.video', () => {
    setHostname('alice.divine.video');
    expect(getCookieDomain()).toBe('.divine.video');
  });

  it('returns .dvines.org for dvines.org', () => {
    setHostname('dvines.org');
    expect(getCookieDomain()).toBe('.dvines.org');
  });

  it('returns .dvines.org for sub.dvines.org', () => {
    setHostname('relay.staging.dvines.org');
    expect(getCookieDomain()).toBe('.dvines.org');
  });

  it('returns null for localhost', () => {
    setHostname('localhost');
    expect(getCookieDomain()).toBeNull();
  });
});

describe('getLoginCookie', () => {
  it('returns null when no cookie exists', () => {
    expect(getLoginCookie()).toBeNull();
  });

  it('parses a valid cookie', () => {
    const data = { type: 'extension' as const, pubkey: 'abc123' };
    cookieJar = `nostr_login=${btoa(JSON.stringify(data))}`;
    expect(getLoginCookie()).toEqual(data);
  });

  it('returns null for invalid/corrupted cookie data', () => {
    cookieJar = 'nostr_login=not-valid-base64!!!';
    expect(getLoginCookie()).toBeNull();
  });
});

describe('setLoginCookie', () => {
  it('sets a cookie on divine.video', () => {
    setHostname('divine.video');
    setLoginCookie({ type: 'extension', pubkey: 'abc123' });
    expect(cookieJar).toContain('nostr_login=');
  });

  it('does not set a cookie on localhost', () => {
    setHostname('localhost');
    setLoginCookie({ type: 'extension', pubkey: 'abc123' });
    expect(cookieJar).toBe('');
  });

  it('sets a cookie on dvines.org', () => {
    setHostname('staging.dvines.org');
    setLoginCookie({ type: 'extension', pubkey: 'abc123' });
    expect(cookieJar).toContain('nostr_login=');
  });
});

describe('clearLoginCookie', () => {
  it('clears an existing cookie', () => {
    setHostname('divine.video');
    setLoginCookie({ type: 'extension', pubkey: 'abc123' });
    expect(cookieJar).toContain('nostr_login=');
    clearLoginCookie();
    expect(cookieJar).not.toContain('nostr_login=');
  });
});

describe('server-side persist fallback', () => {
  it('setLoginCookie also POSTs to /api/auth/persist-cookie', () => {
    setHostname('divine.video');
    setLoginCookie({ type: 'extension', pubkey: 'abc123' });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/persist-cookie',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
      }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.name).toBe('nostr_login');
    expect(typeof body.value).toBe('string');
    expect(body.value.length).toBeGreaterThan(0);
    expect(body.maxAge).toBe(60 * 60 * 24 * 365);
  });

  it('setJwtCookie also POSTs to /api/auth/persist-cookie with JWT max-age', () => {
    setHostname('alice.divine.video');
    setJwtCookie({
      token: 'eyJ.test',
      expiration: Date.now() + 86400000,
      sessionStart: Date.now(),
      rememberMe: false,
    });

    const persistCall = fetchMock.mock.calls.find((c) => c[0] === '/api/auth/persist-cookie');
    expect(persistCall).toBeDefined();
    const body = JSON.parse(persistCall![1].body);
    expect(body.name).toBe('divine_jwt');
    expect(body.maxAge).toBe(60 * 60 * 24 * 7);
  });

  it('clearLoginCookie also DELETEs server-side', () => {
    setHostname('divine.video');
    clearLoginCookie();

    const deleteCall = fetchMock.mock.calls.find((c) => c[1]?.method === 'DELETE');
    expect(deleteCall).toBeDefined();
    expect(deleteCall![0]).toBe('/api/auth/persist-cookie');
    expect(JSON.parse(deleteCall![1].body)).toEqual({ name: 'nostr_login' });
  });

  it('clearJwtCookie also DELETEs server-side', () => {
    setHostname('divine.video');
    clearJwtCookie();

    const deleteCall = fetchMock.mock.calls.find((c) => c[1]?.method === 'DELETE');
    expect(deleteCall).toBeDefined();
    expect(JSON.parse(deleteCall![1].body)).toEqual({ name: 'divine_jwt' });
  });

  it('does not POST on localhost (no cookie domain)', () => {
    setHostname('localhost');
    setLoginCookie({ type: 'extension', pubkey: 'abc123' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a fetch rejection does not break setLoginCookie', () => {
    setHostname('divine.video');
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    expect(() => setLoginCookie({ type: 'extension', pubkey: 'abc123' })).not.toThrow();
    expect(cookieJar).toContain('nostr_login=');
  });
});

describe('hydrateLoginFromCookie', () => {
  const STORAGE_KEY = 'nostr:login';
  const mockUUID = '00000000-0000-0000-0000-000000000000';

  beforeEach(() => {
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(mockUUID as `${string}-${string}-${string}-${string}-${string}`);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('when localStorage has login, syncs TO cookie', () => {
    const loginState = [{ id: '1', type: 'extension', pubkey: 'pub123' }];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(loginState));

    hydrateLoginFromCookie();

    // Cookie should be set
    const cookie = getLoginCookie();
    expect(cookie).toEqual({ type: 'extension', pubkey: 'pub123' });
    // localStorage should be unchanged
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(loginState);
  });

  it('when localStorage is empty and cookie has extension login, hydrates localStorage', () => {
    const data = { type: 'extension' as const, pubkey: 'pub456' };
    cookieJar = `nostr_login=${btoa(JSON.stringify(data))}`;

    hydrateLoginFromCookie();

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(stored).toEqual([{
      id: mockUUID,
      type: 'extension',
      pubkey: 'pub456',
    }]);
  });

  it('when localStorage is empty and cookie has valid bunkerData, hydrates localStorage with the object', () => {
    const bunkerData = {
      bunkerPubkey: 'bunkerpub',
      clientNsec: 'nsec1clientkey',
      relays: ['wss://relay.example'],
    };
    const data = { type: 'bunker' as const, pubkey: 'pub789', bunkerData };
    cookieJar = `nostr_login=${btoa(JSON.stringify(data))}`;

    hydrateLoginFromCookie();

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(stored).toEqual([{
      id: mockUUID,
      type: 'bunker',
      pubkey: 'pub789',
      data: bunkerData,
    }]);
  });

  it('when cookie has a legacy bunkerUri string (no bunkerData), does NOT hydrate', () => {
    const data = { type: 'bunker' as const, pubkey: 'pub789', bunkerUri: 'bunker://xyz' };
    cookieJar = `nostr_login=${btoa(JSON.stringify(data))}`;

    hydrateLoginFromCookie();

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('when localStorage is empty and cookie has nsec login, does NOT hydrate', () => {
    const data = { type: 'nsec' as const, pubkey: 'pubabc' };
    cookieJar = `nostr_login=${btoa(JSON.stringify(data))}`;

    hydrateLoginFromCookie();

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('when both localStorage and cookie are empty, does nothing', () => {
    hydrateLoginFromCookie();

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(cookieJar).toBe('');
  });

  it('when localStorage has a valid bunker login, syncs bunkerData object TO cookie', () => {
    const bunkerData = {
      bunkerPubkey: 'bunkerpub',
      clientNsec: 'nsec1clientkey',
      relays: ['wss://relay.example'],
    };
    const loginState = [{ id: '1', type: 'bunker', pubkey: 'pubB', data: bunkerData }];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(loginState));

    hydrateLoginFromCookie();

    expect(getLoginCookie()).toEqual({ type: 'bunker', pubkey: 'pubB', bunkerData });
    // localStorage unchanged
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(loginState);
  });

  it('self-heals: drops a poisoned bunker login (string data) and does not poison the cookie', () => {
    const loginState = [{ id: '1', type: 'bunker', pubkey: 'pubB', data: 'bunker://poisoned' }];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(loginState));

    hydrateLoginFromCookie();

    // poisoned entry removed; cookie not written with a string payload
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(getLoginCookie()).toBeNull();
  });

  it('self-recovers: poisoned local entry dropped, healthy cookie re-hydrates the session', () => {
    const bunkerData = {
      bunkerPubkey: 'bp',
      clientNsec: 'nsec1goodkey',
      relays: ['wss://relay.example'],
    };
    // poisoned localStorage on this origin
    localStorage.setItem(STORAGE_KEY, JSON.stringify([
      { id: '1', type: 'bunker', pubkey: 'pubB', data: 'bunker://poisoned' },
    ]));
    // but a healthy shared cookie exists (written by another origin)
    cookieJar = `nostr_login=${btoa(JSON.stringify({ type: 'bunker', pubkey: 'pubB', bunkerData }))}`;

    hydrateLoginFromCookie();

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(stored).toEqual([{
      id: mockUUID,
      type: 'bunker',
      pubkey: 'pubB',
      data: bunkerData,
    }]);
    // the healthy shared cookie must be left intact (not cleared/overwritten),
    // so other origins still recover from it
    expect(getLoginCookie()).toEqual({ type: 'bunker', pubkey: 'pubB', bunkerData });
  });

  // --- JWT cross-subdomain hydration ---

  it('when localStorage has JWT, syncs TO jwt cookie', () => {
    const token = 'eyJ0eXAiOiJKV1QifQ.test-token';
    const expiration = Date.now() + 86400000;
    localStorage.setItem('keycast_jwt_token', JSON.stringify(token));
    localStorage.setItem('keycast_jwt_expiration', JSON.stringify(expiration));
    localStorage.setItem('keycast_session_start', JSON.stringify(Date.now()));
    localStorage.setItem('keycast_remember_me', JSON.stringify(false));

    hydrateLoginFromCookie();

    const jwtCookie = getJwtCookie();
    expect(jwtCookie).not.toBeNull();
    expect(jwtCookie!.token).toBe(token);
    expect(jwtCookie!.expiration).toBe(expiration);
  });

  it('when localStorage has no JWT but jwt cookie exists, hydrates localStorage', () => {
    const expiration = Date.now() + 86400000;
    const sessionStart = Date.now();
    const jwtData = {
      token: 'eyJ0eXAiOiJKV1QifQ.hydrate-test',
      expiration,
      sessionStart,
      rememberMe: true,
      email: 'test@divine.video',
    };
    cookieJar = `divine_jwt=${btoa(JSON.stringify(jwtData))}`;

    hydrateLoginFromCookie();

    expect(JSON.parse(localStorage.getItem('keycast_jwt_token')!)).toBe(jwtData.token);
    expect(JSON.parse(localStorage.getItem('keycast_jwt_expiration')!)).toBe(expiration);
    expect(JSON.parse(localStorage.getItem('keycast_session_start')!)).toBe(sessionStart);
    expect(JSON.parse(localStorage.getItem('keycast_remember_me')!)).toBe(true);
    expect(JSON.parse(localStorage.getItem('keycast_email')!)).toBe('test@divine.video');
  });

  it('does NOT hydrate JWT from cookie if token is expired', () => {
    const jwtData = {
      token: 'eyJ0eXAiOiJKV1QifQ.expired',
      expiration: Date.now() - 1000, // expired
      sessionStart: Date.now() - 86400000,
      rememberMe: false,
    };
    cookieJar = `divine_jwt=${btoa(JSON.stringify(jwtData))}`;

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_token')).toBeNull();
  });

  it('self-heals literal "undefined" JWT metadata in localStorage without throwing', () => {
    const expiration = Date.now() + 86400000;
    const sessionStart = Date.now();
    localStorage.setItem('keycast_jwt_token', JSON.stringify('eyJ0eXAiOiJKV1QifQ.valid'));
    localStorage.setItem('keycast_jwt_expiration', JSON.stringify(expiration));
    localStorage.setItem('keycast_session_start', JSON.stringify(sessionStart));
    localStorage.setItem('keycast_remember_me', 'undefined');
    localStorage.setItem('keycast_email', 'undefined');
    localStorage.setItem('keycast_bunker_url', 'undefined');

    expect(() => hydrateLoginFromCookie()).not.toThrow();

    expect(localStorage.getItem('keycast_remember_me')).toBeNull();
    expect(localStorage.getItem('keycast_email')).toBeNull();
    expect(localStorage.getItem('keycast_bunker_url')).toBeNull();
    expect(getJwtCookie()).toEqual({
      token: 'eyJ0eXAiOiJKV1QifQ.valid',
      expiration,
      sessionStart,
      rememberMe: false,
    });
  });

  it('recovers from literal "undefined" JWT token by hydrating from valid cookie', () => {
    const expiration = Date.now() + 86400000;
    const sessionStart = Date.now();
    const jwtData = {
      token: 'eyJ0eXAiOiJKV1QifQ.fromcookie',
      expiration,
      sessionStart,
      rememberMe: true,
      email: 'recovered@divine.video',
    };
    localStorage.setItem('keycast_jwt_token', 'undefined');
    cookieJar = `divine_jwt=${btoa(JSON.stringify(jwtData))}`;

    expect(() => hydrateLoginFromCookie()).not.toThrow();

    expect(JSON.parse(localStorage.getItem('keycast_jwt_token')!)).toBe(jwtData.token);
    expect(JSON.parse(localStorage.getItem('keycast_email')!)).toBe('recovered@divine.video');
  });

  // --- Damaged saved values and incomplete cookies ---

  const REMOVED = '[crossSubdomainAuth] Removed an unreadable saved value:';
  const HOUR_MS = 3600000;
  const damaged: Array<[string, string | null]> = [
    ['the text "undefined"', 'undefined'],
    ['cut-off JSON', '17985{'],
    ['the wrong type', '"soon"'],
    ['missing', null],
  ];
  const wholeSecond = (ms: number) => Math.floor(ms / 1000) * 1000;
  const tokenExpiringAt = (ms: number) => `e30.${btoa(JSON.stringify({ exp: ms / 1000 }))}.sig`;
  const sharedSession = () => ({
    token: 'shared-token',
    expiration: Date.now() + HOUR_MS,
    sessionStart: 1000,
    rememberMe: false,
  });
  const saveRaw = (values: Record<string, string | null>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value !== null) localStorage.setItem(key, value);
    }
  };

  it.each(damaged)('restarts the session start time when the saved one is %s', (_name, savedStart) => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    saveRaw({
      keycast_jwt_token: '"saved-token"',
      keycast_jwt_expiration: String(now + HOUR_MS),
      keycast_session_start: savedStart,
    });

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_session_start')).toBe(String(now));
    expect(getJwtCookie()).toEqual({
      token: 'saved-token',
      expiration: now + HOUR_MS,
      sessionStart: now,
      rememberMe: false,
    });
  });

  it.each(damaged)('takes the expiry from the token when the saved one is %s', (_name, savedExpiry) => {
    const expiration = wholeSecond(Date.now() + HOUR_MS);
    const token = tokenExpiringAt(expiration);
    saveRaw({
      keycast_jwt_token: JSON.stringify(token),
      keycast_jwt_expiration: savedExpiry,
      keycast_session_start: '1000',
    });

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_expiration')).toBe(String(expiration));
    expect(getJwtCookie()).toEqual({ token, expiration, sessionStart: 1000, rememberMe: false });
  });

  it('counts a session as expired when neither its saved expiry nor its token says when it ends', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    saveRaw({ keycast_jwt_token: '"no-expiry-inside"', keycast_jwt_expiration: 'undefined' });

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_token')).toBe('"no-expiry-inside"');
    expect(localStorage.getItem('keycast_jwt_expiration')).toBe(String(now));
  });

  // Which login wins, for every saved session and every shared cookie. The first
  // two numbers are hours until the token expires, null means there is none.
  it.each<[number | null, number | null, boolean, string | null, string | null]>([
    // saved, cookie, refresh token here, saved token after, cookie token after
    [null, null, false, null, null],
    [null, -1, false, null, 'shared-token'],
    [null, 1, false, 'shared-token', 'shared-token'],
    [null, 1, true, 'shared-token', 'shared-token'],
    [2, null, false, 'saved-token', 'saved-token'],
    [2, -1, false, 'saved-token', 'saved-token'],
    [2, 1, false, 'saved-token', 'saved-token'],
    [2, 2, false, 'saved-token', 'saved-token'],
    [1, 2, false, 'saved-token', 'shared-token'],
    [1, 2, true, 'saved-token', 'shared-token'],
    [-1, null, false, 'saved-token', null],
    [-1, -2, false, 'saved-token', 'shared-token'],
    [-1, 1, false, 'shared-token', 'shared-token'],
    [-1, 1, true, 'saved-token', 'shared-token'],
  ])('saved session ends in %s h, cookie in %s h, refresh token here: %s', (savedHours, cookieHours, canRenew, savedAfter, cookieAfter) => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    if (savedHours !== null) {
      saveRaw({
        keycast_jwt_token: '"saved-token"',
        keycast_jwt_expiration: String(now + savedHours * HOUR_MS),
        keycast_session_start: '1000',
      });
    }
    if (cookieHours !== null) setJwtCookie({ ...sharedSession(), expiration: now + cookieHours * HOUR_MS });
    if (canRenew) localStorage.setItem('divine_session', '{"refreshToken":"refresh"}');
    // The app saves an empty list when no other account is signed in
    localStorage.setItem(STORAGE_KEY, '[]');

    hydrateLoginFromCookie();

    expect(JSON.parse(localStorage.getItem('keycast_jwt_token') ?? 'null')).toBe(savedAfter);
    expect(getJwtCookie()?.token ?? null).toBe(cookieAfter);
  });

  const otherAccount = JSON.stringify([{ id: '1', type: 'nsec', pubkey: 'other', data: { nsec: 'nsec1other' } }]);
  it.each([
    ['saved here', () => localStorage.setItem(STORAGE_KEY, otherAccount)],
    ['in the shared cookie', () => setLoginCookie({ type: 'extension', pubkey: 'other' })],
  ])('does not replace an expired session when another account is %s', (_name, signInAsOther) => {
    setJwtCookie(sharedSession());
    saveRaw({
      keycast_jwt_token: '"saved-token"',
      keycast_jwt_expiration: String(Date.now() - HOUR_MS),
      keycast_session_start: '1000',
    });
    signInAsOther();

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_token')).toBe('"saved-token"');
    expect(getJwtCookie()?.token).toBe('shared-token');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)[0].pubkey).toBe('other');
  });

  it('uses the cookie next to another account when no hosted session is saved here', () => {
    setJwtCookie(sharedSession());
    localStorage.setItem(STORAGE_KEY, otherAccount);

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_token')).toBe('"shared-token"');
    expect(localStorage.getItem(STORAGE_KEY)).toBe(otherAccount);
  });

  it('repairs an expired session that can still be renewed, and leaves the shared cookie alone', () => {
    const expiration = wholeSecond(Date.now() - HOUR_MS);
    const token = tokenExpiringAt(expiration);
    const shared = sharedSession();
    setJwtCookie(shared);
    saveRaw({
      keycast_jwt_token: JSON.stringify(token),
      keycast_jwt_expiration: 'undefined',
      keycast_session_start: '1000',
      keycast_email: 'undefined',
      divine_session: '{"refreshToken":"refresh"}',
    });

    hydrateLoginFromCookie();

    expect(getJwtCookie()).toEqual(shared);
    expect(localStorage.getItem('keycast_jwt_token')).toBe(JSON.stringify(token));
    expect(localStorage.getItem('keycast_jwt_expiration')).toBe(String(expiration));
    expect(localStorage.getItem('keycast_email')).toBeNull();
  });

  it('copies the rest of the session to a cookie that has the same token', () => {
    const shared = sharedSession();
    setJwtCookie(shared);
    saveRaw({
      keycast_jwt_token: '"shared-token"',
      keycast_jwt_expiration: String(shared.expiration),
      keycast_session_start: '2000',
      keycast_remember_me: 'true',
      keycast_email: '"someone@example.com"',
      keycast_bunker_url: '"bunker://saved"',
    });

    hydrateLoginFromCookie();

    expect(getJwtCookie()).toEqual({
      ...shared,
      sessionStart: 2000,
      rememberMe: true,
      email: 'someone@example.com',
      bunkerUrl: 'bunker://saved',
    });
  });

  it('uses the cookie when the saved token is not text', () => {
    setJwtCookie(sharedSession());
    saveRaw({ keycast_jwt_token: '12345', keycast_jwt_expiration: String(Date.now() + HOUR_MS) });

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_token')).toBe('"shared-token"');
  });

  it.each([
    ['has no expiry', undefined],
    ['has an unreadable expiry', 'soon'],
  ])('replaces a cookie that %s with the saved session', (_name, expiration) => {
    cookieJar = `divine_jwt=${btoa(JSON.stringify({ token: 'partial', expiration }))}`;
    saveRaw({
      keycast_jwt_token: '"saved-token"',
      keycast_jwt_expiration: String(Date.now() + HOUR_MS),
      keycast_session_start: '1000',
    });

    hydrateLoginFromCookie();

    expect(getJwtCookie()?.token).toBe('saved-token');
  });

  it.each([
    ['no token', { token: undefined }],
    ['no expiry', { expiration: undefined }],
    ['an unreadable expiry', { expiration: 'soon' }],
  ])('ignores a cookie that has %s', (_name, damage) => {
    cookieJar = `divine_jwt=${btoa(JSON.stringify({ ...sharedSession(), ...damage }))}`;

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_token')).toBeNull();
    expect(localStorage.getItem('keycast_jwt_expiration')).toBeNull();
  });

  it('fills in what the cookie leaves out instead of saving the text "undefined"', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    cookieJar = `divine_jwt=${btoa(JSON.stringify({ token: 'partial', expiration: now + HOUR_MS }))}`;

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_token')).toBe('"partial"');
    expect(localStorage.getItem('keycast_session_start')).toBe(String(now));
    expect(localStorage.getItem('keycast_remember_me')).toBe('false');
  });

  it('takes over the start time and bunker link from the cookie', () => {
    setJwtCookie({ ...sharedSession(), bunkerUrl: 'bunker://shared' });

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_session_start')).toBe('1000');
    expect(localStorage.getItem('keycast_bunker_url')).toBe('"bunker://shared"');
  });

  it('drops the email and bunker link of an earlier session when the cookie has none', () => {
    setJwtCookie(sharedSession());
    saveRaw({
      keycast_jwt_token: 'undefined',
      keycast_email: '"earlier@example.com"',
      keycast_bunker_url: '"bunker://earlier"',
    });

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_token')).toBe('"shared-token"');
    expect(localStorage.getItem('keycast_email')).toBe('null');
    expect(localStorage.getItem('keycast_bunker_url')).toBe('null');
  });

  it.each([
    ['the text "undefined"', 'undefined'],
    ['cut-off JSON', '"someone@exam'],
  ])('warns which value it removed when that was %s, without the value', (_name, savedEmail) => {
    saveRaw({
      keycast_jwt_token: '"saved-token"',
      keycast_jwt_expiration: String(Date.now() + HOUR_MS),
      keycast_session_start: '1000',
      keycast_email: savedEmail,
    });

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_email')).toBeNull();
    expect(vi.mocked(console.warn).mock.calls).toEqual([[REMOVED, 'keycast_email']]);
  });

  it('removes a saved account list that is the text "undefined"', () => {
    localStorage.setItem(STORAGE_KEY, 'undefined');

    hydrateLoginFromCookie();

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(vi.mocked(console.warn).mock.calls).toEqual([[REMOVED, STORAGE_KEY]]);
  });

  it('does not remove a saved account list that is cut off, because it can hold the only copy of a key', () => {
    const cutOff = '[{"type":"nsec","data":{"nsec":"';
    localStorage.setItem(STORAGE_KEY, cutOff);

    hydrateLoginFromCookie();

    expect(localStorage.getItem(STORAGE_KEY)).toBe(cutOff);
  });

  it('does not throw when the login cannot be saved because storage is full', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const full = new Error('QuotaExceededError');
    setJwtCookie(sharedSession());
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw full; });

    expect(() => hydrateLoginFromCookie()).not.toThrow();

    expect(error.mock.calls).toEqual([['[crossSubdomainAuth] Could not restore the saved login:', full]]);
  });

  it('still restores the hosted session when the account list cannot be saved', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setJwtCookie(sharedSession());
    setLoginCookie({ type: 'extension', pubkey: 'pub' });
    const setItem = localStorage.setItem;
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === STORAGE_KEY) throw new Error('QuotaExceededError');
      setItem(key, value);
    });

    hydrateLoginFromCookie();

    expect(localStorage.getItem('keycast_jwt_token')).toBe('"shared-token"');
  });

  it('still repairs the account list when the hosted session cannot be saved', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setJwtCookie(sharedSession());
    localStorage.setItem(STORAGE_KEY, 'undefined');
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });

    hydrateLoginFromCookie();

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe('JWT cookie functions', () => {
  it('setJwtCookie sets and getJwtCookie reads', () => {
    const data = {
      token: 'test-jwt-token',
      expiration: Date.now() + 86400000,
      sessionStart: Date.now(),
      rememberMe: false,
    };
    setJwtCookie(data);
    const result = getJwtCookie();
    expect(result).toEqual(data);
  });

  it('clearJwtCookie removes the cookie', () => {
    setJwtCookie({
      token: 'test',
      expiration: Date.now() + 86400000,
      sessionStart: Date.now(),
      rememberMe: false,
    });
    expect(getJwtCookie()).not.toBeNull();
    clearJwtCookie();
    expect(getJwtCookie()).toBeNull();
  });

  it('does not set cookie on localhost', () => {
    setHostname('localhost');
    setJwtCookie({
      token: 'test',
      expiration: Date.now() + 86400000,
      sessionStart: Date.now(),
      rememberMe: false,
    });
    expect(cookieJar).toBe('');
  });
});
