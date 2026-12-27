// ABOUTME: The counts kept per video on top of the totals that come with it
// ABOUTME: Shared by the query that loads them and the like and repost buttons that adjust them

export interface VideoReaction {
  pubkey: string;
  eventId: string;
  timestamp: number;
  type: 'like' | 'repost';
}

export interface VideoSocialMetrics {
  likeCount: number;
  repostCount: number;
  viewCount: number;
  loopCount: number;
  commentCount: number;
  // Reaction data for showing who liked/reposted
  likes: VideoReaction[];
  reposts: VideoReaction[];
}

/** For a video whose counts were never loaded. */
export function emptySocialMetrics(): VideoSocialMetrics {
  return { likeCount: 0, repostCount: 0, viewCount: 0, loopCount: 0, commentCount: 0, likes: [], reposts: [] };
}
