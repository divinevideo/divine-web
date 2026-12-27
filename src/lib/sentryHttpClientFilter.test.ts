import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getHttpClientEventFingerprint,
  shouldDropHandledKeyExportHttpClientEvent,
  shouldDropHandledServiceHttpClientEvent,
  shouldDropKeyExportBreadcrumb,
  shouldDropLightningAddressRemovalBreadcrumb,
  shouldDropKeyExportReplayEvent,
  shouldDropFunnelcakeHttpClientEvent,
  shouldDropHandledMediaHttpClientEvent,
  shouldDropThirdPartyNip05HttpClientEvent,
} from '@/lib/sentryHttpClientFilter';

describe('shouldDropHandledKeyExportHttpClientEvent', () => {
  it.each([401, 403, 404, 429])('drops handled key-export status %s', (statusCode) => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video/api/user/export-key',
      statusCode,
    });

    expect(shouldDropHandledKeyExportHttpClientEvent(event)).toBe(true);
  });

  it('keeps server failures from the key-export endpoint', () => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video/api/user/export-key',
      statusCode: 503,
    });

    expect(shouldDropHandledKeyExportHttpClientEvent(event)).toBe(false);
  });

  it('keeps failures from other login endpoints', () => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video/api/user/change-key',
      statusCode: 403,
    });

    expect(shouldDropHandledKeyExportHttpClientEvent(event)).toBe(false);
  });
});

describe('shouldDropLightningAddressRemovalBreadcrumb', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
    vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', 'https://names.divine.video');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const request = (method: string, url = 'https://names.divine.video/api/lightning/wallet') => ({
    category: 'fetch',
    type: 'http',
    data: { method, url, status_code: 200 },
  });

  // Only an account marked as a minor ever sends it, so the breadcrumb alone
  // says who the session belongs to, on every later event from that tab.
  it.each(['DELETE', 'delete'])('drops the removal request (%s), whatever its answer', (method) => {
    expect(shouldDropLightningAddressRemovalBreadcrumb(request(method))).toBe(true);
  });

  it('drops it when recorded as an xhr', () => {
    expect(shouldDropLightningAddressRemovalBreadcrumb({ ...request('DELETE'), category: 'xhr' })).toBe(true);
  });

  it.each(['PUT', 'GET'])('keeps the %s every wallet sends to the same route', (method) => {
    expect(shouldDropLightningAddressRemovalBreadcrumb(request(method))).toBe(false);
  });

  it('keeps a DELETE to another route or another server', () => {
    expect(shouldDropLightningAddressRemovalBreadcrumb(
      request('DELETE', 'https://names.divine.video/api/lightning/quotes'),
    )).toBe(false);
    expect(shouldDropLightningAddressRemovalBreadcrumb(
      request('DELETE', 'https://names.example/api/lightning/wallet'),
    )).toBe(false);
  });

  it('keeps everything when no Lightning address server is configured', () => {
    vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', '');
    expect(shouldDropLightningAddressRemovalBreadcrumb(request('DELETE'))).toBe(false);
  });
});

describe('shouldDropKeyExportBreadcrumb', () => {
  it.each(['fetch', 'xhr'])('drops key-export %s breadcrumbs', (category) => {
    expect(shouldDropKeyExportBreadcrumb({
      category,
      type: 'http',
      data: {
        url: 'https://login.divine.video/api/user/export-key',
        status_code: 403,
      },
    })).toBe(true);
  });

  it('keeps breadcrumbs for other login endpoints', () => {
    expect(shouldDropKeyExportBreadcrumb({
      category: 'fetch',
      type: 'http',
      data: { url: 'https://login.divine.video/api/user/account' },
    })).toBe(false);
  });

  it('drops the exact key-export URL even when the breadcrumb shape changes', () => {
    expect(shouldDropKeyExportBreadcrumb({
      category: 'request',
      data: { url: 'https://login.divine.video/api/user/export-key' },
    })).toBe(true);
  });
});

describe('shouldDropKeyExportReplayEvent', () => {
  it.each(['resource.fetch', 'resource.xhr'])('drops key-export %s spans', (op) => {
    const event = {
      data: {
        tag: 'performanceSpan',
        payload: {
          op,
          description: 'https://login.divine.video/api/user/export-key',
          data: { statusCode: 403, request: { size: 52 } },
        },
      },
    };

    expect(shouldDropKeyExportReplayEvent(event)).toBe(true);
  });

  it('keeps other replay network spans', () => {
    const event = {
      data: {
        tag: 'performanceSpan',
        payload: {
          op: 'resource.fetch',
          description: 'https://login.divine.video/api/user/account',
          data: { statusCode: 403 },
        },
      },
    };

    expect(shouldDropKeyExportReplayEvent(event)).toBe(false);
  });

  it('keeps non-network replay events', () => {
    const event = {
      data: {
        tag: 'breadcrumb',
        payload: {
          op: 'resource.fetch',
          description: 'https://login.divine.video/api/user/export-key',
        },
      },
    };

    expect(shouldDropKeyExportReplayEvent(event)).toBe(false);
  });
});

interface TestEventOptions {
  url?: string;
  method?: string;
  statusCode?: number | string;
  mechanismType?: string;
  message?: string;
}

function createHttpClientEvent({
  url = 'https://media.divine.video/hash/hls/master.m3u8',
  method,
  statusCode = 401,
  mechanismType = 'auto.http.client.fetch',
  message,
}: TestEventOptions = {}) {
  const resolvedMessage = message ?? `HTTP Client Error with status code: ${statusCode}`;

  return {
    message: resolvedMessage,
    request: { url, method },
    contexts: { response: { status_code: statusCode } },
    exception: {
      values: [
        {
          value: resolvedMessage,
          mechanism: {
            type: mechanismType,
          },
        },
      ],
    },
  };
}

describe('shouldDropHandledMediaHttpClientEvent', () => {
  it('drops 401 failures for protected media assets', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/43debb/hls/master.m3u8',
      statusCode: 401,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(true);
  });

  it('drops 403 failures for protected media assets', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/43debb/downloads/default.mp4',
      statusCode: 403,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(true);
  });

  it('drops 404 failures for subtitle endpoints', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/f423713/vtt',
      statusCode: 404,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(true);
  });

  it('drops 422 failures for subtitle files', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/f423713/captions/en.vtt',
      statusCode: 422,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(true);
  });

  it('drops 404 failures for optional preview assets', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/f423713/poster.jpg',
      statusCode: 404,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(true);
  });

  it('keeps media 404 failures for non-optional GET playback assets', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/f423713/downloads/default.mp4',
      method: 'GET',
      statusCode: 404,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(false);
  });

  it.each([
    'https://media.divine.video/f423713',
    'https://media.divine.video/f423713/downloads/default.mp4',
  ])('keeps 404 responses to non-HLS HEAD probes on %s so missing media remains visible', (url) => {
    const event = createHttpClientEvent({
      url,
      method: 'HEAD',
      statusCode: 404,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(false);
  });

  it.each(['GET', 'HEAD'])('drops 404 responses to %s HLS manifest probes', (method) => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/f423713/hls/master.m3u8',
      method,
      statusCode: 404,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(true);
  });

  it.each(['GET', 'HEAD'])('keeps 416 range errors visible on media.divine.video (%s)', (method) => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/f423713/downloads/default.mp4',
      method,
      statusCode: 416,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(false);
  });

  // Not every video can be converted to HLS; the player then uses the MP4.
  it.each([
    ['GET', 'master'],
    ['HEAD', 'master'],
    ['GET', 'stream_480p'],
  ])('drops 422 responses to %s requests for the HLS playlist %s', (method, playlist) => {
    const event = createHttpClientEvent({
      url: `https://media.divine.video/f423713/hls/${playlist}.m3u8`,
      method,
      statusCode: 422,
      mechanismType: 'auto.http.client.xhr',
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(true);
  });

  // The player probes `hlsUrl || allUrls[currentUrlIndex]`, so videos without
  // HLS send the same HEAD to the blob or MP4 URL.
  it.each([
    'https://media.divine.video/f423713',
    'https://media.divine.video/f423713/downloads/default.mp4',
  ])('keeps 422 responses to HEAD probes of non-HLS media %s', (url) => {
    const event = createHttpClientEvent({
      url,
      method: 'HEAD',
      statusCode: 422,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(false);
  });

  it.each(['POST', undefined])('keeps HLS 422 events with request method %s', (method) => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/f423713/hls/master.m3u8',
      method,
      statusCode: 422,
      mechanismType: 'auto.http.client.xhr',
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(false);
  });

  it('keeps media 5xx failures visible', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/f423713/hls/master.m3u8',
      method: 'HEAD',
      statusCode: 500,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(false);
  });

  it('keeps failures from non-media hosts', () => {
    const event = createHttpClientEvent({
      url: 'https://api.divine.video/api/videos',
      statusCode: 401,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(false);
  });

  it('keeps non-http-client errors even when URL/status match', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/43debb/hls/master.m3u8',
      statusCode: 401,
      mechanismType: 'generic',
      message: 'Something else happened',
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(false);
  });

  it('uses message fallback when contexts.response.status_code is missing', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/f423713/vtt',
      statusCode: 422,
    });
    (event.contexts.response as { status_code?: number | string }).status_code = undefined;

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(true);
  });

  it('keeps events with invalid URLs', () => {
    const event = createHttpClientEvent({
      url: 'not-a-valid-url',
      statusCode: 401,
    });

    expect(shouldDropHandledMediaHttpClientEvent(event)).toBe(false);
  });
});

describe('shouldDropFunnelcakeHttpClientEvent', () => {
  it('keeps list feed failures without a replacement fallback report', () => {
    const event = createHttpClientEvent({
      url: 'https://api.divine.video/api/videos?sort=trending',
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });

  it('drops single-video lookup failures that have a VideoPage fallback report', () => {
    const event = createHttpClientEvent({
      url: `https://api.divine.video/api/videos/${'a'.repeat(64)}`,
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(true);
  });

  it('drops user profile failures that have hook fallback reports', () => {
    const event = createHttpClientEvent({
      url: `https://api.divine.video/api/users/${'a'.repeat(64)}`,
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(true);
  });

  it('drops bulk user failures that have a hook fallback report', () => {
    const event = createHttpClientEvent({
      url: 'https://api.divine.video/api/users/bulk',
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(true);
  });

  it('keeps leaderboard failures without a replacement fallback report', () => {
    const event = createHttpClientEvent({
      url: 'https://api.divine.video/api/leaderboard/creators?period=alltime&limit=500',
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });

  it('drops failures on the staging Funnelcake API host', () => {
    const event = createHttpClientEvent({
      url: 'https://api.staging.divine.video/api/search/profiles?q=jack',
      statusCode: 502,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(true);
  });

  it('drops failures on the relay backup /api/ path', () => {
    const event = createHttpClientEvent({
      url: 'https://relay.divine.video/api/search/profiles?q=jack',
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(true);
  });

  it('keeps notification failures without a replacement fallback report', () => {
    const event = createHttpClientEvent({
      url: `https://relay.divine.video/api/users/${'a'.repeat(64)}/notifications`,
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });

  it('keeps platform stats failures without a replacement fallback report', () => {
    const event = createHttpClientEvent({
      url: 'https://api.divine.video/api/stats',
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });

  it('keeps relay failures outside the /api/ path', () => {
    const event = createHttpClientEvent({
      url: 'https://relay.divine.video/health',
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });

  it('keeps http client failures on unrelated hosts', () => {
    const event = createHttpClientEvent({
      url: 'https://media.divine.video/43debb/hls/master.m3u8',
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });

  it('keeps non-http-client events that mention the Funnelcake host', () => {
    const event = {
      request: { url: 'https://api.divine.video/api/videos' },
      exception: {
        values: [
          {
            value: 'Funnelcake fallback to WebSocket in useAuthor: Funnelcake API error: 500',
            mechanism: { type: 'generic' },
          },
        ],
      },
    };

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });

  it('keeps events with invalid URLs', () => {
    const event = createHttpClientEvent({
      url: 'not-a-valid-url',
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });

  it.each([
    `https://api.divine.video/api/videos/${'a'.repeat(64)}/stats`,
    `https://api.staging.divine.video/api/videos/${'a'.repeat(64)}/stats`,
    `https://relay.divine.video/api/videos/${'a'.repeat(64)}/stats`,
    'https://api.divine.video/api/videos/vine-123/stats',
  ])('drops 404 missing video stats responses on %s', (url) => {
    const event = createHttpClientEvent({
      url,
      method: 'GET',
      statusCode: 404,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(true);
  });

  it('keeps 5xx video stats failures visible', () => {
    const event = createHttpClientEvent({
      url: `https://api.divine.video/api/videos/${'a'.repeat(64)}/stats`,
      method: 'GET',
      statusCode: 500,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });

  it('keeps bulk video stats failures visible', () => {
    const event = createHttpClientEvent({
      url: 'https://api.divine.video/api/videos/stats/bulk',
      method: 'POST',
      statusCode: 404,
    });

    expect(shouldDropFunnelcakeHttpClientEvent(event)).toBe(false);
  });
});

describe('shouldDropHandledServiceHttpClientEvent', () => {
  describe('Lightning address registration', () => {
    it.each([['GET', 404], ['PUT', 409]] as const)(
      'leaves the %s %s response to the wallet client to classify', (method, statusCode) => {
        const url = 'https://names.divine.video/api/lightning/wallet';
        const event = (target = url) => createHttpClientEvent({ url: target, method, statusCode });
        expect(shouldDropHandledServiceHttpClientEvent(event())).toBe(true);
        expect(shouldDropHandledServiceHttpClientEvent(event('https://other.example/api/lightning/wallet'))).toBe(false);
        expect(shouldDropHandledServiceHttpClientEvent(event('https://names.divine.video/api/lightning/quotes'))).toBe(false);
        expect(shouldDropHandledServiceHttpClientEvent({ ...event(), exception: undefined })).toBe(false);
        vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', '');
        expect(shouldDropHandledServiceHttpClientEvent(event())).toBe(false);
      },
    );

    it.each([['GET', 409], ['PUT', 404], ['PUT', 401], ['GET', 503], ['DELETE', 409]] as const)(
      'keeps unrelated %s %s errors visible', (method, statusCode) => {
        expect(shouldDropHandledServiceHttpClientEvent(createHttpClientEvent({
          url: 'https://names.divine.video/api/lightning/wallet', method, statusCode,
        }))).toBe(false);
      },
    );

    beforeEach(() => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', 'https://names.divine.video');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    const removal = (statusCode: number, method = 'DELETE') => createHttpClientEvent({
      url: 'https://names.divine.video/api/lightning/wallet',
      method,
      statusCode,
    });

    it.each([401, 429])('drops an expected refusal (%s), which the app retries', (statusCode) => {
      expect(shouldDropHandledServiceHttpClientEvent(removal(statusCode))).toBe(true);
    });

    it.each([400, 403, 404, 405, 500, 503])('keeps %s, which would mean the removal is broken', (statusCode) => {
      expect(shouldDropHandledServiceHttpClientEvent(removal(statusCode))).toBe(false);
    });

    it('keeps a refused registration', () => {
      expect(shouldDropHandledServiceHttpClientEvent(removal(401, 'PUT'))).toBe(false);
    });

    it('keeps a refused removal on any other route of the server', () => {
      const event = createHttpClientEvent({
        url: 'https://names.divine.video/api/lightning/quotes',
        method: 'DELETE',
        statusCode: 401,
      });
      expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
    });

    it('keeps one sent to any other server', () => {
      const event = createHttpClientEvent({
        url: 'https://names.example/api/lightning/wallet',
        method: 'DELETE',
        statusCode: 401,
      });
      expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
    });
  });

  it('drops 401 on login /api/user/account session check', () => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video/api/user/account',
      method: 'GET',
      statusCode: 401,
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(true);
  });

  it.each([403, 500])('keeps %s on login /api/user/account', (statusCode) => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video/api/user/account',
      method: 'GET',
      statusCode,
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
  });

  it.each([400, 401, 500])('keeps %s on login /api/oauth/token so sign-in and refresh failures remain visible', (statusCode) => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video/api/oauth/token',
      method: 'POST',
      statusCode,
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
  });

  it('keeps 401 on login /api/user/account for a lookalike host', () => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video.evil.example/api/user/account',
      method: 'GET',
      statusCode: 401,
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
  });

  it('keeps 401 on other login paths such as /api/nostr', () => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video/api/nostr',
      method: 'POST',
      statusCode: 401,
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
  });

  it('keeps 400 on other login paths', () => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video/api/user/other',
      method: 'POST',
      statusCode: 400,
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
  });

  it.each([401, 403, 500])('keeps %s on supporters /v1/me so rejected NIP-98 signatures remain visible', (statusCode) => {
    const event = createHttpClientEvent({
      url: 'https://supporters.divine.video/v1/me',
      method: 'GET',
      statusCode,
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
  });

  it('drops 400 on verification service /api/verify', () => {
    const event = createHttpClientEvent({
      url: 'https://verifyer.divine.video/api/verify',
      method: 'POST',
      statusCode: 400,
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(true);
  });

  it('keeps 400 on verification service lookalike host or different path', () => {
    expect(shouldDropHandledServiceHttpClientEvent(createHttpClientEvent({
      url: 'https://verifyer.divine.video.evil.example/api/verify',
      method: 'POST',
      statusCode: 400,
    }))).toBe(false);
    expect(shouldDropHandledServiceHttpClientEvent(createHttpClientEvent({
      url: 'https://verifyer.divine.video/api/other',
      method: 'POST',
      statusCode: 400,
    }))).toBe(false);
  });

  it.each([500, 502])('keeps %s on verification service /api/verify', (statusCode) => {
    const event = createHttpClientEvent({
      url: 'https://verifyer.divine.video/api/verify',
      method: 'POST',
      statusCode,
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
  });

  it('keeps non-http-client events even when URL and status match', () => {
    const event = createHttpClientEvent({
      url: 'https://login.divine.video/api/user/account',
      method: 'GET',
      statusCode: 401,
      mechanismType: 'generic',
      message: 'Unexpected account error',
    });

    expect(shouldDropHandledServiceHttpClientEvent(event)).toBe(false);
  });
});

describe('shouldDropThirdPartyNip05HttpClientEvent', () => {
  it.each([
    ['https://example.com/.well-known/nostr.json?name=alice', 404],
    ['https://nostr.example.org/.well-known/nostr.json?name=bob', 500],
    ['https://evildivine.video/.well-known/nostr.json?name=charlie', 403],
  ])('drops third-party NIP-05 lookup error for %s (%s)', (url, statusCode) => {
    const event = createHttpClientEvent({ url, method: 'GET', statusCode });

    expect(shouldDropThirdPartyNip05HttpClientEvent(event)).toBe(true);
  });

  it.each([
    'https://divine.video/.well-known/nostr.json?name=alice',
    'https://alice.divine.video/.well-known/nostr.json?name=_',
    'https://dvine.video/.well-known/nostr.json?name=bob',
  ])('keeps Divine-owned NIP-05 errors visible for %s', (url) => {
    const event = createHttpClientEvent({ url, method: 'GET', statusCode: 500 });

    expect(shouldDropThirdPartyNip05HttpClientEvent(event)).toBe(false);
  });

  it('keeps non-NIP-05 third-party errors visible', () => {
    const event = createHttpClientEvent({
      url: 'https://example.com/api/other',
      method: 'GET',
      statusCode: 500,
    });

    expect(shouldDropThirdPartyNip05HttpClientEvent(event)).toBe(false);
  });
});

describe('getHttpClientEventFingerprint', () => {
  const SHA256 = 'f423713bd22dc6ff6e28cd1767a13a85cd4013397a592dbc55060808cf84824c';

  it('normalizes 64-char hex hashes with and without extensions', () => {
    const bare = createHttpClientEvent({
      url: `https://media.divine.video/${SHA256}`,
      method: 'GET',
      statusCode: 416,
    });
    const withExt = createHttpClientEvent({
      url: `https://media.divine.video/${SHA256}.JPG`,
      method: 'get',
      statusCode: 500,
    });
    const nested = createHttpClientEvent({
      url: `https://media.divine.video/${SHA256}/downloads/default.mp4?token=abc`,
      method: 'GET',
      statusCode: 416,
    });

    expect(getHttpClientEventFingerprint(bare)).toEqual([
      'http-client',
      'GET',
      'media.divine.video',
      '/:sha256',
      '416',
    ]);
    expect(getHttpClientEventFingerprint(withExt)).toEqual([
      'http-client',
      'GET',
      'media.divine.video',
      '/:sha256.jpg',
      '500',
    ]);
    expect(getHttpClientEventFingerprint(nested)).toEqual([
      'http-client',
      'GET',
      'media.divine.video',
      '/:sha256/downloads/default.mp4',
      '416',
    ]);
  });

  it.each([
    ['npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq234567', '/feed/:nostr_id/videos'],
    ['naddr1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq234567', '/feed/:nostr_id/videos'],
    ['note1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq234567', '/feed/:nostr_id/videos'],
    ['nevent1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq234567', '/feed/:nostr_id/videos'],
    ['nprofile1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq234567', '/feed/:nostr_id/videos'],
  ])('normalizes Nostr bech32 identifier %s', (bech32, expectedPath) => {
    const event = createHttpClientEvent({
      url: `https://api.divine.video/feed/${bech32}/videos`,
      method: 'GET',
      statusCode: 500,
    });

    expect(getHttpClientEventFingerprint(event)).toEqual([
      'http-client',
      'GET',
      'api.divine.video',
      expectedPath,
      '500',
    ]);
  });

  it('normalizes known /api/videos and /api/users ID segments while preserving bulk routes', () => {
    const videoById = createHttpClientEvent({
      url: 'https://api.divine.video/api/videos/vine-abc-123',
      method: 'GET',
      statusCode: 500,
    });
    const videoStats = createHttpClientEvent({
      url: `https://api.divine.video/api/videos/${SHA256}/stats`,
      method: 'GET',
      statusCode: 500,
    });
    const userNotifications = createHttpClientEvent({
      url: `https://relay.divine.video/api/users/${SHA256}/notifications`,
      method: 'GET',
      statusCode: 502,
    });
    const bulkUsers = createHttpClientEvent({
      url: 'https://api.divine.video/api/users/bulk',
      method: 'POST',
      statusCode: 500,
    });
    const bulkVideoStats = createHttpClientEvent({
      url: 'https://api.divine.video/api/videos/stats/bulk',
      method: 'POST',
      statusCode: 500,
    });

    expect(getHttpClientEventFingerprint(videoById)).toEqual([
      'http-client', 'GET', 'api.divine.video', '/api/videos/:id', '500',
    ]);
    expect(getHttpClientEventFingerprint(videoStats)).toEqual([
      'http-client', 'GET', 'api.divine.video', '/api/videos/:id/stats', '500',
    ]);
    expect(getHttpClientEventFingerprint(userNotifications)).toEqual([
      'http-client', 'GET', 'relay.divine.video', '/api/users/:id/notifications', '502',
    ]);
    expect(getHttpClientEventFingerprint(bulkUsers)).toEqual([
      'http-client', 'POST', 'api.divine.video', '/api/users/bulk', '500',
    ]);
    expect(getHttpClientEventFingerprint(bulkVideoStats)).toEqual([
      'http-client', 'POST', 'api.divine.video', '/api/videos/stats/bulk', '500',
    ]);
  });

  it('normalizes numeric-only segments and defaults missing method to UNKNOWN', () => {
    const event = createHttpClientEvent({
      url: 'https://api.divine.video/api/v2/items/987654/details',
      method: undefined,
      statusCode: 503,
    });

    expect(getHttpClientEventFingerprint(event)).toEqual([
      'http-client',
      'UNKNOWN',
      'api.divine.video',
      '/api/v2/items/:id/details',
      '503',
    ]);
  });

  it('returns null for non-http-client events, invalid URLs, or missing status codes', () => {
    expect(getHttpClientEventFingerprint({
      request: { url: 'https://api.divine.video/api/videos', method: 'GET' },
      exception: { values: [{ value: 'Boom', mechanism: { type: 'generic' } }] },
    })).toBeNull();

    expect(getHttpClientEventFingerprint(createHttpClientEvent({
      url: 'not-a-valid-url',
      statusCode: 500,
    }))).toBeNull();

    const noStatus = createHttpClientEvent({ url: 'https://api.divine.video/api/videos' });
    (noStatus.contexts.response as { status_code?: number }).status_code = undefined;
    noStatus.message = 'HTTP Client Error';
    noStatus.exception.values[0].value = 'HTTP Client Error';
    expect(getHttpClientEventFingerprint(noStatus)).toBeNull();
  });
});
