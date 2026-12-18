// ABOUTME: Lightweight session-scoped tracking of deleted series coordinates for discovery reconciliation

const deletedSeriesCoordinates = new Set<string>();

export function markSeriesDeleted(seriesCoordinate: string): void {
  deletedSeriesCoordinates.add(seriesCoordinate);
}

export function isSeriesDeleted(seriesCoordinate: string): boolean {
  return deletedSeriesCoordinates.has(seriesCoordinate);
}

export function resetDeletedSeriesForTests(): void {
  deletedSeriesCoordinates.clear();
}
