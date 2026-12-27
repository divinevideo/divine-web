// ABOUTME: Tests for useCreatorAnalytics hook
// ABOUTME: Verifies Funnelcake profile failures keep a single Sentry signal (#467)

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

// Mock the funnelcakeClient module
vi.mock('@/lib/funnelcakeClient', () => ({
  fetchUserProfile: vi.fn(),
  fetchCreatorAnalytics: vi.fn(),
  fetchBulkVideos: vi.fn(),
}));

// Mock the current user (hook requires a signer for the NIP-98 analytics call)
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: { pubkey: 'a'.repeat(64) },
    signer: { signEvent: vi.fn() },
  }),
}));

// Mock the funnelcakeHealth module
vi.mock('@/lib/funnelcakeHealth', () => ({
  isFunnelcakeAvailable: vi.fn().mockReturnValue(true),
}));

vi.mock('@/lib/funnelcakeFallbackReporting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/funnelcakeFallbackReporting')>()),
  reportFunnelcakeFallback: vi.fn(),
}));

vi.mock('@/lib/analyticsTransform', () => ({
  buildAnalyticsData: vi.fn().mockReturnValue({}),
}));

// Mock the debug module
vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
  debugError: vi.fn(),
}));

// Mock the API config
vi.mock('@/config/api', () => ({
  API_CONFIG: {
    funnelcake: {
      baseUrl: 'https://api.divine.video',
      timeout: 5000,
      endpoints: {
        userProfile: '/api/users/{pubkey}',
        userVideos: '/api/users/{pubkey}/videos',
        videoStatsBulk: '/api/videos/stats/bulk',
      },
    },
  },
}));

const TEST_PUBKEY = 'a'.repeat(64);

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        retryDelay: 0,
      },
    },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

describe('useCreatorAnalytics', () => {
  let useCreatorAnalytics: typeof import('./useCreatorAnalytics').useCreatorAnalytics;
  let fetchUserProfile: ReturnType<typeof vi.fn>;
  let fetchCreatorAnalytics: ReturnType<typeof vi.fn>;
  let fetchBulkVideos: ReturnType<typeof vi.fn>;
  let reportFunnelcakeFallback: ReturnType<typeof vi.fn>;
  let buildAnalyticsData: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();

    const client = await import('@/lib/funnelcakeClient');
    fetchUserProfile = client.fetchUserProfile as ReturnType<typeof vi.fn>;
    fetchCreatorAnalytics = client.fetchCreatorAnalytics as ReturnType<typeof vi.fn>;
    fetchBulkVideos = client.fetchBulkVideos as ReturnType<typeof vi.fn>;

    const fallbackReporting = await import('@/lib/funnelcakeFallbackReporting');
    reportFunnelcakeFallback = fallbackReporting.reportFunnelcakeFallback as ReturnType<typeof vi.fn>;

    const transform = await import('@/lib/analyticsTransform');
    buildAnalyticsData = transform.buildAnalyticsData as ReturnType<typeof vi.fn>;

    const health = await import('@/lib/funnelcakeHealth');
    vi.mocked(health.isFunnelcakeAvailable).mockReturnValue(true);

    const hook = await import('./useCreatorAnalytics');
    useCreatorAnalytics = hook.useCreatorAnalytics;

    // Default: empty analytics, no top posts
    fetchCreatorAnalytics.mockResolvedValue({
      summary: { video_count: 0 },
      top_posts: [],
    });
    fetchBulkVideos.mockResolvedValue({ videos: [], missing: [] });
  });

  it('does not report a fallback when the profile fetch returns null (404) (#823)', async () => {
    fetchUserProfile.mockResolvedValue(null);

    const { result } = renderHook(() => useCreatorAnalytics(TEST_PUBKEY), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(reportFunnelcakeFallback).not.toHaveBeenCalled();
  });

  it('degrades gracefully and reports a fallback when the profile fetch throws (#467, #823)', async () => {
    const serverError = new Error('Funnelcake API error: 502 Bad Gateway');
    fetchUserProfile.mockRejectedValue(serverError);

    const { result } = renderHook(() => useCreatorAnalytics(TEST_PUBKEY), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(reportFunnelcakeFallback).toHaveBeenCalledWith(expect.objectContaining({
      source: 'useCreatorAnalytics',
      apiUrl: 'https://api.divine.video',
      reason: 'Funnelcake API error: 502 Bad Gateway',
      error: serverError,
      context: { pubkey: TEST_PUBKEY },
    }));
  });

  it('rethrows AbortError from cancelled profile fetches without reporting a fallback', async () => {
    fetchUserProfile.mockRejectedValue(
      new DOMException('signal is aborted without reason', 'AbortError'),
    );

    const { result } = renderHook(() => useCreatorAnalytics(TEST_PUBKEY), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(reportFunnelcakeFallback).not.toHaveBeenCalled();
  });

  it('loads the dashboard without the profile while the users breaker is open', async () => {
    const health = await import('@/lib/funnelcakeHealth');
    vi.mocked(health.isFunnelcakeAvailable).mockImplementation((_apiUrl, scope) => scope !== 'users');

    const { result } = renderHook(() => useCreatorAnalytics(TEST_PUBKEY), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(fetchCreatorAnalytics).toHaveBeenCalled();
    expect(fetchUserProfile).not.toHaveBeenCalled();
    expect(buildAnalyticsData).toHaveBeenCalledWith(expect.anything(), [], null);
  });

  it('keeps the totals without top-post metadata while the videos breaker is open', async () => {
    const health = await import('@/lib/funnelcakeHealth');
    vi.mocked(health.isFunnelcakeAvailable).mockImplementation((_apiUrl, scope) => scope !== 'videos');
    const analytics = { summary: { video_count: 2 }, top_posts: [{ id: 'v1' }, { id: 'v2' }] };
    fetchCreatorAnalytics.mockResolvedValue(analytics);
    fetchUserProfile.mockResolvedValue(null);

    const { result } = renderHook(() => useCreatorAnalytics(TEST_PUBKEY), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(fetchBulkVideos).not.toHaveBeenCalled();
    expect(buildAnalyticsData).toHaveBeenCalledWith(analytics, [], null);
  });

  it('keeps the totals without top-post metadata when the bulk video request fails', async () => {
    const analytics = { summary: { video_count: 1 }, top_posts: [{ id: 'v1' }] };
    fetchCreatorAnalytics.mockResolvedValue(analytics);
    fetchUserProfile.mockResolvedValue(null);
    fetchBulkVideos.mockRejectedValue(new Error('Funnelcake API error: 503 Service Unavailable'));

    const { result } = renderHook(() => useCreatorAnalytics(TEST_PUBKEY), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(buildAnalyticsData).toHaveBeenCalledWith(analytics, [], null);
  });

  it('does not report a fallback when the profile fetch succeeds', async () => {
    fetchUserProfile.mockResolvedValue({
      pubkey: TEST_PUBKEY,
      name: 'testuser',
      follower_count: 100,
    });

    const { result } = renderHook(() => useCreatorAnalytics(TEST_PUBKEY), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(reportFunnelcakeFallback).not.toHaveBeenCalled();
  });
});
