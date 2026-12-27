import { decode } from 'nostr-tools/nip19';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';

import { ArchiveLookupError } from '@/components/ArchiveLookupError';
import { useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useVideoByIdFunnelcake } from '@/hooks/useVideoByIdFunnelcake';
import { mergeDuplicateRestrictions } from '@/lib/funnelcakeTransform';
import { decodeRouteIdentifier } from '@/lib/nostrCoordinates';
import { releaseSsrVideoHandoff } from '@/lib/ssrVideoHandoff';
import { videoAddress } from '@/lib/videoAddress';
import { parseVideoRouteId } from '@/lib/videoRoute';
import NotFound from '@/pages/NotFound';
import { VideoPage } from '@/pages/VideoPage';
import { VIDEO_REFERENCE_KINDS, type ParsedVideoData } from '@/types/video';

function couldNameVideoEvent(routeId: string): boolean {
  const reference = decode(routeId);
  return reference.type === 'note' || (reference.type === 'nevent' && (
    reference.data.kind === undefined || VIDEO_REFERENCE_KINDS.includes(reference.data.kind)
  ));
}

function hasSameArchiveVideo(a: ParsedVideoData | undefined, b: ParsedVideoData | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.id !== b.id) return false;
  if (Boolean(a.ageRestricted) !== Boolean(b.ageRestricted)) return false;
  if (Boolean(a.inheritedAgeRestriction) !== Boolean(b.inheritedAgeRestriction)) return false;
  const warningsA = a.contentWarnings ?? [];
  const warningsB = b.contentWarnings ?? [];
  return warningsA.length === warningsB.length && warningsA.every((label, index) => label === warningsB[index]);
}

export function LegacyVineVideoPage() {
  const { legacyVineId: routeId } = useParams<{ legacyVineId: string }>();
  const { pathname } = useLocation();
  const legacyVineId = decodeRouteIdentifier(pathname, routeId) ?? '';
  const target = parseVideoRouteId(legacyVineId);
  const directVideo = Boolean(target.address || (target.eventId && couldNameVideoEvent(legacyVineId)));
  const needsLookup = Boolean(legacyVineId && !directVideo);

  const { video, isLookupPending, isDefinitiveNotFound, isLookupFailed, retryLookup } = useVideoByIdFunnelcake({
    videoId: legacyVineId,
    enabled: needsLookup,
    distinguishNotFound: true,
  });

  // Once the lookup settles, the resolved event ID stays stable on screen across
  // transient refetch failures (so a network blip never drops a playing clip) or
  // lookups returning a different event. Same-event refetches refresh moderation
  // fields (avoiding state updates when only object identity changes), same-address
  // replacements carry stricter moderation flags onto the held clip, and a
  // definitive 404/410 removal clears the held clip immediately.
  const [resolved, setResolved] = useState<{ routeId: string; video: ParsedVideoData; settled: boolean } | null>(null);
  const held = resolved?.routeId === legacyVineId ? resolved : null;
  const resolvedVideo = isDefinitiveNotFound
    ? undefined
    : held?.settled
      ? (video
        ? video.id === held.video.id
          ? (hasSameArchiveVideo(held.video, video) ? held.video : video)
          : (videoAddress(video) === videoAddress(held.video)
            ? mergeDuplicateRestrictions(held.video, video)
            : held.video)
        : held.video)
      : (video && held?.video && hasSameArchiveVideo(held.video, video) ? held.video : (video ?? held?.video));
  const current = resolvedVideo
    ? { routeId: legacyVineId, video: resolvedVideo, settled: Boolean(held?.settled) || !isLookupPending }
    : null;
  if (
    current?.routeId !== resolved?.routeId
    || current?.video !== resolved?.video
    || current?.settled !== resolved?.settled
  ) {
    setResolved(current);
  }
  const archiveVideo = current?.video;
  const archiveEventId = archiveVideo?.id;
  const lastHeldEventIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (archiveEventId) {
      lastHeldEventIdRef.current = archiveEventId;
    } else if (!isDefinitiveNotFound) {
      lastHeldEventIdRef.current = null;
    }
  }, [archiveEventId, isDefinitiveNotFound]);

  const { state: fullscreenState, exitFullscreen, setVideosForFullscreen } = useFullscreenFeed();
  useEffect(() => {
    if (isDefinitiveNotFound || isLookupFailed) {
      releaseSsrVideoHandoff();
    }
  }, [isDefinitiveNotFound, isLookupFailed]);

  useEffect(() => {
    if (!isDefinitiveNotFound) return;
    const removedEventId = lastHeldEventIdRef.current;
    if (
      fullscreenState.isOpen
      && (!removedEventId || fullscreenState.videos.some((item) => item.id === removedEventId))
    ) {
      exitFullscreen(fullscreenState.requestId);
    }
    setVideosForFullscreen([], undefined, false);
  }, [
    isDefinitiveNotFound,
    fullscreenState.isOpen,
    fullscreenState.requestId,
    fullscreenState.videos,
    exitFullscreen,
    setVideosForFullscreen,
  ]);

  usePageContentReady(!legacyVineId || (needsLookup && !isLookupPending && !archiveEventId) ? 'error' : null);

  if (directVideo) {
    return <VideoPage videoId={legacyVineId} />;
  }

  if (!legacyVineId) {
    return <NotFound />;
  }

  if (isLookupPending && !archiveEventId) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-muted-foreground">Finding this Vine...</div>
      </div>
    );
  }

  if (!archiveEventId && isLookupFailed) {
    return <ArchiveLookupError pending={isLookupPending} retry={retryLookup} />;
  }

  if (!archiveVideo || !archiveEventId) {
    return <NotFound />;
  }

  return <VideoPage archiveEventId={archiveEventId} archiveVideo={archiveVideo} />;
}
