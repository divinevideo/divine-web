// ABOUTME: App-root hook-up that makes sure a signed-in account's wallet exists
// ABOUTME: Separate from the wallet panel so the app shell does not pull in the panel's UI

import { useCashuWallet } from '@/hooks/useCashuWallet';

/** Loads (and when missing, creates) the wallet for signers that do not prompt, and collects incoming nutzaps. */
export function CashuWalletAutoInit() {
  useCashuWallet({ autoLoad: true });
  return null;
}
