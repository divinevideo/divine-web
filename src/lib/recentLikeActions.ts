// ABOUTME: Remembers the likes and unlikes made in this tab for a few minutes
// ABOUTME: The relay serves a new event minutes after accepting it, so reads alone would undo them

import type { UserInteractions } from '@/types/video';

/** Comfortably longer than the relay takes to serve an event it has accepted (about 150 s). */
const REMEMBER_MS = 10 * 60 * 1000;

export interface RecentLikeAction {
  hasLiked: boolean;
  likeEventId: string | null;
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
    recentActions.set(key, { ...action, at: Date.now() });
  } else {
    recentActions.delete(key);
  }
}

export function getRecentLikeAction(userPubkey: string, videoRef: string): RecentLikeAction | undefined {
  const key = actionKey(userPubkey, videoRef);
  const action = recentActions.get(key);
  if (!action) return undefined;
  if (Date.now() - action.at > REMEMBER_MS) {
    recentActions.delete(key);
    return undefined;
  }
  return { hasLiked: action.hasLiked, likeEventId: action.likeEventId };
}

/** What a relay read says, corrected by what the viewer just did here. */
export function withRecentLikeAction(
  userPubkey: string,
  videoRef: string,
  interactions: UserInteractions,
): UserInteractions {
  return { ...interactions, ...getRecentLikeAction(userPubkey, videoRef) };
}

export function resetRecentLikeActions(): void {
  recentActions.clear();
}
