// ABOUTME: App-root hook-up that makes sure a signed-in account's wallet exists
// ABOUTME: Separate from the wallet panel so the app shell does not pull in the panel's UI

import { useCashuWallet } from '@/hooks/useCashuWallet';
import { useLightningAddressRetraction } from '@/hooks/useLightningAddressRetraction';
import { useNutzapRetraction } from '@/hooks/useNutzapRetraction';
import { useProtectedMinorStatus } from '@/hooks/useProtectedMinorStatus';

/**
 * Loads (and when missing, creates) the wallet for signers that do not prompt,
 * and collects incoming nutzaps. For an account that may not receive, it
 * withdraws the account's nutzap receive record. For an account marked as a
 * minor, it also removes the account's Lightning address registration.
 */
export function CashuWalletAutoInit() {
  const { restricted, openWallet } = useCashuWallet({ autoLoad: true });
  // `openWallet` answers only for an account that may have a wallet, so this
  // puts a record back only where one belongs.
  useNutzapRetraction(restricted, () => {
    void openWallet().then((wallet) => wallet?.resume()).catch(() => undefined);
  });
  // Only the mark, not every restriction: the name server already refuses to
  // resolve a suspended or banned account, and their registration comes back
  // into use when the restriction ends.
  const minor = useProtectedMinorStatus();
  useLightningAddressRetraction(minor.isKnown && minor.state === 'protected', () => {
    // A removal went through after it stopped being waited for, which is what
    // happens when the mark is lifted mid-request. `openWallet` answers only
    // for an account that may have a wallet now, so this registers again only
    // where an address belongs.
    void openWallet().then((wallet) => wallet?.syncLightningAddress({ afterCurrent: true })).catch(() => undefined);
  });
  return null;
}
