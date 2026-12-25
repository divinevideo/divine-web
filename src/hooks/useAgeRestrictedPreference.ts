import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

import { useAgeRestrictedHideChoice } from '@/hooks/useAgeRestrictedHideChoice';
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

function readDiscoveredIds(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DISCOVERED_IDS_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function markAgeRestricted(video: string | AgeRestrictedVideo): void {
  const key = discoveryKey(video);
  const latest = readDiscoveredIds();
  if (latest.includes(key)) return;
  const previous = typeof video !== 'string' && key !== video.id ? latest.filter(id => id !== video.id) : latest;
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
  const [refused, setRefused] = useState<string>();
  const onAuthRequired = useCallback(() => setRefused(source), [source]);
  const playerVideo = useMemo(() => source === refused && !video.ageRestricted
    ? { ...video, ageRestricted: true } : video, [refused, source, video]);
  const discoveredAgeGate = source === refused || discovered.has(discoveryKey(video)) || discovered.has(video.id);
  return { discoveredAgeGate, playerVideo, onAuthRequired };
}

export function useAgeRestrictedPreference() {
  const { hideAgeRestricted, setHideAgeRestricted } = useAgeRestrictedHideChoice();
  const discoveredIds = useDiscoveredAgeRestrictedIds(hideAgeRestricted);
  const shouldHideVideo = useMemo(() => hideAgeRestricted
    ? (video: AgeRestrictedVideo) => video.ageRestricted === true || video.inheritedAgeRestriction === true || contentWarningsRequireAge(video.contentWarnings) || discoveredIds.has(discoveryKey(video)) || discoveredIds.has(video.id)
    : NEVER_HIDE, [hideAgeRestricted, discoveredIds]);

  return { hideAgeRestricted, setHideAgeRestricted, markAgeRestricted, shouldHideVideo };
}
