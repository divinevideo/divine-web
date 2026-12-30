// ABOUTME: Resolves server-approved media-bunny.divine.video playback equivalents for public Divine blobs
// ABOUTME: Enforces strict canonical URL matching, same-parent path allowlisting, bounded caching, and canonical fallback

const CANONICAL_MEDIA_ORIGIN = 'https://media.divine.video';
export const BUNNY_PLAYBACK_HOST = 'media-bunny.divine.video';
const BUNNY_PLAYBACK_ORIGIN = `https://${BUNNY_PLAYBACK_HOST}`;

const SELECTION_CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 256;
const MAX_IN_FLIGHT_REQUESTS = 8;
const MAX_RESPONSE_BYTES = 8192;
const DEFAULT_TIMEOUT_MS = 1000;
const CIRCUIT_BREAKER_THRESHOLD = 3;
const CIRCUIT_BREAKER_RESET_MS = 30_000;

const LOWERCASE_HEX_HASH_RE = /^[0-9a-f]{64}$/;
const BUNNY_CANONICAL_PATH_RE = /^\/([0-9a-f]{64})(?:\/(?:720p|480p)\.mp4|\/hls\/master\.m3u8)?$/;

export const EMPTY_BUNNY_PATHS: ReadonlySet<string> = new Set<string>();

/**
 * Canonical media.divine.video runs on Bunny directly, so the separate
 * media-bunny.divine.video canary lookup is disabled unless explicitly enabled.
 */
export function isBunnyPlaybackSelectionEnabled(): boolean {
  return import.meta.env.VITE_BUNNY_PLAYBACK_CANARY_ENABLED === 'true';
}

interface CacheEntry {
  expiresAt: number;
  paths: ReadonlySet<string>;
}

const selectionCache = new Map<string, CacheEntry>();
const inFlightSelections = new Map<string, Promise<ReadonlySet<string>>>();
let consecutiveFailures = 0;
let circuitOpenUntil = 0;

/** True while the lookup circuit breaker is open after repeated service failures. */
export function isBunnySelectionCircuitOpen(now: number = Date.now()): boolean {
  return now < circuitOpenUntil;
}

function recordLookupSuccess(): void {
  consecutiveFailures = 0;
  circuitOpenUntil = 0;
}

function recordLookupFailure(now: number): void {
  consecutiveFailures += 1;
  if (consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
    circuitOpenUntil = now + CIRCUIT_BREAKER_RESET_MS;
  }
}

export interface SelectBunnyPlaybackOptions {
  fetchFn?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

/**
 * Returns the canonical media path only for exact, unsigned HTTPS URLs on
 * media.divine.video matching a lowercase 64-hex original, 720p/480p MP4, or
 * HLS master playlist. Queries, fragments, ports, credentials, and alternate
 * hosts are rejected so signed or authenticated URLs never lose context.
 */
export function extractBunnyCanonicalPath(url: string | undefined): string | null {
  if (!url || url.includes('%')) return null;
  try {
    const parsed = new URL(url);
    if (url !== `${CANONICAL_MEDIA_ORIGIN}${parsed.pathname}`) return null;
    return BUNNY_CANONICAL_PATH_RE.test(parsed.pathname) ? parsed.pathname : null;
  } catch {
    return null;
  }
}

/** Extracts the lowercase 64-hex parent blob hash from an eligible canonical Divine media URL. */
export function extractBunnyParentHash(url: string | undefined): string | null {
  const path = extractBunnyCanonicalPath(url);
  return path ? path.slice(1, 65) : null;
}

/** True when a URL targets the public Bunny playback host. */
export function isBunnyPlaybackUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === BUNNY_PLAYBACK_HOST;
  } catch {
    return false;
  }
}

/**
 * Validates a `/api/bunny-playback/<parent>` JSON payload.
 * Rejects the whole payload (fail-closed to canonical) if any field or path
 * deviates from the exact same-parent allowlist.
 */
export function parseBunnyPlaybackSelection(parent: string, body: unknown): ReadonlySet<string> {
  if (!LOWERCASE_HEX_HASH_RE.test(parent)) return EMPTY_BUNNY_PATHS;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return EMPTY_BUNNY_PATHS;

  const record = body as Record<string, unknown>;
  if (record.version !== 1 || record.host !== BUNNY_PLAYBACK_HOST || !Array.isArray(record.paths)) {
    return EMPTY_BUNNY_PATHS;
  }
  if (record.paths.length > 4) return EMPTY_BUNNY_PATHS;

  const allowed = new Set([
    `/${parent}`,
    `/${parent}/720p.mp4`,
    `/${parent}/480p.mp4`,
    `/${parent}/hls/master.m3u8`,
  ]);

  const validated = new Set<string>();
  for (const item of record.paths) {
    if (typeof item !== 'string' || !allowed.has(item)) {
      return EMPTY_BUNNY_PATHS;
    }
    validated.add(item);
  }
  return validated.size === 0 ? EMPTY_BUNNY_PATHS : validated;
}

/**
 * Prepends each server-approved Bunny equivalent right before its canonical
 * media.divine.video URL so playback errors automatically fall back to canonical.
 */
export function applyBunnyPlaybackSelection(
  urls: readonly string[],
  selectedPaths: ReadonlySet<string>,
): string[] {
  if (selectedPaths.size === 0) return [...urls];

  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (url: string) => {
    if (!seen.has(url)) {
      seen.add(url);
      ordered.push(url);
    }
  };

  for (const url of urls) {
    const canonicalPath = extractBunnyCanonicalPath(url);
    if (canonicalPath && selectedPaths.has(canonicalPath)) {
      pushUnique(`${BUNNY_PLAYBACK_ORIGIN}${canonicalPath}`);
    }
    pushUnique(url);
  }
  return ordered;
}

/** Rewrites an eligible canonical HLS master URL to Bunny when selected. */
export function applyBunnyHlsUrl(
  hlsUrl: string | undefined,
  selectedPaths: ReadonlySet<string>,
): string | undefined {
  if (!hlsUrl || selectedPaths.size === 0) return hlsUrl;
  const canonicalPath = extractBunnyCanonicalPath(hlsUrl);
  if (canonicalPath && selectedPaths.has(canonicalPath)) {
    return `${BUNNY_PLAYBACK_ORIGIN}${canonicalPath}`;
  }
  return hlsUrl;
}

/** Reads an unexpired selection from the in-memory cache without issuing a network request. */
export function getCachedBunnyPlaybackPaths(
  parent: string,
  now: number = Date.now(),
): ReadonlySet<string> | undefined {
  const cached = selectionCache.get(parent);
  if (!cached) return undefined;
  if (now < cached.expiresAt) return cached.paths;
  selectionCache.delete(parent);
  return undefined;
}

function storeCachedSelection(parent: string, paths: ReadonlySet<string>, now: number): void {
  if (selectionCache.has(parent)) {
    selectionCache.delete(parent);
  }
  while (selectionCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = selectionCache.keys().next().value;
    if (oldestKey === undefined) break;
    selectionCache.delete(oldestKey);
  }
  selectionCache.set(parent, {
    expiresAt: now + SELECTION_CACHE_TTL_MS,
    paths,
  });
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const contentLengthHeader = response.headers?.get?.('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) return null;
  }

  const reader = response.body?.getReader?.();
  if (reader) {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  }

  if (typeof response.text === 'function') {
    const text = await response.text();
    const byteLength = new TextEncoder().encode(text).byteLength;
    return byteLength <= maxBytes ? text : null;
  }

  return null;
}

/**
 * Fetches server-approved public Bunny equivalents for a canonical blob hash.
 * Never sends cookies or viewer credentials; fails open to canonical playback
 * on timeout, network error, redirect, non-200 response, or malformed JSON.
 */
export async function selectBunnyPlaybackPaths(
  parent: string,
  options: SelectBunnyPlaybackOptions = {},
): Promise<ReadonlySet<string>> {
  if (!isBunnyPlaybackSelectionEnabled()) return EMPTY_BUNNY_PATHS;
  if (!LOWERCASE_HEX_HASH_RE.test(parent)) return EMPTY_BUNNY_PATHS;

  const nowFn = options.now ?? Date.now;
  const now = nowFn();
  const cached = getCachedBunnyPlaybackPaths(parent, now);
  if (cached !== undefined) return cached;

  const pending = inFlightSelections.get(parent);
  if (pending) return pending;

  if (isBunnySelectionCircuitOpen(now)) {
    return EMPTY_BUNNY_PATHS;
  }

  if (inFlightSelections.size >= MAX_IN_FLIGHT_REQUESTS) {
    return EMPTY_BUNNY_PATHS;
  }

  const fetchImpl = options.fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetchImpl) return EMPTY_BUNNY_PATHS;

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let outcomeRecorded = false;
  const recordFailureOnce = () => {
    if (!outcomeRecorded) {
      outcomeRecorded = true;
      recordLookupFailure(nowFn());
    }
  };
  const recordSuccessOnce = () => {
    if (!outcomeRecorded) {
      outcomeRecorded = true;
      recordLookupSuccess();
    }
  };

  const fetchAndParse = (async (): Promise<ReadonlySet<string>> => {
    try {
      const response = await fetchImpl(`${CANONICAL_MEDIA_ORIGIN}/api/bunny-playback/${parent}`, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });

      if (response.status !== 200) {
        if (response.status >= 500) {
          recordFailureOnce();
        }
        return EMPTY_BUNNY_PATHS;
      }

      const text = await readBoundedText(response, MAX_RESPONSE_BYTES);
      if (text === null) {
        recordFailureOnce();
        return EMPTY_BUNNY_PATHS;
      }

      const parsed: unknown = JSON.parse(text);
      const selected = parseBunnyPlaybackSelection(parent, parsed);
      recordSuccessOnce();
      storeCachedSelection(parent, selected, nowFn());
      return selected;
    } catch {
      recordFailureOnce();
      return EMPTY_BUNNY_PATHS;
    }
  })();

  const timeoutPromise = new Promise<ReadonlySet<string>>((resolve) => {
    timeoutId = setTimeout(() => {
      recordFailureOnce();
      controller.abort();
      resolve(EMPTY_BUNNY_PATHS);
    }, timeoutMs);
  });

  const request = Promise.race([fetchAndParse, timeoutPromise]).finally(() => {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  });

  inFlightSelections.set(parent, request);
  try {
    return await request;
  } finally {
    inFlightSelections.delete(parent);
  }
}

/** Clears cached selections, in-flight lookups, and circuit breaker state (for unit tests). */
export function resetBunnyPlaybackSelectionCache(): void {
  selectionCache.clear();
  inFlightSelections.clear();
  consecutiveFailures = 0;
  circuitOpenUntil = 0;
}
