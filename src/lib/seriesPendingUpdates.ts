// ABOUTME: Keeps unfinished series membership repairs available when the picker is closed or remounted

import type { PendingSeriesListUpdates } from '@/hooks/useSeriesMutations';

interface PendingAddition {
  updates: PendingSeriesListUpdates;
  failedCoordinates: string[];
}

const pendingAdditions = new Map<string, PendingAddition>();
const storagePrefix = 'divine-pending-series-addition:';

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function readPendingSeriesAddition(coordinate: string): PendingAddition | null {
  const cached = pendingAdditions.get(coordinate);
  if (cached) return cached;
  try {
    const raw = sessionStorage.getItem(`${storagePrefix}${coordinate}`);
    if (!raw) return null;
    const pending = JSON.parse(raw) as Partial<PendingAddition>;
    const updates = pending?.updates;
    if (!updates || !isStringArray(updates.succeeded) || !isStringArray(pending.failedCoordinates)
      || typeof updates.targetNeedsAppend !== 'boolean' || !updates.movedFromSeries
      || !Object.values(updates.movedFromSeries).every(isStringArray)) return null;
    const addition = { updates, failedCoordinates: pending.failedCoordinates };
    pendingAdditions.set(coordinate, addition);
    return addition;
  } catch {
    return null;
  }
}

export function writePendingSeriesAddition(coordinate: string, addition: PendingAddition | null): void {
  if (addition) pendingAdditions.set(coordinate, addition);
  else pendingAdditions.delete(coordinate);
  try {
    const key = `${storagePrefix}${coordinate}`;
    if (addition) sessionStorage.setItem(key, JSON.stringify(addition));
    else sessionStorage.removeItem(key);
  } catch {
    // The in-memory entry still survives closing and reopening the dialog.
  }
}
