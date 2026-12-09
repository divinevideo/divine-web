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

  const { video, isLoading } = useVideoByIdFunnelcake({
    videoId: legacyVineId,
    enabled: needsLookup,
  });

  // Once the archive ID has resolved, keep that event on screen. The lookup
  // stays mounted under the player, and a failed background refetch comes
  // back as null, which must not swap a playing clip for NotFound.
  // Leaving the route ID drops it, so a later visit sees its own lookup result.
  const [resolved, setResolved] = useState<{ routeId: string; eventId: string } | null>(null);
  const current = video
    ? { routeId: legacyVineId, eventId: video.id }
    : resolved?.routeId === legacyVineId ? resolved : null;
  if (current?.routeId !== resolved?.routeId || current?.eventId !== resolved?.eventId) {
    setResolved(current);
  }
  const archiveEventId = current?.eventId;

  usePageContentReady(!legacyVineId || (needsLookup && !isLoading && !archiveEventId) ? 'error' : null);

  if (directVideo) {
    return <VideoPage videoId={legacyVineId} />;
  }

  if (!legacyVineId) {
    return <NotFound />;
  }

  if (isLoading && !archiveEventId) {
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
