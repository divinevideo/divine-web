// ABOUTME: Unit tests for media-bunny.divine.video playback selection and URL rewriting

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyBunnyHlsUrl,
  applyBunnyPlaybackSelection,
  extractBunnyCanonicalPath,
  extractBunnyParentHash,
  getCachedBunnyPlaybackPaths,
  isBunnyPlaybackSelectionEnabled,
  isBunnyPlaybackUrl,
  isBunnySelectionCircuitOpen,
  parseBunnyPlaybackSelection,
  resetBunnyPlaybackSelectionCache,
  selectBunnyPlaybackPaths,
} from './bunnyPlayback';

const PARENT = 'a'.repeat(64);
const OTHER_PARENT = 'b'.repeat(64);

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(payload, {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('bunnyPlayback', () => {
  beforeEach(() => {
    resetBunnyPlaybackSelectionCache();
  });

  afterEach(() => {
    resetBunnyPlaybackSelectionCache();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('extractBunnyCanonicalPath & extractBunnyParentHash', () => {
    it('accepts exact unsigned canonical original, progressive MP4, and HLS master URLs', () => {
      expect(extractBunnyCanonicalPath(`https://media.divine.video/${PARENT}`)).toBe(`/${PARENT}`);
      expect(extractBunnyCanonicalPath(`https://media.divine.video/${PARENT}/720p.mp4`)).toBe(`/${PARENT}/720p.mp4`);
      expect(extractBunnyCanonicalPath(`https://media.divine.video/${PARENT}/480p.mp4`)).toBe(`/${PARENT}/480p.mp4`);
      expect(extractBunnyCanonicalPath(`https://media.divine.video/${PARENT}/hls/master.m3u8`)).toBe(`/${PARENT}/hls/master.m3u8`);
      expect(extractBunnyParentHash(`https://media.divine.video/${PARENT}/720p.mp4`)).toBe(PARENT);
    });

    it.each([
      undefined,
      '',
      `http://media.divine.video/${PARENT}`,
      `https://media.divine.video:443/${PARENT}`,
      `https://media.divine.video/${PARENT}?token=abc`,
      `https://media.divine.video/${PARENT}#frag`,
      `https://user@media.divine.video/${PARENT}`,
      `https://media.divine.video/${PARENT}.mp4`,
      `https://media.divine.video/${PARENT.toUpperCase()}`,
      `https://media.divine.video/${PARENT}/hls/stream_720p.m3u8`,
      `https://media-bunny.divine.video/${PARENT}/720p.mp4`,
      `https://cdn.example.com/${PARENT}/720p.mp4`,
      `https://media.divine.video/%61${'a'.repeat(63)}`,
    ])('rejects non-canonical or unsafe URL: %s', (url) => {
      expect(extractBunnyCanonicalPath(url)).toBeNull();
      expect(extractBunnyParentHash(url)).toBeNull();
    });
  });

  describe('isBunnyPlaybackUrl', () => {
    it('matches only HTTPS URLs on media-bunny.divine.video', () => {
      expect(isBunnyPlaybackUrl(`https://media-bunny.divine.video/${PARENT}/720p.mp4`)).toBe(true);
      expect(isBunnyPlaybackUrl(`http://media-bunny.divine.video/${PARENT}/720p.mp4`)).toBe(false);
      expect(isBunnyPlaybackUrl(`https://media.divine.video/${PARENT}/720p.mp4`)).toBe(false);
    });
  });

  describe('parseBunnyPlaybackSelection', () => {
    it('accepts valid version 1 selections for the same parent', () => {
      const selected = parseBunnyPlaybackSelection(PARENT, {
        version: 1,
        host: 'media-bunny.divine.video',
        paths: [`/${PARENT}/720p.mp4`, `/${PARENT}/hls/master.m3u8`],
      });
      expect([...selected]).toEqual([`/${PARENT}/720p.mp4`, `/${PARENT}/hls/master.m3u8`]);
    });

    it('fails closed when host, version, parent, or path is invalid', () => {
      expect(parseBunnyPlaybackSelection(PARENT, {
        version: 2,
        host: 'media-bunny.divine.video',
        paths: [`/${PARENT}/720p.mp4`],
      }).size).toBe(0);

      expect(parseBunnyPlaybackSelection(PARENT, {
        version: 1,
        host: 'evil.example',
        paths: [`/${PARENT}/720p.mp4`],
      }).size).toBe(0);

      expect(parseBunnyPlaybackSelection(PARENT, {
        version: 1,
        host: 'media-bunny.divine.video',
        paths: [`/${PARENT}/720p.mp4`, `/${OTHER_PARENT}/720p.mp4`],
      }).size).toBe(0);

      expect(parseBunnyPlaybackSelection(PARENT, {
        version: 1,
        host: 'media-bunny.divine.video',
        paths: [`/${PARENT}/hls/stream_720p.ts`],
      }).size).toBe(0);
    });
  });

  describe('applyBunnyPlaybackSelection & applyBunnyHlsUrl', () => {
    it('prepends Bunny URL immediately before its canonical fallback', () => {
      const selected = new Set([`/${PARENT}/720p.mp4`]);
      const canonical = [
        `https://media.divine.video/${PARENT}/720p.mp4`,
        `https://media.divine.video/${PARENT}`,
      ];
      expect(applyBunnyPlaybackSelection(canonical, selected)).toEqual([
        `https://media-bunny.divine.video/${PARENT}/720p.mp4`,
        `https://media.divine.video/${PARENT}/720p.mp4`,
        `https://media.divine.video/${PARENT}`,
      ]);
    });

    it('rewrites canonical HLS master URL when selected', () => {
      const hls = `https://media.divine.video/${PARENT}/hls/master.m3u8`;
      expect(applyBunnyHlsUrl(hls, new Set([`/${PARENT}/hls/master.m3u8`]))).toBe(
        `https://media-bunny.divine.video/${PARENT}/hls/master.m3u8`,
      );
      expect(applyBunnyHlsUrl(hls, new Set([`/${PARENT}/720p.mp4`]))).toBe(hls);
    });
  });

  describe('selectBunnyPlaybackPaths', () => {
    it('is disabled by default and skips /api/bunny-playback requests', async () => {
      expect(isBunnyPlaybackSelectionEnabled()).toBe(false);
      const fetchFn = vi.fn();
      const result = await selectBunnyPlaybackPaths(PARENT, { fetchFn });
      expect(result.size).toBe(0);
      expect(fetchFn).not.toHaveBeenCalled();
    });

    describe('when VITE_BUNNY_PLAYBACK_CANARY_ENABLED is true', () => {
      beforeEach(() => {
        vi.stubEnv('VITE_BUNNY_PLAYBACK_CANARY_ENABLED', 'true');
      });

      it('fetches without credentials, caches for 30s, and deduplicates concurrent callers', async () => {
      let nowMs = 1_000;
      const fetchFn = vi.fn().mockResolvedValue(makeJsonResponse({
        version: 1,
        host: 'media-bunny.divine.video',
        paths: [`/${PARENT}/720p.mp4`],
      }));

      const [first, second] = await Promise.all([
        selectBunnyPlaybackPaths(PARENT, { fetchFn, now: () => nowMs }),
        selectBunnyPlaybackPaths(PARENT, { fetchFn, now: () => nowMs }),
      ]);

      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(fetchFn).toHaveBeenCalledWith(
        `https://media.divine.video/api/bunny-playback/${PARENT}`,
        expect.objectContaining({
          method: 'GET',
          credentials: 'omit',
          redirect: 'error',
        }),
      );
      expect([...first]).toEqual([`/${PARENT}/720p.mp4`]);
      expect(second).toBe(first);
      expect(getCachedBunnyPlaybackPaths(PARENT, nowMs)).toBe(first);

      // Expires after 30s TTL
      nowMs += 30_001;
      expect(getCachedBunnyPlaybackPaths(PARENT, nowMs)).toBeUndefined();
    });

    it('fails open on non-200, oversized body, timeout, or network error without poisoning cache', async () => {
      const errFetch = vi.fn().mockResolvedValue(makeJsonResponse({ error: 'denied' }, 404));
      const denied = await selectBunnyPlaybackPaths(PARENT, { fetchFn: errFetch });
      expect(denied.size).toBe(0);
      expect(getCachedBunnyPlaybackPaths(PARENT)).toBeUndefined();

      const hugeFetch = vi.fn().mockResolvedValue(
        makeJsonResponse('x'.repeat(9000), 200, { 'content-length': '9000' }),
      );
      const huge = await selectBunnyPlaybackPaths(PARENT, { fetchFn: hugeFetch });
      expect(huge.size).toBe(0);

      const slowFetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }));
      const timedOut = await selectBunnyPlaybackPaths(PARENT, { fetchFn: slowFetch, timeoutMs: 20 });
      expect(timedOut.size).toBe(0);
    });

    it('caps concurrent in-flight lookups at 8 and returns empty immediately when saturated', async () => {
      const resolvers: Array<() => void> = [];
      const fetchFn = vi.fn(() => new Promise<Response>((resolve) => {
        resolvers.push(() => resolve(makeJsonResponse({
          version: 1,
          host: 'media-bunny.divine.video',
          paths: [],
        })));
      }));

      const hashes = Array.from({ length: 9 }, (_, i) => i.toString(16).repeat(64));
      const inflight = hashes.slice(0, 8).map((hash) => selectBunnyPlaybackPaths(hash, { fetchFn }));
      const ninth = await selectBunnyPlaybackPaths(hashes[8], { fetchFn });

      expect(ninth.size).toBe(0);
      expect(fetchFn).toHaveBeenCalledTimes(8);

      resolvers.forEach((resolve) => resolve());
      await Promise.all(inflight);
    });

    it('opens a 30s circuit breaker after 3 consecutive service failures and recovers after cooldown', async () => {
      let nowMs = 10_000;
      const hashes = Array.from({ length: 5 }, (_, i) => (i + 1).toString(16).repeat(64));
      const failingFetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));

      expect(isBunnySelectionCircuitOpen(nowMs)).toBe(false);
      await selectBunnyPlaybackPaths(hashes[0], { fetchFn: failingFetch, now: () => nowMs });
      await selectBunnyPlaybackPaths(hashes[1], { fetchFn: failingFetch, now: () => nowMs });
      expect(isBunnySelectionCircuitOpen(nowMs)).toBe(false);

      await selectBunnyPlaybackPaths(hashes[2], { fetchFn: failingFetch, now: () => nowMs });
      expect(isBunnySelectionCircuitOpen(nowMs)).toBe(true);
      expect(failingFetch).toHaveBeenCalledTimes(3);

      // While circuit is open, lookups fast-fail to canonical without calling fetch.
      const skipped = await selectBunnyPlaybackPaths(hashes[3], { fetchFn: failingFetch, now: () => nowMs });
      expect(skipped.size).toBe(0);
      expect(failingFetch).toHaveBeenCalledTimes(3);

      // After 30s cooldown, a healthy response closes the circuit and resumes Bunny selection.
      nowMs += 30_000;
      expect(isBunnySelectionCircuitOpen(nowMs)).toBe(false);
      const healthyFetch = vi.fn().mockResolvedValue(makeJsonResponse({
        version: 1,
        host: 'media-bunny.divine.video',
        paths: [`/${hashes[4]}/720p.mp4`],
      }));
      const recovered = await selectBunnyPlaybackPaths(hashes[4], { fetchFn: healthyFetch, now: () => nowMs });
      expect([...recovered]).toEqual([`/${hashes[4]}/720p.mp4`]);
      expect(isBunnySelectionCircuitOpen(nowMs)).toBe(false);
    });

    it('does not trip the circuit breaker on per-blob 404 responses', async () => {
      const hashes = Array.from({ length: 4 }, (_, i) => (i + 2).toString(16).repeat(64));
      const notFoundFetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));

      for (const hash of hashes) {
        const res = await selectBunnyPlaybackPaths(hash, { fetchFn: notFoundFetch });
        expect(res.size).toBe(0);
      }

      expect(isBunnySelectionCircuitOpen()).toBe(false);
      expect(notFoundFetch).toHaveBeenCalledTimes(4);
    });
    });
  });
});
