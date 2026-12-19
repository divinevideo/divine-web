// ABOUTME: Tests loading a series' chosen cover episode and when its thumbnail may be drawn

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedVideoData } from '@/types/video';
import type { FunnelcakeVideoRaw } from '@/types/funnelcake';
import { FunnelcakeApiError } from '@/lib/funnelcakeClient';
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
const MEDIA_HASH = 'c'.repeat(64);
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
    videoUrl: `https://media.divine.video/${MEDIA_HASH}.mp4`,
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
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      sha256: MEDIA_HASH,
      status: 'unknown',
      moderated: false,
      blocked: false,
      age_restricted: false,
    })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the episode from Funnelcake, with its age restriction', async () => {
    mockFetchVideoById.mockResolvedValue(rawVideo({ age_restricted: true }));

    const episode = await fetchSeriesCoverEpisode(API, nostr, COVER, signal);

    expect(mockFetchVideoById).toHaveBeenCalledWith(API, 'episode-2', undefined, signal, { healthReadOnly: true, throwOnGone: true, throwOnError: true });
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

  it('checks relay-sourced covers against the moderation service before drawing them', async () => {
    mockIsFunnelcakeAvailable.mockReturnValue(false);
    mockFetchListVideos.mockResolvedValue([video()]);

    const episode = await fetchSeriesCoverEpisode(API, nostr, COVER, signal);

    expect(fetch).toHaveBeenCalledWith(
      `https://moderation-api.divine.video/check-result/${MEDIA_HASH}`,
      { signal: expect.any(AbortSignal) },
    );
    expect(getSeriesCoverImageUrl(episode)).toBe(video().thumbnailUrl);
  });

  it('checks a relay-sourced episode without a thumbnail too, since it can clear the series\' own image', async () => {
    mockIsFunnelcakeAvailable.mockReturnValue(false);
    mockFetchListVideos.mockResolvedValue([video({ thumbnailUrl: undefined })]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      action: 'PERMANENT_BAN', status: 'permanent_ban', age_restricted: false, blocked: true,
    }));

    await expect(fetchSeriesCoverEpisode(API, nostr, COVER, signal)).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      `https://moderation-api.divine.video/check-result/${MEDIA_HASH}`,
      { signal: expect.any(AbortSignal) },
    );
  });

  it.each([
    { action: 'AGE_RESTRICTED', status: 'age_restricted', age_restricted: true, blocked: false },
    { action: 'DELETE', status: 'delete', age_restricted: false, blocked: false },
    { action: 'PERMANENT_BAN', status: 'permanent_ban', age_restricted: false, blocked: true },
  ])('keeps a relay cover hidden for a $action moderation decision', async (decision) => {
    mockIsFunnelcakeAvailable.mockReturnValue(false);
    mockFetchListVideos.mockResolvedValue([video()]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      sha256: MEDIA_HASH,
      moderated: true,
      quarantined: false,
      needs_review: false,
      ...decision,
    }));

    const episode = await fetchSeriesCoverEpisode(API, nostr, COVER, signal);
    expect(getSeriesCoverImageUrl(episode)).toBeUndefined();
  });

  it('keeps a relay cover hidden when its blob cannot be identified or the answer is malformed', async () => {
    mockIsFunnelcakeAvailable.mockReturnValue(false);
    mockFetchListVideos.mockResolvedValue([video()]);
    vi.mocked(fetch).mockResolvedValueOnce(new Response('not json'));
    expect(await fetchSeriesCoverEpisode(API, nostr, COVER, signal)).toBeNull();

    mockFetchListVideos.mockResolvedValue([video({ videoUrl: 'https://example.com/video.mp4' })]);
    vi.mocked(fetch).mockClear();
    expect(await fetchSeriesCoverEpisode(API, nostr, COVER, signal)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails, so it is retried, when the moderation check itself fails', async () => {
    mockIsFunnelcakeAvailable.mockReturnValue(false);
    mockFetchListVideos.mockResolvedValue([video()]);

    vi.mocked(fetch).mockResolvedValueOnce(new Response('Unavailable', { status: 503 }));
    await expect(fetchSeriesCoverEpisode(API, nostr, COVER, signal)).rejects.toThrow('Archive media lookup unavailable');

    vi.mocked(fetch).mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    await expect(fetchSeriesCoverEpisode(API, nostr, COVER, signal)).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('lets Funnelcake keep its own time budget and leaves the circuit breaker alone', async () => {
    mockFetchVideoById.mockResolvedValue(null);

    await fetchSeriesCoverEpisode(API, nostr, COVER, signal);

    expect(mockFetchVideoById).toHaveBeenCalledWith(API, 'episode-2', undefined, signal, { healthReadOnly: true, throwOnGone: true, throwOnError: true });
  });

  it('starts the relay\'s deadline only once Funnelcake has answered', async () => {
    vi.useFakeTimers();
    try {
      let answerFunnelcake: (value: null) => void = () => {};
      mockFetchVideoById.mockImplementation(() => new Promise((resolve) => { answerFunnelcake = resolve; }));
      mockFetchListVideos.mockResolvedValue([video()]);

      const pending = fetchSeriesCoverEpisode(API, nostr, COVER, signal);
      await vi.advanceTimersByTimeAsync(14000);
      answerFunnelcake(null);
      const episode = await pending;

      expect(mockFetchListVideos.mock.calls[0][2].aborted).toBe(false);
      expect(episode?.vineId).toBe('episode-2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats an empty relay result at the deadline as a transient failure', async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
    try {
      mockIsFunnelcakeAvailable.mockReturnValue(false);
      mockFetchListVideos.mockImplementation((_nostr, _members, relaySignal: AbortSignal) =>
        new Promise((resolve) => relaySignal.addEventListener('abort', () => resolve([]), { once: true })));

      const pending = fetchSeriesCoverEpisode(API, nostr, COVER, signal);
      const result = pending.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(5999);
      expect(mockFetchListVideos.mock.calls[0][2].aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toMatchObject({ name: 'TimeoutError' });
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([
    { pubkey: OTHER },
    { kind: 34235 },
    { vineId: 'wrong-episode' },
  ])('rejects a relay answer that does not match the chosen address (%j)', async (overrides) => {
    mockIsFunnelcakeAvailable.mockReturnValue(false);
    mockFetchListVideos.mockResolvedValue([video(overrides)]);

    await expect(fetchSeriesCoverEpisode(API, nostr, COVER, signal)).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stops without asking the relay when the caller aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    mockFetchVideoById.mockRejectedValue(new DOMException('Aborted', 'AbortError'));

    await expect(fetchSeriesCoverEpisode(API, nostr, COVER, controller.signal)).rejects.toThrow('Aborted');
    expect(mockFetchListVideos).not.toHaveBeenCalled();
  });

  it('keeps a permanently removed cover hidden even when a relay still has the episode', async () => {
    mockFetchVideoById.mockRejectedValue(new FunnelcakeApiError('Gone', 410));
    mockFetchListVideos.mockResolvedValue([video()]);

    await expect(fetchSeriesCoverEpisode(API, nostr, COVER, signal)).resolves.toBeNull();
    expect(mockFetchListVideos).not.toHaveBeenCalled();
  });

  it.each([401, 403, 451])('keeps a cover hidden after an API denial (%s)', async (status) => {
    mockFetchVideoById.mockRejectedValue(new FunnelcakeApiError('Denied', status));
    mockFetchListVideos.mockResolvedValue([video()]);

    await expect(fetchSeriesCoverEpisode(API, nostr, COVER, signal)).resolves.toBeNull();
    expect(mockFetchListVideos).not.toHaveBeenCalled();
  });

  it('still checks the relay when Funnelcake returns a transient server error', async () => {
    mockFetchVideoById.mockRejectedValue(new FunnelcakeApiError('Unavailable', 503));
    mockFetchListVideos.mockResolvedValue([video()]);

    const episode = await fetchSeriesCoverEpisode(API, nostr, COVER, signal);
    expect(getSeriesCoverImageUrl(episode)).toBe(video().thumbnailUrl);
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

  it('draws the series\' own image only once its episode is available and not covered', () => {
    const image = 'https://media.divine.video/series.jpg';
    expect(getSeriesCoverImageUrl(video(), undefined, image)).toBe(image);
    expect(getSeriesCoverImageUrl(video({ thumbnailUrl: undefined }), undefined, image)).toBe(image);
    expect(getSeriesCoverImageUrl(null, undefined, image)).toBeUndefined();
    expect(getSeriesCoverImageUrl(video({ contentWarnings: ['nudity'] }), undefined, image)).toBeUndefined();
    expect(getSeriesCoverImageUrl(video({ ageRestricted: true }), undefined, image)).toBeUndefined();
    expect(getSeriesCoverImageUrl(video(), new Set(['1'.repeat(64)]), image)).toBeUndefined();
  });

  it('shows nothing while the episode is missing or has no thumbnail', () => {
    expect(getSeriesCoverImageUrl(null)).toBeUndefined();
    expect(getSeriesCoverImageUrl(video({ thumbnailUrl: undefined }))).toBeUndefined();
  });
});
