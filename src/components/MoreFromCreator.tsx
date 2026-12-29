// ABOUTME: Grid of a creator's other loops, shown under a video that has no feed around it
// ABOUTME: Gives visitors who arrive from search or a shared link something to watch next

import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useInView } from 'react-intersection-observer';
import { SectionHeader } from '@/components/brand/SectionHeader';
import { SmartLink } from '@/components/SmartLink';
import { VideoGrid } from '@/components/VideoGrid';
import { hasDiscoveredGate, useDiscoveredAgeRestrictedIds } from '@/hooks/useAgeRestrictedPreference';
import { useAuthor } from '@/hooks/useAuthor';
import { useVideoProvider } from '@/hooks/useVideoProvider';
import { requiresAgeVerification } from '@/lib/contentWarnings';
import { dedupeVideos } from '@/lib/funnelcakeTransform';
import { buildProfileLinkPath } from '@/lib/profileLinks';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { isSubdomainOwner } from '@/lib/subdomainLinks';
import { videoAddress } from '@/lib/videoAddress';
import type { ParsedVideoData } from '@/types/video';

const MAX_VIDEOS = 6;

interface MoreFromCreatorProps {
  video: ParsedVideoData;
  /** The page's own rule for muted content and the viewer's age preference. */
  shouldHideVideo: (video: ParsedVideoData) => boolean;
}

export function MoreFromCreator({ video, shouldHideVideo }: MoreFromCreatorProps) {
  const { t } = useTranslation();
  const gatedIds = useDiscoveredAgeRestrictedIds();
  const author = useAuthor(video.pubkey, { initialName: video.authorName });
  // Wait until the viewer scrolls near, so this never competes with the video they came for.
  const { ref, inView } = useInView({ triggerOnce: true, rootMargin: '300px' });
  // Profile pages check moderation before returning their candidates. Start
  // with only enough candidates to fill the grid.
  const { data, hasNextPage, fetchNextPage, isFetchingNextPage, dataSource } = useVideoProvider({
    feedType: 'profile', pubkey: video.pubkey, enabled: inView, pageSize: MAX_VIDEOS, creatorPreview: true,
  });

  // Tiles open the creator's feed, which counts the video on this page too, so
  // each one keeps its position from before that video is taken out.
  const { videos, positions } = useMemo(() => {
    const feed = dedupeVideos(data?.pages?.flatMap(page => page.videos) ?? []);
    // Tiles are too small for the age and content warning prompts, so those videos stay on the profile.
    const isGated = (item: ParsedVideoData) =>
      requiresAgeVerification(item) || !!item.contentWarnings?.length || hasDiscoveredGate(gatedIds, item);
    return {
      videos: feed
        .filter(item => item.pubkey === video.pubkey && videoAddress(item) !== videoAddress(video)
          && !isGated(item) && !shouldHideVideo(item))
        .slice(0, MAX_VIDEOS),
      positions: new Map(feed.map((item, index) => [item.id, index])),
    };
  }, [data, gatedIds, shouldHideVideo, video]);

  // Keep the original twelve-candidate window when a clip is hidden or is
  // the one being watched. Avoid a retry loop if loading the next page fails.
  const requestedFor = useRef<string>();
  const pageCount = data?.pages.length ?? 0;
  useEffect(() => {
    const key = `${dataSource}:${video.pubkey}`;
    if (requestedFor.current !== key) requestedFor.current = undefined;
    if (!inView || pageCount !== 1 || videos.length >= MAX_VIDEOS || !hasNextPage
      || isFetchingNextPage || requestedFor.current === key) return;
    requestedFor.current = key;
    fetchNextPage();
  }, [dataSource, video.pubkey, inView, pageCount, videos.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (videos.length === 0) return <div ref={ref} />;

  const name = resolveDisplayName(author.data?.metadata, video.pubkey);

  return (
    <section ref={ref} className="mx-auto mt-10 max-w-3xl" aria-labelledby="more-from-creator">
      <SectionHeader id="more-from-creator" className="mb-4 text-xl">
        <SmartLink
          to={isSubdomainOwner(video.pubkey)
            ? '/'
            : buildProfileLinkPath({ pubkey: video.pubkey, fallbackRoute: 'profile' })}
          ownerPubkey={video.pubkey}
          className="hover:underline"
        >
          {t('videoPage.moreFromCreator', { name })}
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
