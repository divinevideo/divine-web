import { API_CONFIG } from '@/config/api';

const SAMPLE_LIFETIME_MS = 5 * 60_000;
const MAX_SKEW_MS = 60 * 60_000;
const CLOCK_TIMEOUT_MS = 1500;

type Sample = { server: number; local: number; tick: number };
let sample: Sample | undefined;
let pending: Promise<Sample | undefined> | undefined;

export function isTimedRead(url: string): boolean {
  return /^https:\/\/(?:api|relay)(?:\.staging)?\.divine\.video\/api\/users\/[^/?]+\/(?:notifications|status)(?:\?|$)/.test(url)
    || (/^https:\/\/(?:[a-z0-9-]+\.)*(?:di?vine\.video|dvines\.org)\//i.test(url)
      && url === API_CONFIG.supportersService.baseUrl + API_CONFIG.supportersService.endpoints.me);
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

export async function getReadTime(): Promise<number> {
  if (typeof location === 'undefined' || location.protocol !== 'https:'
    || !/(^|\.)(?:di?vine\.video|dvines\.org)$/.test(location.hostname)) return Date.now();

  if (sample) {
    const elapsed = performance.now() - sample.tick;
    const wallElapsed = Date.now() - sample.local;
    if (elapsed >= 0 && elapsed < SAMPLE_LIFETIME_MS && Math.abs(elapsed - wallElapsed) < 2000) {
      return sample.server + Math.floor(elapsed);
    }
  }

  pending ??= sampleTime().finally(() => { pending = undefined; });
  sample = await pending;
  return sample?.server ?? Date.now();
}
