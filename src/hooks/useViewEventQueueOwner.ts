// ABOUTME: Tells the shared view event queue whose views it may send
// ABOUTME: Mounted once for the whole app, so it outlives the players that add views

import { useLayoutEffect } from 'react';

import { viewEventPublishQueue } from '@/lib/viewEventQueue';

/** Only a renewal of the same hosted account can retain its views during sign-in. */
export function useViewEventQueueOwner(pubkey: string | undefined, isRenewingSession: boolean): void {
  useLayoutEffect(() => {
    if (!isRenewingSession) viewEventPublishQueue.setOwner(pubkey ?? null);
  }, [pubkey, isRenewingSession]);
}
