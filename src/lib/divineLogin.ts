import { createDivineClient } from '@divinevideo/login';
import { getPublicKey, nip19 } from 'nostr-tools';

import { DIVINE_LOGIN_ORIGIN } from './divineLoginOrigin';

const DIVINE_LOGIN_CLIENT_ID = 'divine-web';
const RETURN_PATH_PREFIX = 'divine:return-path:';

export interface DivineLoginRedirect {
  state: string;
  url: string;
}

export interface SecureAccountRedirect extends DivineLoginRedirect {
  pubkey: string;
}

export interface DivineLoginCallbackParams {
  code?: string;
  error?: string;
  errorDescription?: string;
  returnPath?: string;
  state?: string;
}

export interface DivineLoginExchangeResult {
  authorizationHandle?: string;
  bunkerUri: string;
  expiresIn?: number;
  refreshToken?: string;
  returnPath?: string;
  token?: string;
}

function buildCallbackUrl(): string {
  return new URL('/auth/callback', window.location.origin).toString();
}

function createClient(
  fetchImpl?: typeof fetch,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage,
) {
  return createDivineClient({
    serverUrl: DIVINE_LOGIN_ORIGIN,
    clientId: DIVINE_LOGIN_CLIENT_ID,
    redirectUri: buildCallbackUrl(),
    ...(fetchImpl ? {
      fetch: (input, init) => fetchImpl(input, init),
    } : {}),
    // localStorage survives cross-origin redirects more reliably than sessionStorage,
    // which can be lost if the browser opens a new tab or browsing context changes.
    // The SDK cleans up PKCE material after exchangeCode completes.
    storage,
  });
}

function getReturnPathKey(state: string): string {
  return `${RETURN_PATH_PREFIX}${state}`;
}

function readStateFromRedirect(url: string): string {
  const state = new URL(url).searchParams.get('state');
  if (!state) {
    throw new Error('Missing OAuth state in divine login redirect');
  }

  return state;
}

function storeReturnPath(state: string, returnPath?: string): void {
  if (!returnPath) {
    return;
  }

  localStorage.setItem(getReturnPathKey(state), returnPath);
}

function readStoredReturnPath(state?: string): string | undefined {
  if (!state) {
    return undefined;
  }

  const key = getReturnPathKey(state);
  const returnPath = localStorage.getItem(key) ?? undefined;
  localStorage.removeItem(key);
  return returnPath;
}

export type LoginProvider = 'apple' | 'google';

interface LoginOptions {
  returnPath?: string;
  provider?: LoginProvider;
}

async function buildHostedRedirect(register: boolean, options?: LoginOptions): Promise<DivineLoginRedirect> {
  const client = createClient();
  const { url } = await client.oauth.getAuthorizationUrl(register ? { defaultRegister: true } : {});
  const state = readStateFromRedirect(url);
  storeReturnPath(state, options?.returnPath);
  if (!options?.provider) return { state, url };

  const hosted = new URL(url);
  hosted.searchParams.set('prompt', 'login');
  hosted.hash = `${options.provider}_signin`;
  return { state, url: hosted.toString() };
}

export function buildSignupRedirect(options?: LoginOptions) {
  return buildHostedRedirect(true, options);
}

export function buildLoginRedirect(options?: LoginOptions) {
  return buildHostedRedirect(false, options);
}

export async function buildSecureAccountRedirect(
  nsec: string,
  options?: { returnPath?: string },
): Promise<SecureAccountRedirect> {
  const decoded = nip19.decode(nsec);
  if (decoded.type !== 'nsec') {
    throw new Error('Invalid nsec');
  }

  const client = createClient();
  const { url } = await client.oauth.getAuthorizationUrl({
    defaultRegister: true,
    nsec,
  });
  const state = readStateFromRedirect(url);
  const pubkey = getPublicKey(decoded.data);

  storeReturnPath(state, options?.returnPath);

  return { state, url, pubkey };
}

export function parseDivineLoginCallback(url: string): DivineLoginCallbackParams {
  const client = createClient();
  const parsedUrl = new URL(url);
  const state = parsedUrl.searchParams.get('state') ?? undefined;
  const result = client.oauth.parseCallback(url);

  if ('code' in result) {
    return {
      code: result.code,
      returnPath: readStoredReturnPath(state),
      state,
    };
  }

  return {
    error: result.error,
    errorDescription: result.description,
    returnPath: readStoredReturnPath(state),
    state,
  };
}

export async function exchangeDivineLoginCallback(
  callback: DivineLoginCallbackParams,
  fetchImpl?: typeof fetch,
): Promise<DivineLoginExchangeResult> {
  if (callback.error) {
    throw new Error(callback.errorDescription || callback.error);
  }

  if (!callback.code) {
    throw new Error('Missing callback code');
  }

  const client = createClient(fetchImpl);
  const tokens = await client.oauth.exchangeCode(callback.code);
  const bunkerUri = tokens.bunker_url;
  if (!bunkerUri) {
    throw new Error('Missing bunker URL in divine login response');
  }

  return {
    authorizationHandle: tokens.authorization_handle,
    bunkerUri,
    expiresIn: tokens.expires_in,
    refreshToken: tokens.refresh_token,
    returnPath: callback.returnPath ?? readStoredReturnPath(callback.state),
    token: tokens.access_token,
  };
}

/**
 * Renew the hosted access token using the refresh token the SDK persisted on
 * this origin at login time. Delegates rotation + storage to the SDK
 * (`getSessionWithRefresh` refreshes within ~5 min of expiry). Returns the fresh
 * access token, or null when there is no stored session on this origin (e.g. a
 * subdomain) or the refresh failed. A refresh token the server refuses is
 * forgotten; one that could not be checked is kept for a later attempt.
 */
// Module-level singleflight. useCurrentUser() -> useDivineSession() mounts in
// ~55 places, each running its own pre-expiry refresh timer + visibilitychange
// listener that fire together near expiry. Without a shared guard they would all
// call getSessionWithRefresh() at once and race the SDK's single-use, rotating
// refresh token: only the first POST wins, the losers fail and clear the stored
// session (and reuse-detection can revoke the whole token family) — logging the
// user out at the exact renewal this is meant to make seamless. Collapsing
// concurrent calls into one in-flight promise removes the within-tab herd. Two
// open tabs are separate module instances; inTurnWithOtherTabs() covers those.
let inFlightRefresh: Promise<string | null> | null = null;
let inFlightSince = 0;

/** How long an account is worth keeping on screen for a renewal. The request itself may take longer. */
export const RENEWAL_WAIT_MS = 10 * 1000;

// Every mounted useDivineSession asks for a renewal near expiry, so a refresh
// token whose last attempt failed for a passing reason rests before it is retried,
// twice as long after each failure in a row.
const REFRESH_RETRY_DELAY_MS = 60 * 1000;
const MAX_REFRESH_RETRY_DELAY_MS = 10 * 60 * 1000;
let restingRefresh: { refreshToken: string; until: number; delay: number } | null = null;

/**
 * Refresh tokens work once, so tabs renew one after another: the next one finds
 * the renewed session in storage and uses it without a request. A tab that gets
 * no turn in time, because another one is stuck, goes ahead without it.
 */
async function inTurnWithOtherTabs<T>(renew: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return renew();

  const queue = new AbortController();
  const queueTimer = setTimeout(() => queue.abort(), RENEWAL_WAIT_MS);
  let hasTurn = false;
  try {
    return await locks.request('divine-session-renewal', { signal: queue.signal }, () => {
      hasTurn = true;
      clearTimeout(queueTimer);
      return renew();
    });
  } catch (error) {
    if (hasTurn) throw error;
    return renew();
  } finally {
    clearTimeout(queueTimer);
  }
}

async function renewStoredSession(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  let refreshStatus: number | undefined;
  // The SDK deletes the stored session on any failed refresh, a dropped
  // connection included. Hold the deletion until we know the token is dead.
  const heldRemovals: string[] = [];
  const client = createClient(
    async (input, init) => {
      const response = await fetchImpl(input, init);
      refreshStatus = response.status;
      return response;
    },
    {
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value),
      removeItem: (key) => { heldRemovals.push(key); },
    },
  );

  const sentRefreshToken = client.oauth.getSession()?.refreshToken;
  if (sentRefreshToken && restingRefresh?.refreshToken === sentRefreshToken && Date.now() < restingRefresh.until) {
    return null;
  }

  const credentials = await client.oauth.getSessionWithRefresh();
  if (credentials) return credentials.accessToken ?? null;
  if (!sentRefreshToken || heldRemovals.length === 0) return null;

  // Refresh tokens are single-use, so losing a race with another tab also reads
  // as a refusal. If that tab has already stored the renewed session, use it.
  const stored = client.oauth.getSession();
  if (stored && stored.refreshToken !== sentRefreshToken) return stored.accessToken ?? null;

  if (refreshStatus === 400 || refreshStatus === 401) {
    heldRemovals.forEach((key) => localStorage.removeItem(key));
  } else {
    const delay = restingRefresh?.refreshToken === sentRefreshToken
      ? Math.min(restingRefresh.delay * 2, MAX_REFRESH_RETRY_DELAY_MS)
      : REFRESH_RETRY_DELAY_MS;
    restingRefresh = { refreshToken: sentRefreshToken, until: Date.now() + delay, delay };
  }
  return null;
}

/**
 * How long until the hosted session can be renewed: 0 when a renewal is running
 * or can start now, null when this origin has no refresh token to renew it with
 * or the running renewal has taken too long to count on. An attempt that finds
 * nothing to send is in flight for a moment too, so that is checked last.
 */
export function msUntilDivineRenewal(): number | null {
  const refreshToken = createClient().oauth.getSession()?.refreshToken;
  if (!refreshToken) return null;
  const msResting = restingRefresh?.refreshToken === refreshToken ? restingRefresh.until - Date.now() : 0;
  if (msResting > 0) return msResting;
  return inFlightRefresh && Date.now() - inFlightSince >= RENEWAL_WAIT_MS ? null : 0;
}

export async function refreshDivineSession(
  fetchImpl?: typeof fetch,
): Promise<string | null> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }
  inFlightSince = Date.now();
  inFlightRefresh = inTurnWithOtherTabs(() => renewStoredSession(fetchImpl));
  try {
    return await inFlightRefresh;
  } finally {
    inFlightRefresh = null;
  }
}
