// ABOUTME: Remembers the likes and unlikes made in this tab for a few minutes
// ABOUTME: The relay serves a new event minutes after accepting it, so reads alone would undo them

/** Comfortably longer than the relay takes to serve an event it has accepted (about 150 s). */
const REMEMBER_MS = 10 * 60 * 1000;

export interface RecentLikeAction {
  hasLiked: boolean;
  likeEventId: string | null;
  /** The video whose button is still publishing this. Other versions of it ignore the action until it is done. */
  pendingOn?: string;
  /** Likes taken back in this tab, which the relay may still serve. */
  removedLikeIds?: string[];
}

const recentActions = new Map<string, RecentLikeAction & { at: number }>();

// Keyed by `videoReference`, so every version of an edited video shares one action.
function actionKey(userPubkey: string, videoRef: string): string {
  return `${userPubkey}:${videoRef}`;
}

/** Record the viewer's latest action on a video, or forget it when there is none. */
export function setRecentLikeAction(
  userPubkey: string,
  videoRef: string,
  action: RecentLikeAction | undefined,
): void {
  const key = actionKey(userPubkey, videoRef);
  if (action) {
    const now = Date.now();
    for (const [ref, previous] of recentActions) {
      if (now - previous.at > REMEMBER_MS) recentActions.delete(ref);
    }
    recentActions.set(key, { ...action, at: now });
  } else {
    recentActions.delete(key);
  }
}

export function getRecentLikeAction(userPubkey: string, videoRef: string): (RecentLikeAction & { at: number }) | undefined {
  const key = actionKey(userPubkey, videoRef);
  const action = recentActions.get(key);
  if (!action) return undefined;
  if (Date.now() - action.at > REMEMBER_MS) {
    recentActions.delete(key);
    return undefined;
  }
  return action;
}

export function resetRecentLikeActions(): void {
  recentActions.clear();
}
