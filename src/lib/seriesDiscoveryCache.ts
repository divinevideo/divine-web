// ABOUTME: Session-scoped deletion timestamps for series coordinates so stale REST summaries do not resurrect deleted series

const deletedSeriesTimestamps = new Map<string, number>();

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

export function resetDeletedSeriesForTests(): void {
  deletedSeriesTimestamps.clear();
}
