// ABOUTME: Unit tests for building authoritative series episode slots with watched, playing, and New states

import { describe, expect, it } from 'vitest';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import type { ParsedVideoData } from '@/types/video';
import { buildSeriesEpisodeSlots, shouldMaskSeriesEpisodeThumbnail } from './seriesEpisodeSlots';

const CREATOR = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

function makeVideo(ep: number, createdAt: number, overrides: Partial<ParsedVideoData> = {}): ParsedVideoData {
  return {
    id: `event-${ep}`,
    pubkey: CREATOR,
    kind: 34236,
    createdAt,
    content: `Episode ${ep}`,
    videoUrl: `https://media.divine.video/ep-${ep}.mp4`,
    title: `Episode ${ep}`,
    hashtags: [],
    vineId: `ep-${ep}`,
    isVineMigrated: false,
    reposts: [],
    ...overrides,
  };
}

function makeSeries(episodeDTags: string[]): VideoList {
  const members = [
    { type: 'a' as const, value: `34236:${OTHER}:guest-clip` },
    ...episodeDTags.map((dTag) => ({ type: 'a' as const, value: `34236:${CREATOR}:${dTag}` })),
  ];
  return {
    id: 'midnight-kitchen',
    name: 'Midnight Kitchen',
    pubkey: CREATOR,
    createdAt: 100,
    members,
    memberCount: members.length,
    videoCoordinates: members.map((m) => m.value),
    public: true,
    sourceTags: [['d', 'midnight-kitchen'], ['series', 'true']],
  };
}

describe('buildSeriesEpisodeSlots', () => {
  it('preserves authoritative episode numbering across missing episodes and ignores non-episode items', () => {
    const series = makeSeries(['ep-1', 'ep-2', 'ep-3']);
    const videos = [makeVideo(1, 100), makeVideo(3, 300)];

    const slots = buildSeriesEpisodeSlots({
      series,
      videos,
      currentIndex: 1,
      watchedAddresses: new Set([`${CREATOR}:34236:ep-1`]),
      seenWhenOpened: new Map([[`${CREATOR}:34236:ep-1`, 200_000]]),
    });

    expect(slots).toHaveLength(3);
    expect(slots[0]).toMatchObject({ number: 1, playerIndex: 0, progress: 'watched', isNew: false });
    expect(slots[1]).toMatchObject({ number: 2, progress: 'unwatched', isNew: false });
    expect(slots[1].playerIndex).toBeUndefined();
    expect(slots[1].video).toBeUndefined();
    expect(slots[2]).toMatchObject({ number: 3, playerIndex: 1, progress: 'playing', isNew: false });
  });

  it('marks an unwatched episode as New only when published strictly after the latest prior watch time', () => {
    const series = makeSeries(['ep-1', 'ep-2', 'ep-3', 'ep-4']);
    const videos = [
      makeVideo(1, 100),
      makeVideo(2, 150),
      makeVideo(3, 300),
      makeVideo(4, 400),
    ];

    // Viewer previously watched ep-1 at t=200s; currently playing ep-3.
    // ep-2 was published at 150s (before lastVisit 200s) -> NOT new.
    // ep-3 is currently playing -> NOT new.
    // ep-4 was published at 400s (after lastVisit 200s) and unwatched -> NEW!
    const slots = buildSeriesEpisodeSlots({
      series,
      videos,
      currentIndex: 2,
      watchedAddresses: new Set([`${CREATOR}:34236:ep-1`]),
      seenWhenOpened: new Map([
        [`${CREATOR}:34236:ep-1`, 200_000],
        [`${CREATOR}:34236:ep-2`, null],
        [`${CREATOR}:34236:ep-3`, null],
        [`${CREATOR}:34236:ep-4`, null],
      ]),
    });

    expect(slots.map((slot) => ({ n: slot.number, progress: slot.progress, isNew: slot.isNew }))).toEqual([
      { n: 1, progress: 'watched', isNew: false },
      { n: 2, progress: 'unwatched', isNew: false },
      { n: 3, progress: 'playing', isNew: false },
      { n: 4, progress: 'unwatched', isNew: true },
    ]);
  });

  it('marks nothing as New for a first-time viewer who has never watched any episode', () => {
    const series = makeSeries(['ep-1', 'ep-2']);
    const videos = [makeVideo(1, 100), makeVideo(2, 500)];

    const slots = buildSeriesEpisodeSlots({
      series,
      videos,
      currentIndex: 0,
      watchedAddresses: new Set(),
      seenWhenOpened: new Map([
        [`${CREATOR}:34236:ep-1`, null],
        [`${CREATOR}:34236:ep-2`, null],
      ]),
    });

    expect(slots.every((slot) => !slot.isNew)).toBe(true);
  });

  it('marks only the first occurrence of a repeated episode as playing', () => {
    const series = makeSeries(['ep-1', 'ep-2', 'ep-1']);
    const videos = [makeVideo(1, 100), makeVideo(2, 200)];

    const slots = buildSeriesEpisodeSlots({
      series,
      videos,
      currentIndex: 0,
      watchedAddresses: new Set(),
      seenWhenOpened: new Map(),
    });

    expect(slots.map((slot) => slot.progress)).toEqual(['playing', 'unwatched', 'unwatched']);
  });
});

it('masks the series thumbnail when a different revision needs an adult viewer', () => {
  expect(shouldMaskSeriesEpisodeThumbnail(makeVideo(1, 100, { inheritedAgeRestriction: true }))).toBe(true);
});
