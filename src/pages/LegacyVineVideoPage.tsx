import { decode } from 'nostr-tools/nip19';
import { parsePath, useLocation, useParams, Navigate, type Path } from 'react-router-dom';

import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useVideoByIdFunnelcake } from '@/hooks/useVideoByIdFunnelcake';
import { getDirectSearchTarget } from '@/lib/directSearch';
import { buildAddressableVideoPath, buildVideoPath } from '@/lib/eventRouting';
import { parseCoordinateWithOptionalDTag } from '@/lib/nostrCoordinates';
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

/**
 * The kind an `naddr`, `nevent` or `kind:pubkey:d` coordinate names. A `note`,
 * an `nevent` without a kind, a malformed reference, or anything else names none.
 */
function getReferenceKind(routeId: string): number | undefined {
  if (!/^n(addr|event)1/i.test(routeId)) return parseCoordinateWithOptionalDTag(routeId)?.kind;
  try {
    const reference = decode(routeId);
    if (reference.type === 'naddr' || reference.type === 'nevent') return reference.data.kind;
  } catch {
    // Malformed: the archive lookup gets it, as before.
  }
  return undefined;
}

/**
 * `path` with the incoming query string added after its own (such as the
 * `?relays=` hints an event route carries), and the incoming fragment.
 */
function appendQueryAndFragment(path: string, search: string, hash: string): Partial<Path> {
  const target = parsePath(path);
  const query = [target.search, search]
    .map((part) => part?.replace(/^\?/, ''))
    .filter(Boolean)
    .join('&');
  return { pathname: target.pathname, search: query && `?${query}`, hash };
}

export function LegacyVineVideoPage() {
  const { legacyVineId = '' } = useParams<{ legacyVineId: string }>();
  const { search, hash } = useLocation();
  const target = parseVideoRouteId(legacyVineId);
  const referenceKind = getReferenceKind(legacyVineId);
  // A reference that names a non-video kind, such as a list's naddr or
  // coordinate or a note's nevent, opens where `/:nip19` would send it, not on
  // the video page. An naddr or coordinate names a video only when it parses
  // to a video address; an nevent, when its kind is a video kind.
  const namesOtherKind = referenceKind !== undefined
    && !target.address
    && !(target.eventId && VIDEO_REFERENCE_KINDS.includes(referenceKind));
  const otherReferencePath = namesOtherKind ? getDirectSearchTarget(legacyVineId)?.path : undefined;
  const directVideo = !otherReferencePath && Boolean(target.address || target.eventId);
  const needsLookup = Boolean(legacyVineId && !directVideo && !otherReferencePath);

  const { video, isLoading } = useVideoByIdFunnelcake({
    videoId: legacyVineId,
    enabled: needsLookup,
  });

  usePageContentReady(!legacyVineId || (needsLookup && !isLoading && !video) ? 'error' : null);

  if (directVideo) {
    return <Navigate to={{ pathname: buildDirectVideoPath(legacyVineId, target), search, hash }} replace />;
  }

  if (otherReferencePath) {
    return <Navigate to={appendQueryAndFragment(otherReferencePath, search, hash)} replace />;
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
