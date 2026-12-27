import { API_CONFIG } from '@/config/api';
import { getLightningAddressApiUrl } from '@/config/wallet';
import { DIVINE_LOGIN_ORIGIN } from '@/lib/divineLoginOrigin';

type SentryExceptionValue = {
  value?: unknown;
  mechanism?: {
    type?: unknown;
    data?: Record<string, unknown>;
  };
};

type SentryEventLike = {
  message?: unknown;
  request?: {
    url?: unknown;
    method?: unknown;
  };
  contexts?: {
    response?: {
      status_code?: unknown;
    };
  };
  exception?: {
    values?: SentryExceptionValue[];
  };
};

type ReplayRecordingEventLike = {
  data?: {
    tag?: unknown;
    payload?: unknown;
  };
};

type BreadcrumbLike = {
  category?: unknown;
  type?: unknown;
  data?: Record<string, unknown>;
};

const ALLOWED_PRODUCTION_SENTRY_ROOT_DOMAINS = ['divine.video', 'dvine.video'] as const;
const MEDIA_HOSTNAME = 'media.divine.video';
const FUNNELCAKE_API_HOSTNAMES = new Set([
  'api.divine.video',
  'api.staging.divine.video',
]);
const FUNNELCAKE_RELAY_HOSTNAMES = new Set([
  'relay.divine.video',
  'relay.staging.divine.video',
]);
const HEX_64_RE = /^[a-f0-9]{64}$/i;
const HEX_64_WITH_EXT_RE = /^[a-f0-9]{64}(\.[a-z0-9]+)?$/i;
const NOSTR_BECH32_RE = /^(?:npub|naddr|note|nevent|nprofile)1[a-z0-9]+$/i;
const NUMERIC_SEGMENT_RE = /^\d+$/ ;
const HTTP_CLIENT_MESSAGE_RE = /^HTTP Client Error with status code:\s*(\d{3})$/i;
const OPTIONAL_IMAGE_EXTENSION_RE = /\.(?:avif|gif|jpe?g|png|webp)$/i;
const OPTIONAL_PREVIEW_PATH_SEGMENT_RE = /\/(?:poster|preview|thumbnail|thumb)(?:\/|$)/i;
const SUBTITLE_PATH_RE = /(?:\/vtt(?:\/|$)|\.vtt$)/i;
const HLS_MANIFEST_PATH_RE = /\/hls\/[^/]+\.m3u8$/i;
const NIP05_WELL_KNOWN_PATH = '/.well-known/nostr.json';
const LIGHTNING_WALLET_PATH = '/api/lightning/wallet';

/**
 * Returns true only for Divine-owned public production hostnames
 * (divine.video, *.divine.video, dvine.video, *.dvine.video).
 * Rejects suffix spoofs, preview/edgecompute hosts, and third-party proxies.
 */
export function isAllowedProductionSentryHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!normalized) {
    return false;
  }

  return ALLOWED_PRODUCTION_SENTRY_ROOT_DOMAINS.some((domain) => {
    if (normalized === domain) {
      return true;
    }
    if (!normalized.endsWith(`.${domain}`)) {
      return false;
    }
    const prefix = normalized.slice(0, -(domain.length + 1));
    return prefix.length > 0
      && !prefix.startsWith('.')
      && !prefix.endsWith('.')
      && !prefix.includes('..');
  });
}

function safeOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function normalizePathname(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

function parseHttpClientEventUrl(event: SentryEventLike): URL | null {
  if (!isHttpClientEvent(event)) {
    return null;
  }

  const requestUrl = toSafeString(event.request?.url);
  if (!requestUrl) {
    return null;
  }

  try {
    return new URL(requestUrl);
  } catch {
    return null;
  }
}

function toSafeString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseStatusFromHttpClientMessage(message: string | null): number | null {
  if (!message) return null;
  const match = message.match(HTTP_CLIENT_MESSAGE_RE);
  if (!match) return null;
  const statusCode = Number.parseInt(match[1], 10);
  return Number.isFinite(statusCode) ? statusCode : null;
}

function extractStatusCode(event: SentryEventLike): number | null {
  const rawStatusCode = event.contexts?.response?.status_code;
  if (typeof rawStatusCode === 'number' && Number.isFinite(rawStatusCode)) {
    return rawStatusCode;
  }
  if (typeof rawStatusCode === 'string' && rawStatusCode.trim().length > 0) {
    const parsedStatusCode = Number.parseInt(rawStatusCode, 10);
    if (Number.isFinite(parsedStatusCode)) {
      return parsedStatusCode;
    }
  }

  const statusFromMessage = parseStatusFromHttpClientMessage(toSafeString(event.message));
  if (statusFromMessage !== null) {
    return statusFromMessage;
  }

  const exceptionValues = event.exception?.values ?? [];
  for (const value of exceptionValues) {
    const statusFromException = parseStatusFromHttpClientMessage(toSafeString(value.value));
    if (statusFromException !== null) {
      return statusFromException;
    }
  }

  return null;
}

function hasAutoHttpClientMechanism(event: SentryEventLike): boolean {
  const exceptionValues = event.exception?.values ?? [];

  return exceptionValues.some((value) => {
    const mechanismType = toSafeString(value.mechanism?.type);
    if (mechanismType?.startsWith('auto.http.client.')) {
      return true;
    }

    const mechanismDataType = toSafeString(value.mechanism?.data?.type);
    return mechanismDataType?.startsWith('auto.http.client.') ?? false;
  });
}

function isHttpClientEvent(event: SentryEventLike): boolean {
  if (hasAutoHttpClientMechanism(event)) {
    return true;
  }

  if (parseStatusFromHttpClientMessage(toSafeString(event.message)) !== null) {
    return true;
  }

  const exceptionValues = event.exception?.values ?? [];
  return exceptionValues.some((value) => (
    parseStatusFromHttpClientMessage(toSafeString(value.value)) !== null
  ));
}

function isSubtitlePath(pathname: string): boolean {
  return SUBTITLE_PATH_RE.test(pathname);
}

function isOptionalPreviewPath(pathname: string): boolean {
  if (OPTIONAL_PREVIEW_PATH_SEGMENT_RE.test(pathname)) {
    return true;
  }

  return OPTIONAL_IMAGE_EXTENSION_RE.test(pathname);
}

function isFunnelcakeFallbackReportedPath(pathname: string): boolean {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  const segments = normalizedPath.split('/').filter(Boolean);

  if (normalizedPath === '/api/search' || normalizedPath === '/api/search/profiles') {
    return true;
  }

  if (normalizedPath === '/api/users/bulk') {
    return true;
  }

  if (segments.length === 3 && segments[0] === 'api' && segments[1] === 'users') {
    return HEX_64_RE.test(segments[2]);
  }

  if (segments.length === 3 && segments[0] === 'api' && segments[1] === 'videos') {
    return segments[2].length > 0 && segments[2] !== 'stats';
  }

  return false;
}

function isKeyExportUrl(value: string): boolean {
  try {
    const requestUrl = new URL(value);
    const loginUrl = new URL(DIVINE_LOGIN_ORIGIN);
    return requestUrl.origin === loginUrl.origin
      && requestUrl.pathname === '/api/user/export-key';
  } catch {
    return false;
  }
}

function isFunnelcakeVideoStatsPath(pathname: string): boolean {
  const segments = normalizePathname(pathname).split('/').filter(Boolean);
  return segments.length === 4
    && segments[0] === 'api'
    && segments[1] === 'videos'
    && segments[2].length > 0
    && segments[2] !== 'stats'
    && segments[2] !== 'bulk'
    && segments[3] === 'stats';
}

function isFunnelcakeHost(parsedUrl: URL): boolean {
  if (FUNNELCAKE_API_HOSTNAMES.has(parsedUrl.hostname)) {
    return true;
  }

  return FUNNELCAKE_RELAY_HOSTNAMES.has(parsedUrl.hostname)
    && parsedUrl.pathname.startsWith('/api/');
}

/**
 * Replaces a hash, Nostr identifier or numeric path segment with a placeholder;
 * any other segment is returned unchanged.
 */
export function normalizeHttpClientPathSegment(segment: string): string {
  const hexMatch = segment.match(HEX_64_WITH_EXT_RE);
  if (hexMatch) {
    return hexMatch[1] ? `:sha256${hexMatch[1].toLowerCase()}` : ':sha256';
  }

  if (NOSTR_BECH32_RE.test(segment)) {
    return ':nostr_id';
  }

  if (NUMERIC_SEGMENT_RE.test(segment)) {
    return ':id';
  }

  return segment;
}

function normalizeHttpClientPath(pathname: string): string {
  const segments = normalizePathname(pathname).split('/').filter(Boolean);
  if (segments.length === 0) {
    return '/';
  }

  const normalized = segments.map((segment, index) => {
    if (index === 2 && segments[0] === 'api' && segments[1] === 'users' && segment !== 'bulk') {
      return ':id';
    }

    if (
      index === 2
      && segments[0] === 'api'
      && segments[1] === 'videos'
      && segment !== 'bulk'
      && segment !== 'stats'
    ) {
      return ':id';
    }

    return normalizeHttpClientPathSegment(segment);
  });

  return `/${normalized.join('/')}`;
}

/**
 * Returns a normalized Sentry fingerprint for httpClientIntegration events so
 * per-hash / per-video / per-user failures group into one issue per route+status.
 */
export function getHttpClientEventFingerprint(event: SentryEventLike): string[] | null {
  const parsedUrl = parseHttpClientEventUrl(event);
  if (!parsedUrl) {
    return null;
  }

  const statusCode = extractStatusCode(event);
  if (statusCode === null) {
    return null;
  }

  const method = toSafeString(event.request?.method)?.toUpperCase() ?? 'UNKNOWN';
  const normalizedPath = normalizeHttpClientPath(parsedUrl.pathname);

  return ['http-client', method, parsedUrl.hostname.toLowerCase(), normalizedPath, String(statusCode)];
}

/**
 * Filters raw "HTTP Client Error" events for Funnelcake REST API requests.
 *
 * Only suppress endpoints whose call sites emit a replacement
 * FunnelcakeFallbackError, plus expected 404 responses on per-video stats rows.
 * Other Funnelcake REST failures must keep their raw HTTP-client event so
 * Sentry does not lose the only signal for that failure.
 */
export function shouldDropFunnelcakeHttpClientEvent(event: SentryEventLike): boolean {
  const parsedUrl = parseHttpClientEventUrl(event);
  if (!parsedUrl || !isFunnelcakeHost(parsedUrl)) {
    return false;
  }

  if (isFunnelcakeFallbackReportedPath(parsedUrl.pathname)) {
    return true;
  }

  return isFunnelcakeVideoStatsPath(parsedUrl.pathname) && extractStatusCode(event) === 404;
}

/**
 * Filters narrow, expected session/verifier HTTP client responses on
 * Divine-owned backend services while keeping sign-in/refresh (`/api/oauth/token`),
 * signing (`/api/nostr`), supporters (`/v1/me`), unexpected 4xx, and all 5xx visible.
 */
export function shouldDropHandledServiceHttpClientEvent(event: SentryEventLike): boolean {
  const parsedUrl = parseHttpClientEventUrl(event);
  if (!parsedUrl) {
    return false;
  }

  const statusCode = extractStatusCode(event);
  if (statusCode === null) {
    return false;
  }

  const normalizedPath = normalizePathname(parsedUrl.pathname);
  const loginOrigin = safeOrigin(DIVINE_LOGIN_ORIGIN);
  // Expired sessions trigger routine 401s on /api/user/account; live-token
  // signing errors remain visible via /api/nostr 401s.
  if (
    loginOrigin
    && parsedUrl.origin === loginOrigin
    && normalizedPath === '/api/user/account'
    && statusCode === 401
  ) {
    return true;
  }

  const verificationOrigin = safeOrigin(API_CONFIG.verificationService.baseUrl);
  if (
    verificationOrigin
    && parsedUrl.origin === verificationOrigin
    && normalizedPath === API_CONFIG.verificationService.endpoints.verify
    && statusCode === 400
  ) {
    return true;
  }

  const method = toSafeString(event.request?.method)?.toUpperCase();
  if (((method === 'GET' && statusCode === 404) || (method === 'PUT' && statusCode === 409))
    && hasAutoHttpClientMechanism(event)
    && parsedUrl.origin === getLightningAddressApiUrl()
    && parsedUrl.pathname === LIGHTNING_WALLET_PATH
    && !parsedUrl.search) {
    return true;
  }

  // The app removes the Lightning address registration of an account marked
  // as a minor and tries again every two minutes until the name server takes
  // it. Two refusals are expected and handled: 401 from a device whose clock
  // is wrong, and 429. Reported, they could repeat for as long as the tab
  // stays open. Keep unexpected responses visible for diagnosis.
  if (
    isLightningAddressRemoval(parsedUrl, toSafeString(event.request?.method))
    && (statusCode === 401 || statusCode === 429)
  ) {
    return true;
  }

  return false;
}

/**
 * Filters httpClientIntegration errors from external third-party NIP-05 hosts
 * (`/.well-known/nostr.json`) that Divine does not control, while keeping
 * Divine-owned NIP-05 failures visible.
 */
export function shouldDropThirdPartyNip05HttpClientEvent(event: SentryEventLike): boolean {
  const parsedUrl = parseHttpClientEventUrl(event);
  if (!parsedUrl) {
    return false;
  }

  return parsedUrl.pathname === NIP05_WELL_KNOWN_PATH
    && !isAllowedProductionSentryHostname(parsedUrl.hostname);
}

export function shouldDropHandledKeyExportHttpClientEvent(event: SentryEventLike): boolean {
  if (!isHttpClientEvent(event)) {
    return false;
  }

  const requestUrl = toSafeString(event.request?.url);
  if (!requestUrl) {
    return false;
  }

  if (!isKeyExportUrl(requestUrl)) {
    return false;
  }

  const statusCode = extractStatusCode(event);
  return statusCode === 401
    || statusCode === 403
    || statusCode === 404
    || statusCode === 429;
}

/** The request that removes an account's Lightning address registration. */
function isLightningAddressRemoval(url: URL, method: string | null): boolean {
  const lightningOrigin = getLightningAddressApiUrl();
  return !!lightningOrigin
    && url.origin === lightningOrigin
    && normalizePathname(url.pathname) === LIGHTNING_WALLET_PATH
    && method?.toUpperCase() === 'DELETE';
}

export function getLightningAddressRemovalHttpClientDetails(event: SentryEventLike) {
  const url = parseHttpClientEventUrl(event);
  if (!url || !isLightningAddressRemoval(url, toSafeString(event.request?.method))) {
    return null;
  }
  return {
    request: { url: url.origin + LIGHTNING_WALLET_PATH, method: 'DELETE' },
    statusCode: extractStatusCode(event),
  };
}

/**
 * Only an account marked as a minor sends the removal, so a breadcrumb for it
 * says whose session this is on every later event from the tab, each of which
 * carries the account. Dropped whatever the answer was.
 */
export function shouldDropLightningAddressRemovalBreadcrumb(breadcrumb: BreadcrumbLike): boolean {
  const requestUrl = toSafeString(breadcrumb.data?.url);
  if (!requestUrl) return false;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(requestUrl);
  } catch {
    return false;
  }
  return isLightningAddressRemoval(parsedUrl, toSafeString(breadcrumb.data?.method));
}

export function shouldDropKeyExportBreadcrumb(breadcrumb: BreadcrumbLike): boolean {
  const requestUrl = toSafeString(breadcrumb.data?.url);
  return requestUrl ? isKeyExportUrl(requestUrl) : false;
}

export function shouldDropKeyExportReplayEvent(event: ReplayRecordingEventLike): boolean {
  if (event.data?.tag !== 'performanceSpan') {
    return false;
  }

  const payload = event.data.payload;
  if (!payload || typeof payload !== 'object') {
    return false;
  }

  const { op, description } = payload as { op?: unknown; description?: unknown };
  if (op !== 'resource.fetch' && op !== 'resource.xhr') {
    return false;
  }

  return typeof description === 'string' && isKeyExportUrl(description);
}

/**
 * Filters handled media fetch failures produced by Sentry's httpClientIntegration.
 *
 * Keep narrow allowlists to avoid hiding actionable production failures:
 * - 401/403 on gated media assets
 * - 404/422 on optional subtitles and preview/poster images
 * - 404/422 on GET/HEAD HLS manifest requests (falling back to progressive MP4)
 *
 * Non-HLS HEAD/GET 404s (e.g. post-playback-failure checkMediaAuth probes for
 * missing originals), 416s, and 5xx remain visible and group by normalized path.
 */
export function shouldDropHandledMediaHttpClientEvent(event: SentryEventLike): boolean {
  const parsedUrl = parseHttpClientEventUrl(event);
  if (!parsedUrl || parsedUrl.hostname !== MEDIA_HOSTNAME) {
    return false;
  }

  const statusCode = extractStatusCode(event);
  if (statusCode === null) {
    return false;
  }

  if (statusCode === 401 || statusCode === 403) {
    return true;
  }

  if (statusCode !== 404 && statusCode !== 422) {
    return false;
  }

  if (isSubtitlePath(parsedUrl.pathname) || isOptionalPreviewPath(parsedUrl.pathname)) {
    return true;
  }

  // Not every video has an HLS copy (404) or can be converted to one (422).
  // The player then uses the MP4. A video with only a stream has no MP4, so
  // its failure is not reported either.
  const method = toSafeString(event.request?.method)?.toUpperCase();
  return (method === 'GET' || method === 'HEAD') && HLS_MANIFEST_PATH_RE.test(parsedUrl.pathname);
}
