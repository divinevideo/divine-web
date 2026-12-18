// ABOUTME: Session-scoped deletion records for series coordinates and event IDs so stale REST summaries do not resurrect deleted series

const deletedSeriesTimestamps = new Map<string, number>();
const deletedSeriesEventKeys = new Set<string>();
// Maps `${owner}:${newerEventId}` -> Set of `${owner}:${olderEventId}` superseded by it.
const supersededSeriesEventKeys = new Map<string, Set<string>>();
// Tracks hydrated/observed event IDs per series coordinate so later refreshes query #e deletions for them too.
const hydratedSeriesEventIdsByCoord = new Map<string, Set<string>>();
// Tracks observed revision timestamps per series coordinate so deleting a winner suppresses intermediate predecessors too.
const observedRevisionsByCoord = new Map<string, Map<string, { eventId: string; createdAt: number }>>();

function eventDeletionKey(ownerPubkey: string, eventId: string): string {
  return `${ownerPubkey.toLowerCase()}:${eventId}`;
}

export interface ObservedSeriesRevision {
  eventId: string;
  createdAt: number;
}

export function isNewerSeriesRevision(
  candidate: ObservedSeriesRevision,
  other: ObservedSeriesRevision,
): boolean {
  return candidate.createdAt > other.createdAt
    || (candidate.createdAt === other.createdAt && candidate.eventId < other.eventId);
}

export function getLatestObservedSeriesRevision(
  seriesCoordinate: string,
): ObservedSeriesRevision | undefined {
  const revisions = observedRevisionsByCoord.get(seriesCoordinate);
  if (!revisions || revisions.size === 0) return undefined;
  let latest: ObservedSeriesRevision | undefined;
  for (const rev of revisions.values()) {
    if (!latest || isNewerSeriesRevision(rev, latest)) {
      latest = rev;
    }
  }
  return latest;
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

export function recordHydratedSeriesEventId(seriesCoordinate: string, eventId: string): void {
  if (!seriesCoordinate || !eventId) return;
  const existing = hydratedSeriesEventIdsByCoord.get(seriesCoordinate) ?? new Set<string>();
  existing.add(eventId);
  hydratedSeriesEventIdsByCoord.set(seriesCoordinate, existing);
}

export function recordObservedSeriesRevision(
  seriesCoordinate: string,
  ownerPubkey: string,
  eventId: string,
  createdAt: number,
): void {
  if (!seriesCoordinate || !ownerPubkey || !eventId) return;
  recordHydratedSeriesEventId(seriesCoordinate, eventId);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return;

  const revisions = observedRevisionsByCoord.get(seriesCoordinate)
    ?? new Map<string, { eventId: string; createdAt: number }>();
  const incoming = { eventId, createdAt };
  const previous = revisions.get(eventId);
  if (!previous || createdAt > previous.createdAt) {
    revisions.set(eventId, incoming);
  }
  observedRevisionsByCoord.set(seriesCoordinate, revisions);

  const current = revisions.get(eventId)!;
  for (const other of revisions.values()) {
    if (other.eventId === current.eventId) continue;
    if (isNewerSeriesRevision(current, other)) {
      recordSeriesRevisionSupersedes(ownerPubkey, current.eventId, other.eventId);
    } else if (isNewerSeriesRevision(other, current)) {
      recordSeriesRevisionSupersedes(ownerPubkey, other.eventId, current.eventId);
    }
  }
}

export function getKnownHydratedSeriesEventIds(seriesCoordinate: string): string[] {
  const existing = hydratedSeriesEventIdsByCoord.get(seriesCoordinate);
  return existing ? Array.from(existing) : [];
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
    markSeriesEventDeleted(ownerPubkey, supersededEventId);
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
  hydratedSeriesEventIdsByCoord.clear();
  observedRevisionsByCoord.clear();
}
