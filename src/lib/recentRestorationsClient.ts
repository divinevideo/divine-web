import { API_CONFIG } from '@/config/api';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import type { FunnelcakeVideoRaw } from '@/types/funnelcake';

export interface RestorationPageParam {
  batch: number;
  offset: number;
}

export interface RestorationPageRaw {
  batch: number;
  data: FunnelcakeVideoRaw[];
  nextPage: RestorationPageParam | undefined;
}

export class RestorationFeedError extends Error {
  constructor(readonly status: number) {
    super(`Restoration feed unavailable (${status})`);
  }
}

interface RestorationResponseRaw {
  batch: number;
  data: FunnelcakeVideoRaw[];
  next_offset: number | null;
}

function isValidRestorationPage(body: RestorationResponseRaw, page: RestorationPageParam | null): boolean {
  const { batch, data, next_offset: nextOffset } = body;
  return Number.isSafeInteger(batch) && batch > 0 && Number.isFinite(new Date(batch * 1000).getTime())
    && batch % 3600 === 0 && (!page || page.batch === batch) && Array.isArray(data)
    && (nextOffset === null
      || (Number.isSafeInteger(nextOffset) && nextOffset > (page?.offset ?? 0) && nextOffset < 1000));
}

/**
 * Restorations read the shared Funnelcake circuit breaker but never write to
 * it, for the same reason as featured tabs: an expired batch answers 410 by
 * design, and letting an optional Classics surface count toward the shared
 * failure threshold would push every core feed onto the relay. Reading the
 * breaker still keeps this page off a host that is already known to be down.
 */
export async function fetchRecentRestorations(
  apiUrl: string,
  page: RestorationPageParam | null,
  signal: AbortSignal,
): Promise<RestorationPageRaw> {
  if (!isFunnelcakeAvailable(apiUrl)) {
    throw new Error('Funnelcake circuit open');
  }
  const url = new URL(`${apiUrl}/api/videos/recent-restorations`);
  if (page) {
    url.searchParams.set('batch', String(page.batch));
    url.searchParams.set('offset', String(page.offset));
  }
  const response = await fetch(url.toString(), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(API_CONFIG.funnelcake.timeout)]),
  });
  if (!response.ok) throw new RestorationFeedError(response.status);
  const body = await response.json() as RestorationResponseRaw;
  if (!isValidRestorationPage(body, page)) {
    throw new Error('Invalid restoration page');
  }
  const { batch, data, next_offset: nextOffset } = body;
  return {
    batch,
    data,
    nextPage: nextOffset === null ? undefined : { batch, offset: nextOffset },
  };
}
