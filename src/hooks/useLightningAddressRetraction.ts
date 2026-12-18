// ABOUTME: Removes the account's Lightning address registration while the account is marked as a minor
// ABOUTME: Runs at the app root without a wallet, and keeps trying until the server has taken it

import { useEffect } from 'react';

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
 * Only for accounts Keycast marks, which sign without asking. A signer that
 * would ask the person to approve the request is never asked, because there
 * is no telling beforehand whether there is anything to remove. A failed
 * attempt is repeated every two minutes while this stays mounted. Once the
 * server has answered, it is not asked again for that account until the page
 * is reloaded.
 */
export function useLightningAddressRetraction(markedMinor: boolean): void {
  const { user, signer } = useCurrentUser();
  const pubkey = user?.pubkey;
  const promptsOnUse = user?.method === 'extension' || user?.method === 'bunker';
  const baseUrl = getLightningAddressApiUrl();

  useEffect(() => {
    if (!markedMinor || !pubkey || !signer || !baseUrl || promptsOnUse) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const attempt = async () => {
      try {
        const { createLightningAddressApi } = await import('@/lib/cashu/lightningAddress');
        if (cancelled) return;
        // The server takes the account from the signature. A signer for any
        // other account would remove that account's registration instead.
        if ((await signer.getPublicKey()) !== pubkey || cancelled) return;
        await createLightningAddressApi({ baseUrl, signer }).unregister();
      } catch (error) {
        console.warn('[cashu] Lightning address registration not removed yet', error);
        if (!cancelled) timer = setTimeout(() => void attempt(), RETRY_MS);
      }
    };
    void attempt();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [markedMinor, pubkey, signer, baseUrl, promptsOnUse]);
}
