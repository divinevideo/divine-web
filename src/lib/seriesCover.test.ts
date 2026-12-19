// ABOUTME: Tests loading a series' chosen cover episode and when its thumbnail may be drawn

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedVideoData } from '@/types/video';
import type { FunnelcakeVideoRaw } from '@/types/funnelcake';
import { fetchSeriesCoverEpisode, getSeriesCoverImageUrl } from './seriesCover';

const { mockFetchVideoById, mockIsFunnelcakeAvailable, mockFetchListVideos } = vi.hoisted(() => ({
  mockFetchVideoById: vi.fn(),
  mockIsFunnelcakeAvailable: vi.fn(),
  mockFetchListVideos: vi.fn(),
}));

vi.mock('@/lib/funnelcakeClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/funnelcakeClient')>(),
  fetchVideoById: mockFetchVideoById,
}));
vi.mock('@/lib/funnelcakeHealth', () => ({ isFunnelcakeAvailable: mockIsFunnelcakeAvailable }));
vi.mock('@/lib/listVideos', () => ({ fetchListVideos: mockFetchListVideos }));

const API = 'https://api.divine.video';
const CREATOR = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const COVER = `34236:${CREATOR}:episode-2`;
const nostr = { query: vi.fn() };
const signal = new AbortController().signal;

function rawVideo(overrides: Partial<FunnelcakeVideoRaw> = {}): FunnelcakeVideoRaw {
  return {
    id: '1'.repeat(64),
    pubkey: CREATOR,
    created_at: 100,
    kind: 34236,
    d_tag: 'episode-2',
    title: 'Episode 2',
    thumbnail: 'https://media.divine.video/episode-2.jpg',
    video_url: 'https://media.divine.video/episode-2.mp4',
    tags: [['d', 'episode-2']],
    ...overrides,
  } as FunnelcakeVideoRaw;
}

function video(overrides: Partial<ParsedVideoData> = {}): ParsedVideoData {
  return {
    id: '1'.repeat(64),
    pubkey: CREATOR,
    kind: 34236,
    createdAt: 100,
    content: '',
    videoUrl: 'https://media.divine.video/episode-2.mp4',
    thumbnailUrl: 'https://media.divine.video/episode-2.jpg',
    hashtags: [],
    vineId: 'episode-2',
    isVineMigrated: false,
    reposts: [],
    ...overrides,
  };
}

describe('fetchSeriesCoverEpisode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsFunnelcakeAvailable.mockReturnValue(true);
    mockFetchListVideos.mockResolvedValue([]);
  });

  it('reads the episode from Funnelcake, with its age restriction', async () => {
    mockFetchVideoById.mockResolvedValue(rawVideo({ age_restricted: true }));

    const episode = await fetchSeriesCoverEpisode(API, nostr, COVER, signal);

    expect(mockFetchVideoById).toHaveBeenCalledWith(API, 'episode-2', undefined, expect.any(AbortSignal));
    expect(episode).toMatchObject({ pubkey: CREATOR, vineId: 'episode-2', ageRestricted: true });
    expect(mockFetchListVideos).not.toHaveBeenCalled();
  });

  it('carries the episode\'s content warnings', async () => {
    mockFetchVideoById.mockResolvedValue(rawVideo({ tags: [['d', 'episode-2'], ['content-warning', 'nudity']] }));

    const episode = await fetchSeriesCoverEpisode(API, nostr, COVER, signal);

    expect(episode?.contentWarnings?.length).toBeGreaterThan(0);
  });

  it('does not take another account\'s video with the same d tag, and asks the relay for the exact address', async () => {
    mockFetchVideoById.mockResolvedValue(rawVideo({ pubkey: OTHER }));
    mockFetchListVideos.mockResolvedValue([video()]);

    const episode = await fetchSeriesCoverEpisode(API, nostr, COVER, signal);

    expect(mockFetchListVideos).toHaveBeenCalledWith(nostr, [{ type: 'a', value: COVER }], expect.any(AbortSignal));
    expect(episode?.pubkey).toBe(CREATOR);
  });

  it('falls back to the relay while Funnelcake is unavailable', async () => {
    mockIsFunnelcakeAvailable.mockReturnValue(false);
    mockFetchListVideos.mockResolvedValue([video()]);

    const episode = await fetchSeriesCoverEpisode(API, nostr, COVER, signal);

    expect(mockFetchVideoById).not.toHaveBeenCalled();
    expect(episode?.vineId).toBe('episode-2');
  });

  it('gives the relay its own deadline after Funnelcake runs out of time', async () => {
    vi.useFakeTimers();
    try {
      mockFetchVideoById.mockImplementation((_api, _id, _pubkey, restSignal: AbortSignal) => new Promise((resolve) => {
        restSignal.addEventListener('abort', () => resolve(null));
      }));
      mockFetchListVideos.mockResolvedValue([video()]);

      const pending = fetchSeriesCoverEpisode(API, nostr, COVER, signal);
      await vi.advanceTimersByTimeAsync(6000);
      const episode = await pending;

      expect(mockFetchVideoById.mock.calls[0][3].aborted).toBe(true);
      expect(mockFetchListVideos.mock.calls[0][2].aborted).toBe(false);
      expect(episode?.vineId).toBe('episode-2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops both sources when the caller aborts', async () => {
    const controller = new AbortController();
    mockFetchVideoById.mockResolvedValue(null);
    controller.abort();

    await fetchSeriesCoverEpisode(API, nostr, COVER, controller.signal);

    expect(mockFetchVideoById.mock.calls[0][3].aborted).toBe(true);
    expect(mockFetchListVideos.mock.calls[0][2].aborted).toBe(true);
  });

  it('finds nothing when neither source has the episode', async () => {
    mockFetchVideoById.mockResolvedValue(null);

    expect(await fetchSeriesCoverEpisode(API, nostr, COVER, signal)).toBeNull();
  });

  it('rejects an address that is not a short video', async () => {
    expect(await fetchSeriesCoverEpisode(API, nostr, `30005:${CREATOR}:my-series`, signal)).toBeNull();
    expect(mockFetchVideoById).not.toHaveBeenCalled();
    expect(mockFetchListVideos).not.toHaveBeenCalled();
  });
});

describe('getSeriesCoverImageUrl', () => {
  it('shows the thumbnail of an episode with no warnings', () => {
    expect(getSeriesCoverImageUrl(video())).toBe('https://media.divine.video/episode-2.jpg');
  });

  it('shows nothing for an episode with a content warning', () => {
    expect(getSeriesCoverImageUrl(video({ contentWarnings: ['nudity'] }))).toBeUndefined();
    expect(getSeriesCoverImageUrl(video({ contentWarnings: ['spoiler'] }))).toBeUndefined();
  });

  it('shows nothing for an age-restricted episode, flagged or discovered on this device', () => {
    expect(getSeriesCoverImageUrl(video({ ageRestricted: true }))).toBeUndefined();
    expect(getSeriesCoverImageUrl(video(), new Set(['1'.repeat(64)]))).toBeUndefined();
  });

  it('shows nothing when the episode\'s only thumbnail is the video itself', () => {
    expect(getSeriesCoverImageUrl(video({ thumbnailUrl: 'https://media.divine.video/episode-2.mp4' }))).toBeUndefined();
  });

  it('shows nothing while the episode is missing or has no thumbnail', () => {
    expect(getSeriesCoverImageUrl(null)).toBeUndefined();
    expect(getSeriesCoverImageUrl(video({ thumbnailUrl: undefined }))).toBeUndefined();
  });
});
