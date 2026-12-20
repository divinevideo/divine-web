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

function actionKey(userPubkey: string, videoId: string): string {
  return `${userPubkey}:${videoId}`;
}

/** Record the viewer's latest action on a video, or forget it when there is none. */
export function setRecentLikeAction(
  userPubkey: string,
  videoId: string,
  action: RecentLikeAction | undefined,
): void {
  const key = actionKey(userPubkey, videoId);
  if (action) {
    recentActions.set(key, { ...action, at: Date.now() });
  } else {
    recentActions.delete(key);
  }
}

export function getRecentLikeAction(userPubkey: string, videoId: string): RecentLikeAction | undefined {
  const key = actionKey(userPubkey, videoId);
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
  videoId: string,
  interactions: UserInteractions,
): UserInteractions {
  return { ...interactions, ...getRecentLikeAction(userPubkey, videoId) };
}

export function resetRecentLikeActions(): void {
  recentActions.clear();
}
