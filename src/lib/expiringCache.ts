// ABOUTME: Small in-memory cache whose entries expire and whose size is limited
// ABOUTME: Holds recent answers about media URLs for the current page session

export interface ExpiringCache<T> {
  get(key: string, now?: number): T | undefined;
  set(key: string, value: T, ttlMs: number, now?: number): void;
}

/** Creates a cache that drops its oldest entry when it holds more than `maxEntries`. */
export function createExpiringCache<T>(maxEntries: number): ExpiringCache<T> {
  const entries = new Map<string, { value: T; expiresAt: number }>();

  return {
    get(key, now = Date.now()) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (now < entry.expiresAt) return entry.value;
      entries.delete(key);
      return undefined;
    },
    set(key, value, ttlMs, now = Date.now()) {
      // A Map keeps insertion order, so re-adding makes this the newest entry.
      entries.delete(key);
      entries.set(key, { value, expiresAt: now + ttlMs });
      if (entries.size > maxEntries) {
        const oldest = entries.keys().next();
        if (!oldest.done) entries.delete(oldest.value);
      }
    },
  };
}
