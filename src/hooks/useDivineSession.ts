// ABOUTME: Manages the hosted Divine JWT session storage and expiration handling
// ABOUTME: Preserves legacy storage keys so existing sessions survive the rename

import { useCallback, useEffect, useState } from 'react';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { getJWTExpiration } from '@/lib/jwtDecode';
import { setJwtCookie } from '@/lib/crossSubdomainAuth';
import { msUntilDivineRenewal, refreshDivineSession, RENEWAL_WAIT_MS } from '@/lib/divineLogin';

// Legacy key names stay in place so existing hosted-login sessions survive this rename.
const TOKEN_KEY = 'keycast_jwt_token';
const EXPIRATION_KEY = 'keycast_jwt_expiration';
const SESSION_START_KEY = 'keycast_session_start';
const REMEMBER_ME_KEY = 'keycast_remember_me';
const EMAIL_KEY = 'keycast_email';
const BUNKER_URL_KEY = 'keycast_bunker_url';

const JWT_LIFETIME_MS = 24 * 60 * 60 * 1000; // 24 hours
const REMEMBER_ME_DURATION_MS = 7 * 24 * 60 * 60 * 1000; // 1 week
const EXPIRATION_WARNING_MS = 60 * 60 * 1000; // 1 hour before expiration
const SAME_TOKEN_RETRY_MS = 60 * 1000;

export interface DivineSession {
  token: string;
  email?: string;
  expiresAt: number;
  sessionStart: number;
  rememberMe: boolean;
  bunkerUrl?: string;
}

export interface DivineSessionState {
  session: DivineSession | null;
  isExpired: boolean;
  isExpiringSoon: boolean;
  needsReauth: boolean;
}

function isRenewalNear(msUntilRenewal: number | null): boolean {
  return msUntilRenewal !== null && msUntilRenewal <= RENEWAL_WAIT_MS;
}

export function useDivineSession() {
  const [token, setToken] = useLocalStorage<string | null>(TOKEN_KEY, null);
  const [expiration, setExpiration] = useLocalStorage<number | null>(
    EXPIRATION_KEY,
    null
  );
  const [sessionStart, setSessionStart] = useLocalStorage<number | null>(
    SESSION_START_KEY,
    null
  );
  const [rememberMe, setRememberMe] = useLocalStorage<boolean>(
    REMEMBER_ME_KEY,
    false
  );
  const [email, setEmail] = useLocalStorage<string | null>(EMAIL_KEY, null);
  const [bunkerUrl, setBunkerUrl] = useLocalStorage<string | null>(BUNKER_URL_KEY, null);

  const [state, setState] = useState<DivineSessionState>({
    session: null,
    isExpired: false,
    isExpiringSoon: false,
    needsReauth: false,
  });

  // The expired session whose renewal failed. It keeps the expiry too, because
  // another tab's new token and its expiry arrive one after the other.
  const [unrenewed, setUnrenewed] = useState<{ token: string; expiration: number } | null>(null);
  // The token has expired, but its renewal is running or about to start. Worked
  // out while rendering, so a component that mounts meanwhile agrees at once.
  const isRenewing = !!token && !!expiration && !rememberMe && Date.now() > expiration
    && !(unrenewed?.token === token && unrenewed.expiration === expiration)
    && isRenewalNear(msUntilDivineRenewal());

  // Update state when storage values change
  useEffect(() => {
    // The same two values getValidToken() needs, so that both agree on whether
    // someone is signed in. The start time can be missing.
    if (!token || !expiration) {
      setState({
        session: null,
        isExpired: false,
        isExpiringSoon: false,
        needsReauth: false,
      });
      return;
    }

    const now = Date.now();
    const startedAt = sessionStart ?? now;
    const isExpired = now > expiration;
    const isExpiringSoon = now > expiration - EXPIRATION_WARNING_MS;
    const sessionAge = now - startedAt;
    const sessionExpired = sessionAge > REMEMBER_ME_DURATION_MS;

    // If remember me is disabled and token expired, need reauth
    const needsReauth = !rememberMe && isExpired;

    // If session is older than 1 week (even with remember me), need reauth
    const needsReauthDueToAge = sessionExpired;

    setState({
      session: {
        token,
        email: email || undefined,
        expiresAt: expiration,
        sessionStart: startedAt,
        rememberMe,
        bunkerUrl: bunkerUrl || undefined,
      },
      isExpired,
      isExpiringSoon,
      needsReauth: needsReauth || needsReauthDueToAge,
    });
  }, [token, expiration, sessionStart, rememberMe, email, bunkerUrl]);

  /**
   * Save a new session after login or registration
   */
  const saveSession = useCallback(
      (
        newToken: string,
        userEmail: string | null = null,
        shouldRememberMe: boolean = false
      ) => {
      const now = Date.now();

      // Try to get the real expiration from the JWT token
      let expiresAt = getJWTExpiration(newToken);

      // Fallback to 24 hours if JWT doesn't have exp claim
      if (!expiresAt) {
        console.warn('[useDivineSession] JWT token missing exp claim, using 24h default');
        expiresAt = now + JWT_LIFETIME_MS;
      } else {
        console.log('[useDivineSession] JWT expires at:', new Date(expiresAt).toISOString());
        console.log('[useDivineSession] Time until expiration:', Math.round((expiresAt - now) / 1000 / 60), 'minutes');
      }

      setToken(newToken);
      setExpiration(expiresAt);
      setSessionStart(now);
      setEmail(userEmail);
      setRememberMe(shouldRememberMe);

      // Share JWT session across subdomains via cookie
      setJwtCookie({
        token: newToken,
        expiration: expiresAt,
        sessionStart: now,
        rememberMe: shouldRememberMe,
        email: userEmail || undefined,
      });
    },
    [setToken, setExpiration, setSessionStart, setEmail, setRememberMe]
  );

  /**
   * Update session with a new token (after re-authentication)
   * Preserves the original session start time
   */
  const refreshSession = useCallback(
    (newToken: string) => {
      const now = Date.now();

      // Try to get the real expiration from the JWT token
      let expiresAt = getJWTExpiration(newToken);

      // Fallback to 24 hours if JWT doesn't have exp claim
      if (!expiresAt) {
        console.warn('[useDivineSession] JWT token missing exp claim, using 24h default');
        expiresAt = now + JWT_LIFETIME_MS;
      } else {
        console.log('[useDivineSession] Refreshed JWT expires at:', new Date(expiresAt).toISOString());
      }

      setToken(newToken);
      setExpiration(expiresAt);
      // Keep original sessionStart to track 1-week limit

      // Update JWT cookie with refreshed token
      setJwtCookie({
        token: newToken,
        expiration: expiresAt,
        sessionStart: sessionStart ?? now,
        rememberMe,
        email: email || undefined,
        bunkerUrl: bunkerUrl || undefined,
      });
    },
    [setToken, setExpiration, sessionStart, rememberMe, email, bunkerUrl]
  );

  /**
   * Save bunker URL (called after successful bunker connection)
   */
  const saveBunkerUrl = useCallback(
    (url: string) => {
      console.log('[useDivineSession] Saving bunker URL for persistent reconnection');
      setBunkerUrl(url);

      // Update JWT cookie with bunker URL
      if (token && expiration) {
        setJwtCookie({
          token,
          expiration,
          sessionStart: sessionStart ?? Date.now(),
          rememberMe,
          email: email || undefined,
          bunkerUrl: url,
        });
      }
    },
    [setBunkerUrl, token, expiration, sessionStart, rememberMe, email]
  );

  /**
   * Get saved bunker URL
   */
  const getSavedBunkerUrl = useCallback((): string | null => {
    return bunkerUrl;
  }, [bunkerUrl]);

  // Proactively renew the hosted access token before it expires, using the
  // refresh token the @divinevideo/login SDK stored on the origin where the
  // user logged in. Keeps the session alive instead of hard-expiring. On
  // origins without a stored refresh token (e.g. subdomains) the SDK returns
  // null and we leave the session untouched (today's behavior).
  useEffect(() => {
    if (!token || !expiration) {
      return;
    }

    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // A token that is still valid stays usable whatever its renewal did, and
    // gets another attempt once it has expired.
    const stopWaiting = () => {
      if (!cancelled && Date.now() > expiration) setUnrenewed({ token, expiration });
    };

    const attemptRefresh = async () => {
      // Guard against overlapping attempts (e.g. the timer firing while a
      // visibility-triggered attempt is still in flight, or rapid tab toggles).
      if (cancelled || inFlight) {
        return;
      }
      inFlight = true;
      clearTimeout(timer);
      // The request goes on, since its answer may hold the only valid refresh token.
      const waitTimer = setTimeout(stopWaiting, RENEWAL_WAIT_MS);
      let newToken: string | null = null;
      try {
        newToken = await refreshDivineSession();
        if (cancelled) return;
        if (newToken && newToken !== token) {
          refreshSession(newToken);
          return;
        }
      } catch {
        // Refresh unavailable or failed — leave the existing session untouched.
      } finally {
        inFlight = false;
        clearTimeout(waitTimer);
      }
      if (cancelled) return;
      // A refresh token that could not be checked rests before its next attempt.
      // If that is moments away, as when this token expired while resting, wait for it.
      // If the SDK handed back the same token, its clock check does not see the expiry yet.
      const msUntilRetry = newToken ? SAME_TOKEN_RETRY_MS : msUntilDivineRenewal();
      if (newToken || !msUntilRetry || !isRenewalNear(msUntilRetry)) stopWaiting();
      if (msUntilRetry) {
        timer = setTimeout(() => { void attemptRefresh(); }, msUntilRetry);
      }
    };

    const REFRESH_LEAD_MS = 60 * 1000;
    const msUntilRefresh = expiration - Date.now() - REFRESH_LEAD_MS;
    if (msUntilRefresh <= 0) {
      void attemptRefresh();
    } else {
      timer = setTimeout(() => { void attemptRefresh(); }, msUntilRefresh);
    }

    // Background tabs throttle setTimeout and a sleeping computer can stop it, so
    // the pre-expiry timer can drift past expiry. When someone comes back, re-check
    // and renew if we're at/within the refresh window. Cheap when far from expiry:
    // the SDK returns cached creds without a network call and the guard above
    // skips applying an unchanged token.
    const onVisible = () => {
      if (
        !cancelled &&
        document.visibilityState === 'visible' &&
        Date.now() >= expiration - REFRESH_LEAD_MS
      ) {
        void attemptRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      cancelled = true;
      if (timer) {
        clearTimeout(timer);
      }
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
    // `isRenewing` is here so that a render which finds the token expired starts
    // the renewal it reports, whatever caused that render.
  }, [token, expiration, refreshSession, isRenewing]);

  /**
   * Clear *this origin's* session keys.
   *
   * Intentionally does NOT clear the cross-subdomain `divine_jwt` cookie:
   * automatic expiry on one subdomain shouldn't log the user out everywhere.
   * `hydrateLoginFromCookie` already refuses to hydrate from an expired
   * cookie payload, so leaving the cookie behind is safe.
   *
   * Explicit logout (AccountSwitcher) calls `clearJwtCookie()` directly.
   */
  const clearSession = useCallback(() => {
    setToken(null);
    setExpiration(null);
    setSessionStart(null);
    setEmail(null);
    setRememberMe(false);
    setBunkerUrl(null);
  }, [setToken, setExpiration, setSessionStart, setEmail, setRememberMe, setBunkerUrl]);

  /**
   * Get valid token, or null if expired/missing
   */
  const getValidToken = useCallback((): string | null => {
    if (!token || !expiration) return null;

    const now = Date.now();
    if (now > expiration) {
      // Access token expired. Do NOT destroy the session here — the refresh
      // effect renews it from the login server's refresh token. Return null so
      // callers don't use a stale token until the renewed one lands. (With
      // rememberMe we still hand back the token so the existing UI can prompt.)
      if (!rememberMe) {
        return null;
      }
      return token;
    }

    return token;
  }, [token, expiration, rememberMe]);

  return {
    ...state,
    isRenewing,
    saveSession,
    refreshSession,
    clearSession,
    getValidToken,
    saveBunkerUrl,
    getSavedBunkerUrl,
  };
}
