// ABOUTME: Merges NIP-51 people and video lists into one labeled profile model

import { PEOPLE_LIST_KIND, type PeopleList } from '@/lib/parsePeopleListFromEvent';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { getSeriesCoverCoordinate, getSeriesCoverListImage, getSeriesEpisodeCoordinates } from '@/lib/series';
import { buildListPath, buildPeopleListPath } from '@/lib/eventRouting';
import { buildAddressableCoordinate } from '@/lib/nostrCoordinates';

export interface DiscoverableList {
  key: string;
  type: 'people' | 'videos' | 'series';
  id: string;
  name: string;
  description?: string;
  image?: string;
  /** The episode a series' cover is drawn from (`34236:<owner>:<d>`); `image` is not drawn with it. */
  coverCoordinate?: string;
  /** The series' own image, drawn by the cover once its episode clears (`getSeriesCoverListImage`). */
  coverListImage?: string;
  ownerPubkey: string;
  createdAt: number;
  itemCount: number;
  href: string;
}

export function toDiscoverablePeopleList(list: PeopleList): DiscoverableList {
  return {
    key: buildAddressableCoordinate(PEOPLE_LIST_KIND, list.pubkey, list.id),
    type: 'people',
    id: list.id,
    name: list.name,
    description: list.description,
    image: list.image,
    ownerPubkey: list.pubkey,
    createdAt: list.createdAt,
    itemCount: list.memberPubkeys.length,
    href: buildPeopleListPath(list.pubkey, list.id),
  };
}

export function toDiscoverableVideoList(list: VideoList): DiscoverableList {
  const coverCoordinate = getSeriesCoverCoordinate(list);
  return {
    key: `30005:${list.pubkey}:${list.id}`,
    type: 'videos',
    id: list.id,
    name: list.name,
    description: list.description,
    image: list.image,
    ...(coverCoordinate ? { coverCoordinate, coverListImage: getSeriesCoverListImage(list) } : {}),
    ownerPubkey: list.pubkey,
    createdAt: list.createdAt,
    itemCount: list.memberCount,
    href: buildListPath(list.pubkey, list.id),
  };
}

/** A video list shown as a series: it counts episodes, not every video on it. */
export function toDiscoverableSeries(list: VideoList): DiscoverableList {
  return {
    ...toDiscoverableVideoList(list),
    type: 'series',
    itemCount: getSeriesEpisodeCoordinates(list).length,
  };
}

export function mergeProfileLists(
  peopleLists: PeopleList[],
  videoLists: VideoList[],
): DiscoverableList[] {
  return [
    ...peopleLists.map(toDiscoverablePeopleList),
    ...videoLists.map(toDiscoverableVideoList),
  ].sort((a, b) => b.createdAt - a.createdAt);
}
