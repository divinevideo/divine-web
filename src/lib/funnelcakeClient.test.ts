// ABOUTME: Tests for Funnelcake REST API client functions
// ABOUTME: Tests HTTP communication layer in isolation from hooks and transforms

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NostrSigner } from '@nostrify/nostrify';
import { recordFunnelcakeFailure, recordFunnelcakeSuccess } from './funnelcakeHealth';
import { createNip98AuthHeader } from './nip98Auth';
import { SYNTHETIC_NSEC } from '@/test/secretKeyFixture';

// We need to mock the health module before importing the client
vi.mock('./funnelcakeHealth', () => ({
  recordFunnelcakeSuccess: vi.fn(),
  recordFunnelcakeFailure: vi.fn(),
  isFunnelcakeAvailable: vi.fn().mockReturnValue(true),
  releaseFunnelcakeProbe: vi.fn(),
}));

vi.mock('./debug', () => ({
  debugLog: vi.fn(),
  debugError: vi.fn(),
}));

vi.mock('./nip98Auth', () => ({
  createNip98AuthHeader: vi.fn(),
}));

const API_URL = 'https://api.divine.video';
const TEST_PUBKEY = 'a'.repeat(64);
const TEST_SIGNER = { signEvent: vi.fn() } as unknown as NostrSigner;

describe('funnelcakeClient', () => {
  let fetchUserProfile: typeof import('./funnelcakeClient').fetchUserProfile;
  let fetchUserLoopStats: typeof import('./funnelcakeClient').fetchUserLoopStats;
  let fetchBulkUsers: typeof import('./funnelcakeClient').fetchBulkUsers;
  let fetchBulkVideoStats: typeof import('./funnelcakeClient').fetchBulkVideoStats;
  let searchProfiles: typeof import('./funnelcakeClient').searchProfiles;
  let fetchRecommendations: typeof import('./funnelcakeClient').fetchRecommendations;
  let markNotificationsRead: typeof import('./funnelcakeClient').markNotificationsRead;
  let fetchNotifications: typeof import('./funnelcakeClient').fetchNotifications;
  let fetchVideoById: typeof import('./funnelcakeClient').fetchVideoById;
  let fetchCreatorAnalytics: typeof import('./funnelcakeClient').fetchCreatorAnalytics;

  beforeEach(async () => {
    vi.resetModules();
    // Mock fetch globally
    global.fetch = vi.fn();
    vi.mocked(createNip98AuthHeader).mockReset().mockResolvedValue('Nostr signed-auth');

    // Import after mocking
    const client = await import('./funnelcakeClient');
    fetchUserProfile = client.fetchUserProfile;
    fetchUserLoopStats = client.fetchUserLoopStats;
    fetchBulkUsers = client.fetchBulkUsers;
    fetchBulkVideoStats = client.fetchBulkVideoStats;
    searchProfiles = client.searchProfiles;
    fetchRecommendations = client.fetchRecommendations;
    markNotificationsRead = client.markNotificationsRead;
    fetchNotifications = client.fetchNotifications;
    fetchVideoById = client.fetchVideoById;
    fetchCreatorAnalytics = client.fetchCreatorAnalytics;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['/api/videos/private-id', 'videoById', 'videos'],
    ['/api/users/private-id/collabs', 'userCollabs', 'users'],
    ['/api/videos/bulk', 'videoById', 'videos'],
    ['/api/unlisted/private-id', 'other', 'default'],
  ])('reports a stable operation name for %s', async (path, operation, scope) => {
    const { funnelcakeRequest } = await import('./funnelcakeClient');
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 502 }));
    await expect(funnelcakeRequest(API_URL, path)).rejects.toMatchObject({ statusCode: 502 });
    expect(recordFunnelcakeFailure).toHaveBeenCalledWith(API_URL, expect.stringContaining('502'), scope, {
      operation, failure: 'http', elapsedMs: expect.any(Number),
    });
  });

  it('distinguishes a video named bulk from a batch request on the same path', async () => {
    const { fetchBulkVideos } = await import('./funnelcakeClient');
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }));
    await expect(fetchVideoById(API_URL, 'bulk')).resolves.toBeNull();
    expect(recordFunnelcakeFailure).toHaveBeenLastCalledWith(API_URL, expect.any(String), 'videos',
      expect.objectContaining({ operation: 'videoById' }));
    await expect(fetchBulkVideos(API_URL, [TEST_PUBKEY])).rejects.toMatchObject({ statusCode: 502 });
    expect(recordFunnelcakeFailure).toHaveBeenLastCalledWith(API_URL, expect.any(String), 'videos',
      expect.objectContaining({ operation: 'bulkVideos' }));
  });

  it.each([
    ['fetchBulkUsers', 'bulkUsers'],
    ['fetchBulkVideoStats', 'bulkVideoStats'],
    ['fetchBulkVideos', 'bulkVideos'],
  ] as const)('labels a JSON parsing error in %s without changing its circuit outcome', async (name, operation) => {
    const client = await import('./funnelcakeClient');
    vi.mocked(fetch).mockResolvedValueOnce(new Response('not JSON'));
    await expect(client[name](API_URL, [TEST_PUBKEY])).rejects.toThrow();
    expect(recordFunnelcakeSuccess).not.toHaveBeenCalled();
    expect(recordFunnelcakeFailure).toHaveBeenCalledOnce();
    expect(recordFunnelcakeFailure).toHaveBeenCalledWith(API_URL, expect.any(String), name === 'fetchBulkUsers' ? 'users' : 'videos',
      expect.objectContaining({ operation, failure: 'invalid-json' }));
  });

  it.each(['fetchBulkUsers', 'fetchBulkVideoStats'] as const)(
    'distinguishes an unusable decoded %s response from a transport error',
    async name => {
      const client = await import('./funnelcakeClient');
      vi.mocked(fetch).mockResolvedValueOnce(Response.json(null));
      await expect(client[name](API_URL, [TEST_PUBKEY])).rejects.toThrow();
      expect(recordFunnelcakeSuccess).not.toHaveBeenCalled();
      expect(recordFunnelcakeFailure).toHaveBeenCalledOnce();
      expect(recordFunnelcakeFailure).toHaveBeenCalledWith(API_URL, expect.any(String), name === 'fetchBulkUsers' ? 'users' : 'videos',
        expect.objectContaining({ failure: 'invalid-response' }));
    },
  );

  it.each([
    ['fetchBulkUsers', 'bulkUsers'],
    ['fetchBulkVideoStats', 'bulkVideoStats'],
    ['fetchBulkVideos', 'bulkVideos'],
  ] as const)('tells a timeout from a dropped connection in %s', async (name, operation) => {
    const client = await import('./funnelcakeClient');
    vi.mocked(fetch).mockRejectedValueOnce(Object.assign(new Error('deadline'), { name: 'TimeoutError' }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(client[name](API_URL, [TEST_PUBKEY])).rejects.toMatchObject({ isTimeout: true });
    expect(recordFunnelcakeFailure).toHaveBeenLastCalledWith(API_URL, 'deadline', name === 'fetchBulkUsers' ? 'users' : 'videos',
      expect.objectContaining({ operation, failure: 'timeout' }));
    await expect(client[name](API_URL, [TEST_PUBKEY])).rejects.toMatchObject({ isTimeout: false });
    expect(recordFunnelcakeFailure).toHaveBeenLastCalledWith(API_URL, 'Failed to fetch', name === 'fetchBulkUsers' ? 'users' : 'videos',
      expect.objectContaining({ operation, failure: 'network' }));
  });

  it.each([
    ['fetchBulkUsers', 'bulkUsers', 'users'],
    ['fetchBulkVideoStats', 'bulkVideoStats', 'videos'],
    ['fetchBulkVideos', 'bulkVideos', 'videos'],
  ] as const)('reports an answer and a server error from %s to its own circuit', async (name, operation, scope) => {
    const client = await import('./funnelcakeClient');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(new Response('down', { status: 502 }));
    await client[name](API_URL, [TEST_PUBKEY]);
    expect(recordFunnelcakeSuccess).toHaveBeenCalledExactlyOnceWith(API_URL, scope);
    await expect(client[name](API_URL, [TEST_PUBKEY])).rejects.toMatchObject({ statusCode: 502 });
    expect(recordFunnelcakeFailure).toHaveBeenCalledExactlyOnceWith(API_URL, 'HTTP 502', scope,
      expect.objectContaining({ operation, failure: 'http' }));
  });

  it.each(['funnelcakeRequest', 'fetchBulkUsers', 'fetchBulkVideoStats', 'fetchBulkVideos'] as const)(
    'reports how long a failed %s took',
    async name => {
      const client = await import('./funnelcakeClient');
      vi.useFakeTimers();
      try {
        vi.advanceTimersByTime(1000);
        vi.mocked(fetch).mockImplementationOnce(async () => {
          vi.advanceTimersByTime(250);
          throw new TypeError('Failed to fetch');
        }).mockImplementationOnce(async () => {
          vi.advanceTimersByTime(400);
          return new Response('down', { status: 502 });
        });
        const send = () => name === 'funnelcakeRequest'
          ? client.funnelcakeRequest(API_URL, '/api/videos')
          : client[name](API_URL, [TEST_PUBKEY]);
        await expect(send()).rejects.toThrow('Failed to fetch');
        await expect(send()).rejects.toMatchObject({ statusCode: 502 });
        expect(vi.mocked(recordFunnelcakeFailure).mock.calls.map(call => call[3])).toEqual([
          expect.objectContaining({ failure: 'network', elapsedMs: 250 }),
          expect.objectContaining({ failure: 'http', elapsedMs: 400 }),
        ]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('tells a response that is not JSON from a server error', async () => {
    const { funnelcakeRequest } = await import('./funnelcakeClient');
    vi.mocked(fetch).mockResolvedValueOnce(new Response('<html>'));
    await expect(funnelcakeRequest(API_URL, '/api/videos')).rejects.toMatchObject({ isInvalidJson: true });
    expect(recordFunnelcakeFailure).toHaveBeenCalledExactlyOnceWith(API_URL, expect.any(String), 'feeds',
      expect.objectContaining({ operation: 'videos', failure: 'invalid-json' }));
  });

  it('counts a bulk videos response without a list as an answer with no videos', async () => {
    const { fetchBulkVideos } = await import('./funnelcakeClient');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(null));
    await expect(fetchBulkVideos(API_URL, [TEST_PUBKEY])).resolves.toMatchObject({ videos: [], missing: [] });
    expect(recordFunnelcakeSuccess).toHaveBeenCalledOnce();
    expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
  });

  it('describes a failed request without copying the identifier or search text', async () => {
    const { funnelcakeRequest } = await import('./funnelcakeClient');
    vi.mocked(fetch).mockRejectedValueOnce(Object.assign(new Error('deadline'), { name: 'TimeoutError' }));
    await expect(funnelcakeRequest(API_URL, '/api/users/private-id/videos', { q: 'private search' }))
      .rejects.toMatchObject({ isTimeout: true });
    expect(recordFunnelcakeFailure).toHaveBeenCalledWith(API_URL, 'deadline', 'users', {
      operation: 'userVideos', failure: 'timeout', elapsedMs: expect.any(Number),
    });
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(funnelcakeRequest(API_URL, '/api/users/private-id/videos')).rejects.toMatchObject({ isTimeout: false });
    expect(recordFunnelcakeFailure).toHaveBeenLastCalledWith(API_URL, 'Failed to fetch', 'users', {
      operation: 'userVideos', failure: 'network', elapsedMs: expect.any(Number),
    });
    vi.mocked(fetch).mockResolvedValueOnce(new Response('down', { status: 502 }));
    await expect(fetchBulkUsers(API_URL, [TEST_PUBKEY])).rejects.toMatchObject({ statusCode: 502 });
    expect(recordFunnelcakeFailure).toHaveBeenLastCalledWith(API_URL, 'HTTP 502', 'users', {
      operation: 'bulkUsers', failure: 'http', elapsedMs: expect.any(Number),
    });
  });

  describe('fetchUserProfile', () => {
    it('fetches user from REST API and flattens response', async () => {
      const mockResponse = {
        pubkey: TEST_PUBKEY,
        profile: {
          name: 'testuser',
          display_name: 'Test User',
          picture: 'https://example.com/pic.jpg',
          about: 'Test bio',
          nip05: 'test@example.com',
        },
        social: {
          follower_count: 100,
          following_count: 50,
        },
        stats: {
          video_count: 10,
        },
        engagement: {
          total_reactions: 500,
          total_loops: 1200,
          total_views: 800,
        },
      };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await fetchUserProfile(API_URL, TEST_PUBKEY);

      expect(result).not.toBeNull();
      expect(result?.pubkey).toBe(TEST_PUBKEY);
      expect(result?.name).toBe('testuser');
      expect(result?.follower_count).toBe(100);
      expect(result?.following_count).toBe(50);
      expect(result?.video_count).toBe(10);
      expect(result?.total_reactions).toBe(500);
      expect(result?.total_loops).toBe(1200);
      expect(result?.total_views).toBe(800);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/users/${TEST_PUBKEY}`),
        expect.objectContaining({
          signal: expect.any(AbortSignal),
        })
      );
    });

    it('shares concurrent profile reads without coupling caller cancellation', async () => {
      let respond!: (value: unknown) => void;
      let transportSignal: AbortSignal | undefined;
      vi.mocked(global.fetch).mockImplementation((_url, options) => {
        transportSignal = options?.signal ?? undefined;
        return new Promise((resolve, reject) => {
          respond = resolve;
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
        });
      });
      const controller = new AbortController();
      const first = fetchUserProfile(API_URL, TEST_PUBKEY, controller.signal);
      const cancelled = expect(first).rejects.toMatchObject({ name: 'AbortError' });
      const second = fetchUserProfile(API_URL, TEST_PUBKEY);
      controller.abort();
      await cancelled;
      expect(transportSignal?.aborted).toBe(false);
      respond({ ok: true, json: async () => ({ pubkey: TEST_PUBKEY, profile: { name: 'Alice' } }) });
      expect((await second)?.name).toBe('Alice');
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('cancels transport after the last caller leaves and allows a fresh request', async () => {
      let transportSignal: AbortSignal | undefined;
      vi.mocked(global.fetch).mockImplementationOnce((_url, options) => {
        transportSignal = options?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
        });
      });
      const firstController = new AbortController();
      const secondController = new AbortController();
      const first = fetchUserProfile(API_URL, TEST_PUBKEY, firstController.signal);
      const second = fetchUserProfile(API_URL, TEST_PUBKEY, secondController.signal);
      const outcomes = Promise.allSettled([first, second]);
      await Promise.resolve();
      firstController.abort();
      expect(transportSignal?.aborted).toBe(false);
      secondController.abort();
      expect(transportSignal?.aborted).toBe(true);
      expect((await outcomes).every(outcome => outcome.status === 'rejected')).toBe(true);
      vi.mocked(global.fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ pubkey: TEST_PUBKEY }) } as Response);
      expect((await fetchUserProfile(API_URL, TEST_PUBKEY))?.pubkey).toBe(TEST_PUBKEY);
      expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    it('does not retain a failed profile request for the next caller', async () => {
      vi.mocked(global.fetch).mockRejectedValueOnce(new TypeError('offline'));
      await expect(fetchUserProfile(API_URL, TEST_PUBKEY)).rejects.toMatchObject({
        name: 'FunnelcakeApiError',
        statusCode: null,
        message: 'offline',
      });
      vi.mocked(global.fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ pubkey: TEST_PUBKEY }) } as Response);
      expect((await fetchUserProfile(API_URL, TEST_PUBKEY))?.pubkey).toBe(TEST_PUBKEY);
      expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    it('rethrows network errors instead of swallowing them as null (#823)', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new TypeError('Failed to fetch')
      );

      await expect(fetchUserProfile(API_URL, TEST_PUBKEY)).rejects.toMatchObject({
        name: 'FunnelcakeApiError',
        statusCode: null,
        message: 'Failed to fetch',
      });
      expect(recordFunnelcakeFailure).toHaveBeenCalledTimes(1);
    });

    it('rethrows 5xx errors instead of swallowing them as null (#823)', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        text: () => Promise.resolve('Bad Gateway'),
      });

      await expect(fetchUserProfile(API_URL, TEST_PUBKEY)).rejects.toMatchObject({
        name: 'FunnelcakeApiError',
        statusCode: 502,
      });
      expect(recordFunnelcakeFailure).toHaveBeenCalledTimes(1);
    });

    it('returns null on 404 without recording a circuit-breaker failure (#815, #823)', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        text: () => Promise.resolve('User not found'),
      });

      const result = await fetchUserProfile(API_URL, TEST_PUBKEY);

      expect(result).toBeNull();
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
    });

    it('handles null profile gracefully', async () => {
      const mockResponse = {
        pubkey: TEST_PUBKEY,
        profile: null, // Some users have no profile metadata
        social: {
          follower_count: 0,
          following_count: 0,
        },
        stats: {
          video_count: 0,
        },
        engagement: {
          total_reactions: 0,
        },
      };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await fetchUserProfile(API_URL, TEST_PUBKEY);

      expect(result).not.toBeNull();
      expect(result?.pubkey).toBe(TEST_PUBKEY);
      expect(result?.name).toBeUndefined();
      expect(result?.follower_count).toBe(0);
    });

    it('passes through AbortError cancellation without converting it to null', async () => {
      const controller = new AbortController();
      controller.abort();
      const health = await import('./funnelcakeHealth');

      (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new DOMException('Aborted', 'AbortError')
      );

      await expect(fetchUserProfile(API_URL, TEST_PUBKEY, controller.signal))
        .rejects.toMatchObject({ name: 'AbortError' });

      expect(health.recordFunnelcakeFailure).not.toHaveBeenCalled();
    });

    it('gives back the recovery probe when the caller cancels mid-request', async () => {
      const controller = new AbortController();
      const health = await import('./funnelcakeHealth');
      vi.mocked(global.fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }));

      const request = fetchUserProfile(API_URL, TEST_PUBKEY, controller.signal);
      await vi.waitFor(() => expect(global.fetch).toHaveBeenCalled());
      controller.abort();

      await expect(request).rejects.toMatchObject({ name: 'AbortError' });
      await vi.waitFor(() => expect(health.releaseFunnelcakeProbe).toHaveBeenCalledWith(API_URL, 'users'));
      expect(health.recordFunnelcakeFailure).not.toHaveBeenCalled();
    });
  });

  describe('fetchUserLoopStats', () => {
    it('passes through AbortError cancellation without converting it to null', async () => {
      const controller = new AbortController();
      controller.abort();
      const health = await import('./funnelcakeHealth');

      (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new DOMException('Aborted', 'AbortError')
      );

      await expect(fetchUserLoopStats(API_URL, TEST_PUBKEY, controller.signal))
        .rejects.toMatchObject({ name: 'AbortError' });

      expect(health.recordFunnelcakeFailure).not.toHaveBeenCalled();
    });
  });

  describe('fetchBulkUsers', () => {
    it('POSTs to /api/users/bulk with pubkeys array', async () => {
      const pubkeys = ['a'.repeat(64), 'b'.repeat(64)];
      const mockResponse = {
        users: [
          { pubkey: pubkeys[0], profile: { name: 'user1' }, social: { follower_count: 10 } },
          { pubkey: pubkeys[1], profile: { name: 'user2' }, social: { follower_count: 20 } },
        ],
        missing: [],
      };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await fetchBulkUsers(API_URL, pubkeys);

      expect(result.users).toHaveLength(2);
      expect(result.missing).toHaveLength(0);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/users/bulk'),
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pubkeys }),
        })
      );
    });

    it('splits requests larger than the server cap into chunks and merges them', async () => {
      // The server rejects more than 100 pubkeys with `400 Maximum 100 pubkeys
      // allowed`, and a 400 here records a circuit-breaker failure — three of
      // them drop the whole app to WebSocket for 30s. Chunk instead.
      const pubkeys = Array.from({ length: 250 }, (_, index) =>
        index.toString(16).padStart(64, '0'));

      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((_url, init) => {
        const sent = JSON.parse(String((init as RequestInit).body)).pubkeys as string[];
        expect(sent.length).toBeLessThanOrEqual(100);
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            users: sent.slice(0, 1).map((pubkey) => ({ pubkey, profile: { name: pubkey } })),
            missing: sent.slice(1),
          }),
        });
      });

      const result = await fetchBulkUsers(API_URL, pubkeys);

      expect(global.fetch).toHaveBeenCalledTimes(3);
      expect(result.users).toHaveLength(3);
      expect(result.missing).toHaveLength(247);
      expect([...result.users.map((user) => user.pubkey), ...result.missing].sort())
        .toEqual([...pubkeys].sort());
    });

    it('bounds concurrent bulk user chunks', async () => {
      const pubkeys = Array.from({ length: 500 }, (_, index) =>
        index.toString(16).padStart(64, '0'));
      let activeRequests = 0;
      let peakRequests = 0;
      const releases: Array<() => void> = [];

      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((_url, init) => {
        const sent = JSON.parse(String((init as RequestInit).body)).pubkeys as string[];
        activeRequests += 1;
        peakRequests = Math.max(peakRequests, activeRequests);
        return new Promise((resolve) => {
          releases.push(() => {
            activeRequests -= 1;
            resolve({
              ok: true,
              json: () => Promise.resolve({ users: [], missing: sent }),
            });
          });
        });
      });

      const request = fetchBulkUsers(API_URL, pubkeys);
      await vi.waitFor(() => expect(releases).toHaveLength(3));
      releases.splice(0).forEach((release) => release());
      await vi.waitFor(() => expect(releases).toHaveLength(2));
      releases.splice(0).forEach((release) => release());
      await request;

      expect(peakRequests).toBe(3);
      expect(global.fetch).toHaveBeenCalledTimes(5);
    });

    it('handles partial results (some users not found)', async () => {
      const pubkeys = ['a'.repeat(64), 'b'.repeat(64)];
      const mockResponse = {
        users: [
          { pubkey: pubkeys[0], profile: { name: 'user1' } },
        ],
        missing: [pubkeys[1]],
      };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await fetchBulkUsers(API_URL, pubkeys);

      expect(result.users).toHaveLength(1);
      expect(result.missing).toContain(pubkeys[1]);
    });

    it('throws FunnelcakeApiError on HTTP error', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: () => Promise.resolve('Server error'),
      });

      await expect(fetchBulkUsers(API_URL, ['a'.repeat(64)]))
        .rejects.toThrow();
    });

    it('passes through AbortError cancellation without recording a circuit-breaker failure', async () => {
      const controller = new AbortController();
      controller.abort();
      const health = await import('./funnelcakeHealth');

      (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new DOMException('Aborted', 'AbortError')
      );

      await expect(fetchBulkUsers(API_URL, ['a'.repeat(64)], controller.signal))
        .rejects.toMatchObject({ name: 'AbortError' });

      expect(health.recordFunnelcakeFailure).not.toHaveBeenCalled();
    });

    it('returns empty users array for empty input', async () => {
      const result = await fetchBulkUsers(API_URL, []);

      expect(result.users).toEqual([]);
      expect(result.missing).toEqual([]);
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  describe('fetchBulkVideoStats', () => {
    it('POSTs to /api/videos/stats/bulk with event_ids', async () => {
      const eventIds = ['vid1'.padEnd(64, '0'), 'vid2'.padEnd(64, '0')];
      const mockResponse = {
        stats: [
          { id: eventIds[0], reactions: 10, comments: 5, reposts: 2 },
          { id: eventIds[1], reactions: 20, comments: 10, reposts: 4 },
        ],
        missing: [],
      };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await fetchBulkVideoStats(API_URL, eventIds);

      expect(result.stats).toHaveLength(2);
      expect(result.stats[0].reactions).toBe(10);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/videos/stats/bulk'),
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ event_ids: eventIds }),
        })
      );
    });

    it('handles missing videos in response', async () => {
      const eventIds = ['vid1'.padEnd(64, '0'), 'vid2'.padEnd(64, '0')];
      const mockResponse = {
        stats: [
          { id: eventIds[0], reactions: 10, comments: 5, reposts: 2 },
        ],
        missing: [eventIds[1]],
      };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await fetchBulkVideoStats(API_URL, eventIds);

      expect(result.stats).toHaveLength(1);
      expect(result.missing).toContain(eventIds[1]);
    });

    it('returns empty stats array for empty input', async () => {
      const result = await fetchBulkVideoStats(API_URL, []);

      expect(result.stats).toEqual([]);
      expect(result.missing).toEqual([]);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('normalizes object-keyed stats from Funnelcake into array format', async () => {
      const eventIds = ['vid1'.padEnd(64, '0'), 'vid2'.padEnd(64, '0')];
      // Funnelcake actually returns stats as an object keyed by event ID
      const mockResponse = {
        stats: {
          [eventIds[0]]: { views: 3, reactions: 1, comments: 0, reposts: 0 },
          [eventIds[1]]: { views: 5, reactions: 0, comments: 0, reposts: 0 },
        },
        missing: [],
      };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await fetchBulkVideoStats(API_URL, eventIds);

      expect(result.stats).toHaveLength(2);
      expect(result.stats[0].id).toBe(eventIds[0]);
      expect(result.stats[0].reactions).toBe(1);
      expect(result.stats[1].id).toBe(eventIds[1]);
      expect(result.stats[1].views).toBe(5);
    });

    it('normalizes empty object stats to empty array', async () => {
      const eventIds = ['vid1'.padEnd(64, '0')];
      const mockResponse = { stats: {}, missing: [eventIds[0]] };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await fetchBulkVideoStats(API_URL, eventIds);

      expect(result.stats).toEqual([]);
      expect(result.missing).toContain(eventIds[0]);
    });
  });

  describe('fetchVideoById', () => {
    it('keeps punctuation in a video identifier inside one API path segment', async () => {
      const identifier = 'folder/clip:1?part#end';
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({}));

      await fetchVideoById(API_URL, identifier);

      expect(global.fetch).toHaveBeenCalledWith(
        `${API_URL}/api/videos/${encodeURIComponent(identifier)}`,
        expect.anything(),
      );
    });

    it('takes a 404 as proof the API is answering, not as a breaker failure', async () => {
      vi.mocked(recordFunnelcakeFailure).mockClear();
      vi.mocked(recordFunnelcakeSuccess).mockClear();
      vi.mocked(global.fetch).mockResolvedValueOnce(new Response('not found', { status: 404, statusText: 'Not Found' }));
      await expect(fetchVideoById(API_URL, 'missing')).resolves.toBeNull();
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
      expect(recordFunnelcakeSuccess).toHaveBeenCalled();
    });

    it('gives back no recovery probe when a caller that only reads the breaker cancels', async () => {
      const health = await import('./funnelcakeHealth');
      vi.mocked(health.releaseFunnelcakeProbe).mockClear();
      const controller = new AbortController();
      vi.mocked(global.fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }));

      const request = fetchVideoById(API_URL, 'episode', undefined, controller.signal, { healthReadOnly: true });
      await vi.waitFor(() => expect(global.fetch).toHaveBeenCalled());
      controller.abort();
      await request.catch(() => undefined);

      expect(health.releaseFunnelcakeProbe).not.toHaveBeenCalled();
    });

    it.each([
      ['an answer', () => Promise.resolve(Response.json({}))],
      ['a miss (404)', () => Promise.resolve(new Response('not found', { status: 404 }))],
      ['a denial (403)', () => Promise.resolve(new Response('Denied', { status: 403 }))],
      ['a server error (503)', () => Promise.resolve(new Response('down', { status: 503 }))],
      ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
      ['a timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ])('leaves the circuit breaker alone on %s when the caller only reads it', async (_name, respond) => {
      vi.mocked(recordFunnelcakeFailure).mockClear();
      vi.mocked(recordFunnelcakeSuccess).mockClear();
      vi.mocked(global.fetch).mockImplementationOnce(respond);

      await expect(fetchVideoById(API_URL, 'episode', undefined, undefined, { healthReadOnly: true })).resolves.toBeNull();

      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
      expect(recordFunnelcakeSuccess).not.toHaveBeenCalled();
    });

    it('can distinguish a permanently removed video from an ordinary lookup miss', async () => {
      const gone = () => new Response('Gone', { status: 410 });
      vi.mocked(global.fetch).mockResolvedValueOnce(gone());
      await expect(fetchVideoById(API_URL, 'removed')).resolves.toBeNull();

      vi.mocked(global.fetch).mockResolvedValueOnce(gone());
      await expect(fetchVideoById(API_URL, 'removed', undefined, undefined, {
        throwOnGone: true,
      })).rejects.toMatchObject({ statusCode: 410, videoGone: true });
    });

    it('identifies a profile fallback after the direct request fails', async () => {
      const row = { id: 'requested', pubkey: TEST_PUBKEY, d_tag: 'clip' };
      vi.mocked(global.fetch).mockResolvedValueOnce(new Response('Busy', { status: 503 }))
        .mockResolvedValueOnce(Response.json([row]));
      const onProfileFallback = vi.fn();
      const result = await fetchVideoById(API_URL, row.id, TEST_PUBKEY, undefined, {
        throwOnError: true, onProfileFallback,
      });
      expect(result?.id).toBe(row.id);
      expect(onProfileFallback).toHaveBeenCalledOnce();
    });

    it('does not turn a 410 from the profile fallback into a video removal', async () => {
      vi.mocked(global.fetch).mockResolvedValueOnce(new Response('Missing', { status: 404 }))
        .mockResolvedValueOnce(new Response('Profile gone', { status: 410 }));
      const error = await fetchVideoById(API_URL, 'missing', 'a'.repeat(64), undefined, {
        throwOnError: true, throwOnGone: true,
      }).catch(reason => reason);
      expect(error).toMatchObject({ statusCode: 410 });
      expect(error).not.toHaveProperty('videoGone', true);
    });

    it.each([401, 403, 451])('reports a definitive denial (%s) to a caller that asks for errors', async (status) => {
      vi.mocked(global.fetch).mockResolvedValueOnce(new Response('Denied', { status }));
      await expect(fetchVideoById(API_URL, 'denied', undefined, undefined, {
        throwOnError: true,
      })).rejects.toMatchObject({ statusCode: status });
    });

    it.each(['.', '..'])('skips the direct API path for the identifier %s', async (identifier) => {
      await expect(fetchVideoById(API_URL, identifier)).resolves.toBeNull();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it.each(['matching', 'changed', 'missing', 'conflicting'])('preserves the selected rendition hash for proof comparison (%s)', async state => {
      const { restoreExactRow, transformFunnelcakeVideo } = await import('./funnelcakeTransform');
      const id = 'c'.repeat(64);
      const url = 'https://media.example/clip.mp4';
      const sha256 = 'a'.repeat(64);
      const other = 'b'.repeat(64);
      const hash = state === 'changed' ? other : sha256;
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        event: {
          id, pubkey: TEST_PUBKEY, kind: 34236, created_at: 1, content: '',
          tags: [
            ['d', 'clip'], ['imeta', 'url https://media.example/other.webm', 'm video/webm', 'x ' + other],
            ['imeta', 'url ' + url, 'm video/mp4', ...(state === 'missing' ? [] : ['x ' + hash]),
              ...(state === 'conflicting' ? ['x ' + other] : [])],
          ],
        },
        stats: {},
      }));
      const raw = await fetchVideoById(API_URL, id);
      const direct = transformFunnelcakeVideo(raw!)!;
      expect(direct.videoUrl).toBe(url);
      expect(direct.sha256).toBe(state === 'missing' || state === 'conflicting' ? undefined : hash);
      const restored = restoreExactRow(direct, {
        ...direct, sha256, proofVerdict: 'verified', proofMode: { level: 'verified_web' },
      });
      expect(restored.proofVerdict).toBe(state === 'matching' ? 'verified' : undefined);
    });

    it.each(['media.example', 'media.divine.video', 'cdn.divine.video/archive'])('does not inherit proof from a filename after an ambiguous hash on %s', async host => {
      const { restoreExactRow, transformFunnelcakeVideo } = await import('./funnelcakeTransform');
      const id = 'c'.repeat(64);
      const sha256 = 'a'.repeat(64);
      const url = 'https://' + host + '/' + sha256 + '.mp4';
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        event: {
          id, pubkey: TEST_PUBKEY, kind: 34236, created_at: 1, content: '',
          tags: [['d', 'clip'], ['imeta', 'url ' + url, 'm video/mp4', 'x ' + sha256, 'x ' + 'b'.repeat(64)]],
        },
        stats: {},
      }));
      const direct = transformFunnelcakeVideo((await fetchVideoById(API_URL, id))!)!;
      const row = transformFunnelcakeVideo({
        id, pubkey: TEST_PUBKEY, kind: 34236, created_at: 1, d_tag: 'clip', video_url: url, sha256,
        hls_url: direct.hlsUrl,
      })!;
      expect(restoreExactRow(direct, {
        ...row, proofVerdict: 'verified', proofMode: { level: 'verified_web' },
      }).proofVerdict).toBeUndefined();
    });

    it.each(['standalone', 'imeta'])('selects HLS for an extensionless %s URL with a playlist MIME tag', async form => {
      const { getInitialHlsUrl } = await import('./divineMediaUrls');
      const { transformFunnelcakeVideo } = await import('./funnelcakeTransform');
      const id = 'c'.repeat(64);
      const url = 'https://media.example/stream';
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        event: {
          id, pubkey: TEST_PUBKEY, kind: 34236, created_at: 1, content: '',
          tags: form === 'imeta'
            ? [['d', 'clip'], ['imeta', 'url ' + url, 'm application/vnd.apple.mpegurl; charset=utf-8']]
            : [['d', 'clip'], ['url', url], ['m', 'application/vnd.apple.mpegurl']],
        },
        stats: {},
      }));
      const raw = await fetchVideoById(API_URL, id);
      expect(getInitialHlsUrl(transformFunnelcakeVideo(raw!)!)).toBe(url);
    });

    it('uses the video stream when a regular event lists an audio track first', async () => {
      const id = 'c'.repeat(64);
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        event: {
          id, pubkey: TEST_PUBKEY, kind: 21, created_at: 1, content: '',
          tags: [
            ['imeta', 'url https://media.example/clip.mp3', 'm audio/mpeg'],
            ['imeta', 'url https://media.example/clip.m3u8', 'm application/x-mpegURL'],
          ],
        },
        stats: {},
      }));

      await expect(fetchVideoById(API_URL, id)).resolves.toMatchObject({
        id,
        video_url: 'https://media.example/clip.m3u8',
        hls_url: 'https://media.example/clip.m3u8',
      });
    });

    it.each([
      { title: 'My 2026 in Loops', tags: [['t', 'yearinreview']], expected: true },
      { title: 'A post about #yearinreview', tags: [], expected: false },
    ])('uses the event tag to recognize a recap titled $title', async ({ title, tags, expected }) => {
      const id = 'c'.repeat(64);
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        event: {
          id, pubkey: TEST_PUBKEY, kind: 34235, created_at: 1, content: '',
          tags: [
            ['d', 'recap'],
            ['title', title],
            ['imeta', 'url https://media.example/recap.mp4', 'duration 30'],
            ...tags,
          ],
        },
        stats: {},
      }));
      const raw = await fetchVideoById(API_URL, 'recap');
      if (!raw) throw new Error('expected the direct lookup to succeed');
      const { transformFunnelcakeVideo } = await import('./funnelcakeTransform');
      expect(transformFunnelcakeVideo(raw)?.hasYearInReviewTag).toBe(expected);
    });

    it.each(['image', 'thumb'])('keeps an episode thumbnail from a standalone %s tag', async (tag) => {
      const thumbnail = 'https://media.example/episode.jpg';
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        event: {
          id: 'c'.repeat(64), pubkey: TEST_PUBKEY, kind: 34236, created_at: 1, content: '',
          tags: [
            ['d', 'episode'],
            ['imeta', 'url https://media.example/episode.mp4', 'm video/mp4'],
            [tag, thumbnail],
          ],
        },
        stats: {},
      }));

      await expect(fetchVideoById(API_URL, 'episode')).resolves.toMatchObject({ thumbnail });
    });

    it('allows the route lookup to use the mobile-parity timeout', async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
      const videoId = 'ab0b34b53e29564eda8943385844de3dd164cd883d469675c14689a8e8772188';
      const pubkey = TEST_PUBKEY;
      const mockResponse = {
        event: {
          id: videoId,
          pubkey,
          created_at: 1477352093,
          kind: 34236,
          tags: [
            ['d', '5dhdEiniwUO'],
            ['imeta', 'url https://media.divine.video/video.mp4', 'm video/mp4'],
          ],
          content: '',
          sig: 'sig',
        },
        stats: {
          reactions: 0,
          comments: 0,
          reposts: 0,
          engagement_score: 0,
          trending_score: 0,
        },
      };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await fetchVideoById(API_URL, videoId, pubkey);

      expect(result?.id).toBe(videoId);
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/videos/${videoId}`),
        expect.objectContaining({
          signal: expect.any(AbortSignal),
        })
      );
      expect(timeoutSpy).toHaveBeenCalledWith(15000);
    });

    it.each<
      [string, { age_restricted?: boolean; moderation_status?: string; stats: { age_restricted?: boolean; moderation_status?: string } }]
    >([
      ['top-level age_restricted', { age_restricted: true, stats: {} }],
      ['top-level moderation_status', { moderation_status: 'age_restricted', stats: {} }],
      ['stats.age_restricted', { stats: { age_restricted: true } }],
      ['stats.moderation_status', { stats: { moderation_status: 'age_restricted' } }],
    ])('preserves %s from /api/videos/{id} into transformFunnelcakeVideo', async (_label, variant) => {
      const id = 'd'.repeat(64);
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        ...(variant.age_restricted ? { age_restricted: true } : {}),
        ...(variant.moderation_status ? { moderation_status: variant.moderation_status } : {}),
        event: {
          id,
          pubkey: TEST_PUBKEY,
          kind: 34236,
          created_at: 1_700_000_000,
          content: 'Restricted clip',
          tags: [
            ['d', 'restricted-id'],
            ['title', 'Restricted classic'],
            ['imeta', 'url https://media.example/restricted.mp4', 'm video/mp4', 'image https://media.example/restricted.jpg'],
          ],
          sig: '0'.repeat(128),
        },
        stats: {
          reactions: 0,
          comments: 0,
          reposts: 0,
          engagement_score: 0,
          trending_score: 0,
          ...variant.stats,
        },
      }));

      const raw = await fetchVideoById(API_URL, 'restricted-id');
      expect(raw).not.toBeNull();
      const { transformFunnelcakeVideo } = await import('./funnelcakeTransform');
      expect(transformFunnelcakeVideo(raw!)?.ageRestricted).toBe(true);
    });

    it.each([
      ['at the top level', { proof: { status: 'invalid', version: 1, checks: {} }, stats: {} }, 'rejected'],
      ['in stats', { stats: { proof: { status: 'invalid', version: 1, checks: {} } } }, 'rejected'],
      ['nowhere', { stats: {} }, undefined],
    ])('keeps the backend answer about the proof when it stands %s', async (_label, answer, verdict) => {
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        event: {
          id: 'd'.repeat(64), pubkey: TEST_PUBKEY, kind: 34236, created_at: 1, content: '',
          tags: [
            ['d', 'clip'],
            ['imeta', 'url https://media.example/clip.mp4', 'm video/mp4'],
            ['verification', 'verified_mobile'],
          ],
        },
        ...answer,
      }));

      const raw = await fetchVideoById(API_URL, 'clip');
      if (!raw) throw new Error('expected the direct lookup to succeed');
      const { transformFunnelcakeVideo } = await import('./funnelcakeTransform');
      const video = transformFunnelcakeVideo(raw);
      expect(video?.proofVerdict).toBe(verdict);
      expect(video?.proofMode?.level).toBe(verdict ? undefined : 'verified_mobile');
    });
  });

  describe('notification auth requests', () => {
    it('signs mark-as-read requests with the exact serialized JSON body', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, marked_count: 1 }),
      });

      const result = await markNotificationsRead(
        API_URL,
        TEST_PUBKEY,
        TEST_SIGNER,
        ['event-1'],
      );

      expect(result).toEqual({ success: true, markedCount: 1 });

      const expectedBody = JSON.stringify({ notification_ids: ['event-1'] });
      expect(createNip98AuthHeader).toHaveBeenCalledWith(
        TEST_SIGNER,
        `${API_URL}/api/users/${TEST_PUBKEY}/notifications/read`,
        'POST',
        expectedBody,
      );

      expect(global.fetch).toHaveBeenCalledWith(
        `${API_URL}/api/users/${TEST_PUBKEY}/notifications/read`,
        expect.objectContaining({
          method: 'POST',
          body: expectedBody,
          headers: expect.objectContaining({
            'Authorization': 'Nostr signed-auth',
            'Content-Type': 'application/json',
          }),
        }),
      );
    });
  });

  describe('fetchCreatorAnalytics', () => {
    it('throws a generic Funnelcake auth error on HTTP failure', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        text: () => Promise.resolve('not yours'),
      });

      await expect(fetchCreatorAnalytics(API_URL, TEST_PUBKEY, TEST_SIGNER, { window: '30d' }))
        .rejects.toThrow('Funnelcake API error: 403 Forbidden');
    });
  });

  describe('fetchRecommendations', () => {
    it('sends cursor param when provided', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          videos: [{ id: 'v1', pubkey: TEST_PUBKEY, video_url: 'https://example.com/v.mp4', d_tag: 'd1', created_at: 1700000000, kind: 34236 }],
          source: 'personalized',
          has_more: true,
          next_cursor: 'cursor-page2',
          next_offset: 12,
          fallback_applied: false,
          limit: 12,
          offset: 0,
        }),
      });

      const result = await fetchRecommendations(API_URL, {
        pubkey: TEST_PUBKEY,
        limit: 12,
        cursor: 'cursor-page1',
        fallback: 'popular',
      });

      const [url] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const requestUrl = new URL(url as string);
      expect(requestUrl.searchParams.get('cursor')).toBe('cursor-page1');
      expect(requestUrl.searchParams.has('offset')).toBe(false);
      expect(result.has_more).toBe(true);
      expect(result.next_cursor).toBe('cursor-page2');
    });

    it('sends offset when no cursor provided', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          videos: [],
          source: 'popular',
          has_more: false,
          next_cursor: null,
          next_offset: null,
          fallback_applied: true,
          limit: 12,
          offset: 24,
        }),
      });

      const result = await fetchRecommendations(API_URL, {
        pubkey: TEST_PUBKEY,
        limit: 12,
        offset: 24,
        fallback: 'popular',
      });

      const [url] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const requestUrl = new URL(url as string);
      expect(requestUrl.searchParams.get('offset')).toBe('24');
      expect(requestUrl.searchParams.has('cursor')).toBe(false);
      expect(result.has_more).toBe(false);
      expect(result.next_cursor).toBeUndefined();
    });

    it('uses next_offset when the server paginates without next_cursor', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          videos: [
            {
              id: 'v1',
              pubkey: TEST_PUBKEY,
              video_url: 'https://example.com/v.mp4',
              d_tag: 'd1',
              created_at: 1700000000,
              kind: 34236,
            },
          ],
          source: 'popular',
          has_more: true,
          next_cursor: null,
          next_offset: 36,
          fallback_applied: true,
          limit: 12,
          offset: 24,
        }),
      });

      const result = await fetchRecommendations(API_URL, {
        pubkey: TEST_PUBKEY,
        limit: 12,
        offset: 24,
        fallback: 'popular',
      });

      expect(result.has_more).toBe(true);
      expect(result.next_cursor).toBe('36');
    });

    it('uses backend has_more instead of computing locally', async () => {
      // Backend says has_more=false even though we got limit-count videos
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          videos: Array.from({ length: 12 }, (_, i) => ({
            id: `v${i}`, pubkey: TEST_PUBKEY, video_url: 'https://example.com/v.mp4',
            d_tag: `d${i}`, created_at: 1700000000, kind: 34236,
          })),
          source: 'popular',
          has_more: false,
          next_cursor: null,
          next_offset: null,
          fallback_applied: true,
          limit: 12,
          offset: 0,
        }),
      });

      const result = await fetchRecommendations(API_URL, {
        pubkey: TEST_PUBKEY,
        limit: 12,
        fallback: 'popular',
      });

      // Even though videoCount === limit, backend says no more
      expect(result.has_more).toBe(false);
      expect(result.next_cursor).toBeUndefined();
    });

    it('uses the 15s recommendations timeout instead of the default 5s timeout', async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          videos: [],
          source: 'personalized',
          has_more: false,
          next_cursor: null,
          next_offset: null,
          fallback_applied: false,
          limit: 12,
          offset: 0,
        }),
      });

      await fetchRecommendations(API_URL, {
        pubkey: TEST_PUBKEY,
        limit: 12,
        fallback: 'popular',
      });

      expect(timeoutSpy).toHaveBeenCalledWith(15000);
      timeoutSpy.mockRestore();
    });

    it('marks timed-out requests on FunnelcakeApiError with isTimeout=true', async () => {
      const timeoutError = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(timeoutError);

      await expect(
        fetchRecommendations(API_URL, {
          pubkey: TEST_PUBKEY,
          limit: 12,
          fallback: 'popular',
        })
      ).rejects.toMatchObject({
        name: 'FunnelcakeApiError',
        statusCode: null,
        isTimeout: true,
      });
    });

    it('marks an internal timeout that the engine reports as a plain AbortError', async () => {
      const timeout = new AbortController();
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
      vi.mocked(global.fetch).mockImplementationOnce(async () => {
        timeout.abort();
        throw new DOMException('The operation was aborted.', 'AbortError');
      });

      try {
        await expect(fetchRecommendations(API_URL, { pubkey: TEST_PUBKEY })).rejects.toMatchObject({
          name: 'FunnelcakeApiError',
          statusCode: null,
          isTimeout: true,
        });
        expect(recordFunnelcakeFailure).toHaveBeenCalledTimes(1);
      } finally {
        timeoutSpy.mockRestore();
      }
    });

    it('marks a timeout while reading an HTTP error response', async () => {
      const timeout = new AbortController();
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
      const response = new Response(null, { status: 503 });
      vi.spyOn(response, 'text').mockImplementation(async () => {
        timeout.abort(new DOMException('Timed out', 'TimeoutError'));
        throw new DOMException('Body read aborted', 'AbortError');
      });
      vi.mocked(global.fetch).mockResolvedValueOnce(response);

      try {
        await expect(fetchRecommendations(API_URL, { pubkey: TEST_PUBKEY })).rejects.toMatchObject({
          name: 'FunnelcakeApiError',
          isTimeout: true,
        });
        expect(recordFunnelcakeFailure).toHaveBeenCalledTimes(1);
      } finally {
        timeoutSpy.mockRestore();
      }
    });

    it('keeps caller cancellation during an HTTP error response out of the circuit breaker', async () => {
      const controller = new AbortController();
      const abortReason = new Error('Feed request superseded');
      const response = new Response(null, { status: 503 });
      vi.spyOn(response, 'text').mockImplementation(async () => {
        controller.abort(abortReason);
        throw abortReason;
      });
      vi.mocked(global.fetch).mockResolvedValueOnce(response);

      await expect(fetchRecommendations(API_URL, {
        pubkey: TEST_PUBKEY,
        signal: controller.signal,
      })).rejects.toBe(abortReason);
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
    });
  });

  describe('searchProfiles', () => {
    it('passes through documented profile-search parameters', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([]),
      });

      await searchProfiles(API_URL, {
        query: 'jack',
        limit: 20,
        offset: 40,
        sortBy: 'relevance',
        hasVideos: true,
      });

      const [url, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const requestUrl = new URL(url as string);

      expect(requestUrl.pathname).toBe('/api/search/profiles');
      expect(requestUrl.searchParams.get('q')).toBe('jack');
      expect(requestUrl.searchParams.get('limit')).toBe('20');
      expect(requestUrl.searchParams.get('offset')).toBe('40');
      expect(requestUrl.searchParams.get('sort_by')).toBe('relevance');
      expect(requestUrl.searchParams.get('has_videos')).toBe('true');
      expect(init).toEqual(expect.objectContaining({
        signal: expect.any(AbortSignal),
      }));
    });

    it('records an already-expired caller deadline as a timeout', async () => {
      const callerDeadline = AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError'));
      vi.mocked(global.fetch).mockImplementationOnce(async (_url, init) => {
        throw init?.signal?.reason;
      });

      await expect(searchProfiles(API_URL, {
        query: 'jack',
        signal: callerDeadline,
      })).rejects.toMatchObject({
        name: 'FunnelcakeApiError',
        statusCode: null,
        isTimeout: true,
      });
      expect(recordFunnelcakeFailure).toHaveBeenCalledTimes(1);
    });

    it('records a caller deadline when reading the response body reports a plain AbortError', async () => {
      const callerDeadline = new AbortController();
      const response = new Response();
      vi.spyOn(response, 'json').mockImplementation(async () => {
        callerDeadline.abort(new DOMException('The operation timed out.', 'TimeoutError'));
        throw new DOMException('The operation was aborted.', 'AbortError');
      });
      vi.mocked(global.fetch).mockResolvedValueOnce(response);

      await expect(searchProfiles(API_URL, {
        query: 'jack',
        signal: callerDeadline.signal,
      })).rejects.toMatchObject({
        name: 'FunnelcakeApiError',
        statusCode: null,
        isTimeout: true,
      });
      expect(recordFunnelcakeFailure).toHaveBeenCalledTimes(1);
    });
  });

  describe('fetchNotifications', () => {
    it('forwards notification type and unread filters to the backend', async () => {
      const signer = {
        signEvent: vi.fn().mockResolvedValue({
          id: 'event-id',
          sig: 'sig',
          pubkey: TEST_PUBKEY,
          kind: 27235,
          created_at: 1_700_000_000,
          content: '',
          tags: [],
        }),
        getPublicKey: vi.fn().mockResolvedValue(TEST_PUBKEY),
      };

      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          notifications: [],
          unread_count: 2,
          has_more: false,
        }),
      });

      await fetchNotifications(API_URL, TEST_PUBKEY, signer as never, {
        limit: 30,
        before: 'cursor-1',
        unreadOnly: true,
        types: ['like', 'follow'],
      });

      const [url] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const requestUrl = new URL(url as string);

      expect(requestUrl.pathname).toBe(`/api/users/${TEST_PUBKEY}/notifications`);
      expect(requestUrl.searchParams.get('limit')).toBe('30');
      expect(requestUrl.searchParams.get('before')).toBe('cursor-1');
      expect(requestUrl.searchParams.get('unread_only')).toBe('true');
      expect(requestUrl.searchParams.get('types')).toBe('like,follow');
    });
  });

  describe('fetchRecommendations', () => {
    it('falls back to offset pagination when the server omits cursor metadata', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          videos: [
            {
              id: 'vid-1',
              pubkey: TEST_PUBKEY,
              created_at: 123,
              kind: 34236,
              d_tag: 'd-1',
              title: 'Video 1',
              content: '',
              thumbnail: 'https://example.com/thumb-1.jpg',
              video_url: 'https://example.com/video-1.mp4',
            },
          ],
          source: 'personalized',
        }),
      });

      const result = await fetchRecommendations(API_URL, {
        pubkey: TEST_PUBKEY,
        limit: 12,
        offset: 24,
        fallback: 'popular',
      });

      const [url] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const requestUrl = new URL(url as string);
      expect(requestUrl.searchParams.get('offset')).toBe('24');
      expect(result.videos).toHaveLength(1);
      expect(result.has_more).toBe(true);
      expect(result.next_cursor).toBe('36');
    });
  });

  describe('normalizeVideoArrayResponse', () => {
    it('synthesizes an offset cursor for sorted feeds at a full page', async () => {
      const { normalizeVideoArrayResponse } = await import('./funnelcakeClient');
      const videos = Array.from({ length: 10 }, (_, i) => ({ id: `v${i}`, created_at: 2000 - i }));
      const result = normalizeVideoArrayResponse(videos as never, { sort: 'loops', limit: 10 });
      expect(result.has_more).toBe(true);
      expect(result.next_cursor).toBe('10');
      expect(result.videos).toHaveLength(10);
    });

    it('synthesizes a timestamp cursor for chronological feeds', async () => {
      const { normalizeVideoArrayResponse } = await import('./funnelcakeClient');
      const videos = Array.from({ length: 10 }, (_, i) => ({ id: `v${i}`, created_at: 2000 - i }));
      const result = normalizeVideoArrayResponse(videos as never, { sort: 'recent', limit: 10 });
      expect(result.has_more).toBe(true);
      expect(result.next_cursor).toBe('1991');
    });

    it('marks a short page as final', async () => {
      const { normalizeVideoArrayResponse } = await import('./funnelcakeClient');
      const result = normalizeVideoArrayResponse([{ id: 'v0', created_at: 1 }] as never, {
        sort: 'recent',
        limit: 10,
      });
      expect(result.has_more).toBe(false);
      expect(result.next_cursor).toBeUndefined();
    });
  });

  describe('search input that looks like a secret key', () => {
    it('searchProfiles sends no request and returns no profiles', async () => {
      const profiles = await searchProfiles(API_URL, { query: `find ${SYNTHETIC_NSEC}` });

      expect(profiles).toEqual([]);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('searchVideos sends no request for a text query', async () => {
      const { searchVideos } = await import('./funnelcakeClient');
      const result = await searchVideos(API_URL, { query: SYNTHETIC_NSEC });

      expect(result).toEqual({ videos: [], has_more: false });
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('searchVideos sends no request for a hashtag query', async () => {
      const { searchVideos } = await import('./funnelcakeClient');
      const result = await searchVideos(API_URL, { tag: SYNTHETIC_NSEC.toLowerCase() });

      expect(result).toEqual({ videos: [], has_more: false });
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('fetchTrendingHashtags sends no request for a hashtag search', async () => {
      const { fetchTrendingHashtags } = await import('./funnelcakeClient');
      const hashtags = await fetchTrendingHashtags(API_URL, 20, undefined, SYNTHETIC_NSEC);

      expect(hashtags).toEqual([]);
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  describe('zap and nutzap REST endpoints', () => {
    it('preserves lud06 and tri-state has_nutzap_info in fetchUserProfile', async () => {
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          pubkey: TEST_PUBKEY,
          has_nutzap_info: true,
          profile: {
            name: 'creator',
            lud16: 'creator@divine.video',
            lud06: 'lnurl1dp68gurn8ghj7',
          },
          social: { follower_count: 1, following_count: 2 },
          stats: { video_count: 3 },
          engagement: { total_reactions: 4 },
        }),
      } as Response);

      const result = await fetchUserProfile(API_URL, TEST_PUBKEY);

      expect(result?.lud16).toBe('creator@divine.video');
      expect(result?.lud06).toBe('lnurl1dp68gurn8ghj7');
      expect(result?.has_nutzap_info).toBe(true);
    });

    it('normalizes empty lud06 string to undefined and preserves omitted has_nutzap_info', async () => {
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          pubkey: TEST_PUBKEY,
          profile: { name: 'legacy', lud06: '' },
          social: { follower_count: 0, following_count: 0 },
          stats: { video_count: 0 },
          engagement: { total_reactions: 0 },
        }),
      } as Response);

      const result = await fetchUserProfile(API_URL, TEST_PUBKEY);

      expect(result?.lud06).toBeUndefined();
      expect(result?.has_nutzap_info).toBeUndefined();
    });

    it('fetchUserNutzapInfo returns found event with no-store cache', async () => {
      const { fetchUserNutzapInfo } = await import('./funnelcakeClient');
      const event = {
        id: '1'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 1765500000,
        kind: 10019,
        tags: [['mint', 'https://mint.example.com', 'sat'], ['pubkey', '2'.repeat(64)]],
        content: '',
        sig: '3'.repeat(128),
      };
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => event,
      } as Response);

      const result = await fetchUserNutzapInfo(API_URL, TEST_PUBKEY);

      expect(result).toEqual({ status: 'found', event });
      expect(global.fetch).toHaveBeenCalledWith(
        `${API_URL}/api/users/${TEST_PUBKEY}/events/10019`,
        expect.objectContaining({ cache: 'no-store' }),
      );
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
    });

    it('fetchUserNutzapInfo distinguishes missing-event 404 from route-absent 404 and keeps 403/400 out of circuit breaker', async () => {
      const { fetchUserNutzapInfo } = await import('./funnelcakeClient');
      vi.mocked(global.fetch)
        .mockResolvedValueOnce({
          ok: false,
          status: 404,
          json: async () => ({ error: 'Event not found' }),
        } as Response)
        .mockResolvedValueOnce({
          ok: false,
          status: 404,
          json: async () => { throw new SyntaxError('Unexpected end of JSON'); },
        } as unknown as Response)
        .mockResolvedValueOnce({ ok: false, status: 403 } as Response)
        .mockResolvedValueOnce({ ok: false, status: 400 } as Response);

      expect(await fetchUserNutzapInfo(API_URL, TEST_PUBKEY)).toEqual({ status: 'not_found' });
      expect(await fetchUserNutzapInfo(API_URL, TEST_PUBKEY)).toEqual({ status: 'unavailable' });
      expect(await fetchUserNutzapInfo(API_URL, TEST_PUBKEY)).toEqual({ status: 'not_found' });
      expect(await fetchUserNutzapInfo(API_URL, TEST_PUBKEY)).toEqual({ status: 'unavailable' });
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
    });

    it('fetchUserNutzapInfo returns unavailable on 503 without tripping the shared breaker and rethrows caller abort', async () => {
      const { fetchUserNutzapInfo } = await import('./funnelcakeClient');
      vi.mocked(global.fetch).mockResolvedValueOnce({ ok: false, status: 503 } as Response);
      expect(await fetchUserNutzapInfo(API_URL, TEST_PUBKEY)).toEqual({ status: 'unavailable' });
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();

      const controller = new AbortController();
      const abortError = new DOMException('Aborted', 'AbortError');
      controller.abort(abortError);
      vi.mocked(global.fetch).mockRejectedValueOnce(abortError);
      await expect(fetchUserNutzapInfo(API_URL, TEST_PUBKEY, controller.signal)).rejects.toThrow();
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
    });

    it('fetchUserNutzapInfo keeps caller-deadline timeouts out of the shared circuit breaker', async () => {
      const { fetchUserNutzapInfo } = await import('./funnelcakeClient');
      vi.mocked(recordFunnelcakeFailure).mockClear();
      vi.mocked(recordFunnelcakeSuccess).mockClear();

      // Caller passes a shorter TimeoutError budget than the global 5s host timeout.
      vi.mocked(global.fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      expect(await fetchUserNutzapInfo(API_URL, TEST_PUBKEY, AbortSignal.timeout(25))).toEqual({
        status: 'unavailable',
      });
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();

      // 5xx responses and successes never write to the shared feed breaker.
      vi.mocked(global.fetch).mockResolvedValueOnce({ ok: false, status: 503 } as Response);
      expect(await fetchUserNutzapInfo(API_URL, TEST_PUBKEY)).toEqual({
        status: 'unavailable',
      });
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();

      const event = {
        id: '1'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 1765500000,
        kind: 10019,
        tags: [['mint', 'https://mint.example.com', 'sat']],
        content: '',
        sig: '2'.repeat(128),
      };
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => event,
      } as Response);
      expect(await fetchUserNutzapInfo(API_URL, TEST_PUBKEY)).toEqual({
        status: 'found',
        event,
      });
      expect(recordFunnelcakeSuccess).not.toHaveBeenCalled();
    });

    it('fetchVideoZaps fetches paginated raw zap events and passes cursor', async () => {
      const { fetchVideoZaps } = await import('./funnelcakeClient');
      const rawZap = {
        id: '4'.repeat(64),
        pubkey: '5'.repeat(64),
        created_at: 1765500100,
        kind: 9321,
        tags: [['p', TEST_PUBKEY], ['e', '6'.repeat(64)]],
        content: 'Nice!',
        sig: '7'.repeat(128),
      };
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [rawZap, { malformed: true }],
          pagination: { next_cursor: 'z:abc123', has_more: true },
        }),
      } as Response);

      const result = await fetchVideoZaps(API_URL, '6'.repeat(64), { limit: 25, cursor: 'z:prev' });

      expect(result).toEqual({
        status: 'ok',
        data: [rawZap],
        pagination: { next_cursor: 'z:abc123', has_more: true },
      });
      expect(global.fetch).toHaveBeenCalledWith(
        `${API_URL}/api/videos/${'6'.repeat(64)}/zaps?limit=25&cursor=z%3Aprev`,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(recordFunnelcakeSuccess).not.toHaveBeenCalled();
    });

    it('fetchVideoZaps distinguishes authoritative 403/Video-not-found 404 from route-absent 404/400, respects abort during error read, and throws on 503 without tripping the shared breaker', async () => {
      const { fetchVideoZaps } = await import('./funnelcakeClient');
      expect(await fetchVideoZaps(API_URL, '..')).toEqual({ status: 'unavailable' });
      expect(global.fetch).not.toHaveBeenCalled();

      vi.mocked(global.fetch)
        .mockResolvedValueOnce({
          ok: false,
          status: 404,
          json: async () => ({ error: 'Video not found' }),
        } as Response)
        .mockResolvedValueOnce({
          ok: false,
          status: 404,
          json: async () => { throw new SyntaxError('empty body'); },
        } as unknown as Response)
        .mockResolvedValueOnce({ ok: false, status: 403 } as Response)
        .mockResolvedValueOnce({ ok: false, status: 400 } as Response);
      expect(await fetchVideoZaps(API_URL, 'video-1')).toEqual({ status: 'not_found' });
      expect(await fetchVideoZaps(API_URL, 'video-1')).toEqual({ status: 'unavailable' });
      expect(await fetchVideoZaps(API_URL, 'video-1')).toEqual({ status: 'not_found' });
      expect(await fetchVideoZaps(API_URL, 'video-1')).toEqual({ status: 'unavailable' });
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();

      const controller = new AbortController();
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        text: async () => {
          const abortErr = new DOMException('Aborted', 'AbortError');
          controller.abort(abortErr);
          throw abortErr;
        },
      } as unknown as Response);
      await expect(fetchVideoZaps(API_URL, 'video-1', { signal: controller.signal })).rejects.toThrow();
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();

      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        text: async () => 'overloaded',
      } as Response);
      await expect(fetchVideoZaps(API_URL, 'video-1')).rejects.toThrow('Funnelcake video zaps error: 503');
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
    });

    it('fetchVideoZaps reports network errors and caller deadlines as failures without tripping the shared breaker', async () => {
      const { fetchVideoZaps } = await import('./funnelcakeClient');
      vi.mocked(recordFunnelcakeFailure).mockClear();

      vi.mocked(global.fetch).mockRejectedValueOnce(new TypeError('network down'));
      await expect(fetchVideoZaps(API_URL, 'video-1')).rejects.toMatchObject({
        name: 'FunnelcakeApiError',
        message: 'network down',
        isTimeout: false,
      });

      // useVideoZaps caps the first page with its own short deadline. That deadline
      // must surface as a timeout (so the hook falls back to the relay), not as a
      // cancel, and must not count against the breaker the feeds share.
      vi.mocked(global.fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      await expect(fetchVideoZaps(API_URL, 'video-1', { signal: AbortSignal.timeout(25) })).rejects.toMatchObject({
        name: 'FunnelcakeApiError',
        isTimeout: true,
      });

      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
    });

    it('fetchEventById returns null on 404/403/400, throws on 503 or network error, and never writes to the shared circuit breaker', async () => {
      const { fetchEventById } = await import('./funnelcakeClient');
      vi.mocked(recordFunnelcakeFailure).mockClear();
      vi.mocked(recordFunnelcakeSuccess).mockClear();

      const rawEvent = {
        id: '8'.repeat(64),
        pubkey: TEST_PUBKEY,
        created_at: 1765500200,
        kind: 34236,
        tags: [['d', 'clip-1']],
        content: '',
        sig: '9'.repeat(128),
      };

      vi.mocked(global.fetch)
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => rawEvent } as Response)
        .mockResolvedValueOnce({ ok: false, status: 404 } as Response)
        .mockResolvedValueOnce({ ok: false, status: 403 } as Response)
        .mockResolvedValueOnce({ ok: false, status: 400 } as Response);

      expect(await fetchEventById(API_URL, rawEvent.id)).toEqual(rawEvent);
      expect(await fetchEventById(API_URL, rawEvent.id)).toBeNull();
      expect(await fetchEventById(API_URL, rawEvent.id)).toBeNull();
      expect(await fetchEventById(API_URL, rawEvent.id)).toBeNull();
      expect(recordFunnelcakeSuccess).not.toHaveBeenCalled();
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();

      // 503 and network errors must throw (never masquerade as a definitive miss)
      // and must not write to the shared Funnelcake circuit breaker.
      for (let i = 0; i < 4; i += 1) {
        vi.mocked(global.fetch).mockResolvedValueOnce({
          ok: false,
          status: 503,
          statusText: 'Service Unavailable',
          text: async () => 'overloaded',
        } as Response);
        await expect(fetchEventById(API_URL, rawEvent.id)).rejects.toThrow('Funnelcake event error: 503');
      }
      vi.mocked(global.fetch).mockRejectedValueOnce(new TypeError('network down'));
      await expect(fetchEventById(API_URL, rawEvent.id)).rejects.toThrow('network down');
      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
    });
  });

  describe('fetchVideoById throwOnError', () => {
    it.each(['480p', '720p'])('plays a verified HLS-only archive rendition (%s)', async quality => {
      const id = 'a'.repeat(64);
      const sha256 = 'e'.repeat(64);
      const playlist = `https://media.divine.video/${sha256}/hls/stream_${quality}.m3u8`;
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        event: {
          id, pubkey: TEST_PUBKEY, kind: 34236, created_at: 1_700_000_000, content: '',
          tags: [['d', 'classic'], ['imeta', `url ${playlist}`, 'm application/x-mpegURL']],
        },
        stats: {},
      })).mockResolvedValueOnce(Response.json({ sha256, moderated: true, action: 'SAFE', status: 'safe', needs_review: false, quarantined: false, age_restricted: false, blocked: false }));
      const raw = await fetchVideoById(API_URL, id, undefined, undefined, {
        throwOnError: true, verifyArchiveMedia: true,
      });
      expect(raw).toMatchObject({ video_url: playlist, hls_url: playlist });
      expect(global.fetch).toHaveBeenCalledWith(`https://moderation-api.divine.video/check-result/${sha256}`, expect.anything());
    });

    it('does not treat a different revision’s blocked media as removal of the requested event', async () => {
      const id = 'a'.repeat(64);
      const sha256 = 'e'.repeat(64);
      vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
        event: {
          id, pubkey: TEST_PUBKEY, kind: 34236, created_at: 1_700_000_000, content: '',
          tags: [['d', 'classic'], ['imeta', 'url https://media.example/revision.mp4', 'm video/mp4']],
        },
        stats: { sha256, age_restricted: true },
      })).mockResolvedValueOnce(Response.json({ sha256, moderated: true, age_restricted: true, blocked: true }));
      const result = await fetchVideoById(API_URL, 'd'.repeat(64), undefined, undefined, {
        throwOnError: true, verifyArchiveMedia: true,
      });
      expect(result).toMatchObject({ id, age_restricted: true });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it.each(['public', 'same blob', 'age', 'conflicting age', 'blocked', 'unavailable', 'wrong hash', 'missing hash', 'unknown', 'incomplete'])(
      'checks the archive blob against the public moderation result (%s)', async (outcome) => {
        const id = 'd'.repeat(64);
        const sha256 = 'e'.repeat(64);
        const hls = outcome === 'same blob'
          ? `https://media.divine.video/${sha256}/hls/master.m3u8`
          : 'https://media.example/other.m3u8';
        vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({
          event: {
            id, pubkey: TEST_PUBKEY, kind: 34236, created_at: 1_700_000_000, content: '',
            tags: [['d', 'classic'], ['imeta', 'url https://media.example/clip.mp4', 'm video/mp4', `hls ${hls}`]],
          },
          stats: { moderation_labels: [], sha256: outcome === 'missing hash' ? '' : sha256 },
        })).mockResolvedValueOnce(outcome === 'unavailable'
          ? new Response(null, { status: 503 })
          : Response.json({
            sha256: outcome === 'wrong hash' ? 'c'.repeat(64) : sha256,
            ...(outcome === 'unknown' ? { status: 'unknown' }
              : { status: 'safe', action: 'SAFE', quarantined: false, needs_review: false }),
            ...(outcome === 'age' ? { status: 'age_restricted', action: 'AGE_RESTRICTED' } : {}),
            moderated: outcome !== 'unknown' && outcome !== 'incomplete',
            age_restricted: outcome === 'age' || outcome === 'conflicting age',
            blocked: outcome === 'blocked',
          }));
        const lookup = fetchVideoById(API_URL, id, undefined, undefined, { throwOnError: true, verifyArchiveMedia: true });
        if (['unavailable', 'wrong hash', 'missing hash', 'incomplete', 'conflicting age'].includes(outcome)) {
          await expect(lookup).rejects.toThrow();
        } else if (outcome === 'blocked') {
          await expect(lookup).resolves.toBeNull();
        } else {
          const raw = await lookup;
          expect(raw?.id).toBe(id);
          expect(raw?.hls_url).toBe(outcome === 'same blob' ? hls : undefined);
          expect(Boolean(raw?.age_restricted)).toBe(outcome === 'age');
          expect(global.fetch).toHaveBeenCalledWith(`https://moderation-api.divine.video/check-result/${sha256}`, expect.anything());
        }
      },
    );

    it('returns null only on 404/410 and throws on malformed 200 responses when throwOnError is set', async () => {
      const { fetchVideoById } = await import('./funnelcakeClient');
      const { ArchiveLookupRejectedError } = await import('./archiveMedia');

      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      );
      await expect(
        fetchVideoById(API_URL, 'clip-malformed', undefined, undefined, { throwOnError: true }),
      ).rejects.toBeInstanceOf(ArchiveLookupRejectedError);

      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({ event: { id: 'a'.repeat(64), tags: [] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await expect(
        fetchVideoById(API_URL, 'clip-missing-stats', undefined, undefined, { throwOnError: true }),
      ).rejects.toBeInstanceOf(ArchiveLookupRejectedError);

      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({
          event: { id: 'a'.repeat(64), pubkey: TEST_PUBKEY, kind: 34236, created_at: 1_700_000_000, content: '', tags: [null] },
          stats: {},
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await expect(
        fetchVideoById(API_URL, 'clip-null-tag', undefined, undefined, { throwOnError: true }),
      ).rejects.toBeInstanceOf(ArchiveLookupRejectedError);

      // A complete event with no stats object is still rejected.
      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({
          event: { id: 'a'.repeat(64), pubkey: TEST_PUBKEY, kind: 34236, created_at: 1_700_000_000, content: '', tags: [] },
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await expect(
        fetchVideoById(API_URL, 'clip-no-stats', undefined, undefined, { throwOnError: true }),
      ).rejects.toBeInstanceOf(ArchiveLookupRejectedError);

      // So is a complete event whose content is not text.
      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({
          event: { id: 'a'.repeat(64), pubkey: TEST_PUBKEY, kind: 34236, created_at: 1_700_000_000, content: 42, tags: [] },
          stats: {},
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await expect(
        fetchVideoById(API_URL, 'clip-numeric-content', undefined, undefined, { throwOnError: true }),
      ).rejects.toBeInstanceOf(ArchiveLookupRejectedError);

      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response('<html>not json</html>', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await expect(
        fetchVideoById(API_URL, 'clip-invalid-json', undefined, undefined, { throwOnError: true }),
      ).rejects.toBeInstanceOf(ArchiveLookupRejectedError);

      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response('Not Found', { status: 404 }),
      );
      await expect(
        fetchVideoById(API_URL, 'clip-gone', undefined, undefined, { throwOnError: true }),
      ).resolves.toBeNull();

      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response('Gone', { status: 410 }),
      );
      await expect(
        fetchVideoById(API_URL, 'clip-deleted', TEST_PUBKEY, undefined, { throwOnError: true }),
      ).resolves.toBeNull();

      vi.mocked(global.fetch)
        .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ videos: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      const err503 = await fetchVideoById(API_URL, 'clip-503', TEST_PUBKEY, undefined, { throwOnError: true })
        .catch(e => e);
      expect(err503).toBeInstanceOf(Error);
      expect(err503).not.toBeInstanceOf(ArchiveLookupRejectedError);
    });
  });

  describe('circuit breaker HTTP status filtering (#815)', () => {
    it.each([400, 403, 404, 410, 422])(
      'does not record a circuit-breaker failure on HTTP %i from funnelcakeRequest',
      async (status) => {
        (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
          ok: false,
          status,
          statusText: 'Client Error',
          text: () => Promise.resolve('client error'),
        });

        await expect(searchProfiles(API_URL, { query: 'test' })).rejects.toMatchObject({
          name: 'FunnelcakeApiError',
          statusCode: status,
        });

        expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
        // The server answered, so a half-open probe that gets a 4xx closes the circuit
        expect(recordFunnelcakeSuccess).toHaveBeenCalledWith(API_URL, 'search');
      },
    );

    it.each([429, 500, 502, 503])(
      'records a circuit-breaker failure on HTTP %i from funnelcakeRequest',
      async (status) => {
        (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
          ok: false,
          status,
          statusText: 'Server Error',
          text: () => Promise.resolve('server error'),
        });

        await expect(searchProfiles(API_URL, { query: 'test' })).rejects.toMatchObject({
          name: 'FunnelcakeApiError',
          statusCode: status,
        });

        expect(recordFunnelcakeFailure).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['fetchBulkUsers', 'users'],
      ['fetchBulkVideoStats', 'videos'],
      ['fetchBulkVideos', 'videos'],
    ] as const)(
      'gives the recovery probe back when %s is cancelled',
      async (name, expectedScope) => {
        const client = await import('./funnelcakeClient');
        const health = await import('./funnelcakeHealth');
        const controller = new AbortController();
        global.fetch = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })) as unknown as typeof fetch;

        const request = client[name](API_URL, ['a'.repeat(64)], controller.signal);
        controller.abort();

        await expect(request).rejects.toMatchObject({ name: 'AbortError' });
        expect(health.releaseFunnelcakeProbe).toHaveBeenCalledWith(API_URL, expectedScope);
        expect(health.recordFunnelcakeFailure).not.toHaveBeenCalled();
      },
    );

    it.each(['fetchBulkUsers', 'fetchBulkVideoStats', 'fetchBulkVideos'] as const)(
      'counts a timeout of %s as a failure even when the engine reports a plain AbortError',
      async (name) => {
        const client = await import('./funnelcakeClient');
        const health = await import('./funnelcakeHealth');
        const timedOut = new AbortController();
        timedOut.abort(new DOMException('Timed out', 'TimeoutError'));
        const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timedOut.signal);
        (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));

        try {
          await expect(client[name](API_URL, ['a'.repeat(64)], new AbortController().signal))
            .rejects.toMatchObject({ name: 'FunnelcakeApiError', isTimeout: true });
          expect(health.recordFunnelcakeFailure).toHaveBeenCalledTimes(1);
          expect(health.releaseFunnelcakeProbe).not.toHaveBeenCalled();
        } finally {
          timeoutSpy.mockRestore();
        }
      },
    );

    it('does not record circuit-breaker failures on 4xx in fetchBulkUsers, fetchBulkVideoStats, and fetchBulkVideos', async () => {
      const { fetchBulkVideos } = await import('./funnelcakeClient');

      (global.fetch as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ ok: false, status: 400, statusText: 'Bad Request', text: () => Promise.resolve('bad') })
        .mockResolvedValueOnce({ ok: false, status: 400, statusText: 'Bad Request', text: () => Promise.resolve('bad') })
        .mockResolvedValueOnce({ ok: false, status: 404, statusText: 'Not Found', text: () => Promise.resolve('missing') });

      await expect(fetchBulkUsers(API_URL, [TEST_PUBKEY])).rejects.toMatchObject({ statusCode: 400 });
      await expect(fetchBulkVideoStats(API_URL, ['vid1'.padEnd(64, '0')])).rejects.toMatchObject({ statusCode: 400 });
      await expect(fetchBulkVideos(API_URL, ['vid1'.padEnd(64, '0')])).rejects.toMatchObject({ statusCode: 404 });

      expect(recordFunnelcakeFailure).not.toHaveBeenCalled();
    });

    it('records circuit-breaker failures on 5xx and 429 in bulk endpoints', async () => {
      const { fetchBulkVideos } = await import('./funnelcakeClient');

      (global.fetch as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Service Unavailable', text: () => Promise.resolve('down') })
        .mockResolvedValueOnce({ ok: false, status: 429, statusText: 'Too Many Requests', text: () => Promise.resolve('slow') })
        .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Internal Server Error', text: () => Promise.resolve('err') });

      await expect(fetchBulkUsers(API_URL, [TEST_PUBKEY])).rejects.toMatchObject({ statusCode: 503 });
      await expect(fetchBulkVideoStats(API_URL, ['vid1'.padEnd(64, '0')])).rejects.toMatchObject({ statusCode: 429 });
      await expect(fetchBulkVideos(API_URL, ['vid1'.padEnd(64, '0')])).rejects.toMatchObject({ statusCode: 500 });

      expect(recordFunnelcakeFailure).toHaveBeenCalledTimes(3);
    });
  });

  describe('fast-path profile, compact user videos, pinned videos, and top creators', () => {
    it('preserves first_activity and archived_loops in fetchUserProfile', async () => {
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          pubkey: TEST_PUBKEY,
          profile: { name: 'viner' },
          social: { follower_count: 10, following_count: 5 },
          stats: { video_count: 42, first_activity: '2013-04-04T12:25:17Z' },
          engagement: {
            total_reactions: 99,
            total_views: 5000,
            total_loops: 3200.5,
            archived_loops: 8129352476,
          },
        }),
      } as Response);

      const profile = await fetchUserProfile(API_URL, TEST_PUBKEY);

      expect(profile?.first_activity).toBe('2013-04-04T12:25:17Z');
      expect(profile?.archived_loops).toBe(8129352476);
      expect(profile?.total_views).toBe(5000);
      expect(profile?.total_loops).toBe(3200.5);
    });

    it('passes view=compact on fetchUserVideos and fetchUserCollabs when requested', async () => {
      const { fetchUserVideos, fetchUserCollabs } = await import('./funnelcakeClient');
      vi.mocked(global.fetch)
        .mockResolvedValueOnce({ ok: true, json: async () => [] } as Response)
        .mockResolvedValueOnce({ ok: true, json: async () => [] } as Response);

      await fetchUserVideos(API_URL, TEST_PUBKEY, { limit: 50, view: 'compact' });
      await fetchUserCollabs(TEST_PUBKEY, { apiUrl: API_URL, limit: 25, view: 'compact' });

      expect(vi.mocked(global.fetch).mock.calls[0]?.[0]).toBe(
        `${API_URL}/api/users/${TEST_PUBKEY}/videos?limit=50&view=compact`,
      );
      expect(vi.mocked(global.fetch).mock.calls[1]?.[0]).toBe(
        `${API_URL}/api/users/${TEST_PUBKEY}/collabs?sort=recent&limit=25&offset=0&view=compact`,
      );
    });

    it('routes fetchClassicViners to /api/users/top?platform=vine', async () => {
      const { fetchClassicViners } = await import('./funnelcakeClient');
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        json: async () => ([
          {
            pubkey: TEST_PUBKEY,
            name: 'Top Viner',
            picture: 'https://example.com/a.jpg',
            total_loops: 1000000,
            video_count: 50,
            platform: 'vine',
          },
        ]),
      } as Response);

      const viners = await fetchClassicViners(API_URL, 20);

      expect(vi.mocked(global.fetch).mock.calls[0]?.[0]).toBe(
        `${API_URL}/api/users/top?limit=20&platform=vine`,
      );
      expect(viners).toHaveLength(1);
      expect(viners[0]?.platform).toBe('vine');
    });

    it('fetches pinned coordinates and videos from /api/users/{pubkey}/pinned-videos', async () => {
      const { fetchUserPinnedVideos } = await import('./funnelcakeClient');
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          coordinates: [`34236:${TEST_PUBKEY}:clip-1`],
          videos: [{ id: '1'.repeat(64), pubkey: TEST_PUBKEY, created_at: 1700000000, kind: 34236, video_url: 'https://example.com/v.mp4' }],
        }),
      } as Response);

      const pinned = await fetchUserPinnedVideos(API_URL, TEST_PUBKEY);

      expect(vi.mocked(global.fetch).mock.calls[0]?.[0]).toBe(
        `${API_URL}/api/users/${TEST_PUBKEY}/pinned-videos`,
      );
      expect(pinned.coordinates).toEqual([`34236:${TEST_PUBKEY}:clip-1`]);
      expect(pinned.videos).toHaveLength(1);
    });
  });
});
