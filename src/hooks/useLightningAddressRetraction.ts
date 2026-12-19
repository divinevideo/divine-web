// ABOUTME: Removes the account's Lightning address registration while the account is marked as a minor
// ABOUTME: Runs at the app root without a wallet, and keeps trying until the server has taken it

import { useEffect, useRef, useState } from 'react';

import { getLightningAddressApiUrl } from '@/config/wallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { onLightningRegistrationSettled } from '@/lib/cashu/lightningRegistrationSignal';
import { debugLog } from '@/lib/debug';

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
 * A failed attempt is repeated every two minutes while the account stays
 * marked. Once the server has answered, the request is sent again only when
 * something changes: the mark, the account, its signer (a renewed hosted
 * session has a new one), or a wallet reporting that a registration request
 * for this account has just ended, with an answer or without one. The request
 * is harmless to repeat.
 *
 * That last case is a registration already on its way when the mark arrived.
 * The removal can reach the server first and find nothing, and the
 * registration then lands behind it. The wallet does not remove it: it does
 * not know the mark, and the app may have let go of it since. So it reports
 * the request and this removes again, with the current signer, the same
 * account check and the same retry.
 *
 * `onFinishedLate` is called when a dispatched removal succeeds or loses its
 * answer after this stopped waiting, if the same unmarked hosted account is
 * current. The caller must confirm that the account may receive again.
 */
export function useLightningAddressRetraction(markedMinor: boolean, onFinishedLate?: (pubkey: string) => void): void {
  const { user, signer, isHostedAccount, isAuthPending } = useCurrentUser();
  const pubkey = user?.pubkey;
  const promptsOnUse = user?.method === 'extension' || user?.method === 'bunker';
  const baseUrl = getLightningAddressApiUrl();
  const recoveryPubkey = isHostedAccount && !markedMinor && !promptsOnUse ? pubkey : undefined;
  const finishedLate = useRef({ pubkey: recoveryPubkey, callback: onFinishedLate, isAuthPending });
  finishedLate.current = { pubkey: recoveryPubkey, callback: onFinishedLate, isAuthPending };
  const pendingRecovery = useRef(new Set<string>());
  useEffect(() => {
    if (isAuthPending) return;
    const account = recoveryPubkey && pendingRecovery.current.has(recoveryPubkey) ? recoveryPubkey : undefined;
    pendingRecovery.current.clear();
    if (account) finishedLate.current.callback?.(account);
  }, [isAuthPending, recoveryPubkey]);

  // Counts registration requests that ended for the current account. Each one
  // runs the removal below again; for an unmarked account that does nothing.
  const [registrationsSettled, setRegistrationsSettled] = useState(0);
  const currentPubkey = useRef(pubkey);
  currentPubkey.current = pubkey;
  useEffect(() => onLightningRegistrationSettled((account) => {
    if (account === currentPubkey.current) setRegistrationsSettled((count) => count + 1);
  }), []);

  useEffect(() => {
    if (!markedMinor || !isHostedAccount || !pubkey || !signer || !baseUrl || promptsOnUse) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const recoverIfEligible = () => {
      const recovery = finishedLate.current;
      if (recovery.pubkey === pubkey) recovery.callback?.(pubkey);
      else if (recovery.isAuthPending) pendingRecovery.current.add(pubkey);
    };

    const attempt = async () => {
      let dispatched = false;
      try {
        const { createLightningAddressApi } = await import('@/lib/cashu/lightningAddress');
        if (cancelled) return;
        // The server takes the account from the signature. A signer for any
        // other account would remove that account's registration instead.
        if ((await signer.getPublicKey()) !== pubkey || cancelled) return;
        const removed = await createLightningAddressApi({ baseUrl, signer }).unregister(pubkey, () => {
          dispatched = !cancelled;
          return dispatched;
        });
        if (cancelled && removed) recoverIfEligible();
      } catch (error) {
        if (cancelled) {
          if (dispatched) recoverIfEligible();
          return;
        }
        // Not a warning: it would be reported, tied to a minor's account, on
        // every attempt for as long as the tab stays open.
        debugLog('[cashu] Lightning address registration not removed yet', error);
        timer = setTimeout(() => void attempt(), RETRY_MS);
      }
    };
    void attempt();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [markedMinor, isHostedAccount, pubkey, signer, baseUrl, promptsOnUse, registrationsSettled]);
}
