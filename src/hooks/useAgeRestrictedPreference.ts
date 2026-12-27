import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { useAgeRestrictedHideChoice } from '@/hooks/useAgeRestrictedHideChoice';
import { checkMediaAuth } from '@/hooks/useAdultVerification';
import { readMediaUrl } from '@/lib/archiveMedia';
import { isHlsVideoUrl } from '@/lib/videoParser';
import { isDivineMediaOrigin } from '@/lib/divineMediaUrls';
import { isAddressableKind } from 'nostr-tools/kinds';
import type { ParsedVideoData } from '@/types/video';
import { contentWarningsRequireAge, mediaAuthKey, type ContentWarningLabel } from '@/lib/contentWarnings';

const DISCOVERED_IDS_KEY = 'discovered-age-restricted-video-ids';
const MAX_DISCOVERED_IDS = 500;
const EMPTY_SNAPSHOT = '[]';
const NEVER_HIDE = () => false;

export interface AgeRestrictedVideo {
  id: string;
  ageRestricted?: boolean;
  inheritedAgeRestriction?: boolean;
  contentWarnings?: readonly ContentWarningLabel[];
  pubkey?: string;
  kind?: number;
  vineId?: string | null;
}

function discoveryKey(video: string | AgeRestrictedVideo): string {
  if (typeof video === 'string') return video;
  return video.pubkey && video.kind && isAddressableKind(video.kind) && video.vineId
    ? `${video.pubkey}:${video.kind}:${video.vineId}`
    : video.id;
}

// A legacy tag may represent several regular events. Keep it until normal
// cache eviction and resolve each event independently on its first visit.
function legacyDiscoveryKey(video: AgeRestrictedVideo): string | undefined {
  return video.pubkey && (video.kind === 21 || video.kind === 22) && video.vineId
    ? `${video.pubkey}:${video.kind}:${video.vineId}`
    : undefined;
}

function needsLegacyCheck(ids: ReadonlySet<string>, video: AgeRestrictedVideo): boolean {
  const legacy = legacyDiscoveryKey(video);
  return !!legacy && ids.has(legacy) && !ids.has(video.id) && !ids.has('checked:' + video.id);
}

export function hasDiscoveredGate(ids: ReadonlySet<string>, video: AgeRestrictedVideo): boolean {
  return ids.has(video.id) || ids.has(discoveryKey(video)) || needsLegacyCheck(ids, video);
}

function readDiscoveredIds(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DISCOVERED_IDS_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function isDiscoveredAgeRestricted(video: AgeRestrictedVideo): boolean {
  return hasDiscoveredGate(new Set(readDiscoveredIds()), video);
}

export function markAgeRestricted(video: string | AgeRestrictedVideo): void {
  const key = discoveryKey(video);
  const obsolete = typeof video !== 'string' && key !== video.id ? video.id : 'checked:' + key;
  storeDiscovery(key, obsolete);
}

function storeDiscovery(key: string, obsolete?: string): void {
  const latest = readDiscoveredIds();
  if (latest.includes(key) && (!obsolete || !latest.includes(obsolete))) return;
  const previous = latest.filter(id => id !== key && id !== obsolete);
  try {
    const newValue = JSON.stringify([...previous.slice(-(MAX_DISCOVERED_IDS - 1)), key]);
    localStorage.setItem(DISCOVERED_IDS_KEY, newValue);
    window.dispatchEvent(new CustomEvent('local-storage-change', { detail: { key: DISCOVERED_IDS_KEY, newValue } }));
  } catch {
    return;
  }
}

function readDiscoverySnapshot(): string {
  try { return localStorage.getItem(DISCOVERED_IDS_KEY) ?? EMPTY_SNAPSHOT; } catch { return EMPTY_SNAPSHOT; }
}

function subscribeDiscoveries(onChange: () => void): () => void {
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === DISCOVERED_IDS_KEY) onChange();
  };
  const handleLocal = (event: Event) => {
    if ((event as CustomEvent<{ key: string }>).detail?.key === DISCOVERED_IDS_KEY) onChange();
  };
  window.addEventListener('storage', handleStorage);
  window.addEventListener('local-storage-change', handleLocal);
  return () => {
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener('local-storage-change', handleLocal);
  };
}

export function useDiscoveredAgeRestrictedIds(enabled = true): ReadonlySet<string> {
  const subscribe = useCallback((listener: () => void) => enabled ? subscribeDiscoveries(listener) : () => {}, [enabled]);
  const getSnapshot = useCallback(() => enabled ? readDiscoverySnapshot() : EMPTY_SNAPSHOT, [enabled]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_SNAPSHOT);
  return useMemo(() => {
    try {
      const value: unknown = JSON.parse(snapshot);
      return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);
    } catch { return new Set<string>(); }
  }, [snapshot]);
}

// Address-level discoveries gate the viewer. Only the mounted player's
// own refusal can enable a signed retry when verification remounts it.
export function usePlayerAgeGate(video: ParsedVideoData, hlsUrl?: string) {
  const discovered = useDiscoveredAgeRestrictedIds();
  const source = JSON.stringify([mediaAuthKey(video), hlsUrl]);
  const [refused, setRefused] = useState<{ source: string; url: string }>();
  const onAuthRequired = useCallback((url: string) => setRefused({ source, url }), [source]);
  const refusedPlaybackUrl = source === refused?.source ? refused.url : undefined;
  const recheck = needsLegacyCheck(discovered, video);
  useEffect(() => {
    if (!recheck || !video.videoUrl) return;
    const urls = [...new Set([video.videoUrl, video.thumbnailUrl, hlsUrl, video.hlsUrl, ...(video.fallbackVideoUrls ?? [])])]
      .filter((url): url is string => !!url);
    // Don't contact third-party hosts to disambiguate a saved preference.
    const trusted = urls.filter(isDivineMediaOrigin);
    if (!trusted.length) return;
    // A public playlist tells us nothing about a segment that refused playback.
    // Earlier versions could also play an unadvertised playlist derived from a Divine
    // blob, so a saved refusal may come from a segment the public MP4 says nothing about.
    const media = readMediaUrl(video.videoUrl);
    const hadDerivedPlaylist = !!media?.hash && media.parsed.hostname === 'media.divine.video';
    const hasPlaylist = !!hlsUrl || !!video.hlsUrl || urls.some(isHlsVideoUrl) || hadDerivedPlaylist;
    let current = true;
    void Promise.all(trusted.map(checkMediaAuth)).then(results => {
      if (!current || !needsLegacyCheck(new Set(readDiscoveredIds()), video)) return;
      if (results.some(result => result.status === 401 || result.status === 403)) {
        markAgeRestricted(video);
      } else if (!hasPlaylist && trusted.length === urls.length && results.every(result => result.status === 200 || result.status === 206)) {
        storeDiscovery('checked:' + video.id);
      }
    }).catch(() => { /* A failed check leaves the legacy gate in place. */ });
    return () => { current = false; };
  }, [recheck, video, hlsUrl]);
  const discoveredAgeGate = !!refusedPlaybackUrl || hasDiscoveredGate(discovered, video);
  return { discoveredAgeGate, refusedPlaybackUrl, onAuthRequired };
}

export function useAgeRestrictedPreference() {
  const { hideAgeRestricted, setHideAgeRestricted } = useAgeRestrictedHideChoice();
  const discoveredIds = useDiscoveredAgeRestrictedIds(hideAgeRestricted);
  const shouldHideVideo = useMemo(() => hideAgeRestricted
    ? (video: AgeRestrictedVideo) => video.ageRestricted === true || video.inheritedAgeRestriction === true || contentWarningsRequireAge(video.contentWarnings) || hasDiscoveredGate(discoveredIds, video)
    : NEVER_HIDE, [hideAgeRestricted, discoveredIds]);

  return { hideAgeRestricted, setHideAgeRestricted, markAgeRestricted, shouldHideVideo };
}
