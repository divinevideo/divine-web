import type { NostrSigner } from '@nostrify/nostrify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const server = 1_800_000_000_000;
const local = server + 77_000;
const reply = (time = server) => new Response(null, {
  status: 204, headers: { 'X-Divine-Time': String(time) },
});

describe('signed requests on a device with an inaccurate clock', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ now: local });
    vi.stubGlobal('location', new URL('https://alice.divine.video'));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply()));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('shares one fresh clock across signed reads and leaves unrelated writes alone', async () => {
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

  it.each(['POST', 'PATCH'])('uses edge time for the paired %s write on a fast device', async method => {
    const { markNotificationsRead } = await import('./funnelcakeClient');
    const { updateSupporterRecognition } = await import('./supportersClient');
    const pubkey = 'a'.repeat(64);
    const signEvent = vi.fn(async event => ({ ...event, pubkey }));
    const signer = { signEvent } as unknown as NostrSigner;
    const recognition = { haloVisible: true, discoveryVisible: false, foundingHistoryVisible: true };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (input === '/api/auth/time') return reply();
      const header = new Headers(init?.headers).get('Authorization')!;
      const event = JSON.parse(atob(header.slice(6)));
      if (event.created_at > server / 1000 + 10) return new Response(null, { status: 401 });
      expect(event.tags).toContainEqual(['method', method]);
      expect(event.tags).toContainEqual(['u', String(input)]);
      expect(event.tags).toContainEqual(['payload', expect.stringMatching(/^[a-f0-9]{64}$/)]);
      return Response.json(method === 'POST' ? { marked_count: 3 } : {
        status: 'active', entitlement: { isActive: true }, recognition,
      });
    });
    if (method === 'POST') {
      expect(await markNotificationsRead('https://relay.divine.video', pubkey, signer)).toMatchObject({ markedCount: 3 });
    } else {
      expect(await updateSupporterRecognition(signer, pubkey, recognition)).toMatchObject({ recognition });
    }
    expect(signEvent).toHaveBeenCalledOnce();
  });

  it('skips signing a cancelled recognition update during clock sampling', async () => {
    const { updateSupporterRecognition } = await import('./supportersClient');
    const controller = new AbortController();
    const signEvent = vi.fn(async event => event);
    const signer = { signEvent } as unknown as NostrSigner;
    const request = updateSupporterRecognition(signer, 'a'.repeat(64), {
      haloVisible: false, discoveryVisible: false, foundingHistoryVisible: false,
    }, controller.signal);
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(signEvent).not.toHaveBeenCalled();
  });

  it('shares the sample with a read arriving as the clock request settles', async () => {
    const { getSigningTime } = await import('./nip98Clock');
    vi.mocked(fetch).mockResolvedValueOnce(reply()).mockRejectedValue(new Error('offline'));
    const readings = [getSigningTime()];
    // Each read starts one microtask later, including during promise cleanup.
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      readings.push(getSigningTime());
    }
    expect(await Promise.all(readings)).toEqual(readings.map(() => server));
    expect(await getSigningTime()).toBe(server);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('gives the signer the full approval window after sampling the clock', async () => {
    const { fetchAccountEnforcement } = await import('./accountStatus');
    const pubkey = 'a'.repeat(64);
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(reply()), 1400)));
    const signer = { signEvent: vi.fn(event => new Promise(resolve => setTimeout(() => resolve(event), 29_000))) };
    const request = fetchAccountEnforcement('https://api.divine.video', pubkey,
      signer as unknown as NostrSigner, undefined, async () => Response.json({ pubkey, status: 'active' }));
    const outcome = expect(request).resolves.toBe('clear');
    await vi.advanceTimersByTimeAsync(30_400);
    await outcome;
  });

  it('does not prompt an abandoned account check while another read uses the sample', async () => {
    const { fetchAccountEnforcement } = await import('./accountStatus');
    const { getSigningTime } = await import('./nip98Clock');
    const controller = new AbortController();
    const signer = { signEvent: vi.fn(async event => event) };
    const request = fetchAccountEnforcement('https://api.divine.video', 'a'.repeat(64),
      signer as unknown as NostrSigner, controller.signal);
    const other = getSigningTime();
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(signer.signEvent).not.toHaveBeenCalled();
    expect(await other).toBe(server);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(['notifications', 'unread count', 'supporter status'])('does not prompt for an abandoned %s read', async read => {
    const { fetchNotifications, fetchUnreadCount } = await import('./funnelcakeClient');
    const { fetchSupporter } = await import('./supportersClient');
    const controller = new AbortController();
    const { signal } = controller;
    const signEvent = vi.fn(async event => event);
    const signer = { signEvent } as unknown as NostrSigner;
    const api = 'https://relay.divine.video';
    const pubkey = 'a'.repeat(64);
    const request = read === 'notifications' ? fetchNotifications(api, pubkey, signer, { signal })
      : read === 'unread count' ? fetchUnreadCount(api, pubkey, signer, signal)
        : fetchSupporter(signer, pubkey, signal);
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(signEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['https://supporters.staging.divine.video', server],
    ['https://supporters.example.org', local],
  ] as const)('uses edge time only for a configured Divine supporter service at %s', async (origin, expected) => {
    vi.stubEnv('VITE_SUPPORTERS_SERVICE_URL', origin);
    const { createNip98AuthHeader } = await import('./nip98Auth');
    const signer = { signEvent: vi.fn(async event => event) };
    const url = origin + '/v1/me';
    const header = await createNip98AuthHeader(signer as unknown as NostrSigner, url, 'GET');
    expect(JSON.parse(atob(header!.slice(6)))).toMatchObject({
      created_at: expected / 1000, tags: [['u', url], ['method', 'GET']],
    });
  });

  it('uses edge time for Lightning address wallet and quote requests on a fast device', async () => {
    const { createLightningAddressApi } = await import('@/lib/cashu/lightningAddress');
    const pubkey = 'a'.repeat(64);
    const walletPubkey = 'b'.repeat(64);
    const mintUrl = 'https://mint.example.org';
    const signEvent = vi.fn(async event => ({ ...event, pubkey }));
    const signer = { signEvent } as unknown as NostrSigner;
    const apiFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const header = new Headers(init?.headers).get('Authorization')!;
      const event = JSON.parse(atob(header.slice(6)));
      if (event.created_at > server / 1000 + 10) return Response.json({ ok: false, error: 'Event timestamp too old or in future' }, { status: 401 });
      const target = new URL(String(input));
      if (target.pathname === '/api/lightning/wallet' && init?.method === 'GET') {
        return Response.json({ wallet: { mint_url: mintUrl, wallet_pubkey: walletPubkey }, lightning_address: 'alice@divine.video' });
      }
      if (target.pathname === '/api/lightning/wallet' && init?.method === 'PUT') {
        return Response.json({ wallet: { mint_url: mintUrl, wallet_pubkey: walletPubkey }, lightning_address: 'alice@divine.video' });
      }
      if (target.pathname === '/api/lightning/wallet' && init?.method === 'DELETE') {
        return Response.json({ ok: true, removed: true });
      }
      if (target.pathname === '/api/lightning/quotes' && init?.method === 'GET') {
        return Response.json({ quotes: [], next_cursor: null });
      }
      if (target.pathname === '/api/lightning/quotes/collected' && init?.method === 'POST') {
        return Response.json({ ok: true });
      }
      return new Response(null, { status: 404 });
    });

    const api = createLightningAddressApi({ baseUrl: 'https://names.divine.video', signer, fetch: apiFetch as unknown as typeof fetch });
    expect(await api.getRegistration()).toMatchObject({ mintUrl, walletPubkey, address: 'alice@divine.video' });
    expect(await api.register(mintUrl, walletPubkey)).toMatchObject({ status: 'registered' });
    expect(await api.listQuotes('cursor-1')).toEqual({ quotes: [], nextCursor: null });
    await expect(api.reportCollected([{ mintUrl, quoteId: 'quote-1' }])).resolves.toBeUndefined();
    expect(await api.unregister(pubkey)).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    expect(signEvent).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['https://names.preview.divine.video', '/api/lightning/quotes', 'GET', server],
    ['https://names.divine.video', '/api/username/claim', 'POST', local],
    ['https://names.example.org', '/api/lightning/quotes', 'GET', local],
  ] as const)('uses edge time only for Divine Lightning address routes (%s%s %s)', async (origin, path, method, expected) => {
    vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
    vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', origin);
    const { createNip98AuthHeader } = await import('./nip98Auth');
    const signer = { signEvent: vi.fn(async event => event) };
    const url = origin + path;
    const header = await createNip98AuthHeader(signer as unknown as NostrSigner, url, method);
    expect(JSON.parse(atob(header!.slice(6))).created_at).toBe(expected / 1000);
  });

  it.each([
    ['https://api.divine.video/api/analytics/events', 'POST', server],
    ['https://api.staging.divine.video/api/analytics/events', 'POST', server],
    ['https://api.divine.video/api/analytics/events', 'GET', local],
    ['https://api.divine.video/api/analytics/events/', 'POST', local],
    ['https://api.divine.video/api/analytics/events/anonymous', 'POST', local],
    ['https://api.example.org/api/analytics/events', 'POST', local],
    ['https://api.divine.video/api/users/test/export/events?limit=50', 'GET', server],
    ['https://api.divine.video/api/users/test/export/events/', 'GET', local],
    ['https://api.divine.video/api/users/test/export/events/status', 'GET', local],
    ['https://api.divine.video/api/users/test/export/snapshot', 'GET', server],
    ['https://api.divine.video/api/users/test/export/snapshot/status', 'GET', server],
    ['https://api.divine.video/api/users/test/export/snapshot/other', 'GET', local],
    ['https://api.divine.video/api/users/test/export/events', 'POST', local],
    ['https://api.divine.video/api/users/test/export/snapshot', 'POST', local],
  ] as const)('uses edge time for signed analytics and account export requests (%s %s)', async (url, method, expected) => {
    const { createNip98AuthHeader } = await import('./nip98Auth');
    const signer = { signEvent: vi.fn(async event => event) };
    const header = await createNip98AuthHeader(signer as unknown as NostrSigner, url, method);
    expect(JSON.parse(atob(header!.slice(6))).created_at).toBe(expected / 1000);
  });

  it('uses edge time for account export and ban snapshot clients on a fast device', async () => {
    const { exportOwnerEvents } = await import('./exit/ownerExportClient');
    const { fetchSnapshotStatus, redeemSnapshotEvents } = await import('./exit/banSnapshotClient');
    const pubkey = 'a'.repeat(64);
    const signEvent = vi.fn(async event => ({ ...event, pubkey }));
    const signer = { signEvent } as unknown as NostrSigner;
    const apiFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = new URL(String(input));
      const header = new Headers(init?.headers).get('Authorization')!;
      const event = JSON.parse(atob(header.slice(6)));
      if (event.created_at > server / 1000 + 10) return new Response(null, { status: 401 });
      if (target.pathname.endsWith('/export/snapshot/status')) {
        return Response.json({
          state: 'absent', enforcement_id: null, enforced_at: null,
          created_at: null, expires_at: null, days_remaining: null,
        });
      }
      return Response.json({ data: [], pagination: { next_cursor: null, has_more: false } });
    });

    await expect(exportOwnerEvents({
      endpointBase: 'https://api.divine.video', pubkey, signer,
      fetcher: apiFetch as unknown as typeof fetch,
    })).resolves.toMatchObject({ events: [] });
    await expect(fetchSnapshotStatus({
      endpointBase: 'https://api.divine.video', pubkey, signer,
      fetcher: apiFetch as unknown as typeof fetch,
    })).resolves.toMatchObject({ state: 'absent' });
    await expect(redeemSnapshotEvents({
      endpointBase: 'https://api.divine.video', pubkey, enforcementId: 'd'.repeat(64), signer,
      fetcher: apiFetch as unknown as typeof fetch,
    })).resolves.toMatchObject({ events: [] });
    expect(fetch).toHaveBeenCalledOnce();
    expect(signEvent).toHaveBeenCalledTimes(3);
  });

  it.each(['exportOwnerEvents', 'fetchSnapshotStatus', 'redeemSnapshotEvents'] as const)(
    'skips signing aborted %s during clock sampling', async (operation) => {
      const { exportOwnerEvents } = await import('./exit/ownerExportClient');
      const { fetchSnapshotStatus, redeemSnapshotEvents } = await import('./exit/banSnapshotClient');
      const pubkey = 'a'.repeat(64);
      const signEvent = vi.fn(async event => ({ ...event, pubkey }));
      const signer = { signEvent } as unknown as NostrSigner;
      const fetcher = vi.fn();
      const controller = new AbortController();
      const options = {
        endpointBase: 'https://api.divine.video', pubkey, signer,
        signal: controller.signal, fetcher: fetcher as unknown as typeof fetch,
      };
      const request = operation === 'exportOwnerEvents'
        ? exportOwnerEvents(options)
        : operation === 'fetchSnapshotStatus'
          ? fetchSnapshotStatus(options)
          : redeemSnapshotEvents({ ...options, enforcementId: 'd'.repeat(64) });
      controller.abort();
      await expect(request).rejects.toMatchObject({ code: 'cancelled' });
      expect(signEvent).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['https://relay.staging.dvines.org', server],
    ['https://api.preview.divine.video/', server],
    ['https://relay.example.org', local],
  ] as const)('honors the selected API host for both signed reads at %s', async (origin, expected) => {
    vi.stubGlobal('location', new URL('https://alice.dvines.org'));
    vi.stubEnv('VITE_FUNNELCAKE_API_URL', origin);
    const { getFunnelcakeBaseUrl, getNotificationsBaseUrl } = await import('@/config/api');
    const { createNip98AuthHeader } = await import('./nip98Auth');
    const signer = { signEvent: vi.fn(async event => event) };
    for (const url of [
      new URL('/api/users/test/status', getFunnelcakeBaseUrl()).href,
      new URL('/api/users/test/notifications?limit=1', getNotificationsBaseUrl()).href,
    ]) {
      expect(new URL(url).origin).toBe(new URL(origin).origin);
      const header = await createNip98AuthHeader(signer as unknown as NostrSigner, url, 'GET');
      expect(JSON.parse(atob(header!.slice(6))).created_at).toBe(expected / 1000);
    }
  });

  it('signs account and notification reads against the configured staging services', async () => {
    vi.stubGlobal('location', new URL('https://staging.divine.video'));
    const { createNip98AuthHeader } = await import('./nip98Auth');
    const signer = { signEvent: vi.fn(async event => event) };
    for (const url of [
      'https://relay.staging.divine.video/api/users/test/notifications?limit=1',
      'https://api.staging.divine.video/api/users/test/status',
    ]) {
      const header = await createNip98AuthHeader(signer as unknown as NostrSigner, url, 'GET');
      expect(JSON.parse(atob(header!.slice(6))).created_at).toBe(server / 1000);
    }
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(['dvines.org', 'alice.dvines.org', 'dvine.video'])('samples the shared edge on %s', async host => {
    vi.stubGlobal('location', new URL(`https://${host}`));
    const { getSigningTime } = await import('./nip98Clock');
    expect(await getSigningTime()).toBe(server);
  });

  it.each(['http://divine.video', 'https://notdvines.org', 'https://divine.video.example.org'])(
    'uses device time outside the HTTPS app origins (%s)', async origin => {
      vi.stubGlobal('location', new URL(origin));
      const { getSigningTime } = await import('./nip98Clock');
      expect(await getSigningTime()).toBe(local);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('discards a reply that predates a sleep during the request', async () => {
    const { getSigningTime } = await import('./nip98Clock');
    const reading = getSigningTime();
    vi.setSystemTime(local + 180_000);
    vi.advanceTimersByTime(100);
    expect(await reading).toBe(local + 180_100);
    vi.mocked(fetch).mockResolvedValueOnce(reply(server + 180_100));
    expect(await getSigningTime()).toBe(server + 180_100);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('refreshes when the device clock changes and rejects cached answers', async () => {
    const { getSigningTime } = await import('./nip98Clock');
    expect(await getSigningTime()).toBe(server);
    vi.setSystemTime(server + 30_000);
    const stale = reply();
    stale.headers.set('Age', '55');
    vi.mocked(fetch).mockResolvedValueOnce(stale);
    expect(await getSigningTime()).toBe(server + 30_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('stops waiting for a clock that never answers', async () => {
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    }));
    const { getSigningTime } = await import('./nip98Clock');
    const settled = vi.fn();
    void getSigningTime().then(settled);
    await vi.advanceTimersByTimeAsync(1499);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(local + 1500);
  });

  it.each([
    new Response('<html>'),
    new Response(null, { status: 200, headers: { 'X-Divine-Time': String(server) } }),
    reply(0), reply(server - 86_400_000), reply(NaN), null,
  ])(
    'keeps local time when the edge clock cannot be used (%#)', async response => {
      const { getSigningTime } = await import('./nip98Clock');
      if (response) vi.mocked(fetch).mockResolvedValueOnce(response);
      else vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
      expect(await getSigningTime()).toBe(local);
    },
  );
});
