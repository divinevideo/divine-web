// ABOUTME: Withdraws the account's nutzap receive record while the account may not receive
// ABOUTME: Runs at the app root without a wallet, and keeps trying until the relay has taken it

import { useEffect } from 'react';
import { useNostr } from '@nostrify/react';

import { PRIMARY_RELAY } from '@/config/relays';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import type { RelaySource } from '@/lib/cashu/relayRead';

const RETRY_MS = 2 * 60_000;

/**
 * While `restricted` is true, make sure the signed-in account's kind 10019 is
 * withdrawn, so nobody is told they can pay an account that may not be paid.
 *
 * It needs no wallet key, so it works for an account whose wallet is not
 * opened at all. When there is nothing to withdraw it asks the signer for
 * nothing. A failed attempt is repeated every two minutes while this stays mounted.
 */
export function useNutzapRetraction(restricted: boolean): void {
  const { user, signer } = useCurrentUser();
  const { nostr } = useNostr();
  const pubkey = user?.pubkey;

  useEffect(() => {
    if (!restricted || !pubkey || !signer) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const attempt = async () => {
      try {
        const [{ retractNutzapInfo }, { createIndexedDbWalletStore }, { readUntilEose }] = await Promise.all([
          import('@/lib/cashu/nutzapRetraction'),
          import('@/lib/cashu/walletStore'),
          import('@/lib/cashu/relayRead'),
        ]);
        if (cancelled) return;
        const source = nostr as unknown as RelaySource & {
          event: (event: Parameters<typeof nostr.event>[0], options?: { signal?: AbortSignal; relays?: string[] }) => Promise<unknown>;
        };
        await retractNutzapInfo({
          pubkey,
          signer,
          nostr: {
            readComplete: (filters, relayUrl, signal) => readUntilEose(source, relayUrl, filters, signal),
            event: (event, options) => source.event(event, options),
          },
          store: createIndexedDbWalletStore(pubkey),
          relayUrl: PRIMARY_RELAY.url,
        });
      } catch (error) {
        console.warn('[cashu] Nutzap receive record not withdrawn yet; trying again later', error);
        if (!cancelled) timer = setTimeout(() => void attempt(), RETRY_MS);
      }
    };
    void attempt();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [restricted, pubkey, signer, nostr]);
}
