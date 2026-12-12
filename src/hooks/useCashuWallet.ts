// ABOUTME: React access to the current account's built-in Cashu wallet
// ABOUTME: Loads the wallet code on demand and keeps one wallet instance per account

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useNostr } from '@nostrify/react';
import type { NostrSigner } from '@nostrify/nostrify';

import { PRIMARY_RELAY } from '@/config/relays';
import { getDefaultCashuMints, isCashuWalletEnabled, isNutzapSendEnabled } from '@/config/wallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useProtectedMinorStatus } from '@/hooks/useProtectedMinorStatus';
import type { CashuWallet, WalletNostrClient, WalletSnapshot } from '@/lib/cashu/wallet';

const EMPTY_SNAPSHOT: WalletSnapshot = Object.freeze({
  status: 'idle',
  mints: [],
  balances: {},
  total: 0,
  pendingTotal: 0,
  deposits: [],
  undeliveredNutzaps: 0,
});

interface WalletEntry {
  wallet: Promise<CashuWallet>;
  /** The signer is rebuilt when a hosted session renews; the wallet always uses the latest. */
  signer: { current: NostrSigner };
  nostr: { current: WalletNostrClient };
}

const entries = new Map<string, WalletEntry>();

function getWalletEntry(pubkey: string, signer: NostrSigner, nostr: WalletNostrClient): WalletEntry {
  let entry = entries.get(pubkey);
  if (!entry) {
    const signerRef = { current: signer };
    const nostrRef = { current: nostr };
    const liveSigner: NostrSigner = {
      getPublicKey: () => signerRef.current.getPublicKey(),
      signEvent: (event) => signerRef.current.signEvent(event),
      get nip44() {
        return signerRef.current.nip44;
      },
    };
    const liveNostr: WalletNostrClient = {
      query: (filters, options) => nostrRef.current.query(filters, options),
      event: (event, options) => nostrRef.current.event(event, options),
    };
    const wallet = Promise.all([
      import('@/lib/cashu/wallet'),
      import('@/lib/cashu/mint'),
      import('@/lib/cashu/walletStore'),
    ]).then(([{ CashuWallet }, { createMintOps }, { createLocalWalletStore }]) => new CashuWallet({
      pubkey,
      signer: liveSigner,
      nostr: liveNostr,
      mint: createMintOps(),
      store: createLocalWalletStore(pubkey),
      relayUrl: PRIMARY_RELAY.url,
      defaultMints: getDefaultCashuMints(),
      nutzapsEnabled: isNutzapSendEnabled(),
      mintUrlOptions: { allowInsecureLocal: import.meta.env.DEV },
    }));
    entry = { wallet, signer: signerRef, nostr: nostrRef };
    entries.set(pubkey, entry);
    wallet.catch(() => entries.delete(pubkey));
  }
  entry.signer.current = signer;
  entry.nostr.current = nostr;
  return entry;
}

/** Forget every wallet instance. Local balances stay in storage; decrypted keys do not stay in memory. */
export function resetCashuWallets(): void {
  entries.clear();
}

const noSubscription = () => () => {};

export interface UseCashuWalletResult {
  /** The wallet feature is on and this account may use it. */
  available: boolean;
  wallet: CashuWallet | null;
  snapshot: WalletSnapshot;
  /** Read the wallet from the relay, creating it if there is none. Safe to call repeatedly. */
  load: () => Promise<void>;
}

/**
 * The current account's wallet.
 *
 * With `autoLoad`, a wallet is loaded (and created when missing) as soon as
 * the account is known, but only for signers that do not prompt: a hosted
 * session or a local key. Extension and bunker signers load on demand, so
 * signing in never raises approval prompts nobody asked for.
 */
export function useCashuWallet(options: { autoLoad?: boolean } = {}): UseCashuWalletResult {
  const { user, signer } = useCurrentUser();
  const { nostr } = useNostr();
  const minor = useProtectedMinorStatus();

  const pubkey = user?.pubkey;
  // Fail closed while the protected-minor check is pending or unknown.
  const available = isCashuWalletEnabled() && !!pubkey && !!signer && minor.isKnown && minor.state !== 'protected';
  const promptsOnUse = user?.method === 'extension' || user?.method === 'bunker';

  const [wallet, setWallet] = useState<CashuWallet | null>(null);

  useEffect(() => {
    if (!available || !pubkey || !signer) {
      setWallet(null);
      return;
    }
    let cancelled = false;
    getWalletEntry(pubkey, signer, nostr as unknown as WalletNostrClient).wallet
      .then((instance) => {
        if (!cancelled) setWallet(instance);
      })
      .catch((error) => {
        console.warn('[cashu] Wallet code failed to load', error);
      });
    return () => {
      cancelled = true;
    };
  }, [available, pubkey, signer, nostr]);

  const snapshot = useSyncExternalStore(
    wallet?.subscribe ?? noSubscription,
    wallet?.getSnapshot ?? (() => EMPTY_SNAPSHOT),
  );

  const load = useCallback(async () => {
    if (!wallet) return;
    await wallet.load();
    // Collect any nutzaps that arrived while this account was away.
    void wallet.claimNutzaps().catch((error) => console.warn('[cashu] Nutzap collection failed', error));
  }, [wallet]);

  useEffect(() => {
    if (options.autoLoad && wallet && !promptsOnUse) {
      void load();
    }
  }, [options.autoLoad, wallet, promptsOnUse, load]);

  return useMemo(() => ({ available, wallet, snapshot, load }), [available, wallet, snapshot, load]);
}
