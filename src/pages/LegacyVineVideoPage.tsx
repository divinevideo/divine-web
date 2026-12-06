import { useLocation, useParams, Navigate } from 'react-router-dom';

import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useVideoByIdFunnelcake } from '@/hooks/useVideoByIdFunnelcake';
import { getDirectSearchTarget } from '@/lib/directSearch';
import { buildAddressableVideoPath, buildVideoPath } from '@/lib/eventRouting';
import { parseVideoRouteId, type VideoRouteTarget } from '@/lib/videoRoute';
import NotFound from '@/pages/NotFound';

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

export function LegacyVineVideoPage() {
  const { legacyVineId = '' } = useParams<{ legacyVineId: string }>();
  const { search, hash } = useLocation();
  const target = parseVideoRouteId(legacyVineId);
  const directVideo = Boolean(target.address || target.eventId);
  // An naddr for something other than a video, such as a list, parses to an
  // empty lookup id. It opens where `/:nip19` would send it, not the archive lookup.
  const otherAddressPath = legacyVineId && !directVideo && !target.lookupId
    ? getDirectSearchTarget(legacyVineId)?.path
    : undefined;
  const needsLookup = Boolean(legacyVineId && !directVideo && !otherAddressPath);

  const { video, isLoading } = useVideoByIdFunnelcake({
    videoId: legacyVineId,
    enabled: needsLookup,
  });

  usePageContentReady(!legacyVineId || (needsLookup && !isLoading && !video) ? 'error' : null);

  if (directVideo) {
    return <Navigate to={{ pathname: buildDirectVideoPath(legacyVineId, target), search, hash }} replace />;
  }

  if (otherAddressPath) {
    return <Navigate to={otherAddressPath} replace />;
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

  return <Navigate to={{ pathname: buildVideoPath(video.id), search, hash }} replace />;
}
