import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVideoPrefetch } from './useVideoPrefetch';
import { resetVideoPreloader } from '@/lib/videoPreloader';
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

  it('does not prefetch age-restricted media.divine.video assets', () => {
    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({
          id: 'restricted-video',
          ageRestricted: true,
          videoUrl: 'https://media.divine.video/restricted-video',
          thumbnailUrl: 'https://media.divine.video/restricted-video.jpg',
        }),
      ]),
    );

    const prefetchHrefs = Array.from(document.head.querySelectorAll('link[rel="prefetch"]'))
      .map((link) => (link as HTMLLinkElement).href);

    expect(prefetchHrefs).not.toContain('https://media.divine.video/restricted-video');
    expect(prefetchHrefs).not.toContain('https://media.divine.video/restricted-video.jpg');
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

    expect(prefetchHrefs).toContain('https://media.divine.video/public-video');
    expect(prefetchHrefs).toContain('https://media.divine.video/public-video.jpg');
  });

  it('prefetches the 720p rendition of a Divine blob instead of the original', () => {
    const original = `https://media.divine.video/${'e'.repeat(64)}`;

    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'blob-video', videoUrl: original }),
      ]),
    );

    const prefetchHrefs = Array.from(document.head.querySelectorAll('link[rel="prefetch"]'))
      .map((link) => (link as HTMLLinkElement).href);

    expect(prefetchHrefs).toContain(`${original}/720p.mp4`);
    expect(prefetchHrefs).not.toContain(original);
  });

  it('prefetches the faststart 480p rendition for a migrated archive clip', () => {
    const original = `https://media.divine.video/${'a'.repeat(64)}`;

    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'archive-video', videoUrl: original, isVineMigrated: true }),
      ]),
    );

    const prefetchHrefs = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]'))
      .map((link) => link.href);

    expect(prefetchHrefs).toContain(`${original}/480p.mp4`);
    expect(prefetchHrefs).not.toContain(original);
    expect(prefetchHrefs).not.toContain(`${original}/720p.mp4`);
  });

  it('prefetches thumbnails but not video files when video prefetching is disabled', () => {
    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({
          id: 'public-video',
          ageRestricted: false,
          videoUrl: 'https://media.divine.video/public-video',
          thumbnailUrl: 'https://media.divine.video/public-video.jpg',
        }),
      ], { prefetchVideos: false }),
    );

    const prefetchHrefs = Array.from(document.head.querySelectorAll('link[rel="prefetch"]'))
      .map((link) => (link as HTMLLinkElement).href);

    expect(prefetchHrefs).not.toContain('https://media.divine.video/public-video');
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

    expect(prefetchLinks.filter((link) => link.as === 'video')).toEqual([]);
    expect(prefetchLinks.map((link) => link.href)).toEqual(['https://media.divine.video/labeled-video.jpg']);
  });

  it('matches anonymous CORS mode on video prefetch links and warms the HTTP cache', async () => {
    const original = `https://media.divine.video/${'c'.repeat(64)}`;

    renderHook(() =>
      useVideoPrefetch('fullscreen:video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'next-video', videoUrl: original }),
      ]),
    );

    const videoLinks = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]'))
      .filter((link) => link.as === 'video');
    expect(videoLinks).toHaveLength(1);
    expect(videoLinks[0].href).toBe(`${original}/720p.mp4`);
    expect(videoLinks[0].crossOrigin).toBe('anonymous');

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `${original}/720p.mp4`,
        expect.objectContaining({
          cache: 'force-cache',
          mode: 'cors',
          credentials: 'same-origin',
        }),
      );
    });
  });

  it('does not warm video cache via fetch when video prefetching is disabled', () => {
    renderHook(() =>
      useVideoPrefetch('video-1', [
        makeVideo({ id: 'video-1' }),
        makeVideo({ id: 'next-video', videoUrl: 'https://media.divine.video/next-video' }),
      ], { prefetchVideos: false }),
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
