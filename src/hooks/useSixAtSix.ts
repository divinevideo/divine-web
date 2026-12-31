import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { getFunnelcakeBaseUrl } from '@/config/api';
import { hasDiscoveredGate, useDiscoveredAgeRestrictedIds } from '@/hooks/useAgeRestrictedPreference';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useFeedBlocklistState } from '@/hooks/useFeedBlocklist';
import { useContentModeration } from '@/hooks/useModeration';
import { divineMediaHash } from '@/lib/archiveMedia';
import { fetchVideoById } from '@/lib/funnelcakeClient';
import { transformFunnelcakeVideo } from '@/lib/funnelcakeTransform';
import { isHex64 } from '@/lib/nostrCoordinates';
import { editionStart, parseEdition, selectEdition } from '@/lib/sixAtSix';
import { SHORT_VIDEO_KIND } from '@/types/video';

async function fetchPick(id: string, signal: AbortSignal) {
  const raw = await fetchVideoById(getFunnelcakeBaseUrl(), id, undefined, signal, {
    healthReadOnly: true, verifyArchiveMedia: 'reviewed-only',
  });
  if (!raw || raw.id !== id || raw.kind !== SHORT_VIDEO_KIND
    || !raw.sha256 || raw.sha256 !== divineMediaHash(raw.video_url)
    || raw.mediaHashConflict || raw.age_restricted
    || (raw.moderation_status && raw.moderation_status !== 'safe')) return null;
  const video = transformFunnelcakeVideo(raw);
  if (!video || !isHex64(video.pubkey) || video.contentWarnings?.length || video.ageRestricted) return null;
  return video;
}

async function fetchEdition(date: string, signal: AbortSignal) {
  const response = await fetch('/six-preview/' + date + '.json', {
    signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
  });
  if (!response.ok) return null;
  const edition = parseEdition(await response.json(), date);
  if (!edition || Date.now() >= Date.parse(edition.expiresAt)) return null;
  const rows = await Promise.all([...edition.picks, ...edition.backups].map(
    pick => fetchPick(pick.id, signal).catch(() => null),
  ));
  return { edition, videos: rows.filter(video => video !== null) };
}

export function useSixAtSix(date: string) {
  const { user, isAuthPending, isRenewingSession } = useCurrentUser();
  const { blocked, ready, failed } = useFeedBlocklistState();
  const { checkContent } = useContentModeration();
  const restricted = useDiscoveredAgeRestrictedIds();
  const [now, setNow] = useState(Date.now);
  const start = editionStart(date);
  const visible = ready && !isAuthPending && !isRenewingSession && now >= start;
  const query = useQuery({
    queryKey: ['six-at-six', date, user?.pubkey],
    queryFn: ({ signal }) => fetchEdition(date, signal),
    enabled: visible,
    retry: false,
    gcTime: 0,
    refetchInterval: 60_000,
    refetchOnWindowFocus: 'always',
  });
  const expires = Date.parse(query.data?.edition.expiresAt ?? '');
  const boundary = now < start ? start : expires;
  useEffect(() => {
    if (!(now < boundary)) return;
    const refresh = () => setNow(Date.now());
    const timer = window.setTimeout(refresh, Math.min(boundary - Date.now(), 60_000));
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [boundary, now]);

  if (now < start) return { state: 'upcoming' } as const;
  if (failed || !Number.isFinite(start) || query.isError || now >= expires) return { state: 'unavailable' } as const;
  if (!visible || !query.isFetchedAfterMount) return { state: 'loading' } as const;
  if (!query.data) return { state: 'unavailable' } as const;

  const { edition, videos } = query.data;
  const items = selectEdition(edition, videos.filter(video =>
    !blocked.has(video.pubkey) && !hasDiscoveredGate(restricted, video)
    && !checkContent({
      pubkey: video.pubkey, eventId: video.id, hashtags: video.hashtags, text: video.content,
    }).shouldFilter,
  ));
  return items.length ? { state: 'ready', edition, items } as const : { state: 'unavailable' } as const;
}
