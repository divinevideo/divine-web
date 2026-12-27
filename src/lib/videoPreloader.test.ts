import { buildPlaybackUrls } from '@/lib/divineMediaUrls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isVideoUrlWarmed,
  notifyActiveVideoBuffering,
  resetVideoPreloader,
  warmVideoUrls,
} from './videoPreloader';

function makeStreamResponse(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  let index = 0;
  const headerMap = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );

  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
    },
    body: {
      getReader: () => ({
        read: vi.fn(async () => {
          if (index >= chunks.length) {
            return { done: true, value: undefined };
          }
          const value = chunks[index++];
          return { done: false, value };
        }),
        cancel: vi.fn(async () => undefined),
      }),
    },
  };
}

describe('videoPreloader', () => {
  beforeEach(() => {
    resetVideoPreloader();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    resetVideoPreloader();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('warms video URLs into the CORS HTTP cache sequentially and skips already-warmed URLs', async () => {
    const urlA = 'https://media.divine.video/aaaa/720p.mp4';
    const urlB = 'https://media.divine.video/bbbb/720p.mp4';
    const fetchMock = vi.fn().mockImplementation(async () =>
      makeStreamResponse([new Uint8Array(1024)], { 'content-type': 'video/mp4' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    await warmVideoUrls([urlA, urlB], controller.signal);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      urlA,
      expect.objectContaining({
        cache: 'force-cache',
        mode: 'cors',
        credentials: 'same-origin',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(isVideoUrlWarmed(urlA)).toBe(true);
    expect(isVideoUrlWarmed(urlB)).toBe(true);

    fetchMock.mockClear();
    await warmVideoUrls([urlA, urlB], controller.signal);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([404, 410])('skips a missing rendition and original for ten minutes after %s', async status => {
    vi.useFakeTimers();
    const original = 'https://media.divine.video/' + 'a'.repeat(64);
    const rendition = original + '/480p.mp4';
    const signal = new AbortController().signal;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status })));
    await warmVideoUrls([rendition], signal);
    expect(buildPlaybackUrls(original, [], { isVineMigrated: true })).toEqual([original]);
    expect(buildPlaybackUrls(original, [rendition], { isVineMigrated: true })).toEqual([rendition, original]);
    await warmVideoUrls([rendition, original], signal);
    await warmVideoUrls([original], signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(isVideoUrlWarmed(original)).toBe(false);
    vi.advanceTimersByTime(599_000);
    await warmVideoUrls([rendition, original], signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1_001);
    expect(buildPlaybackUrls(original, [rendition], { isVineMigrated: true })).toEqual([rendition, original]);
    await warmVideoUrls([rendition, original], signal);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['https://media.divine.video/', '/720p.mp4', true],
    ['https://media.divine.video/', '/720p.mp4?token=example', false],
    ['https://example.com/', '/720p.mp4', false],
  ] as const)('does not remember ambiguous misses for %s%s (redirected %s)', async (host, path, redirected) => {
    const original = 'https://media.divine.video/' + 'c'.repeat(64);
    const rendition = original + '/720p.mp4';
    const url = host + 'c'.repeat(64) + path;
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 404, redirected, ok: false })));
    await warmVideoUrls([url, url], new AbortController().signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(buildPlaybackUrls(original, [rendition])).toEqual([rendition, original]);
  });

  it('revalidates stale cache entries after a miss expires', async () => {
    vi.useFakeTimers();
    const url = 'https://media.divine.video/' + 'de'.repeat(32) + '/720p.mp4';
    const signal = new AbortController().signal;
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(makeStreamResponse([new Uint8Array(4)], { 'content-type': 'video/mp4' }));
    vi.stubGlobal('fetch', fetcher);
    await warmVideoUrls([url], signal);
    vi.advanceTimersByTime(600_001);
    await warmVideoUrls([url], signal);
    expect(fetcher).toHaveBeenLastCalledWith(url, expect.objectContaining({ cache: 'default' }));
    expect(isVideoUrlWarmed(url)).toBe(true);
  });

  it('does not treat a differently cased path as the advertised rendition', async () => {
    const original = 'https://media.divine.video/' + 'ea'.repeat(32);
    const rendition = original + '/720p.mp4';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    await warmVideoUrls([original + '/720P.MP4', rendition], new AbortController().signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(buildPlaybackUrls(original, [rendition])).toEqual([rendition, original]);
  });

  it.each([202, 401, 403, 429, 503])('leaves playback and preloading alone after %s', async status => {
    const original = 'https://media.divine.video/' + 'b'.repeat(64);
    const rendition = original + '/720p.mp4';
    const signal = new AbortController().signal;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status })));
    await warmVideoUrls([rendition, rendition], signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(buildPlaybackUrls(original, [rendition])).toEqual([rendition, original]);
  });

  it('aborts an in-flight preload immediately when the active video starts buffering', async () => {
    const url = 'https://media.divine.video/stalling/720p.mp4';
    let capturedSignal: AbortSignal | null | undefined;
    const fetchMock = vi.fn().mockImplementation(
      (_target: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          capturedSignal = init?.signal;
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    const warming = warmVideoUrls([url], controller.signal);

    expect(capturedSignal?.aborted).toBe(false);
    notifyActiveVideoBuffering('some-other-video', true);
    await warming;

    expect(capturedSignal?.aborted).toBe(true);
    expect(isVideoUrlWarmed(url)).toBe(false);
  });

  it('keeps only one media request in flight across consumers', async () => {
    const fetchMock = vi.fn((_url: string, { signal }: RequestInit) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const inline = new AbortController();
    const fullscreen = new AbortController();
    const first = warmVideoUrls(['https://media.example/one.mp4'], inline.signal);
    const second = warmVideoUrls(['https://media.example/two.mp4'], fullscreen.signal);
    const countWhileBothMounted = fetchMock.mock.calls.length;
    notifyActiveVideoBuffering('some-other-video', true);
    inline.abort();
    fullscreen.abort();
    await Promise.all([first, second]);

    expect(countWhileBothMounted).toBe(1);
  });

  it('rejects oversized or non-video responses without marking them warmed', async () => {
    const oversizedUrl = 'https://media.divine.video/huge/720p.mp4';
    const htmlUrl = 'https://media.divine.video/not-video/720p.mp4';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeStreamResponse([new Uint8Array(16)], {
          'content-type': 'video/mp4',
          'content-length': String(12 * 1024 * 1024),
        }),
      )
      .mockResolvedValueOnce(
        makeStreamResponse([new Uint8Array(16)], {
          'content-type': 'text/html',
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    await warmVideoUrls([oversizedUrl, htmlUrl], controller.signal);

    expect(isVideoUrlWarmed(oversizedUrl)).toBe(false);
    expect(isVideoUrlWarmed(htmlUrl)).toBe(false);
  });
});
