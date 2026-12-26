// ABOUTME: Grid of a creator's other loops, shown under a video opened from a direct link
// ABOUTME: Gives visitors who arrive from search or a shared link something to watch next

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { SectionHeader } from '@/components/brand/SectionHeader';
import { SmartLink } from '@/components/SmartLink';
import { VideoGrid } from '@/components/VideoGrid';
import { useAgeRestrictedPreference } from '@/hooks/useAgeRestrictedPreference';
import { useVideoProvider } from '@/hooks/useVideoProvider';
import { dedupeVideos } from '@/lib/funnelcakeTransform';
import { buildProfileLinkPath } from '@/lib/profileLinks';
import { videoAddress } from '@/lib/videoAddress';
import type { ParsedVideoData } from '@/types/video';

const MAX_VIDEOS = 6;

interface MoreFromCreatorProps {
  video: ParsedVideoData;
  creatorName: string;
}

export function MoreFromCreator({ video, creatorName }: MoreFromCreatorProps) {
  const { t } = useTranslation();
  const { shouldHideVideo } = useAgeRestrictedPreference();
  const { data } = useVideoProvider({ feedType: 'profile', pubkey: video.pubkey });

  // Tiles open the creator's feed, which counts the video on this page too, so
  // each one keeps its position from before that video is taken out.
  const { videos, positions } = useMemo(() => {
    const feed = dedupeVideos(data?.pages?.flatMap(page => page.videos) ?? []);
    return {
      videos: feed
        .filter(item => videoAddress(item) !== videoAddress(video) && !shouldHideVideo(item))
        .slice(0, MAX_VIDEOS),
      positions: new Map(feed.map((item, index) => [item.id, index])),
    };
  }, [data, shouldHideVideo, video]);

  if (videos.length === 0) return null;

  return (
    <section className="mx-auto mt-10 max-w-3xl" aria-labelledby="more-from-creator">
      <SectionHeader id="more-from-creator" className="mb-4 text-xl">
        <SmartLink
          to={buildProfileLinkPath({ pubkey: video.pubkey, fallbackRoute: 'profile' })}
          ownerPubkey={video.pubkey}
          className="hover:underline"
        >
          {t('videoPage.moreFromCreator', { name: creatorName })}
        </SmartLink>
      </SectionHeader>
      <VideoGrid
        videos={videos}
        className="grid-cols-2 md:grid-cols-3"
        navigationContext={{ source: 'profile', pubkey: video.pubkey }}
        navigationIndices={positions}
      />
    </section>
  );
}
