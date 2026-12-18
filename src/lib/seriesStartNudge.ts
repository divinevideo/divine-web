// ABOUTME: Per-account persistence and eligibility check for offering to start a series at Episode 1

import { videoAddress } from '@/lib/videoAddress';
import type { ParsedVideoData } from '@/types/video';

const MAX_NUDGE_ENTRIES = 200;
const STORAGE_PREFIX = 'divine-series-start-nudge-v1:';

export interface StartNudgeSlot {
  number: number;
  video?: Pick<ParsedVideoData, 'id' | 'pubkey' | 'kind' | 'vineId'>;
  playerIndex?: number;
}

function storageKey(scope?: string): string {
  return `${STORAGE_PREFIX}${scope || 'anonymous'}`;
}

function readNudgedSeries(scope?: string): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey(scope)) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is string => typeof item === 'string').slice(-MAX_NUDGE_ENTRIES);
  } catch {
    return [];
  }
}

export function wasSeriesStartNudgeShown(seriesCoordinate: string, scope?: string): boolean {
  return readNudgedSeries(scope).includes(seriesCoordinate.toLowerCase());
}

export function markSeriesStartNudgeShown(seriesCoordinate: string, scope?: string): void {
  const normalized = seriesCoordinate.toLowerCase();
  const entries = readNudgedSeries(scope).filter((item) => item !== normalized);
  entries.push(normalized);
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(entries.slice(-MAX_NUDGE_ENTRIES)));
  } catch {
    return;
  }
}

export function shouldOfferStartFromFirstEpisode(params: {
  slots: readonly StartNudgeSlot[];
  activeEpisodeNumber: number;
  seenWhenOpened: ReadonlyMap<string, number | null>;
  watchedWhenOpened?: ReadonlySet<string>;
  alreadyShown: boolean;
}): boolean {
  const { slots, activeEpisodeNumber, seenWhenOpened, watchedWhenOpened, alreadyShown } = params;
  if (alreadyShown || activeEpisodeNumber <= 1) return false;

  const firstSlot = slots.find((slot) => slot.number === 1);
  if (!firstSlot || firstSlot.playerIndex === undefined || !firstSlot.video) {
    return false;
  }

  for (const slot of slots) {
    if (slot.number >= activeEpisodeNumber) break;
    if (!slot.video || slot.playerIndex === undefined) {
      return false;
    }
    const address = videoAddress(slot.video);
    if (seenWhenOpened.get(address) != null || watchedWhenOpened?.has(address)) {
      return false;
    }
  }

  return true;
}
