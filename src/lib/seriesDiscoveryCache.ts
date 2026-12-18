// ABOUTME: Session-scoped deletion records for series coordinates and event IDs so stale REST summaries do not resurrect deleted series

const deletedSeriesTimestamps = new Map<string, number>();
const deletedSeriesEventKeys = new Set<string>();
// Maps `${owner}:${newerEventId}` -> Set of `${owner}:${olderEventId}` superseded by it.
const supersededSeriesEventKeys = new Map<string, Set<string>>();

function eventDeletionKey(ownerPubkey: string, eventId: string): string {
  return `${ownerPubkey.toLowerCase()}:${eventId}`;
}

export function markSeriesDeleted(
  seriesCoordinate: string,
  deletedAtSec: number = Math.floor(Date.now() / 1000),
): void {
  const existing = deletedSeriesTimestamps.get(seriesCoordinate);
  if (existing === undefined || deletedAtSec > existing) {
    deletedSeriesTimestamps.set(seriesCoordinate, deletedAtSec);
  }
}

export function getLocalSeriesDeletedAt(seriesCoordinate: string): number | undefined {
  return deletedSeriesTimestamps.get(seriesCoordinate);
}

export function recordSeriesRevisionSupersedes(
  ownerPubkey: string,
  newerEventId: string,
  supersededEventId: string,
): void {
  if (!ownerPubkey || !newerEventId || !supersededEventId || newerEventId === supersededEventId) {
    return;
  }
  const newerKey = eventDeletionKey(ownerPubkey, newerEventId);
  const olderKey = eventDeletionKey(ownerPubkey, supersededEventId);
  const existing = supersededSeriesEventKeys.get(newerKey) ?? new Set<string>();
  existing.add(olderKey);
  supersededSeriesEventKeys.set(newerKey, existing);
  if (deletedSeriesEventKeys.has(newerKey)) {
    deletedSeriesEventKeys.add(olderKey);
  }
}

export function markSeriesEventDeleted(ownerPubkey: string, eventId: string): void {
  if (!ownerPubkey || !eventId) return;
  const key = eventDeletionKey(ownerPubkey, eventId);
  const stack = [key];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (deletedSeriesEventKeys.has(current)) continue;
    deletedSeriesEventKeys.add(current);
    const superseded = supersededSeriesEventKeys.get(current);
    if (superseded) {
      for (const olderKey of superseded) {
        if (!deletedSeriesEventKeys.has(olderKey)) {
          stack.push(olderKey);
        }
      }
    }
  }
}

export function isSeriesEventDeleted(ownerPubkey: string, eventId: string): boolean {
  if (!ownerPubkey || !eventId) return false;
  return deletedSeriesEventKeys.has(eventDeletionKey(ownerPubkey, eventId));
}

export function resetDeletedSeriesForTests(): void {
  deletedSeriesTimestamps.clear();
  deletedSeriesEventKeys.clear();
  supersededSeriesEventKeys.clear();
}
