// ABOUTME: Compact labeled card shared by profile people-list and video-list discovery

import { FilmStrip, UsersThree, VideoCamera } from '@phosphor-icons/react';
import { Link } from 'react-router-dom';
import type { DiscoverableList } from '@/lib/profileLists';
import { getSafeProfileImage } from '@/lib/imageUtils';
import { Card } from '@/components/ui/card';
import { SeriesCoverImage } from '@/components/series/SeriesCoverImage';

interface ProfileListCardProps {
  list: DiscoverableList;
}

const LIST_TYPE_DISPLAY = {
  people: { Icon: UsersThree, label: 'People list', accent: 'green', one: 'person', many: 'people' },
  videos: { Icon: VideoCamera, label: 'Video list', accent: 'violet', one: 'video', many: 'videos' },
  series: { Icon: FilmStrip, label: 'Series', accent: 'orange', one: 'episode', many: 'episodes' },
} as const;

export function ProfileListCard({ list }: ProfileListCardProps) {
  const display = LIST_TYPE_DISPLAY[list.type];
  const TypeIcon = display.Icon;
  const itemLabel = `${list.itemCount} ${list.itemCount === 1 ? display.one : display.many}`;
  const imageUrl = getSafeProfileImage(list.image);
  const typeIcon = (
    <TypeIcon className="h-10 w-10 text-brand-dark-green dark:text-brand-green" aria-hidden="true" />
  );

  return (
    <Link to={list.href} className="block h-full rounded-[22px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Card
        variant="brand"
        accent={display.accent}
        className="h-full overflow-hidden transition-transform hover:-translate-y-0.5"
      >
        <div className="flex min-h-32">
          <div className="flex w-28 shrink-0 items-center justify-center bg-brand-light-green/60 dark:bg-brand-dark-green/70">
            {list.coverCoordinate ? (
              // A series cover follows its episode's content warnings, and so does the series' own image.
              <SeriesCoverImage
                coordinate={list.coverCoordinate}
                listImage={list.coverListImage}
                className="h-full w-full object-cover"
                fallback={typeIcon}
              />
            ) : imageUrl ? (
              <img src={imageUrl} alt="" className="h-full w-full object-cover" />
            ) : typeIcon}
          </div>
          <div className="min-w-0 p-4">
            <p className="mb-1 text-xs font-semibold text-brand-dark-green dark:text-brand-green">{display.label}</p>
            <h3 className="line-clamp-1 font-display text-lg font-extrabold text-brand-dark-green dark:text-brand-off-white">
              {list.name}
            </h3>
            {list.description && (
              <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{list.description}</p>
            )}
            <p className="mt-3 text-sm font-medium text-foreground">{itemLabel}</p>
          </div>
        </div>
      </Card>
    </Link>
  );
}
