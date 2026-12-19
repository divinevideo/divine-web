// ABOUTME: Tests how a creator's public series are recognized and ordered

import { nip19 } from 'nostr-tools';
import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { parseVideoListFromEvent, type VideoList } from '@/lib/parseVideoListFromEvent';
import {
  buildSeriesCoordinate,
  buildSeriesPlayUrl,
  decodeCreatorPubkey,
  extractSeriesCoordinateFromTags,
  filterSeriesEpisodes,
  getSeriesChosenCoverCoordinate,
  getSeriesCoverCoordinate,
  getSeriesCoverListImage,
  getSeriesEpisodeCoordinates,
  getSeriesEpisodeNumber,
  isSeriesList,
  parseSeriesCoordinate,
  selectCreatorSeries,
  SERIES_LIST_KIND,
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

describe('parseSeriesCoordinate', () => {
  it('parses a valid kind 30005 coordinate including d-tags with colons', () => {
    expect(parseSeriesCoordinate(`30005:${CREATOR}:season:1`, CREATOR)).toEqual({
      pubkey: CREATOR,
      dTag: 'season:1',
      coordinate: `30005:${CREATOR}:season:1`,
    });
    expect(SERIES_LIST_KIND).toBe(30005);
  });

  it('rejects wrong kinds, uppercase or invalid pubkeys, empty d-tags, and mismatched authors', () => {
    expect(parseSeriesCoordinate(undefined)).toBeNull();
    expect(parseSeriesCoordinate(`30000:${CREATOR}:my-series`)).toBeNull();
    expect(parseSeriesCoordinate(`30005:${CREATOR.toUpperCase()}:my-series`)).toBeNull();
    expect(parseSeriesCoordinate(`30005:${CREATOR}:`)).toBeNull();
    expect(parseSeriesCoordinate(`30005:${OTHER}:my-series`, CREATOR)).toBeNull();
  });
});

describe('extractSeriesCoordinateFromTags', () => {
  it('reads only a series-marked a tag owned by the video author', () => {
    const tags = [
      ['a', `30005:${CREATOR}:unmarked`],
      ['a', `30005:${OTHER}:other-series`, '', 'series'],
      ['a', `30005:${CREATOR}:real-series`, 'wss://relay.divine.video', 'series'],
    ];

    expect(extractSeriesCoordinateFromTags(tags, CREATOR)).toBe(`30005:${CREATOR}:real-series`);
    expect(extractSeriesCoordinateFromTags([['a', `30005:${CREATOR}:unmarked`]], CREATOR)).toBeUndefined();
  });
});

describe('getSeriesEpisodeNumber and filterSeriesEpisodes', () => {
  it('returns 1-based episode numbers and list indices while ignoring non-episode entries', () => {
    const list = videoList({
      members: [
        { type: 'a', value: `34236:${OTHER}:guest-clip` },
        { type: 'a', value: `34236:${CREATOR}:ep-1` },
        { type: 'e', value: 'f'.repeat(64) },
        { type: 'a', value: `34236:${CREATOR}:ep-2` },
        { type: 'a', value: `34236:${CREATOR}:ep-3` },
      ],
      videoCoordinates: [
        `34236:${OTHER}:guest-clip`,
        `34236:${CREATOR}:ep-1`,
        `34236:${CREATOR}:ep-2`,
        `34236:${CREATOR}:ep-3`,
      ],
    });

    expect(getSeriesEpisodeNumber(list, { pubkey: CREATOR, vineId: 'ep-2' })).toEqual({
      episodeNumber: 2,
      totalEpisodes: 3,
      listIndex: 3,
    });
    expect(getSeriesEpisodeNumber(list, { pubkey: OTHER, vineId: 'guest-clip' })).toBeNull();

    // Missing ep-2 leaves a gap: ep-3 keeps episodeNumber 3 and listIndex 4.
    const resolved = filterSeriesEpisodes(list, [
      { id: 'v3', pubkey: CREATOR, vineId: 'ep-3' },
      { id: 'guest', pubkey: OTHER, vineId: 'guest-clip' },
      { id: 'v1', pubkey: CREATOR, vineId: 'ep-1' },
    ]);

    expect(resolved).toEqual([
      { video: { id: 'v1', pubkey: CREATOR, vineId: 'ep-1' }, episodeNumber: 1, listIndex: 1, coordinate: `34236:${CREATOR}:ep-1` },
      { video: { id: 'v3', pubkey: CREATOR, vineId: 'ep-3' }, episodeNumber: 3, listIndex: 4, coordinate: `34236:${CREATOR}:ep-3` },
    ]);
  });

  it('lists a repeated episode once, where it first appears, numbering like the app', () => {
    // The app keeps the repeat in its numbering (Ep 3 below is the second ep-1, so
    // ep-2-b is Ep 4), and its grid plays each video once, at its first position.
    const episodes = ['ep-1', 'ep-2', 'ep-1', 'ep-2-b'].map((dTag) => `34236:${CREATOR}:${dTag}`);
    const list = videoList({ videoCoordinates: episodes });
    const v1 = { id: 'v1', pubkey: CREATOR, vineId: 'ep-1' };
    const v2 = { id: 'v2', pubkey: CREATOR, vineId: 'ep-2' };
    const v4 = { id: 'v4', pubkey: CREATOR, vineId: 'ep-2-b' };

    expect(filterSeriesEpisodes(list, [v4, v2, v1])).toEqual([
      { video: v1, episodeNumber: 1, listIndex: 0, coordinate: episodes[0] },
      { video: v2, episodeNumber: 2, listIndex: 1, coordinate: episodes[1] },
      { video: v4, episodeNumber: 4, listIndex: 3, coordinate: episodes[3] },
    ]);
    expect(getSeriesEpisodeNumber(list, v4)).toMatchObject({ episodeNumber: 4, totalEpisodes: 4 });
  });

  it('rejects kind 34235 videos and selects the newest 34236 revision when an older revision precedes it', () => {
    const list = videoList({
      members: [
        { type: 'e', value: 'old-event' },
        { type: 'a', value: `34236:${CREATOR}:ep-1` },
      ],
      videoCoordinates: [`34236:${CREATOR}:ep-1`],
    });
    const wrongKind = { id: 'long-1', pubkey: CREATOR, kind: 34235, vineId: 'ep-1', createdAt: 500 };
    const oldRev = { id: 'old-event', pubkey: CREATOR, kind: 34236, vineId: 'ep-1', createdAt: 100 };
    const newRev = { id: 'new-event', pubkey: CREATOR, kind: 34236, vineId: 'ep-1', createdAt: 200 };

    expect(getSeriesEpisodeNumber(list, wrongKind)).toBeNull();
    expect(filterSeriesEpisodes(list, [wrongKind])).toEqual([]);
    expect(filterSeriesEpisodes(list, [oldRev, wrongKind, newRev])).toEqual([
      {
        video: newRev,
        episodeNumber: 1,
        listIndex: 1,
        coordinate: `34236:${CREATOR}:ep-1`,
      },
    ]);
  });

  it('builds coordinates and deep-link play URLs', () => {
    expect(buildSeriesCoordinate(CREATOR.toUpperCase(), 'part-one')).toBe(`30005:${CREATOR}:part-one`);
    expect(buildSeriesPlayUrl(CREATOR, 'my series', { listIndex: 2 })).toBe(`/list/${CREATOR}/my%20series?play=2`);
    expect(buildSeriesPlayUrl(CREATOR, 'my-series')).toBe(`/list/${CREATOR}/my-series/play`);
  });
});

describe('getSeriesChosenCoverCoordinate', () => {
  const episodes = [`34236:${CREATOR}:episode-1`, `34236:${CREATOR}:episode-2`];

  it('names only an episode the creator chose, never the first episode standing in', () => {
    expect(getSeriesChosenCoverCoordinate(videoList({ videoCoordinates: episodes, thumbnailEventId: episodes[1] }))).toBe(episodes[1]);
    expect(getSeriesChosenCoverCoordinate(videoList({ videoCoordinates: episodes }))).toBeNull();
    expect(getSeriesChosenCoverCoordinate(videoList({
      videoCoordinates: episodes,
      thumbnailEventId: `34236:${CREATOR}:removed`,
    }))).toBeNull();
  });
});

describe('getSeriesCoverCoordinate', () => {
  const episodes = [`34236:${CREATOR}:episode-1`, `34236:${CREATOR}:episode-2`];

  it('names the chosen episode when it is one of the series\' own', () => {
    const list = videoList({ videoCoordinates: episodes, thumbnailEventId: episodes[1] });
    expect(getSeriesCoverCoordinate(list)).toBe(episodes[1]);
  });

  it('reads the choice the app publishes in the thumbnail tag', () => {
    const list = parseVideoListFromEvent({
      id: '1'.repeat(64),
      pubkey: CREATOR,
      kind: SERIES_LIST_KIND,
      created_at: 10,
      content: '',
      sig: '2'.repeat(128),
      tags: [
        ['d', 'my-series'],
        ['series', 'true'],
        ['thumbnail', episodes[1]],
        ...episodes.map((value) => ['a', value]),
      ],
    });
    expect(list && getSeriesCoverCoordinate(list)).toBe(episodes[1]);
  });

  it('reads the older thumbnail-event name the same way', () => {
    const list = parseVideoListFromEvent({
      id: '1'.repeat(64), pubkey: CREATOR, kind: SERIES_LIST_KIND, created_at: 10, content: '', sig: '2'.repeat(128),
      tags: [['d', 'my-series'], ['series', 'true'], ['thumbnail-event', episodes[0]], ...episodes.map((value) => ['a', value])],
    });
    expect(list && getSeriesCoverCoordinate(list)).toBe(episodes[0]);
  });

  it('reads thumbnail-event past an empty thumbnail tag', () => {
    const list = parseVideoListFromEvent({
      id: '1'.repeat(64), pubkey: CREATOR, kind: SERIES_LIST_KIND, created_at: 10, content: '', sig: '2'.repeat(128),
      tags: [['d', 'my-series'], ['series', 'true'], ['thumbnail', ''], ['thumbnail-event', episodes[0]], ...episodes.map((value) => ['a', value])],
    });
    expect(list && getSeriesCoverCoordinate(list)).toBe(episodes[0]);
  });

  it('falls back to the first episode when the creator chose none', () => {
    expect(getSeriesCoverCoordinate(videoList({ videoCoordinates: episodes }))).toBe(episodes[0]);
  });

  it('skips another creator\'s video when picking the first episode', () => {
    const guest = `34236:${OTHER}:guest-clip`;
    expect(getSeriesCoverCoordinate(videoList({ videoCoordinates: [guest, ...episodes] }))).toBe(episodes[0]);
  });

  it('falls back to the first episode when the chosen one left the series', () => {
    const list = videoList({ videoCoordinates: episodes, thumbnailEventId: `34236:${CREATOR}:removed` });
    expect(getSeriesCoverCoordinate(list)).toBe(episodes[0]);
  });

  it('never takes another creator\'s video, an event id or an image URL as the choice', () => {
    const guest = `34236:${OTHER}:guest-clip`;
    expect(getSeriesCoverCoordinate(videoList({ videoCoordinates: [...episodes, guest], thumbnailEventId: guest }))).toBe(episodes[0]);
    expect(getSeriesCoverCoordinate(videoList({ videoCoordinates: episodes, thumbnailEventId: 'c'.repeat(64) }))).toBe(episodes[0]);
    expect(getSeriesCoverCoordinate(videoList({
      videoCoordinates: episodes,
      thumbnailEventId: 'https://media.divine.video/cover.jpg',
    }))).toBe(episodes[0]);
  });

  it('gives a series with an image a cover episode too, as the app does', () => {
    const image = 'https://media.divine.video/cover.jpg';
    expect(getSeriesCoverCoordinate(videoList({ videoCoordinates: episodes, image }))).toBe(episodes[0]);
    expect(getSeriesCoverCoordinate(videoList({
      videoCoordinates: episodes,
      image,
      thumbnailEventId: `34236:${CREATOR}:removed`,
    }))).toBe(episodes[0]);
    expect(getSeriesCoverCoordinate(videoList({ videoCoordinates: episodes, image, thumbnailEventId: episodes[1] }))).toBe(episodes[1]);
  });

  it('keeps a series\' own image for its cover only while no episode is chosen', () => {
    const image = 'https://media.divine.video/cover.jpg';
    expect(getSeriesCoverListImage(videoList({ videoCoordinates: episodes, image }))).toBe(image);
    expect(getSeriesCoverListImage(videoList({ videoCoordinates: episodes, image, thumbnailEventId: episodes[1] }))).toBeUndefined();
  });

  it('has no cover episode for a series with no episodes of its own', () => {
    expect(getSeriesCoverCoordinate(videoList({ videoCoordinates: [`34236:${OTHER}:guest-clip`] }))).toBeNull();
    expect(getSeriesCoverCoordinate(videoList({ videoCoordinates: [] }))).toBeNull();
  });

  it('leaves a list that is not a series without a cover episode', () => {
    const list = videoList({
      videoCoordinates: episodes,
      thumbnailEventId: episodes[0],
      sourceTags: [['d', 'my-series']],
    });
    expect(getSeriesCoverCoordinate(list)).toBeNull();
  });
});
