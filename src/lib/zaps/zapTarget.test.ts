import { describe, expect, it } from 'vitest';

import { zapTargetCoordinate, zapTargetFromVideo } from './zapTarget';

const CREATOR = 'aa'.repeat(32);
const VIDEO_ID = 'cc'.repeat(32);
const video = { id: VIDEO_ID, pubkey: CREATOR, kind: 34236, vineId: 'loop-1' };

describe('zap targets', () => {
  it('builds a video target with its d tag', () => {
    const target = zapTargetFromVideo(video);
    expect(target).toEqual({ pubkey: CREATOR, event: { id: VIDEO_ID, kind: 34236, dTag: 'loop-1' } });
    expect(zapTargetCoordinate(target)).toBe(`34236:${CREATOR}:loop-1`);
  });

  it('has no coordinate for a profile or a non-addressable event', () => {
    expect(zapTargetCoordinate({ pubkey: CREATOR })).toBeNull();
    expect(zapTargetCoordinate({ pubkey: CREATOR, event: { id: VIDEO_ID, kind: 1 } })).toBeNull();
  });
});
