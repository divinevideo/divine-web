// ABOUTME: Tests for merging people and video lists into one profile presentation model

import { describe, expect, it } from 'vitest';
import type { PeopleList } from './parsePeopleListFromEvent';
import type { VideoList } from './parseVideoListFromEvent';
import {
  mergeProfileLists,
  toDiscoverablePeopleList,
  toDiscoverableSeries,
  toDiscoverableVideoList,
} from './profileLists';
import {
  buildListPath,
  buildPeopleListPath,
} from './eventRouting';

const OWNER = 'a'.repeat(64);

const peopleList: PeopleList = {
  id: 'friends',
  name: 'Friends',
  pubkey: OWNER,
  createdAt: 20,
  memberPubkeys: ['b'.repeat(64), 'c'.repeat(64)],
};

const videoList: VideoList = {
  id: 'favorites',
  name: 'Favorites',
  pubkey: OWNER,
  createdAt: 10,
  members: [{ type: 'a', value: '34236:owner:one' }],
  memberCount: 1,
  videoCoordinates: ['34236:owner:one'],
  public: true,
  sourceTags: [['d', 'favorites'], ['a', '34236:owner:one']],
};

describe('profile list presentation', () => {
  it('maps people lists to an owner-aware public route', () => {
    expect(toDiscoverablePeopleList(peopleList)).toMatchObject({
      key: `30000:${OWNER}:friends`,
      type: 'people',
      itemCount: 2,
      href: buildPeopleListPath(OWNER, 'friends'),
    });
  });

  it('maps video lists to the existing public route', () => {
    expect(toDiscoverableVideoList(videoList)).toMatchObject({
      key: `30005:${OWNER}:favorites`,
      type: 'videos',
      itemCount: 1,
      href: buildListPath(OWNER, 'favorites'),
    });
  });

  it('merges both kinds newest-first', () => {
    expect(mergeProfileLists([peopleList], [videoList]).map((list) => list.type)).toEqual([
      'people',
      'videos',
    ]);
  });

  it('keeps both surfaces reachable when the two kinds share a d tag', () => {
    const sharedId = 'friends';
    const merged = mergeProfileLists(
      [peopleList],
      [{ ...videoList, id: sharedId, name: 'Friends' }],
    );

    expect(new Set(merged.map((list) => list.href)).size).toBe(2);
    expect(merged.map((list) => list.href)).toEqual([
      buildPeopleListPath(OWNER, sharedId),
      buildListPath(OWNER, sharedId),
    ]);
  });

  it('carries a series\' chosen cover episode beside its image', () => {
    const episode = `34236:${OWNER}:one`;
    const series: VideoList = {
      ...videoList,
      image: 'https://media.divine.video/stale.jpg',
      members: [{ type: 'a', value: episode }],
      videoCoordinates: [episode],
      thumbnailEventId: episode,
      sourceTags: [['d', 'favorites'], ['series', 'true'], ['thumbnail', episode], ['a', episode]],
    };

    expect(toDiscoverableVideoList(series).coverCoordinate).toBe(episode);
    expect(toDiscoverableSeries(series).coverCoordinate).toBe(episode);
    expect(mergeProfileLists([], [series])[0].coverCoordinate).toBe(episode);
  });

  it('gives a plain video list no cover episode, whatever its thumbnail tag says', () => {
    const plain: VideoList = { ...videoList, thumbnailEventId: '34236:owner:one' };
    expect(toDiscoverableVideoList(plain)).not.toHaveProperty('coverCoordinate');
  });

  it('gives a series with no chosen cover its first episode as cover, holding its image behind it', () => {
    const first = `34236:${OWNER}:one`;
    const series: VideoList = {
      ...videoList,
      members: [{ type: 'a', value: first }, { type: 'a', value: `34236:${OWNER}:two` }],
      videoCoordinates: [first, `34236:${OWNER}:two`],
      sourceTags: [['d', 'favorites'], ['series', 'true']],
    };

    expect(toDiscoverableSeries(series).coverCoordinate).toBe(first);
    const image = 'https://media.divine.video/cover.jpg';
    expect(toDiscoverableSeries({ ...series, image })).toMatchObject({ coverCoordinate: first, coverListImage: image });
    expect(toDiscoverableSeries({ ...series, image, thumbnailEventId: first }).coverListImage).toBeUndefined();
  });
});
