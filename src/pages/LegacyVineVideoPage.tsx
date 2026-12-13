import { decode } from 'nostr-tools/nip19';
import { useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';

import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useVideoByIdFunnelcake } from '@/hooks/useVideoByIdFunnelcake';
import { decodeRouteIdentifier } from '@/lib/nostrCoordinates';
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

export function LegacyVineVideoPage() {
  const { legacyVineId: routeId } = useParams<{ legacyVineId: string }>();
  const { pathname } = useLocation();
  const legacyVineId = decodeRouteIdentifier(pathname, routeId) ?? '';
  const target = parseVideoRouteId(legacyVineId);
  const directVideo = Boolean(target.address || (target.eventId && couldNameVideoEvent(legacyVineId)));
  const needsLookup = Boolean(legacyVineId && !directVideo);

  const { video, isLookupPending, isDefinitiveNotFound } = useVideoByIdFunnelcake({
    videoId: legacyVineId,
    enabled: needsLookup,
    distinguishNotFound: true,
  });

  // Once the lookup settles, the resolved event stays on screen across transient
  // refetch failures (so a network blip never drops a playing clip). A definitive
  // 404/410 removal clears the held clip immediately. Until the initial lookup
  // settles, `video` may be cached from an earlier visit so the fresh result
  // replaces it. Leaving the route ID drops the held event.
  const [resolved, setResolved] = useState<{ routeId: string; video: ParsedVideoData; settled: boolean } | null>(null);
  const held = resolved?.routeId === legacyVineId ? resolved : null;
  const resolvedVideo = isDefinitiveNotFound
    ? undefined
    : (held?.settled ? held.video : video ?? held?.video);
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

  if (!archiveVideo || !archiveEventId) {
    return <NotFound />;
  }

  return <VideoPage archiveEventId={archiveEventId} archiveVideo={archiveVideo} />;
}
