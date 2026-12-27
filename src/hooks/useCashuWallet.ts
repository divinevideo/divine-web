// ABOUTME: React access to the current account's built-in Cashu wallet
// ABOUTME: Loads the wallet code on demand and keeps one wallet instance per account

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNostr } from '@nostrify/react';
import type { NostrSigner } from '@nostrify/nostrify';

import { PRIMARY_RELAY, PROFILE_RELAYS, getRelayUrls } from '@/config/relays';
import { getDefaultCashuMints, getLightningAddressApiUrl, isCashuWalletEnabled, isNutzapSendEnabled } from '@/config/wallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAccountEnforcement } from '@/hooks/useAccountEnforcement';
import { useProtectedMinorStatus } from '@/hooks/useProtectedMinorStatus';
import { noteLightningRegistrationSettled } from '@/lib/cashu/lightningRegistrationSignal';
import { readUntilEose, type RelaySource } from '@/lib/cashu/relayRead';
import type { CashuWallet, WalletNostrClient, WalletSnapshot } from '@/lib/cashu/wallet';

const EMPTY_SNAPSHOT: WalletSnapshot = Object.freeze({
  status: 'idle',
  mints: [],
  balances: {},
  total: 0,
  pendingTotal: 0,
  deposits: [],
  undeliveredNutzaps: 0,
  heldNutzaps: { count: 0, total: 0 },
});

/** The longest a caller of `openWallet` waits for a wallet's first load. */
const OPEN_WALLET_WAIT_MS = 4000;

/** The app's relay pool: pooled queries and publishes, plus direct access to one relay. */
type AppNostr = Pick<WalletNostrClient, 'query' | 'event'> & RelaySource;

interface WalletEntry {
  wallet: Promise<CashuWallet>;
  /** The signer is rebuilt when a hosted session renews; the wallet always uses the latest. */
  signer: { current: NostrSigner };
  isHosted: boolean;
  promptsOnUse: boolean;
  nostr: { current: AppNostr };
  /** Whether the account may not send or receive right now. The wallet asks before each such action. */
  paused: { current: boolean };
  /** Set when the app lets go of the wallet. It may still be finishing something. */
  released: { current: boolean };
}

const entries = new Map<string, WalletEntry>();

// One account is active at a time. Dropping the others keeps their decrypted wallet keys out of memory.
function forgetInactiveWallets(pubkey?: string): void {
  for (const [other, entry] of entries) {
    if (other !== pubkey) {
      // Nothing updates a dropped wallet's `paused` any more, so it must not
      // go on to register a Lightning address by what it last knew.
      entry.released.current = true;
      entries.delete(other);
    }
  }
}

function getWalletEntry(
  pubkey: string,
  signer: NostrSigner,
  nostr: AppNostr,
  { isHosted, promptsOnUse }: { isHosted: boolean; promptsOnUse: boolean },
): WalletEntry {
  forgetInactiveWallets(pubkey);
  const lightningAddressApiUrl = getLightningAddressApiUrl();
  let entry = entries.get(pubkey);
  if (entry && (entry.isHosted !== isHosted || (lightningAddressApiUrl && entry.promptsOnUse !== promptsOnUse))) {
    forgetInactiveWallets();
    entry = undefined;
  }
  if (!entry) {
    const signerRef = { current: signer };
    const nostrRef = { current: nostr };
    const pausedRef = { current: false };
    const releasedRef = { current: false };
    const liveSigner: NostrSigner = {
      getPublicKey: () => signerRef.current.getPublicKey(),
      signEvent: (event) => signerRef.current.signEvent(event),
      get nip44() {
        return signerRef.current.nip44;
      },
    };
    const liveNostr: WalletNostrClient = {
      readComplete: (filters, relayUrl, signal) => readUntilEose(nostrRef.current, relayUrl, filters, signal),
      query: (filters, options) => nostrRef.current.query(filters, options),
      event: (event, options) => nostrRef.current.event(event, options),
    };
    const wallet = Promise.all([
      import('@/lib/cashu/wallet'),
      import('@/lib/cashu/mint'),
      import('@/lib/cashu/walletStore'),
      import('@/lib/cashu/lightningAddress'),
      import('@/lib/zaps/blockedSenders'),
    ]).then(([
      { CashuWallet },
      { createMintOps },
      { createIndexedDbWalletStore },
      { createLightningAddressApi },
      { loadBlockedSenders, rememberedMuteListOf },
    ]) => new CashuWallet({
      pubkey,
      signer: liveSigner,
      nostr: liveNostr,
      mint: createMintOps(),
      store: createIndexedDbWalletStore(pubkey),
      relayUrl: PRIMARY_RELAY.url,
      defaultMints: getDefaultCashuMints(),
      // Hosted accounts get a wallet without asking, but only after the wallet
      // has checked the account's own relays for one: a hosted key can be an
      // imported key. Any other account gets one when its owner adds a mint.
      autoCreate: isHosted,
      lookupRelays: getRelayUrls(PROFILE_RELAYS),
      nutzapsEnabled: isNutzapSendEnabled(),
      paused: () => pausedRef.current,
      released: () => releasedRef.current,
      lightningRegistrationSettled: () => noteLightningRegistrationSettled(pubkey),
      blockedSenders: () => loadBlockedSenders({
        pubkey,
        readComplete: liveNostr.readComplete,
        relayUrl: PRIMARY_RELAY.url,
        rememberedMuteList: rememberedMuteListOf(pubkey),
      }),
      // No Web Locks means no wallet: two tabs could overwrite each other's ecash.
      locks: navigator.locks ?? null,
      lightningAddress: lightningAddressApiUrl
        ? createLightningAddressApi({ baseUrl: lightningAddressApiUrl, signer: liveSigner })
        : undefined,
      lightningSyncAllowed: () => !promptsOnUse && !releasedRef.current,
      mintUrlOptions: { allowInsecureLocal: import.meta.env.DEV },
    }));
    entry = { wallet, signer: signerRef, isHosted, promptsOnUse, nostr: nostrRef, paused: pausedRef, released: releasedRef };
    entries.set(pubkey, entry);
    wallet.catch(() => {
      if (entries.get(pubkey)?.wallet === wallet) entries.delete(pubkey);
    });
  }
  entry.signer.current = signer;
  entry.nostr.current = nostr;
  if (entry.paused.current) {
    entry.paused.current = false;
    // The account may receive again. A wallet that stayed open through the
    // restriction is already loaded, so it is told to put its receive record back.
    void entry.wallet.then((open) => open.resume()).catch(() => undefined);
    if (isHosted && lightningAddressApiUrl) {
      void entry.wallet.then((open) => open.syncLightningAddress({ afterCurrent: true })).catch(() => undefined);
    }
  }
  return entry;
}

/** Forget the cached wallet instances. Balances stay in IndexedDB. */
export function resetCashuWallets(): void {
  forgetInactiveWallets();
}

const noSubscription = () => () => {};

export type AccountStanding = 'allowed' | 'restricted' | 'unknown';

export interface UseCashuWalletResult {
  /** The wallet feature is on and this account may use it. */
  available: boolean;
  /**
   * The account is known to be barred from sending and receiving: a marked
   * minor, or suspended, banned or closed. Its receive record is withdrawn.
   */
  restricted: boolean;
  /**
   * The account's standing could not be checked, so there is no wallet for
   * now. Different from `restricted`, and from a check that has not run yet.
   */
  checkFailed: boolean;
  /**
   * Check the account's standing now. `allowed`: it may send and receive.
   * `restricted`: it may not. `unknown`: that could not be checked, which is
   * not permission.
   */
  confirmStanding: () => Promise<AccountStanding>;
  /**
   * The account's wallet as it is now, loaded, or null when the account may
   * not use one or it cannot be opened. `account-changed` means the original
   * account context became stale while opening the wallet.
   */
  openWallet: () => Promise<CashuWallet | null | 'account-changed'>;
  recoverLightningAddress: (pubkey: string) => void;
  wallet: CashuWallet | null;
  snapshot: WalletSnapshot;
  /** Read the wallet from the relay, creating it if there is none. Safe to call repeatedly. */
  load: () => Promise<void>;
}

/**
 * The current account's wallet.
 *
 * With `autoLoad`, a wallet is loaded (and created when missing) as soon as
 * the account is known, but only hosted accounts can be given a new wallet
 * without asking. Extension and bunker signers load on demand, so signing in
 * never raises approval prompts nobody asked for.
 *
 * `active` says the person has something open that uses the wallet. For
 * those signers that is when the account's standing is checked, since the
 * check is a signed request. Pass it only while the thing is actually open.
 */
export function useCashuWallet(options: { autoLoad?: boolean; active?: boolean } = {}): UseCashuWalletResult {
  const { user, signer, isHostedAccount, isAuthPending } = useCurrentUser();
  const { nostr } = useNostr();
  const minor = useProtectedMinorStatus();

  const pubkey = user?.pubkey;
  const enabled = isCashuWalletEnabled() && !!pubkey && !!signer;
  const promptsOnUse = user?.method === 'extension' || user?.method === 'bunker';
  // Who asks for the account's standing unprompted: the app root, for signers
  // that do not prompt, and whatever the person has open. Everything else reads.
  const enforcement = useAccountEnforcement({
    enabled: enabled && ((!!options.autoLoad && !promptsOnUse) || !!options.active),
  });

  const isMinor = minor.isKnown && minor.state === 'protected';
  const currentAccount = useRef<{
    pubkey: typeof pubkey;
    signer: typeof signer;
    isHosted: boolean;
    minorKnown: boolean;
    isMinor: boolean;
  }>();
  useLayoutEffect(() => {
    currentAccount.current = { pubkey, signer, isHosted: isHostedAccount, minorKnown: minor.isKnown, isMinor };
    return () => {
      currentAccount.current = undefined;
    };
  }, [pubkey, signer, isHostedAccount, minor.isKnown, isMinor]);
  const restricted = enabled && (isMinor || enforcement.state === 'enforced');
  // Fail closed while either check is pending or unknown.
  const available = enabled && minor.isKnown && !isMinor && enforcement.state === 'clear';
  const checkFailed = enabled && !restricted && !available && enforcement.failed;
  const { confirm } = enforcement;
  /** Whether `account` is the one this render was for: not another account, signer or kind of sign-in. */
  const isRenderedAccount = useCallback(
    (account: typeof currentAccount.current): account is NonNullable<typeof currentAccount.current> => !!account
      && account.pubkey === pubkey && account.signer === signer && account.isHosted === isHostedAccount,
    [pubkey, signer, isHostedAccount],
  );
  const confirmStanding = useCallback(async (): Promise<AccountStanding> => {
    // The minor verdict as it is now, not as it was when this was rendered: a
    // zap holds this function from the tap and asks again seconds later. Once
    // this instance has unmounted, or the account or its signer has changed,
    // there is no verdict for the account it was asked about.
    const minorNow = (): AccountStanding | undefined => {
      const account = currentAccount.current;
      if (!isRenderedAccount(account)) return 'unknown';
      if (account.isMinor) return 'restricted';
      if (!enabled || !account.minorKnown) return 'unknown';
      return undefined;
    };
    const before = minorNow();
    if (before) return before;
    const state = await confirm();
    const after = minorNow();
    if (after) return after;
    return state === 'clear' ? 'allowed' : state === 'enforced' ? 'restricted' : 'unknown';
  }, [enabled, isRenderedAccount, confirm]);

  const [loaded, setLoaded] = useState<{
    pubkey: string;
    isHosted: boolean;
    promptsOnUse: boolean;
    wallet: CashuWallet;
  } | null>(null);
  const wallet = available && loaded && loaded.pubkey === pubkey && loaded.isHosted === isHostedAccount
    && loaded.promptsOnUse === promptsOnUse
    ? loaded.wallet
    : null;
  const [recoveryPubkey, recoverLightningAddress] = useState<string>();

  useLayoutEffect(() => {
    if (!available || !pubkey || !signer) {
      // A wallet already open for this account stops sending and receiving at once.
      const open = pubkey ? entries.get(pubkey) : undefined;
      if (open) {
        open.paused.current = true;
        if (open.isHosted !== isHostedAccount) forgetInactiveWallets();
      }
      setLoaded(null);
      // Signed out, or not allowed a wallet: forget any wallet held for a
      // previous account. Not while the sign-in is still being looked up,
      // though. A zap dialog or wallet panel starts that way each time it
      // opens under a hosted session, and so does a session being renewed;
      // neither says the account has gone, and the app root is using its wallet.
      if (pubkey || !isAuthPending) forgetInactiveWallets(pubkey);
      return;
    }
    let cancelled = false;
    getWalletEntry(pubkey, signer, nostr as unknown as AppNostr, { isHosted: isHostedAccount, promptsOnUse }).wallet
      .then((instance) => {
        if (!cancelled) setLoaded({ pubkey, isHosted: isHostedAccount, promptsOnUse, wallet: instance });
      })
      .catch((error) => {
        console.warn('[cashu] Wallet code failed to load', error);
      });
    return () => {
      cancelled = true;
    };
  }, [available, pubkey, signer, nostr, isHostedAccount, isAuthPending, promptsOnUse]);

  // When the person opens something that uses the wallet, bring the answer up
  // to date: a restriction placed, or lifted, while the tab sat open is then
  // seen. `confirm` asks only if the answer is over a minute old.
  const { active } = options;
  useEffect(() => {
    if (active && enabled) void confirm().catch(() => undefined);
  }, [active, enabled, confirm]);

  const openWallet = useCallback(async (): Promise<CashuWallet | null | 'account-changed'> => {
    if (!pubkey || !signer) return null;
    const account = currentAccount.current;
    if (!isRenderedAccount(account)) return 'account-changed';
    // Asked here too, so a wallet is never opened for an account that may not have one.
    const standing = await confirmStanding();
    if (currentAccount.current !== account) return 'account-changed';
    if (standing !== 'allowed') return null;
    try {
      const instance = await getWalletEntry(pubkey, signer, nostr as unknown as AppNostr, {
        isHosted: isHostedAccount,
        promptsOnUse,
      }).wallet;
      if (currentAccount.current !== account) return 'account-changed';
      // Wait only for a first load, and not for long. A wallet already found
      // absent or unreadable is not looked for again here (that is several
      // relay reads), and a zap paid some other way must not sit behind a
      // slow relay, mint or signer. A wallet that is not ready is simply not used.
      const status = instance.getSnapshot().status;
      if (status === 'idle' || status === 'loading') {
        const loading = instance.load().catch((error) => {
          console.warn('[cashu] Wallet did not load', error);
        });
        await Promise.race([loading, new Promise((resolve) => setTimeout(resolve, OPEN_WALLET_WAIT_MS))]);
      }
      return currentAccount.current === account ? instance : 'account-changed';
    } catch (error) {
      if (currentAccount.current !== account) return 'account-changed';
      console.warn('[cashu] Wallet could not be opened', error);
      return null;
    }
  }, [pubkey, signer, nostr, isHostedAccount, promptsOnUse, isRenderedAccount, confirmStanding]);

  const snapshot = useSyncExternalStore(
    wallet?.subscribe ?? noSubscription,
    wallet?.getSnapshot ?? (() => EMPTY_SNAPSHOT),
  );

  const load = useCallback(async () => {
    if (!wallet) return;
    // Loading collects incoming nutzaps, so the account's standing is settled
    // first. The answer on hand may be old: nothing asks while a tab simply
    // stays open, and this is often the first thing to happen after a long while.
    if ((await confirmStanding()) !== 'allowed') return;
    await wallet.load();
    // Settle anything a previous attempt left in flight.
    void wallet.refresh();
    // Collect any nutzaps that arrived while this account was away.
    void wallet.claimNutzaps().catch((error) => console.warn('[cashu] Nutzap collection failed', error));
    // Each run signs requests to the Lightning address server, so it is left
    // out for signers that would ask the user to approve every one.
    if (!promptsOnUse) {
      void wallet.syncLightningAddress().catch((error) => console.warn('[cashu] Lightning address sync failed', error));
    }
  }, [wallet, promptsOnUse, confirmStanding]);

  useEffect(() => {
    if (options.autoLoad && wallet && !promptsOnUse) {
      void load();
    }
  }, [options.autoLoad, wallet, promptsOnUse, load]);

  useEffect(() => {
    if (!recoveryPubkey || isAuthPending) return;
    if (pubkey !== recoveryPubkey || !isHostedAccount || isMinor || promptsOnUse) {
      recoverLightningAddress(undefined);
      return;
    }
    if (!wallet) return;
    recoverLightningAddress(undefined);
    void wallet.syncLightningAddress({ afterCurrent: true }).catch(() => undefined);
  }, [recoveryPubkey, isAuthPending, pubkey, isHostedAccount, isMinor, promptsOnUse, wallet]);

  return useMemo(
    () => ({ available, restricted, checkFailed, confirmStanding, openWallet, recoverLightningAddress, wallet, snapshot, load }),
    [available, restricted, checkFailed, confirmStanding, openWallet, wallet, snapshot, load],
  );
}
