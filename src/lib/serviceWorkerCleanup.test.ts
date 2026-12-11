import { afterEach, describe, expect, it, vi } from 'vitest';

const debugMocks = vi.hoisted(() => ({
  debugLog: vi.fn(),
  debugWarn: vi.fn(),
}));

vi.mock('@/lib/debug', () => ({
  debugLog: debugMocks.debugLog,
  debugWarn: debugMocks.debugWarn,
}));

import { cleanupServiceWorkersAndCaches } from '@/lib/serviceWorkerCleanup';

describe('cleanupServiceWorkersAndCaches', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    debugMocks.debugLog.mockClear();
    debugMocks.debugWarn.mockClear();
  });

  it('unregisters existing service workers and clears browser caches', async () => {
    const unregisterFirst = vi.fn().mockResolvedValue(true);
    const unregisterSecond = vi.fn().mockResolvedValue(true);
    const deleteCache = vi.fn().mockResolvedValue(true);

    const result = await cleanupServiceWorkersAndCaches({
      serviceWorker: {
        getRegistrations: vi.fn().mockResolvedValue([
          { scope: 'https://divine.video/', unregister: unregisterFirst },
          { scope: 'https://divine.video/old/', unregister: unregisterSecond },
        ]),
      },
      caches: {
        keys: vi.fn().mockResolvedValue(['workbox-precache-v1', 'runtime-videos']),
        delete: deleteCache,
      },
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    expect(unregisterFirst).toHaveBeenCalledTimes(1);
    expect(unregisterSecond).toHaveBeenCalledTimes(1);
    expect(deleteCache).toHaveBeenCalledWith('workbox-precache-v1');
    expect(deleteCache).toHaveBeenCalledWith('runtime-videos');
    expect(result).toEqual({
      registrationsRemoved: 2,
      cachesDeleted: 2,
    });
  });

  it('does nothing when the browser has no service worker or cache APIs', async () => {
    const result = await cleanupServiceWorkersAndCaches({
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    expect(result).toEqual({
      registrationsRemoved: 0,
      cachesDeleted: 0,
    });
  });

  it('routes default browser cleanup warnings through debugWarn instead of console.warn', async () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const swError = new DOMException('The operation is insecure.', 'SecurityError');
    const cacheError = new DOMException('Access to storage is denied.', 'SecurityError');

    const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    const originalCaches = Object.getOwnPropertyDescriptor(window, 'caches');

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistrations: vi.fn().mockRejectedValue(swError) },
    });
    Object.defineProperty(window, 'caches', {
      configurable: true,
      value: { keys: vi.fn().mockRejectedValue(cacheError), delete: vi.fn() },
    });

    try {
      const result = await cleanupServiceWorkersAndCaches();

      expect(result).toEqual({ registrationsRemoved: 0, cachesDeleted: 0 });
      expect(consoleWarnSpy).not.toHaveBeenCalled();
      expect(debugMocks.debugWarn).toHaveBeenCalledWith('[PWA] Service worker cleanup failed:', swError);
      expect(debugMocks.debugWarn).toHaveBeenCalledWith('[PWA] Cache cleanup failed:', cacheError);
    } finally {
      if (originalServiceWorker) {
        Object.defineProperty(navigator, 'serviceWorker', originalServiceWorker);
      } else {
        delete (navigator as { serviceWorker?: unknown }).serviceWorker;
      }
      if (originalCaches) {
        Object.defineProperty(window, 'caches', originalCaches);
      } else {
        delete (window as { caches?: unknown }).caches;
      }
    }
  });
});
