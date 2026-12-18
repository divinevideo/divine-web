// ABOUTME: Removes the account's Lightning address registration while the account is marked as a minor
// ABOUTME: Runs at the app root without a wallet, and keeps trying until the server has taken it

import { useEffect, useRef } from 'react';

import { getLightningAddressApiUrl } from '@/config/wallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';

const RETRY_MS = 2 * 60_000;

/**
 * While `markedMinor` is true, make sure the signed-in account has no
 * Lightning address registration, so its address stops resolving.
 *
 * The wallet never registers a marked account. This covers the account that
 * registered first and was marked afterwards: the registration lives on the
 * name server, which does not know about the mark. Removing it needs no
 * wallet key, only a request signed by the account, so it works although the
 * account's wallet is closed. Quotes already handed out stay on the server.
 *
 * The mark belongs to the hosted (Keycast) session, and the current account
 * is not always that session's account: when the session has expired, or its
 * signer cannot be used, the app falls back to another login stored in the
 * browser while the mark is still remembered. So this acts only when the
 * current account is the hosted one. Anything else would remove the
 * registration of an account the mark was never read for.
 *
 * A signer that would ask the person to approve the request is never asked,
 * because there is no telling beforehand whether there is anything to remove.
 * A failed attempt is repeated every two minutes while this stays mounted.
 * Once the server has answered it is not asked again, until the page is
 * reloaded or the hosted session is renewed; the request is harmless to
 * repeat.
 *
 * `onFinishedLate` is called when a removal that removed something completes
 * after this stopped waiting for it, when the same hosted account is still
 * current and no longer marked. The caller must confirm the account may
 * receive before it has a wallet register.
 */
export function useLightningAddressRetraction(markedMinor: boolean, onFinishedLate?: () => void): void {
  const { user, signer, isHostedAccount } = useCurrentUser();
  const pubkey = user?.pubkey;
  const promptsOnUse = user?.method === 'extension' || user?.method === 'bunker';
  const baseUrl = getLightningAddressApiUrl();
  const recoveryPubkey = isHostedAccount && !markedMinor && !promptsOnUse ? pubkey : undefined;
  const finishedLate = useRef({ pubkey: recoveryPubkey, callback: onFinishedLate });
  finishedLate.current = { pubkey: recoveryPubkey, callback: onFinishedLate };

  useEffect(() => {
    if (!markedMinor || !isHostedAccount || !pubkey || !signer || !baseUrl || promptsOnUse) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const attempt = async () => {
      try {
        const { createLightningAddressApi } = await import('@/lib/cashu/lightningAddress');
        if (cancelled) return;
        // The server takes the account from the signature. A signer for any
        // other account would remove that account's registration instead.
        if ((await signer.getPublicKey()) !== pubkey || cancelled) return;
        const removed = await createLightningAddressApi({ baseUrl, signer }).unregister(pubkey, () => !cancelled);
        if (cancelled && removed && finishedLate.current.pubkey === pubkey) {
          finishedLate.current.callback?.();
        }
      } catch (error) {
        if (cancelled) return;
        console.warn('[cashu] Lightning address registration not removed yet', error);
        timer = setTimeout(() => void attempt(), RETRY_MS);
      }
    };
    void attempt();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [markedMinor, isHostedAccount, pubkey, signer, baseUrl, promptsOnUse]);
}
