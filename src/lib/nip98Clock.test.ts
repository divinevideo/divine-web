import type { NostrSigner } from '@nostrify/nostrify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const server = 1_800_000_000_000;
const local = server + 77_000;
const reply = (time = server) => new Response(null, {
  status: 204, headers: { 'X-Divine-Time': String(time) },
});

describe('signed reads on a device with an inaccurate clock', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ now: local });
    vi.stubGlobal('location', new URL('https://alice.divine.video'));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply()));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shares one fresh clock across signed reads and leaves writes alone', async () => {
    const { createNip98AuthHeader } = await import('./nip98Auth');
    const signer = { signEvent: vi.fn(async event => event) };
    const sign = async (url: string, method = 'GET') => {
      const header = await createNip98AuthHeader(signer as unknown as NostrSigner, url, method);
      return JSON.parse(atob(header!.slice(6))).created_at;
    };
    const url = 'https://relay.divine.video/api/users/test/notifications?limit=1';
    expect(await sign(url, 'POST')).toBe(local / 1000);
    expect(await sign('https://example.org/private')).toBe(local / 1000);
    expect(fetch).not.toHaveBeenCalled();
    expect(await Promise.all([sign(url), sign('https://api.divine.video/api/users/test/status')]))
      .toEqual([server / 1000, server / 1000]);
    expect(fetch).toHaveBeenCalledWith('/api/auth/time', expect.objectContaining({
      credentials: 'omit', redirect: 'error', cache: 'no-store',
    }));
    vi.advanceTimersByTime(60_000);
    expect(await sign('https://supporters.divine.video/v1/me')).toBe(server / 1000 + 60);
    expect(fetch).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(300_000);
    vi.mocked(fetch).mockResolvedValueOnce(reply(server + 360_000));
    expect(await sign(url)).toBe(server / 1000 + 360);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('refreshes when the device clock changes and rejects cached answers', async () => {
    const { getReadTime } = await import('./nip98Clock');
    expect(await getReadTime()).toBe(server);
    vi.setSystemTime(server + 30_000);
    const stale = reply();
    stale.headers.set('Age', '55');
    vi.mocked(fetch).mockResolvedValueOnce(stale);
    expect(await getReadTime()).toBe(server + 30_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([new Response('<html>'), reply(0), reply(server - 86_400_000), reply(NaN), null])(
    'keeps local time when the edge clock cannot be used (%#)', async response => {
      const { getReadTime } = await import('./nip98Clock');
      if (response) vi.mocked(fetch).mockResolvedValueOnce(response);
      else vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
      expect(await getReadTime()).toBe(local);
    },
  );
});
