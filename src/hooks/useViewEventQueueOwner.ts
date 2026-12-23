// ABOUTME: Tells the shared view event queue whose views it may send
// ABOUTME: Mounted once for the whole app, so it outlives the players that add views

import { useLayoutEffect } from 'react';

import { useNostrPublishEvent } from '@/hooks/useNostrPublish';
import { viewEventPublishQueue } from '@/lib/viewEventQueue';

type ViewPublisher = ReturnType<typeof useNostrPublishEvent>;
type ViewQueueAccount = Parameters<typeof useNostrPublishEvent>[0] & { isRenewingSession: boolean };
let currentPublisher: ViewPublisher | undefined;

/** A queued view can outlive its player and the session token the player used. */
export function publishQueuedViewEvent(template: Parameters<ViewPublisher>[0]) {
  if (!currentPublisher) throw new Error('No active view event publisher');
  return currentPublisher(template);
}

/** Only a renewal of the same hosted account can retain its views during sign-in. */
export function useViewEventQueueOwner({ user, signer, isRenewingSession }: ViewQueueAccount): void {
  const publish = useNostrPublishEvent({ user, signer });
  const pubkey = user?.pubkey;

  useLayoutEffect(() => {
    currentPublisher = pubkey ? publish : undefined;
    if (!isRenewingSession) viewEventPublishQueue.setOwner(pubkey ?? null);
    viewEventPublishQueue.setPaused(isRenewingSession);
  }, [pubkey, publish, isRenewingSession]);

  useLayoutEffect(() => () => {
    currentPublisher = undefined;
    viewEventPublishQueue.setOwner(null);
    viewEventPublishQueue.setPaused(false);
  }, []);
}
