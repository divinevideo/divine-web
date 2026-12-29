import { API_CONFIG } from '@/config/api';
import { getLightningAddressApiUrl } from '@/config/wallet';

const SAMPLE_LIFETIME_MS = 5 * 60_000;
const MAX_SKEW_MS = 60 * 60_000;
const CLOCK_TIMEOUT_MS = 1500;

type Sample = { server: number; local: number; tick: number };
let sample: Sample | undefined;
let pending: Promise<Sample | undefined> | undefined;

const DIVINE_HOST = /(^|\.)(?:di?vine\.video|dvines\.org)$/i;

export function isTimedRequest(method: string, url: string): boolean {
  try {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !DIVINE_HOST.test(target.hostname)) return false;
    const read = method === 'GET'
      && /^\/api\/users\/[^/]+\/(?:notifications|status|export\/(?:events|snapshot(?:\/status)?))$/.test(target.pathname);
    const write = method === 'POST'
      && (/^\/api\/users\/[^/]+\/notifications\/read$/.test(target.pathname)
        || target.pathname === '/api/analytics/events');
    if (read || write) {
      // Includes the production, staging and configured first-party aliases.
      return /^(?:api|relay)(?:\.staging)?\.(?:di?vine\.video|dvines\.org)$/.test(target.hostname)
        || target.origin === new URL(API_CONFIG.funnelcake.baseUrl).origin;
    }
    const lightningWallet = target.pathname === '/api/lightning/wallet'
      && (method === 'GET' || method === 'PUT' || method === 'DELETE');
    const lightningQuotes = (target.pathname === '/api/lightning/quotes' && method === 'GET')
      || (target.pathname === '/api/lightning/quotes/collected' && method === 'POST');
    if (lightningWallet || lightningQuotes) {
      const configuredLightning = getLightningAddressApiUrl();
      return /^names(?:\.staging)?\.(?:di?vine\.video|dvines\.org)$/.test(target.hostname)
        || (configuredLightning !== null && target.origin === configuredLightning);
    }
    const { baseUrl, endpoints } = API_CONFIG.supportersService;
    return (method === 'GET' && url === baseUrl + endpoints.me)
      || (method === 'PATCH' && url === baseUrl + endpoints.recognition);
  } catch {
    return false;
  }
}

async function sampleTime(): Promise<Sample | undefined> {
  const wallStart = Date.now();
  const start = performance.now();
  try {
    const response = await fetch('/api/auth/time', {
      mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(CLOCK_TIMEOUT_MS),
    });
    const server = Number(response.headers.get('X-Divine-Time'));
    const local = Date.now();
    const tick = performance.now();
    // A suspended device can pause both performance.now() and the timeout.
    const wallElapsed = local - wallStart;
    if (wallElapsed < 0 || wallElapsed > CLOCK_TIMEOUT_MS) return;
    if (response.status !== 204 || !Number.isSafeInteger(server)
      || Math.abs(server - local) > MAX_SKEW_MS || tick - start > CLOCK_TIMEOUT_MS
      || Number(response.headers.get('Age')) > 0) return;
    return { server, local, tick };
  } catch {
    return undefined;
  }
}

export async function getSigningTime(): Promise<number> {
  if (typeof location === 'undefined' || location.protocol !== 'https:'
    || !DIVINE_HOST.test(location.hostname)) return Date.now();

  if (sample) {
    const elapsed = performance.now() - sample.tick;
    const wallElapsed = Date.now() - sample.local;
    if (elapsed >= 0 && elapsed < SAMPLE_LIFETIME_MS && Math.abs(elapsed - wallElapsed) < 2000) {
      return sample.server + Math.floor(elapsed);
    }
  }

  pending ??= sampleTime().then(result => {
    // Publish before releasing the in-flight request, even between microtasks.
    sample = result;
    pending = undefined;
    return result;
  });
  return (await pending)?.server ?? Date.now();
}
