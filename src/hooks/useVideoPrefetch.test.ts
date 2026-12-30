import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVideoPrefetch } from './useVideoPrefetch';
import { notifyActiveVideoBuffering, resetVideoPreloader } from '@/lib/videoPreloader';
import type { ParsedVideoData } from '@/types/video';

function makeVideo(overrides: Partial<ParsedVideoData> = {}): ParsedVideoData {
  return {
    id: 'video-1',
    pubkey: 'f'.repeat(64),
    kind: 34236,
    createdAt: 1700000000,
    content: 'Test video',
    videoUrl: 'https://media.divine.video/video-1',
    thumbnailUrl: 'https://media.divine.video/video-1.jpg',
    hashtags: [],
    vineId: 'vine-id-1',
    reposts: [],
    isVineMigrated: false,
    ...overrides,
  };
}

describe('useVideoPrefetch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetVideoPreloader();
    notifyActiveVideoBuffering('video-1', false);
    document.head.querySelectorAll('link[rel="prefetch"]').forEach((link) => link.remove());
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'video/mp4' },
      body: {
        getReader: () => {
          let readOnce = false;
          return {
            read: vi.fn(async () => {
              if (readOnce) return { done: true, value: undefined };
              readOnce = true;
              return { done: false, value: new Uint8Array(64) };
            }),
            cancel: vi.fn(async () => undefined),
          };
        },
      },
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    resetVideoPreloader();
    vi.unstubAllGlobals();
    document.head.querySelectorAll('link[rel="prefetch"]').forEach((link) => link.remove());
  });

  it.each(['media.divine.video', 'media.example'])('skips age-restricted assets on %s', (hostname) => {
    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({
          id: 'restricted-video',
          ageRestricted: true,
          videoUrl: `https://${hostname}/restricted-video`,
          thumbnailUrl: `https://${hostname}/restricted-video.jpg`,
        }),
      ]),
    );

    const prefetchHrefs = Array.from(document.head.querySelectorAll('link[rel="prefetch"]'))
      .map((link) => (link as HTMLLinkElement).href);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(prefetchHrefs).not.toContain(`https://${hostname}/restricted-video.jpg`);
  });

  it('excludes pending legacy gates and updates hints when a discovery changes', () => {
    const key = 'discovered-age-restricted-video-ids';
    const next = makeVideo({ id: 'next', kind: 22 });
    const videos = [makeVideo(), next];
    const legacy = next.pubkey + ':22:' + next.vineId;
    function update(ids: string[]) {
      localStorage.setItem(key, JSON.stringify(ids));
      window.dispatchEvent(new StorageEvent('storage', { key }));
    }
    try {
      update([legacy]);
      renderHook(() => useVideoPrefetch('video-1', videos));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(document.querySelector('link[rel="prefetch"]')).toBeNull();
      act(() => update([legacy, 'checked:next']));
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(document.querySelector('link[rel="prefetch"]')).not.toBeNull();
      act(() => update([legacy, 'next']));
      expect(document.querySelector('link[rel="prefetch"]')).toBeNull();
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('continues prefetching unrestricted upcoming media', () => {
    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({
          id: 'public-video',
          ageRestricted: false,
          videoUrl: 'https://media.divine.video/public-video',
          thumbnailUrl: 'https://media.divine.video/public-video.jpg',
        }),
      ]),
    );

    const prefetchHrefs = Array.from(document.head.querySelectorAll('link[rel="prefetch"]'))
      .map((link) => (link as HTMLLinkElement).href);

    expect(fetchMock).toHaveBeenCalledWith('https://media.divine.video/public-video', expect.anything());
    expect(prefetchHrefs).toContain('https://media.divine.video/public-video.jpg');
  });

  it('keeps each media URL intact when deriving stable effect dependencies', async () => {
    const videoUrl = 'https://media.example/clip\n-one.mp4';
    const thumbnailUrl = 'https://media.example/poster\n-one.jpg';
    renderHook(() => useVideoPrefetch('video-1', [
      makeVideo(),
      makeVideo({ id: 'next-video', videoUrl, thumbnailUrl }),
    ]));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledExactlyOnceWith(videoUrl, expect.anything()));
    const links = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]'));
    expect(links.map((link) => link.href)).toEqual([new URL(thumbnailUrl).href]);
  });

  it('prefetches the canonical MP4 of a Divine blob when no 720p rendition is advertised', () => {
    const original = `https://media.divine.video/${'e'.repeat(64)}`;

    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'blob-video', videoUrl: original }),
      ]),
    );

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(original, expect.anything());
  });

  it('prefetches an advertised faststart 480p rendition for a migrated archive clip', () => {
    const original = `https://media.divine.video/${'a'.repeat(64)}`;
    const rendition = `${original}/480p.mp4`;

    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'archive-video', videoUrl: original, fallbackVideoUrls: [rendition], isVineMigrated: true }),
      ]),
    );

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(rendition, expect.anything());
  });

  it.each([
    { videoUrl: 'https://media.example/playlist.m3u8' },
    { videoUrl: `https://media.divine.video/${'d'.repeat(64)}`, hlsUrl: `https://media.divine.video/${'d'.repeat(64)}/hls/master.m3u8`, duration: 90 },
    { videoUrl: 'https://media.example/long.mp4', hlsUrl: 'https://media.example/long.m3u8', duration: 90 },
  ])('hints the thumbnail without fetching an HLS clip or its MP4 fallback ($videoUrl)', (media) => {
    const thumbnailUrl = 'https://media.example/poster.jpg';
    renderHook(() => useVideoPrefetch('video-1', [
      makeVideo({ id: 'video-1' }),
      makeVideo({ id: 'hls-video', thumbnailUrl, ...media }),
    ]));

    expect(fetchMock).not.toHaveBeenCalled();
    const thumbnail = document.head.querySelector<HTMLLinkElement>('link[rel="prefetch"]');
    expect(thumbnail?.href).toBe(thumbnailUrl);
  });

  it('hints thumbnails while waiting for the active clip to become ready for warming', () => {
    resetVideoPreloader();
    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({
          id: 'public-video',
          ageRestricted: false,
          videoUrl: 'https://media.divine.video/public-video',
          thumbnailUrl: 'https://media.divine.video/public-video.jpg',
        }),
      ]),
    );

    const prefetchHrefs = Array.from(document.head.querySelectorAll('link[rel="prefetch"]'))
      .map((link) => (link as HTMLLinkElement).href);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(prefetchHrefs).toContain('https://media.divine.video/public-video.jpg');
  });

  it('prefetches only the warning backdrop of a video behind a content warning', () => {
    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({
          id: 'labeled-video',
          contentWarnings: ['flashing-lights'],
          videoUrl: 'https://media.divine.video/labeled-video',
          thumbnailUrl: 'https://media.divine.video/labeled-video.jpg',
        }),
        makeVideo({
          id: 'labeled-no-thumbnail',
          contentWarnings: ['gambling'],
          videoUrl: 'https://media.divine.video/labeled-no-thumbnail',
          thumbnailUrl: 'https://media.divine.video/labeled-no-thumbnail',
        }),
      ]),
    );

    const prefetchLinks = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]'));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(prefetchLinks.filter((link) => link.as === 'video')).toEqual([]);
    expect(prefetchLinks.map((link) => link.href)).toEqual(['https://media.divine.video/labeled-video.jpg']);
  });

  it('uses one low-priority anonymous CORS request to warm the video cache', async () => {
    const original = `https://media.divine.video/${'c'.repeat(64)}`;

    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'next-video', videoUrl: original }),
      ]),
    );

    const videoLinks = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]'))
      .filter((link) => link.as === 'video');
    expect(videoLinks).toHaveLength(0);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        original,
        expect.objectContaining({
          cache: 'default',
          mode: 'cors',
          credentials: 'same-origin',
          priority: 'low',
        }),
      );
    });
  });

  it('keeps an in-flight warm request when the feed array is replaced with the same upcoming clips', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const videos = [
      makeVideo({ id: 'video-1' }),
      makeVideo({ id: 'next-video', videoUrl: 'https://media.divine.video/next-video' }),
      makeVideo({ id: 'second-video', videoUrl: 'https://media.divine.video/second-video' }),
    ];

    const { rerender } = renderHook(({ feed }) => useVideoPrefetch('video-1', feed), {
      initialProps: { feed: videos },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const { signal } = fetchMock.mock.calls[0][1] as RequestInit;

    // A page load hands the hook a new array; the next two clips are unchanged.
    rerender({ feed: [...videos, makeVideo({ id: 'later-video', videoUrl: 'https://media.divine.video/later-video' })] });

    expect(signal?.aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(document.head.querySelectorAll('link[rel="prefetch"]')).toHaveLength(2);
  });

  it('waits for the selected fullscreen player even when another player finishes buffering', () => {
    const nextUrl = 'https://media.divine.video/next-video';
    renderHook(() => useVideoPrefetch('video-1', [
      makeVideo({ id: 'video-1' }),
      makeVideo({ id: 'next-video', videoUrl: nextUrl }),
    ], 'fullscreen:video-1'));

    expect(fetchMock).not.toHaveBeenCalled();
    notifyActiveVideoBuffering('fullscreen:video-1', false);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(nextUrl, expect.anything());
  });

  it('skips /api/bunny-playback lookup by default even when resolveBunny is passed', async () => {
    const hash = 'c'.repeat(64);
    const original = `https://media.divine.video/${hash}`;
    renderHook(() => useVideoPrefetch(
      'video-1',
      [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'archive-next', videoUrl: original, isVineMigrated: true }),
      ],
      'video-1',
      { resolveBunny: true, prefetchCount: 3 },
    ));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        original,
        expect.objectContaining({ cache: 'default', mode: 'cors' }),
      );
    });
    expect(fetchMock).not.toHaveBeenCalledWith(
      `https://media.divine.video/api/bunny-playback/${hash}`,
      expect.anything(),
    );
  });

  it('resolves Bunny playback paths before warming when resolveBunny and canary env are enabled', async () => {
    vi.stubEnv('VITE_BUNNY_PLAYBACK_CANARY_ENABLED', 'true');
    const { resetBunnyPlaybackSelectionCache } = await import('@/lib/bunnyPlayback');
    resetBunnyPlaybackSelectionCache();
    const hash = 'b'.repeat(64);
    const original = `https://media.divine.video/${hash}`;

    fetchMock.mockImplementation(async (url: string) => {
      if (url === `https://media.divine.video/api/bunny-playback/${hash}`) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({
            version: 1,
            host: 'media-bunny.divine.video',
            paths: [`/${hash}/480p.mp4`],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'video/mp4' },
        body: {
          getReader: () => {
            let readOnce = false;
            return {
              read: vi.fn(async () => {
                if (readOnce) return { done: true, value: undefined };
                readOnce = true;
                return { done: false, value: new Uint8Array(64) };
              }),
              cancel: vi.fn(async () => undefined),
            };
          },
        },
      };
    });

    try {
      renderHook(() => useVideoPrefetch(
        'video-1',
        [
          makeVideo({ id: 'video-1' }),
          makeVideo({ id: 'archive-next', videoUrl: original, isVineMigrated: true }),
        ],
        'video-1',
        { resolveBunny: true, prefetchCount: 3 },
      ));

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          `https://media-bunny.divine.video/${hash}/480p.mp4`,
          expect.objectContaining({ cache: 'force-cache', mode: 'cors' }),
        );
      });
    } finally {
      vi.unstubAllEnvs();
      resetBunnyPlaybackSelectionCache();
    }
  });
});
