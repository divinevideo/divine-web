// ABOUTME: Tells the shared view event queue whose views it may send
// ABOUTME: Mounted once for the whole app, so it outlives the players that add views

import { useEffect } from 'react';

import { viewEventPublishQueue } from '@/lib/viewEventQueue';

/** While sign-in is still loading the account is unknown, not changed, so the queue is left alone. */
export function useViewEventQueueOwner(pubkey: string | undefined, isAuthPending: boolean): void {
  useEffect(() => {
    if (!isAuthPending) viewEventPublishQueue.setOwner(pubkey ?? null);
  }, [pubkey, isAuthPending]);
}
