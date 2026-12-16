// ABOUTME: What a zap is aimed at: a creator, optionally through one of their videos
// ABOUTME: No Lightning or network code, so video cards can import it without loading the zap flow

import type { NutzapTarget } from '@/lib/cashu/nip61';
import type { ParsedVideoData } from '@/types/video';

/** What is being zapped: a creator, optionally through one of their videos. */
export type ZapTarget = NutzapTarget;

export function zapTargetFromVideo(video: Pick<ParsedVideoData, 'id' | 'pubkey' | 'kind' | 'vineId'>): ZapTarget {
  return {
    pubkey: video.pubkey,
    event: { id: video.id, kind: video.kind, ...(video.vineId ? { dTag: video.vineId } : {}) },
  };
}

/** `kind:pubkey:d` for an addressable target, otherwise null. */
export function zapTargetCoordinate(target: ZapTarget): string | null {
  const event = target.event;
  if (!event || event.kind < 30000 || event.kind >= 40000 || event.dTag === undefined) return null;
  return `${event.kind}:${target.pubkey}:${event.dTag}`;
}
