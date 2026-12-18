// ABOUTME: Session-scoped deletion records for series coordinates and event IDs so stale REST summaries do not resurrect deleted series

const deletedSeriesTimestamps = new Map<string, number>();
const deletedSeriesEventKeys = new Set<string>();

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

export function markSeriesEventDeleted(ownerPubkey: string, eventId: string): void {
  if (!ownerPubkey || !eventId) return;
  deletedSeriesEventKeys.add(eventDeletionKey(ownerPubkey, eventId));
}

export function isSeriesEventDeleted(ownerPubkey: string, eventId: string): boolean {
  if (!ownerPubkey || !eventId) return false;
  return deletedSeriesEventKeys.has(eventDeletionKey(ownerPubkey, eventId));
}

export function resetDeletedSeriesForTests(): void {
  deletedSeriesTimestamps.clear();
  deletedSeriesEventKeys.clear();
}
