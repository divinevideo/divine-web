import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getFunnelcakeStatus,
  isFunnelcakeAvailable,
  recordFunnelcakeFailure,
  resetFunnelcakeCircuit,
} from './funnelcakeHealth';
import { fetchRecentRestorations, RestorationFeedError } from './recentRestorationsClient';

const API_URL = 'https://api.divine.video';
const batch = 1_700_002_800;

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetFunnelcakeCircuit(API_URL);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetFunnelcakeCircuit(API_URL);
});

describe('fetchRecentRestorations', () => {
  it('pins the batch and offset of a following page', async () => {
    fetchMock.mockResolvedValue(Response.json({ batch, next_offset: 48, data: [] }));

    const page = await fetchRecentRestorations(API_URL, { batch, offset: 24 }, new AbortController().signal);

    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe('/api/videos/recent-restorations');
    expect(url.searchParams.get('batch')).toBe(String(batch));
    expect(url.searchParams.get('offset')).toBe('24');
    expect(page.nextPage).toEqual({ batch, offset: 48 });
  });

  it('leaves the batch size limit to the server', async () => {
    fetchMock.mockResolvedValue(Response.json({ batch, next_offset: 1008, data: [] }));

    const page = await fetchRecentRestorations(API_URL, { batch, offset: 984 }, new AbortController().signal);

    expect(page.nextPage).toEqual({ batch, offset: 1008 });
  });

  it('does not count expired batches or busy responses toward the shared breaker', async () => {
    for (const status of [410, 503, 410, 503]) {
      fetchMock.mockResolvedValueOnce(new Response(null, { status }));
      await expect(fetchRecentRestorations(API_URL, null, new AbortController().signal))
        .rejects.toEqual(new RestorationFeedError(status));
    }

    expect(getFunnelcakeStatus(API_URL, 'feeds').errorCount).toBe(0);
    expect(getFunnelcakeStatus(API_URL).errorCount).toBe(0);
  });

  it('stays off a host the shared breaker already marked down', async () => {
    for (let i = 0; i < 3; i++) recordFunnelcakeFailure(API_URL, 'down');

    await expect(fetchRecentRestorations(API_URL, null, new AbortController().signal))
      .rejects.toThrow('Funnelcake circuit open');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays off the host while the feeds breaker is open', async () => {
    for (let i = 0; i < 3; i++) recordFunnelcakeFailure(API_URL, 'down', 'feeds');

    await expect(fetchRecentRestorations(API_URL, null, new AbortController().signal))
      .rejects.toThrow('Funnelcake circuit open');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves the recovery probe for a request that reports back to the breaker', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (let i = 0; i < 3; i++) recordFunnelcakeFailure(API_URL, 'down', 'feeds');
      vi.setSystemTime(Date.now() + 30_000);
      fetchMock.mockResolvedValueOnce(Response.json({ batch, next_offset: null, data: [] }));

      await fetchRecentRestorations(API_URL, null, new AbortController().signal);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(isFunnelcakeAvailable(API_URL, 'feeds')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
