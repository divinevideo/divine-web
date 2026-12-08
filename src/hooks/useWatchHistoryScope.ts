// ABOUTME: Picks the account whose local watch history applies right now
// ABOUTME: Holds that account through a hosted token renewal and flags a sign-in still resolving

import { useState } from 'react';

import { useCurrentUser } from './useCurrentUser';

interface WatchHistoryScope {
  /** The account's pubkey, or undefined for signed-out viewing. */
  scope: string | undefined;
  /** A sign-in is still resolving, so whose history applies is not known yet. */
  isPending: boolean;
}

export function useWatchHistoryScope(): WatchHistoryScope {
  const { user, isAuthPending, isRenewingSession } = useCurrentUser();
  const pubkey = user?.pubkey;
  // A hosted token renewal has no user for a moment, but it is the same account.
  // State rather than a ref, so a render React discards cannot leave it stale.
  const [heldScope, setHeldScope] = useState(pubkey);
  if (!isRenewingSession && heldScope !== pubkey) setHeldScope(pubkey);

  return {
    scope: isRenewingSession ? heldScope : pubkey,
    isPending: isAuthPending && !isRenewingSession,
  };
}
