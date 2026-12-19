// ABOUTME: Creator profile Series shelf showing up to three series with viewer watch progress and See all link

import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FilmStrip } from '@phosphor-icons/react';
import { nip19 } from 'nostr-tools';
import { SectionHeader } from '@/components/brand/SectionHeader';
import { Card } from '@/components/ui/card';
import { useVideoLists } from '@/hooks/useVideoLists';
import { useWatchHistoryScope } from '@/hooks/useWatchHistoryScope';
import { buildListPath } from '@/lib/eventRouting';
import { getSafeProfileImage } from '@/lib/imageUtils';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { getSeriesEpisodeCoordinates, selectCreatorSeries } from '@/lib/series';
import { readWatchedVideos } from '@/lib/watchHistory';
import { SHORT_VIDEO_KIND } from '@/types/video';

function getFurthestWatchedEpisode(
  series: VideoList,
  watchedAddresses: ReadonlySet<string>,
): { watched: number; total: number } {
  const episodes = getSeriesEpisodeCoordinates(series);
  let furthest = 0;
  for (let index = 0; index < episodes.length; index += 1) {
    const parts = episodes[index].split(':');
    if (parts.length < 3) continue;
    const pubkey = parts[1];
    const dTag = parts.slice(2).join(':');
    if (watchedAddresses.has(`${pubkey}:${SHORT_VIDEO_KIND}:${dTag}`)) {
      furthest = index + 1;
    }
  }
  return { watched: furthest, total: episodes.length };
}

export function ProfileSeriesShelf({ pubkey }: { pubkey: string }) {
  const { t } = useTranslation();
  const videoQuery = useVideoLists(pubkey);
  const { scope } = useWatchHistoryScope();
  const watchedAddresses = useMemo(() => readWatchedVideos(scope), [scope]);

  const series = useMemo(
    () => selectCreatorSeries(videoQuery.data ?? [], pubkey),
    [pubkey, videoQuery.data],
  );

  if (series.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="profile-series-heading" className="space-y-4">
      <div className="flex items-center justify-between">
        <SectionHeader id="profile-series-heading" className="text-xl">
          {t('series.shelfHeading', { defaultValue: 'Series' })}
        </SectionHeader>
        <Link
          to={`/series/${nip19.npubEncode(pubkey)}`}
          className="text-sm font-semibold text-primary hover:underline"
        >
          {t('series.seeAll', { defaultValue: 'See all' })}
        </Link>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {series.slice(0, 3).map((item) => {
          const { watched, total } = getFurthestWatchedEpisode(item, watchedAddresses);
          const coverImage = getSafeProfileImage(item.image);
          const progressText = watched > 0
            ? t('series.shelfProgress', {
                watched,
                total,
                defaultValue: 'Ep {{watched}} of {{total}}',
              })
            : t('series.episodeCount', {
                count: total,
                defaultValue: '{{count}} episodes',
              });

          return (
            <Link
              key={`${item.pubkey}:${item.id}`}
              to={buildListPath(item.pubkey, item.id)}
              className="block h-full rounded-[22px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Card
                variant="brand"
                accent="orange"
                className="h-full overflow-hidden transition-transform hover:-translate-y-0.5"
              >
                <div className="flex min-h-32">
                  <div className="flex w-28 shrink-0 items-center justify-center bg-brand-light-green/60 dark:bg-brand-dark-green/70">
                    {coverImage ? (
                      <img src={coverImage} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <FilmStrip className="h-10 w-10 text-brand-dark-green dark:text-brand-green" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0 p-4">
                    <p className="mb-1 text-xs font-semibold text-brand-dark-green dark:text-brand-green">
                      {t('series.label', { defaultValue: 'Series' })}
                    </p>
                    <h3 className="line-clamp-1 font-display text-lg font-extrabold text-brand-dark-green dark:text-brand-off-white">
                      {item.name}
                    </h3>
                    {item.description && (
                      <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{item.description}</p>
                    )}
                    <p className="mt-3 text-sm font-medium text-foreground">{progressText}</p>
                  </div>
                </div>
              </Card>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
