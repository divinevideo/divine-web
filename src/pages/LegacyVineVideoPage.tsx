import { decode } from 'nostr-tools/nip19';
import { useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';

import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useVideoByIdFunnelcake } from '@/hooks/useVideoByIdFunnelcake';
import { decodeRouteIdentifier } from '@/lib/nostrCoordinates';
import { parseVideoRouteId } from '@/lib/videoRoute';
import NotFound from '@/pages/NotFound';
import { VideoPage } from '@/pages/VideoPage';
import { VIDEO_REFERENCE_KINDS } from '@/types/video';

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

  const { video, isLookupPending } = useVideoByIdFunnelcake({
    videoId: legacyVineId,
    enabled: needsLookup,
  });

  // Once the lookup settles, the resolved event stays on screen. The lookup stays
  // mounted under the player, and a background refetch must not switch clips, or
  // swap a playing one for NotFound when it fails and comes back as null.
  // Until then `video` may be cached from an earlier visit, so the fresh result
  // replaces it. Leaving the route ID drops the held event.
  const [resolved, setResolved] = useState<{ routeId: string; eventId: string; settled: boolean } | null>(null);
  const held = resolved?.routeId === legacyVineId ? resolved : null;
  const eventId = held?.settled ? held.eventId : video?.id ?? held?.eventId;
  const current = eventId
    ? { routeId: legacyVineId, eventId, settled: Boolean(held?.settled) || !isLookupPending }
    : null;
  if (
    current?.routeId !== resolved?.routeId
    || current?.eventId !== resolved?.eventId
    || current?.settled !== resolved?.settled
  ) {
    setResolved(current);
  }
  const archiveEventId = current?.eventId;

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

  if (!archiveEventId) {
    return <NotFound />;
  }

  return <VideoPage archiveEventId={archiveEventId} />;
}
