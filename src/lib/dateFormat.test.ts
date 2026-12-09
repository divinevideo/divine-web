import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDistanceToNow, formatShortDate } from './dateFormat';

describe('dateFormat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('formats relative past distances with suffix', () => {
    const now = Date.now();
    expect(formatDistanceToNow(now - 20_000, { addSuffix: true })).toBe('less than a minute ago');
    expect(formatDistanceToNow(now - 5 * 60_000, { addSuffix: true })).toBe('5 minutes ago');
    expect(formatDistanceToNow(now - 3 * 3600_000, { addSuffix: true })).toBe('3 hours ago');
    expect(formatDistanceToNow(now - 4 * 86400_000, { addSuffix: true })).toBe('4 days ago');
    expect(formatDistanceToNow(now - 65 * 86400_000, { addSuffix: true })).toBe('2 months ago');
    expect(formatDistanceToNow(now - 400 * 86400_000, { addSuffix: true })).toBe('1 year ago');
  });

  it('formats relative distances without suffix and returns empty string for invalid dates', () => {
    const now = Date.now();
    expect(formatDistanceToNow(now - 120_000)).toBe('2 minutes');
    expect(formatDistanceToNow(new Date('invalid'))).toBe('');
  });

  it('formats short dates matching MMM d, yyyy', () => {
    expect(formatShortDate(new Date(2026, 3, 29, 12, 0, 0))).toBe('Apr 29, 2026');
    expect(formatShortDate(Number.NaN)).toBe('');
  });
});
