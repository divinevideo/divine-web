// ABOUTME: Unit tests for series creation tags, episode tag republishing, and concurrent reorder reconciliation

import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import type { VideoList, VideoListMember } from '@/lib/parseVideoListFromEvent';
import {
  buildNewSeriesTags,
  buildRepublishedEpisodeTags,
  buildSeriesRevisionTags,
  reconcileSeriesEpisodeOrder,
} from './seriesMutations';

const OWNER = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

const ep = (n: number) => `34236:${OWNER}:ep-${n}`;

describe('buildNewSeriesTags', () => {
  it('builds a public non-collaborative manual kind 30005 series with required tags', () => {
    expect(buildNewSeriesTags({
      id: 'series-123',
      name: '  Midnight Kitchen  ',
      description: '  Late night recipes  ',
    })).toEqual([
      ['d', 'series-123'],
      ['title', 'Midnight Kitchen'],
      ['description', 'Late night recipes'],
      ['playorder', 'manual'],
      ['series', 'true'],
    ]);
  });
});

describe('buildRepublishedEpisodeTags', () => {
  it('preserves original published_at and all other tags while replacing only the series-marked a tag', () => {
    const original: NostrEvent = {
      id: '1'.repeat(64),
      pubkey: OWNER,
      kind: 34236,
      created_at: 1_700_000_100,
      content: 'Episode copy',
      sig: '2'.repeat(128),
      tags: [
        ['d', 'ep-1'],
        ['title', 'Garlic Toast'],
        ['published_at', '1700000000'],
        ['t', 'cooking'],
        ['a', `30005:${OWNER}:old-series`, '', 'series'],
        ['a', `34236:${OTHER}:inspired`, '', 'inspired-by'],
      ],
    };

    const nextTags = buildRepublishedEpisodeTags(original, `30005:${OWNER}:new-series`);
    expect(nextTags).toEqual([
      ['d', 'ep-1'],
      ['title', 'Garlic Toast'],
      ['published_at', '1700000000'],
      ['t', 'cooking'],
      ['a', `34236:${OTHER}:inspired`, '', 'inspired-by'],
      ['a', `30005:${OWNER}:new-series`, '', 'series'],
    ]);
  });

  it('backfills published_at from original created_at when the video lacked one', () => {
    const original: NostrEvent = {
      id: '1'.repeat(64),
      pubkey: OWNER,
      kind: 34236,
      created_at: 1_700_000_555,
      content: '',
      sig: '2'.repeat(128),
      tags: [['d', 'ep-1'], ['title', 'First']],
    };

    const nextTags = buildRepublishedEpisodeTags(original, `30005:${OWNER}:new-series`);
    expect(nextTags).toContainEqual(['published_at', '1700000555']);
    expect(nextTags).toContainEqual(['a', `30005:${OWNER}:new-series`, '', 'series']);
  });

  it('preserves legacy original publication time when backfilling published_at', () => {
    const original: NostrEvent = {
      id: '1'.repeat(64), pubkey: OWNER, kind: 34236, created_at: 1_700_000_555,
      content: '', sig: '2'.repeat(128),
      tags: [['d', 'ep-1'], ['vine_created_at', '1400000000']],
    };
    expect(buildRepublishedEpisodeTags(original, `30005:${OWNER}:new-series`)).toContainEqual(['published_at', '1400000000']);
  });

  it('preserves case-sensitive d-tags in the target series coordinate', () => {
    const original: NostrEvent = {
      id: '1'.repeat(64),
      pubkey: OWNER,
      kind: 34236,
      created_at: 1_700_000_555,
      content: '',
      sig: '2'.repeat(128),
      tags: [['d', 'ep-1']],
    };

    const mixedCoord = `30005:${OWNER}:Midnight-Kitchen`;
    const nextTags = buildRepublishedEpisodeTags(original, mixedCoord);
    expect(nextTags).toContainEqual(['a', mixedCoord, '', 'series']);
  });
});

describe('buildSeriesRevisionTags', () => {
  it('preserves non-member a/e tags and episode relay hints on save', () => {
    const list: VideoList = {
      id: 'my-series',
      name: 'My Series',
      pubkey: OWNER,
      createdAt: 100,
      members: [
        { type: 'a', value: ep(1), sourceTag: ['a', ep(1), 'wss://relay.divine.video', 'marker'] },
      ],
      memberCount: 1,
      videoCoordinates: [ep(1)],
      public: true,
      sourceTags: [
        ['d', 'my-series'],
        ['title', 'My Series'],
        ['series', 'true'],
        ['a', `30000:${OWNER}:related-list`, 'wss://relay.divine.video'],
        ['e', 'not-a-hex-event-id'],
        ['a', ep(1), 'wss://relay.divine.video', 'marker'],
      ],
    };

    const tags = buildSeriesRevisionTags(list, list.members);
    expect(tags).toContainEqual(['a', `30000:${OWNER}:related-list`, 'wss://relay.divine.video']);
    expect(tags).toContainEqual(['e', 'not-a-hex-event-id']);
    expect(tags).toContainEqual(['a', ep(1), 'wss://relay.divine.video', 'marker']);
  });
});

describe('reconcileSeriesEpisodeOrder', () => {
  it('keeps non-episode items in place, preserves removals, and appends remote additions at the end when reordering', () => {
    const latestMembers: VideoListMember[] = [
      { type: 'a', value: `34236:${OTHER}:guest` },
      { type: 'a', value: ep(1) },
      { type: 'e', value: 'f'.repeat(64) },
      { type: 'a', value: ep(2) },
      { type: 'a', value: ep(3) },
      // ep(4) was added concurrently from another device!
      { type: 'a', value: ep(4) },
    ];

    // User reordered ep(3) ahead of ep(1) and removed ep(2).
    const reconciled = reconcileSeriesEpisodeOrder({
      latestMembers,
      ownerPubkey: OWNER,
      orderedEpisodeCoordinates: [ep(3), ep(1)],
      removedCoordinates: new Set([ep(2)]),
      reordered: true,
    });

    expect(reconciled).toEqual([
      { type: 'a', value: `34236:${OTHER}:guest` },
      { type: 'a', value: ep(3) },
      { type: 'e', value: 'f'.repeat(64) },
      { type: 'a', value: ep(1) },
      { type: 'a', value: ep(4) },
    ]);
  });

  it('preserves remote episode order when the user only removed episodes', () => {
    const latestMembers: VideoListMember[] = [
      { type: 'a', value: ep(3) },
      { type: 'a', value: ep(2) },
      { type: 'a', value: ep(1) },
    ];

    const reconciled = reconcileSeriesEpisodeOrder({
      latestMembers,
      ownerPubkey: OWNER,
      orderedEpisodeCoordinates: [ep(1), ep(3)],
      removedCoordinates: new Set([ep(2)]),
      reordered: false,
    });

    expect(reconciled).toEqual([
      { type: 'a', value: ep(3) },
      { type: 'a', value: ep(1) },
    ]);
  });

  it('preserves original sourceTag relay hints and anchors unloaded episodes in place during reorder', () => {
    const latestMembers: VideoListMember[] = [
      { type: 'a', value: ep(1), sourceTag: ['a', ep(1), 'wss://relay.one'] },
      { type: 'a', value: ep(2), sourceTag: ['a', ep(2), 'wss://relay.two'] },
      { type: 'a', value: ep(3), sourceTag: ['a', ep(3), 'wss://relay.three'] },
    ];

    // ep(2) was unloaded when the dialog opened, so user only reordered ep(3) ahead of ep(1).
    const reconciled = reconcileSeriesEpisodeOrder({
      latestMembers,
      ownerPubkey: OWNER,
      orderedEpisodeCoordinates: [ep(3), ep(1)],
      removedCoordinates: new Set(),
      reordered: true,
      initialSeriesEpisodeCoordinates: [ep(1), ep(2), ep(3)],
    });

    expect(reconciled).toEqual([
      { type: 'a', value: ep(3), sourceTag: ['a', ep(3), 'wss://relay.three'] },
      { type: 'a', value: ep(2), sourceTag: ['a', ep(2), 'wss://relay.two'] },
      { type: 'a', value: ep(1), sourceTag: ['a', ep(1), 'wss://relay.one'] },
    ]);
  });
});
