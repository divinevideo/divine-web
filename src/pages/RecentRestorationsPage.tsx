import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Shuffle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

import { VideoGrid } from '@/components/VideoGrid';
import { Button } from '@/components/ui/button';
import { API_CONFIG, getFunnelcakeBaseUrl } from '@/config/api';
import { useAgeRestrictedPreference } from '@/hooks/useAgeRestrictedPreference';
import { useFeedBlocklist } from '@/hooks/useFeedBlocklist';
import { useContentModeration } from '@/hooks/useModeration';
import { usePageContentReady } from '@/hooks/usePageContentReady';
import { filterBlockedVideos } from '@/lib/blocklistFilter';
import { transformFunnelcakeResponse } from '@/lib/funnelcakeTransform';
import type { FunnelcakeVideoRaw } from '@/types/funnelcake';

const MIX_COUNT = 8;
const MIX_STORAGE_KEY = 'recent-restorations-mix';

function getInitialMix(): number {
  try {
    const stored = window.sessionStorage.getItem(MIX_STORAGE_KEY);
    if (stored && /^[0-7]$/.test(stored)) return (Number(stored) + 1) % MIX_COUNT;
  } catch {
    // Rotation still works when the browser blocks session storage.
  }
  return Math.floor(Math.random() * MIX_COUNT);
}

async function fetchRestorations(baseUrl: string, mix: number, signal: AbortSignal) {
  const timeout = AbortSignal.timeout(API_CONFIG.funnelcake.timeout);
  const response = await fetch(
    `${baseUrl}/api/videos/recent-restorations?mix=${mix}`,
    { signal: AbortSignal.any([signal, timeout]) },
  );
  if (!response.ok) throw new Error(`Restoration feed unavailable (${response.status})`);
  const { data } = await response.json() as { data: FunnelcakeVideoRaw[] };
  if (!Array.isArray(data)) throw new Error('Restoration feed response is missing videos');
  return transformFunnelcakeResponse(data);
}

export default function RecentRestorationsPage() {
  const { t } = useTranslation();
  const { checkContent } = useContentModeration();
  const blockedPubkeys = useFeedBlocklist();
  const { shouldHideVideo } = useAgeRestrictedPreference();
  const [mix, setMix] = useState(getInitialMix);
  const baseUrl = getFunnelcakeBaseUrl();
  const query = useQuery({
    queryKey: ['recent-restorations', baseUrl, mix],
    queryFn: ({ signal }) => fetchRestorations(baseUrl, mix, signal),
    staleTime: 30_000,
    retry: false,
  });
  const videos = filterBlockedVideos(query.data ?? [], blockedPubkeys).filter((video) => {
    const moderation = checkContent({
      pubkey: video.pubkey,
      eventId: video.id,
      hashtags: video.hashtags,
      text: video.content,
    });
    return !moderation.shouldFilter && !shouldHideVideo(video);
  });

  useEffect(() => {
    if (query.isSuccess) {
      try {
        window.sessionStorage.setItem(MIX_STORAGE_KEY, String(mix));
      } catch {
        // The current mix is also held in React state.
      }
    }
  }, [mix, query.isSuccess]);

  usePageContentReady(query.isPending ? null : query.isError ? 'error' : videos?.length ? 'ready' : 'empty');
  const changeMix = () => setMix((current) => (current + 1) % MIX_COUNT);

  return (
    <div className="container mx-auto max-w-6xl space-y-6 px-4 py-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">{t('recentRestorations.title')}</h1>
        <Button variant="outline" onClick={changeMix} disabled={query.isPending}>
          <Shuffle aria-hidden />
          {t('recentRestorations.shuffle')}
        </Button>
      </header>
      {query.isPending && <p role="status" className="text-muted-foreground">{t('videoPage.loadingVideos')}</p>}
      {query.isError && (
        <div role="alert" className="space-y-3">
          <p>{t('profilePage.failedToLoadVideos')}</p>
          <Button variant="outline" onClick={() => void query.refetch()}>{t('profilePage.tryAgain')}</Button>
        </div>
      )}
      {query.isSuccess && (
        videos?.length
          ? <VideoGrid videos={videos} prioritizeFirstThumbnail />
          : <p role="status" className="text-muted-foreground">{t('recentRestorations.empty')}</p>
      )}
    </div>
  );
}
