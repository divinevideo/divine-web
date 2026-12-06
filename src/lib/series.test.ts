// ABOUTME: Tests how a creator's public series are recognized and ordered

import { nip19 } from 'nostr-tools';
import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { parseVideoListFromEvent, type VideoList } from '@/lib/parseVideoListFromEvent';
import {
  decodeCreatorPubkey,
  isSeriesList,
  selectCreatorSeries,
  getSeriesEpisodeCoordinates,
} from './series';

const CREATOR = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

function videoList(overrides: Partial<VideoList> = {}): VideoList {
  const pubkey = overrides.pubkey ?? CREATOR;
  const videoCoordinates = overrides.videoCoordinates ?? [`34236:${pubkey}:episode-1`];
  return {
    id: 'my-series',
    name: 'My series',
    pubkey,
    createdAt: 10,
    members: videoCoordinates.map((value) => ({ type: 'a' as const, value })),
    memberCount: videoCoordinates.length,
    videoCoordinates,
    public: true,
    sourceTags: [['d', 'my-series'], ['series', 'true']],
    ...overrides,
  };
}

describe('decodeCreatorPubkey', () => {
  it('accepts hex, npub and nprofile', () => {
    expect(decodeCreatorPubkey(CREATOR.toUpperCase())).toBe(CREATOR);
    expect(decodeCreatorPubkey(nip19.npubEncode(CREATOR))).toBe(CREATOR);
    expect(decodeCreatorPubkey(nip19.nprofileEncode({ pubkey: CREATOR }))).toBe(CREATOR);
  });

  it('rejects anything that does not name a person', () => {
    expect(decodeCreatorPubkey(undefined)).toBeNull();
    expect(decodeCreatorPubkey('not-a-key')).toBeNull();
    expect(decodeCreatorPubkey(nip19.noteEncode('c'.repeat(64)))).toBeNull();
    expect(decodeCreatorPubkey(nip19.npubEncode('aa'))).toBeNull();
  });
});

describe('isSeriesList', () => {
  it('recognizes the series marker', () => {
    expect(isSeriesList(videoList())).toBe(true);
  });

  it('rejects a plain video list and a marker that is not true', () => {
    expect(isSeriesList(videoList({ sourceTags: [['d', 'my-series']] }))).toBe(false);
    expect(isSeriesList(videoList({ sourceTags: [['series', 'false']] }))).toBe(false);
  });
});

describe('getSeriesEpisodeCoordinates', () => {
  it("keeps only the creator's own short videos, in list order", () => {
    const list = videoList({
      videoCoordinates: [
        `34236:${CREATOR}:episode-2`,
        `34236:${OTHER}:someone-elses`,
        `34235:${CREATOR}:long-video`,
        `34236:${CREATOR}:`,
        `34236:${CREATOR}:episode-1`,
      ],
    });

    expect(getSeriesEpisodeCoordinates(list)).toEqual([
      `34236:${CREATOR}:episode-2`,
      `34236:${CREATOR}:episode-1`,
    ]);
  });

  it('needs the address to name the creator in lowercase hex, as the app does', () => {
    const list = videoList({
      videoCoordinates: [
        `34236:${CREATOR.toUpperCase()}:shouted`,
        `34236:${CREATOR}:episode-1`,
      ],
    });

    expect(getSeriesEpisodeCoordinates(list)).toEqual([`34236:${CREATOR}:episode-1`]);
  });
});

describe('selectCreatorSeries', () => {
  it("returns the creator's series with episodes, newest first", () => {
    const older = videoList({ id: 'older', createdAt: 10 });
    const newer = videoList({ id: 'newer', createdAt: 30 });
    const plainList = videoList({ id: 'plain', createdAt: 40, sourceTags: [['d', 'plain']] });
    const empty = videoList({ id: 'empty', createdAt: 50, videoCoordinates: [`34236:${OTHER}:theirs`] });
    const someoneElses = videoList({ id: 'theirs', pubkey: OTHER, createdAt: 60 });

    expect(
      selectCreatorSeries([older, plainList, empty, newer, someoneElses], CREATOR).map((list) => list.id),
    ).toEqual(['newer', 'older']);
  });
});

describe('series read from a published list event', () => {
  it('recognizes a kind 30005 event tagged as a series and counts its episodes', () => {
    const event: NostrEvent = {
      id: 'd'.repeat(64),
      pubkey: CREATOR,
      created_at: 100,
      kind: 30005,
      tags: [
        ['d', 'my-series'],
        ['title', 'My series'],
        ['series', 'true'],
        ['a', `34236:${CREATOR}:episode-1`],
        ['a', `34236:${OTHER}:theirs`],
        ['a', `34236:${CREATOR}:episode-2`],
      ],
      content: '',
      sig: 'e'.repeat(128),
    };

    const list = parseVideoListFromEvent(event);
    expect(list).not.toBeNull();
    expect(selectCreatorSeries([list!], CREATOR).map((series) => series.id)).toEqual(['my-series']);
    expect(getSeriesEpisodeCoordinates(list!)).toEqual([
      `34236:${CREATOR}:episode-1`,
      `34236:${CREATOR}:episode-2`,
    ]);
  });
});
