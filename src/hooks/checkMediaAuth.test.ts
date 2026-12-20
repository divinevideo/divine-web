// ABOUTME: Tests for the media access check that runs after a video or thumbnail fails
// ABOUTME: Verifies that requests are shared and that recent answers are reused

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkMediaAuth } from './useAdultVerification';

let nextId = 0;
const uniqueUrl = () => `https://media.divine.video/check-${nextId++}.jpg`;
const answer = (status: number) => new Response(null, { status });

describe('checkMediaAuth', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shares one request between checks made at the same time', async () => {
    const url = uniqueUrl();
    fetchMock.mockResolvedValue(answer(502));

    const results = await Promise.all([checkMediaAuth(url), checkMediaAuth(url), checkMediaAuth(url)]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'HEAD' }));
    expect(results).toEqual(Array(3).fill({ authorized: false, status: 502 }));
  });

  it.each([401, 403, 404, 410, 422])('reuses a %s answer for ten minutes', async (status) => {
    const url = uniqueUrl();
    fetchMock.mockResolvedValue(answer(status));

    await checkMediaAuth(url);
    vi.advanceTimersByTime(10 * 60 * 1000 - 1);
    await expect(checkMediaAuth(url)).resolves.toEqual({ authorized: false, status });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await checkMediaAuth(url);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reuses a successful answer only briefly, so a new age gate is noticed', async () => {
    const url = uniqueUrl();
    fetchMock.mockResolvedValueOnce(answer(200)).mockResolvedValueOnce(answer(401));

    await checkMediaAuth(url);
    await expect(checkMediaAuth(url)).resolves.toEqual({ authorized: true, status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60 * 1000);
    await expect(checkMediaAuth(url)).resolves.toEqual({ authorized: false, status: 401 });
  });

  it.each([408, 429, 500, 502, 503])('reuses a temporary %s answer only briefly, so an age gate behind it is noticed', async (status) => {
    const url = uniqueUrl();
    fetchMock.mockResolvedValueOnce(answer(status)).mockResolvedValueOnce(answer(401));

    await checkMediaAuth(url);
    await expect(checkMediaAuth(url)).resolves.toEqual({ authorized: false, status });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60 * 1000);
    await expect(checkMediaAuth(url)).resolves.toEqual({ authorized: false, status: 401 });
  });

  it('checks again after a network error', async () => {
    const url = uniqueUrl();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(answer(403));

    await expect(checkMediaAuth(url)).resolves.toEqual({ authorized: true, status: 0 });
    await expect(checkMediaAuth(url)).resolves.toEqual({ authorized: false, status: 403 });
  });

  it('keeps the answers for different URLs apart', async () => {
    fetchMock.mockResolvedValueOnce(answer(401)).mockResolvedValueOnce(answer(404));

    await expect(checkMediaAuth(uniqueUrl())).resolves.toMatchObject({ status: 401 });
    await expect(checkMediaAuth(uniqueUrl())).resolves.toMatchObject({ status: 404 });
  });
});
