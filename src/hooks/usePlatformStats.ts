// ABOUTME: Fetches high-level platform stats such as total and archived video counts
// ABOUTME: Used by marketing pages to display live aggregate numbers from Funnelcake

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { API_CONFIG } from '@/config/api';

export interface PlatformStats {
  total_events: number;
  total_videos: number;
  vine_videos: number;
}

export interface UsePlatformStatsOptions {
  /** Defer fetching until browser idle so /api/stats does not compete with Video #1. */
  defer?: boolean;
}

async function fetchPlatformStats(signal?: AbortSignal): Promise<PlatformStats> {
  const response = await fetch(
    `${API_CONFIG.funnelcake.baseUrl}${API_CONFIG.funnelcake.endpoints.stats}`,
    {
      headers: {
        Accept: 'application/json',
      },
      signal,
    }
  );

  if (!response.ok) {
    throw new Error('Failed to fetch platform stats');
  }

  return response.json() as Promise<PlatformStats>;
}

export function usePlatformStats(options?: UsePlatformStatsOptions) {
  const defer = options?.defer ?? true;
  const [ready, setReady] = useState(!defer);

  useEffect(() => {
    if (ready) return;

    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      const idleId = window.requestIdleCallback(() => setReady(true), { timeout: 2000 });
      return () => {
        if (typeof window.cancelIdleCallback === 'function') {
          window.cancelIdleCallback(idleId);
        }
      };
    }

    const timerId = setTimeout(() => setReady(true), 2000);
    return () => clearTimeout(timerId);
  }, [ready]);

  return useQuery({
    queryKey: ['platform-stats'],
    queryFn: ({ signal }) => fetchPlatformStats(signal),
    enabled: ready,
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
    retry: 1,
  });
}
