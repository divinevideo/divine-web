// ABOUTME: Tests for the browser polyfills loaded before the app starts
// ABOUTME: Removes native AbortSignal features to run the code as an older browser would

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const API_URL = 'https://api.divine.video';

const NATIVE_FEATURES = [
  [AbortSignal, 'any'],
  [AbortSignal, 'timeout'],
  [AbortSignal.prototype, 'throwIfAborted'],
  [AbortSignal.prototype, 'reason'],
] as const;
const natives = NATIVE_FEATURES.map(([target, name]) => Object.getOwnPropertyDescriptor(target, name));
const nativeAbort = AbortController.prototype.abort;

/** Load the polyfills in a browser that lacks the named AbortSignal features. */
async function loadPolyfillsWithout(...missing: Array<(typeof NATIVE_FEATURES)[number][1]>) {
  for (const [target, name] of NATIVE_FEATURES) {
    if (missing.includes(name)) Reflect.deleteProperty(target, name);
  }
  await import('./polyfills');
}

describe('AbortSignal polyfills', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    AbortController.prototype.abort = nativeAbort;
    NATIVE_FEATURES.forEach(([target, name], index) => {
      const native = natives[index];
      if (native) Object.defineProperty(target, name, native);
      else Reflect.deleteProperty(target, name);
    });
  });

  it('throws the abort reason, or an AbortError when the browser keeps none', async () => {
    await loadPolyfillsWithout('throwIfAborted');
    // This browser keeps abort reasons itself, so abort() stays native
    expect(AbortController.prototype.abort).toBe(nativeAbort);
    const controller = new AbortController();
    expect(() => controller.signal.throwIfAborted()).not.toThrow();
    const timeout = new DOMException('deadline', 'TimeoutError');
    controller.abort(timeout);
    expect(() => controller.signal.throwIfAborted()).toThrow(expect.objectContaining({ name: 'TimeoutError' }));
    const legacy = { aborted: true };
    expect(() => AbortSignal.prototype.throwIfAborted.call(legacy))
      .toThrow(expect.objectContaining({ name: 'AbortError' }));
  });

  it('lets a browser without throwIfAborted send a request that feed health counts as answered', async () => {
    await loadPolyfillsWithout('throwIfAborted');
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ videos: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const { funnelcakeRequest } = await import('./funnelcakeClient');
    const { getFunnelcakeStatus } = await import('./funnelcakeHealth');

    await expect(funnelcakeRequest(API_URL, '/api/videos')).resolves.toEqual({ videos: [] });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(getFunnelcakeStatus(API_URL, 'feeds').errorCount).toBe(0);
    expect(getFunnelcakeStatus(API_URL, 'feeds').lastChecked).toBeGreaterThan(0);
  });

  it('tells a caller deadline from a cancellation in a browser without abort reasons', async () => {
    await loadPolyfillsWithout('any', 'timeout', 'throwIfAborted', 'reason');
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('Fetch is aborted', 'AbortError')));
    })));
    const { fetchUserProfile, funnelcakeRequest } = await import('./funnelcakeClient');
    const user = new AbortController();

    const deadline = AbortSignal.any([user.signal, AbortSignal.timeout(5)]);
    await expect(funnelcakeRequest(API_URL, '/api/search/profiles', {}, deadline))
      .rejects.toMatchObject({ isTimeout: true });
    // The deadline has already passed when the next request starts
    await expect(funnelcakeRequest(API_URL, '/api/search/profiles', {}, deadline))
      .rejects.toMatchObject({ isTimeout: true });

    const cancelled = funnelcakeRequest(API_URL, '/api/search/profiles', {},
      AbortSignal.any([user.signal, AbortSignal.timeout(5000)]));
    user.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    // The user has already left when the next request starts
    await expect(funnelcakeRequest(API_URL, '/api/search/profiles', {}, user.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    await expect(fetchUserProfile(API_URL, 'a'.repeat(64), user.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(() => user.abort()).not.toThrow();
  });
});
