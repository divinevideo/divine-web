// ABOUTME: Tests for the small in-memory cache with a time and size limit
// ABOUTME: Covers expiry, eviction order and refreshing an existing entry

import { describe, expect, it } from 'vitest';
import { createExpiringCache } from './expiringCache';

describe('createExpiringCache', () => {
  it('returns a value until its time is up', () => {
    const cache = createExpiringCache<string>(10);
    cache.set('a', 'one', 1000, 0);

    expect(cache.get('a', 999)).toBe('one');
    expect(cache.get('a', 1000)).toBeUndefined();
  });

  it('drops the oldest entry once it is full', () => {
    const cache = createExpiringCache<number>(2);
    cache.set('a', 1, 1000, 0);
    cache.set('b', 2, 1000, 0);
    cache.set('a', 3, 1000, 0);
    cache.set('c', 4, 1000, 0);

    expect(cache.get('b', 0)).toBeUndefined();
    expect(cache.get('a', 0)).toBe(3);
    expect(cache.get('c', 0)).toBe(4);
  });
});
