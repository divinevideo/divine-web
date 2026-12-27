import { describe, expect, it } from 'vitest';
import { buildProfileStats } from './profileStats';
import type { ParsedVideoData } from '@/types/video';

function makeVideo(overrides: Partial<ParsedVideoData> = {}): ParsedVideoData {
  return {
    id: 'video-1',
    pubkey: 'pubkey-1',
    kind: 34236,
    createdAt: 1700000000,
    content: '',
    videoUrl: 'https://example.com/video.mp4',
    hashtags: [],
    vineId: 'vine-id',
    isVineMigrated: false,
    reposts: [],
    ...overrides,
  };
}

describe('buildProfileStats', () => {
  it('prefers archive stats over currently loaded profile videos for classic totals', () => {
    const stats = buildProfileStats({
      funnelcakeProfile: {
        pubkey: 'pubkey-1',
        video_count: 398,
        follower_count: 63,
        following_count: 0,
        total_loops: 2256,
        total_views: 2578,
        total_reactions: 59696,
      },
      loadedVideos: [
        makeVideo({
          isVineMigrated: true,
          loopCount: 100,
        }),
      ],
      archiveStats: {
        classicVineCount: 398,
        originalLoopCount: 2300000000,
      },
      joinedDate: null,
      joinedDateLoading: false,
      hasNextPage: true,
    });

    expect(stats.classicVineCount).toBe(398);
    expect(stats.originalLoopCount).toBe(2300000000);
    expect(stats.totalLoops).toBe(2578);
  });

  it('falls back to watch-duration loops when unified views are unavailable', () => {
    const stats = buildProfileStats({
      funnelcakeProfile: {
        pubkey: 'pubkey-1',
        video_count: 1,
        follower_count: 0,
        following_count: 0,
        total_loops: 12.6,
        total_reactions: 0,
      },
      loadedVideos: [],
      joinedDate: null,
    });

    expect(stats.totalLoops).toBe(12);
  });

  it('surfaces archived_loops from the profile immediately before archive pagination finishes', () => {
    const stats = buildProfileStats({
      funnelcakeProfile: {
        pubkey: 'pubkey-1',
        video_count: 597,
        follower_count: 2289,
        following_count: 0,
        total_loops: 328099,
        total_views: 517506,
        archived_loops: 8129352476,
        total_reactions: 12786,
      },
      loadedVideos: [],
      archiveStats: undefined,
      joinedDate: new Date('2013-04-04T12:25:17Z'),
      hasNextPage: true,
    });

    expect(stats.isClassicViner).toBe(true);
    expect(stats.originalLoopCount).toBe(8129352476);
    expect(stats.classicVineCount).toBeUndefined();
    expect(stats.totalLoops).toBe(517506);
  });

  it('keeps uncapped profile archived_loops even when compact archiveStats reports a lower loop sum', () => {
    const stats = buildProfileStats({
      funnelcakeProfile: {
        pubkey: 'pubkey-1',
        video_count: 597,
        follower_count: 2289,
        following_count: 0,
        total_loops: 328099,
        total_views: 517506,
        archived_loops: 8129352476,
        total_reactions: 12786,
      },
      loadedVideos: [],
      archiveStats: {
        classicVineCount: 597,
        originalLoopCount: 12000,
      },
      joinedDate: new Date('2013-04-04T12:25:17Z'),
      hasNextPage: true,
    });

    expect(stats.classicVineCount).toBe(597);
    expect(stats.originalLoopCount).toBe(8129352476);
  });
});
