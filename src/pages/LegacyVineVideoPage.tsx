import { decode, neventEncode } from 'nostr-tools/nip19';
import { useLocation, useParams, Navigate } from 'react-router-dom';

import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useVideoByIdFunnelcake } from '@/hooks/useVideoByIdFunnelcake';
import { buildAddressableVideoPath, buildVideoPath } from '@/lib/eventRouting';
import { decodeRouteIdentifier, isHex64 } from '@/lib/nostrCoordinates';
import { parseVideoRouteId, type VideoRouteTarget } from '@/lib/videoRoute';
import NotFound from '@/pages/NotFound';
import { VIDEO_REFERENCE_KINDS } from '@/types/video';

/**
 * The `/video/` path for a reference that names a video. A `kind:pubkey:d`
 * coordinate keeps its literal colons, as the app's own links write it; an
 * `naddr`, `nevent` or `note` is kept whole so its relay hints survive.
 */
function buildDirectVideoPath(routeId: string, target: VideoRouteTarget): string {
  if (target.address && !/^naddr1/i.test(routeId)) {
    const { kind, pubkey, dTag } = target.address;
    return buildAddressableVideoPath(kind, pubkey, dTag);
  }
  return buildVideoPath(routeId);
}

function couldNameVideoEvent(routeId: string): boolean {
  const reference = decode(routeId);
  return reference.type === 'note' || (reference.type === 'nevent' && (
    reference.data.kind === undefined || VIDEO_REFERENCE_KINDS.includes(reference.data.kind)
  ));
}

export function LegacyVineVideoPage() {
  const { legacyVineId: routeId } = useParams<{ legacyVineId: string }>();
  const { pathname, search, hash } = useLocation();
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
    return <Navigate to={{ pathname: buildDirectVideoPath(legacyVineId, target), search, hash }} replace />;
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

  const query = new URLSearchParams(search);
  const author = query.get('author');
  const hasLookupContext = Boolean(query.get('source') || (author && isHex64(author)));
  const resolvedId = hasLookupContext && isHex64(video.id) ? neventEncode({ id: video.id }) : video.id;
  return <Navigate to={{ pathname: buildVideoPath(resolvedId), search, hash }} replace />;
}
