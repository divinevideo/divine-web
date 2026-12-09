import { decode, neventEncode } from 'nostr-tools/nip19';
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

  usePageContentReady(!legacyVineId || (needsLookup && !isLoading && !video) ? 'error' : null);

  if (directVideo) {
    return <VideoPage videoId={legacyVineId} />;
  }

  if (!legacyVineId) {
    return <NotFound />;
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-muted-foreground">Finding this Vine...</div>
      </div>
    );
  }

  if (!video) {
    return <NotFound />;
  }

  return <VideoPage videoId={neventEncode({ id: video.id })} />;
}
