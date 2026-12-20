import { type NLoginType, NUser, useNostrLogin } from '@nostrify/react/login';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { NostrSigner } from '@nostrify/nostrify';
import { DivineJWTSigner } from '@/lib/DivineJWTSigner';
import { decodeJWT } from '@/lib/jwtDecode';
import { createUserFromLogin, getSafeUserSigner } from '@/lib/nostrLogin';
import { releaseBunkerSignersExcept } from '@/lib/bunkerSignerRegistry';
import { selectCurrentUsers, isJwtResolving } from '@/lib/selectCurrentUsers';

import { useAuthor } from './useAuthor.ts';
import { useDivineSession } from './useDivineSession';
import { useNip07Availability } from './useNip07Availability';

type CurrentUser = {
  pubkey: string;
  signer?: NostrSigner;
  /**
   * How this account signs. Present on every manual login (`NUser` carries it);
   * absent on the hosted-JWT user, which has no `NLoginType` behind it. Callers
   * that need "is this key held locally" must read this rather than testing the
   * signer's class: the login dependency bundles its own copy of the signer
   * package, so `instanceof` compares against a different constructor.
   */
  method?: NUser['method'];
};

// The result of resolving a hosted-JWT signer, tagged with the token it belongs
// to. Tagging lets us ignore a resolution from a previous token after a swap, so
// we never pair a stale pubkey (or stale error) with the current signer.
type JwtResolution =
  | { token: string; pubkey: string }
  | { token: string; error: true };

// The account a hosted token was issued for. keycast access tokens are UCANs
// whose audience is the user's DID; null when the token doesn't say.
function hostedAccountOf(token: string): string | null {
  try {
    const { aud } = decodeJWT(token);
    return typeof aud === 'string' && aud ? aud : null;
  } catch {
    return null;
  }
}

function isSameHostedAccount(tokenA: string, tokenB: string): boolean {
  const account = hostedAccountOf(tokenA);
  return account !== null && account === hostedAccountOf(tokenB);
}

export function useCurrentUser() {
  const { logins } = useNostrLogin();
  const { getValidToken, isExpired, isRenewing, session } = useDivineSession();
  const token = getValidToken();
  const [jwtResolution, setJwtResolution] = useState<JwtResolution>();
  // A resolution outlives its token only to mark the next one as a renewal of
  // the same session, also while that renewal is still under way. Once the
  // session ends, a later token is a new sign-in.
  if (!token && !isRenewing && jwtResolution) {
    setJwtResolution(undefined);
  }
  const jwtSigner = useMemo(() => (
    token ? new DivineJWTSigner({ token }) : null
  ), [token]);

  const loginToUser = useCallback((login: NLoginType): NUser  => {
    return createUserFromLogin(login);
  }, []);

  useEffect(() => {
    let isCancelled = false;

    if (!jwtSigner || !token) {
      return;
    }

    jwtSigner.getPublicKey()
      .then((pubkey) => {
        if (!isCancelled) {
          setJwtResolution({ token, pubkey });
        }
      })
      .catch((error) => {
        if (!isCancelled) {
          console.warn('Skipped invalid JWT session', error);
          setJwtResolution({ token, error: true });
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [jwtSigner, token]);

  // Only honor a resolution that belongs to the CURRENT token. After a token
  // swap, the prior resolution is ignored (both pubkey and error), so the new
  // signer reads as "resolving" rather than briefly pairing with stale data.
  const jwtPubkey =
    jwtResolution && jwtResolution.token === token && 'pubkey' in jwtResolution
      ? jwtResolution.pubkey
      : undefined;
  const jwtError =
    !!jwtResolution && jwtResolution.token === token && 'error' in jwtResolution;

  const hasExtensionLogin = logins.some((login) => login.type === 'extension');
  const nip07Status = useNip07Availability(hasExtensionLogin);

  const loginIds = logins.map((login) => login.id).join(';');

  // A removed login's signer is the last thing holding its sockets open.
  // Reconciling against the surviving ids covers every logout path, including
  // account switching and a login dropped as invalid.
  useEffect(() => {
    releaseBunkerSignersExcept(loginIds ? loginIds.split(';') : []);
  }, [loginIds]);

  const { manualUsers, isExtensionPending } = useMemo(() => {
    const users: CurrentUser[] = [];

    for (const login of logins) {
      // Extension content scripts can inject window.nostr after first render;
      // hold off on extension logins until the availability check settles.
      if (login.type === 'extension' && nip07Status === 'checking') {
        // Nothing usable comes before it, so the current account is still
        // unknown. Report no one rather than briefly showing the next one.
        if (users.length === 0) {
          return { manualUsers: [], isExtensionPending: true };
        }
        continue;
      }

      try {
        const user = loginToUser(login);
        users.push(user);
      } catch (error) {
        if (login.type === 'extension' && nip07Status === 'unavailable') {
          // Expected when the extension was removed or disabled. Sentry
          // captures console.warn, so keep this at info to avoid alert noise.
          console.info('Skipped extension login; no NIP-07 provider found', login.id);
        } else {
          console.warn('Skipped invalid login', login.id, error);
        }
      }
    }

    return { manualUsers: users, isExtensionPending: false };
  }, [logins, loginToUser, nip07Status]);

  const jwtUser = useMemo<CurrentUser | undefined>(() => {
    if (!jwtSigner || !jwtPubkey) {
      return undefined;
    }

    return {
      pubkey: jwtPubkey,
      signer: jwtSigner,
    };
  }, [jwtPubkey, jwtSigner]);

  const users = useMemo(
    // A hosted account being renewed is still the current one, so no other
    // login takes its place meanwhile.
    () => selectCurrentUsers({ hasToken: !!token || isRenewing, jwtUser, jwtError, manualUsers }),
    [token, isRenewing, jwtUser, jwtError, manualUsers],
  );

  const isResolvingJwt = isRenewing || isJwtResolving({
    hasSigner: !!jwtSigner,
    jwtPubkey,
    jwtError,
  });

  const user = users[0];
  // Sign-in is still loading, not logged out: a hosted session is resolving,
  // or the saved login that would be current is waiting for its extension.
  const isAuthPending = !user && (isResolvingJwt || isExtensionPending);
  // The hosted session already signed in here is being renewed, or is resolving
  // the renewed token for the same account: still pending, but for the account
  // already on screen, not a new sign-in. A token for another account, or a new
  // one that doesn't name its account, is a new sign-in.
  const sessionToken = isRenewing ? session?.token : token;
  const isRenewingSession =
    isResolvingJwt && !!sessionToken && !!jwtResolution && 'pubkey' in jwtResolution
    && (jwtResolution.token === sessionToken || isSameHostedAccount(jwtResolution.token, sessionToken));
  const signer = useMemo(() => getSafeUserSigner(user), [user]);
  const author = useAuthor(user?.pubkey);
  const isHostedAccount = !!user?.pubkey && user.pubkey === jwtPubkey;
  const hostedToken = !isExpired && isHostedAccount ? token : null;

  return {
    user,
    users,
    signer,
    hostedToken,
    isHostedAccount,
    isAuthPending,
    isRenewingSession,
    ...author.data,
  };
}
