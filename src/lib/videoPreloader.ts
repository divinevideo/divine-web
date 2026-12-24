import { isCanonicalProgressiveOrOriginal } from '@/lib/divineMediaUrls';
import { createExpiringCache } from '@/lib/expiringCache';

const MAX_PRELOAD_BYTES = 8 * 1024 * 1024;
const PRELOAD_TIMEOUT_MS = 6500;
const MAX_WARMED_URLS = 40;

const MISSING_RETRY_MS = 10 * 60_000;
let missing = createExpiringCache<true>(MAX_WARMED_URLS);

const warmedUrls = new Set<string>();
const bufferingListeners = new Set<(buffering: boolean) => void>();

let activePlayback: { id: string; buffering: boolean } | null = null;
let inFlightController: AbortController | null = null;

interface NavigatorWithConnection extends Navigator {
  connection?: {
    saveData?: boolean;
  };
}

/** The browser's Save-Data hint: no speculative media downloads. */
export function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  return Boolean((navigator as NavigatorWithConnection).connection?.saveData);
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden;
}

function isSupportedVideoContentType(contentType: string | null): boolean {
  if (!contentType) return true;
  const mime = contentType.split(';')[0].trim().toLowerCase();
  return mime === '' || mime.startsWith('video/') || mime === 'application/octet-stream';
}

function markWarmed(url: string): void {
  if (warmedUrls.has(url)) {
    warmedUrls.delete(url);
  }
  warmedUrls.add(url);
  while (warmedUrls.size > MAX_WARMED_URLS) {
    const oldest = warmedUrls.values().next().value;
    if (oldest === undefined) break;
    warmedUrls.delete(oldest);
  }
}

export function isVideoUrlWarmed(url: string): boolean {
  return warmedUrls.has(url);
}

export function notifyActiveVideoBuffering(id: string, buffering: boolean): void {
  if (buffering && inFlightController) {
    inFlightController.abort();
    inFlightController = null;
  }
  if (activePlayback?.id === id && activePlayback.buffering === buffering) return;
  activePlayback = { id, buffering };
  bufferingListeners.forEach((listener) => listener(buffering));
}

export function canWarmAfterPlayback(id: string): boolean {
  return activePlayback?.id === id && !activePlayback.buffering;
}

export function clearActiveVideoBuffering(id: string): void {
  if (activePlayback?.id === id && activePlayback.buffering) activePlayback = null;
}

export function subscribeActiveVideoBuffering(
  listener: (buffering: boolean) => void,
): () => void {
  bufferingListeners.add(listener);
  return () => {
    bufferingListeners.delete(listener);
  };
}

export function resetVideoPreloader(): void {
  if (inFlightController) {
    inFlightController.abort();
    inFlightController = null;
  }
  warmedUrls.clear();
  missing = createExpiringCache<true>(MAX_WARMED_URLS);
  bufferingListeners.clear();
  activePlayback = null;
}

/** Consult the exact URL after the player has included alternate hosts. */
export function isMissingPreload(url: string): boolean {
  return missing.get(url) === true;
}

function shouldSkipWarm(url: string, parentSignal: AbortSignal): boolean {
  return (
    parentSignal.aborted ||
    activePlayback?.buffering ||
    (inFlightController !== null && !inFlightController.signal.aborted) ||
    isDocumentHidden() ||
    isSaveDataEnabled() ||
    warmedUrls.has(url) ||
    isMissingPreload(url) ||
    typeof fetch !== 'function'
  );
}

/** A finished video response small enough to cache (202 means still processing). */
function isWarmableResponse(response: Response): boolean {
  if (!response.ok || response.status === 202) return false;

  const contentType = response.headers?.get?.('content-type') ?? null;
  if (!isSupportedVideoContentType(contentType)) return false;

  const contentLengthHeader = response.headers?.get?.('content-length');
  const declaredLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
  return !(Number.isFinite(declaredLength) && declaredLength > MAX_PRELOAD_BYTES);
}

/** Reads the whole body within the byte budget; returns 0 when it stopped early. */
async function drainWithinBudget(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  controller: AbortController,
): Promise<number> {
  let totalBytes = 0;
  while (true) {
    if (controller.signal.aborted) {
      await reader.cancel().catch(() => {});
      return 0;
    }
    const { done, value } = await reader.read();
    if (done) return totalBytes;
    totalBytes += value?.byteLength ?? 0;
    if (totalBytes > MAX_PRELOAD_BYTES) {
      controller.abort();
      await reader.cancel().catch(() => {});
      return 0;
    }
  }
}

async function warmSingleVideoUrl(url: string, parentSignal: AbortSignal): Promise<void> {
  if (shouldSkipWarm(url, parentSignal)) return;

  const controller = new AbortController();
  inFlightController = controller;

  const onParentAbort = () => controller.abort();
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timeoutId = setTimeout(() => controller.abort(), PRELOAD_TIMEOUT_MS);

  try {
    const canonical = isCanonicalProgressiveOrOriginal(url);
    const response = await fetch(url, {
      // Revalidate stale responses before remembering another miss.
      cache: canonical ? 'default' : 'force-cache',
      mode: 'cors',
      credentials: 'same-origin',
      priority: 'low',
      signal: controller.signal,
    });

    if (!controller.signal.aborted && (response.status === 404 || response.status === 410)
      && !response.redirected && canonical) {
      missing.set(url, true, MISSING_RETRY_MS);
    }
    if (!isWarmableResponse(response)) {
      controller.abort();
      return;
    }

    const reader = response.body?.getReader?.();
    if (!reader) return;

    const totalBytes = await drainWithinBudget(reader, controller);
    if (totalBytes > 0 && !controller.signal.aborted) {
      markWarmed(url);
    }
  } catch {
    // Best-effort cache warming; playback falls back to direct network load.
  } finally {
    clearTimeout(timeoutId);
    parentSignal.removeEventListener('abort', onParentAbort);
    if (inFlightController === controller) {
      inFlightController = null;
    }
  }
}

export async function warmVideoUrls(
  urls: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  for (const url of urls) {
    if (signal.aborted || activePlayback?.buffering || isDocumentHidden() || isSaveDataEnabled()) {
      return;
    }
    await warmSingleVideoUrl(url, signal);
  }
}
