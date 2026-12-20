// ABOUTME: Preserves and hands off a live edge-rendered <video> element across React boot
// ABOUTME: Parks #divine-ssr-video outside #root before createRoot wipes it so VideoPlayer adopts it without restarting playback

import type { DivineSsrVideoHandoffMetadata } from '@/types/window';

export interface SsrVideoHandoff extends DivineSsrVideoHandoffMetadata {
  element?: HTMLVideoElement;
  unmutedBeforeHandoff?: boolean;
}

const ORPHAN_CLEANUP_MS = 15000;
const PARKING_HOST_ATTR = 'data-divine-ssr-video-park';
const HIDDEN_PARKING_CSS =
  'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;';

type ElementWithMoveBefore = Element & {
  moveBefore?: (node: Node, child: Node | null) => void;
};

interface ParkingRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

let activeHandoff: SsrVideoHandoff | null = null;
let orphanCleanupTimer: ReturnType<typeof setTimeout> | null = null;
let parkingHost: HTMLDivElement | null = null;
let pendingRouteLoads = 0;
let cleanupParkedResumeListener: (() => void) | null = null;

function clearOrphanTimer(): void {
  if (orphanCleanupTimer !== null) {
    clearTimeout(orphanCleanupTimer);
    orphanCleanupTimer = null;
  }
}

function clearParkedResumeListener(): void {
  if (cleanupParkedResumeListener) {
    const cleanup = cleanupParkedResumeListener;
    cleanupParkedResumeListener = null;
    cleanup();
  }
}

function tryResumeParkedVideo(video: HTMLVideoElement): void {
  if (activeHandoff?.element !== video || video.error) return;
  video.muted = true;
  try {
    const attempt = video.play?.();
    if (attempt && typeof attempt.catch === 'function') {
      attempt.catch(() => {
        // Ignore playback refusal while parked; VideoPlayer handles recovery on adoption.
      });
    }
  } catch {
    // Ignore synchronous play() refusal / jsdom media errors.
  }
}

function applyParkingHostStyle(host: HTMLDivElement, rect?: ParkingRect | null): void {
  if (rect && rect.width > 0 && rect.height > 0) {
    host.removeAttribute('aria-hidden');
    host.style.cssText =
      `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;overflow:hidden;pointer-events:none;z-index:40;`;
    return;
  }
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = HIDDEN_PARKING_CSS;
}

function getOrCreateParkingHost(rect?: ParkingRect | null): HTMLDivElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  if (parkingHost && parkingHost.isConnected) {
    applyParkingHostStyle(parkingHost, rect);
    return parkingHost;
  }

  const host = document.createElement('div');
  host.setAttribute(PARKING_HOST_ATTR, 'true');
  applyParkingHostStyle(host, rect);
  document.body.appendChild(host);
  parkingHost = host;
  return host;
}

export function isSsrVideoAdoptablePath(pathname: string): boolean {
  if (pathname === '/' || pathname === '/discovery' || pathname === '/discovery/') return true;
  // Only routes that actually mount DiscoveryPage or VideoPage in AppRouter
  // can adopt #divine-ssr-video (allowing the optional trailing slash matched
  // by Fastly and React Router). /index.html matches /:nip19 -> NotFound and
  // must release immediately rather than holding a parked overlay over 404.
  if (/^\/discovery\/[^/]+(?:\/play)?\/?$/.test(pathname)) return true;
  if (/^\/video\/[^/]+\/?$/.test(pathname)) return true;
  return false;
}

/**
 * Pause fallback orphan disposal while a lazy route chunk (such as VideoPage)
 * is still downloading. Calling the returned cleanup ends the hold and arms
 * safety cleanup if the handoff is still unclaimed.
 */
export function beginSsrRoutePending(): () => void {
  pendingRouteLoads += 1;
  clearOrphanTimer();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    pendingRouteLoads = Math.max(0, pendingRouteLoads - 1);
    if (pendingRouteLoads === 0 && activeHandoff) {
      scheduleOrphanCleanup(ORPHAN_CLEANUP_MS);
    }
  };
}

export function cleanupEmptyParkingHost(): void {
  if (parkingHost && parkingHost.childNodes.length === 0) {
    parkingHost.remove();
    parkingHost = null;
  }
}

export function moveDomNode(parent: Element, node: Node): void {
  const modernParent = parent as ElementWithMoveBefore;
  if (typeof modernParent.moveBefore === 'function' && node.isConnected && parent.isConnected) {
    try {
      modernParent.moveBefore(node, null);
      return;
    } catch {
      // Fall back to standard appendChild if moveBefore is rejected for this tree state.
    }
  }
  parent.appendChild(node);
}

function disposeVideoElement(video: HTMLVideoElement): void {
  try {
    video.pause();
    video.removeAttribute('src');
    video.load();
  } catch {
    // Ignore jsdom / media teardown errors.
  }
  video.remove();
  cleanupEmptyParkingHost();
}

function resolveHandoffSrc(handoff: SsrVideoHandoff): string {
  const el = handoff.element;
  if (el) {
    return el.currentSrc || el.src || handoff.src;
  }
  return handoff.src;
}

function scheduleOrphanCleanup(delayMs: number, options?: { force?: boolean }): void {
  clearOrphanTimer();
  if (!options?.force && pendingRouteLoads > 0) return;
  orphanCleanupTimer = setTimeout(() => {
    orphanCleanupTimer = null;
    releaseSsrVideoHandoff();
  }, delayMs);
}

export function captureSsrVideoHandoff(rootEl: HTMLElement): SsrVideoHandoff | null {
  releaseSsrVideoHandoff();

  const ssrVideo = rootEl.querySelector<HTMLVideoElement>('#divine-ssr-video');
  if (!ssrVideo || ssrVideo.error) return null;

  const src = ssrVideo.currentSrc || ssrVideo.src;
  if (!src) return null;

  const videoId = ssrVideo.getAttribute('data-video-id') || undefined;
  const currentTime = Number.isFinite(ssrVideo.currentTime) ? ssrVideo.currentTime : 0;
  const paused = ssrVideo.paused;
  const unmutedBeforeHandoff = ssrVideo.muted === false;
  const rawRect = typeof ssrVideo.getBoundingClientRect === 'function'
    ? ssrVideo.getBoundingClientRect()
    : null;
  const visibleRect: ParkingRect | null =
    rawRect && rawRect.width > 0 && rawRect.height > 0
      ? { left: rawRect.left, top: rawRect.top, width: rawRect.width, height: rawRect.height }
      : null;

  ssrVideo.removeAttribute('id');
  // Keep parked video muted until a VideoPlayer adopts it so an unmatched or
  // declined route can never play unexpected audio.
  ssrVideo.muted = true;

  const host = getOrCreateParkingHost(visibleRect);
  if (host) {
    moveDomNode(host, ssrVideo);
  }

  const metadata: DivineSsrVideoHandoffMetadata = {
    src,
    ...(videoId ? { videoId } : {}),
    currentTime,
    paused,
  };

  activeHandoff = {
    ...metadata,
    element: host ? ssrVideo : undefined,
    unmutedBeforeHandoff,
  };

  if (typeof window !== 'undefined') {
    window.__DIVINE_SSR_VIDEO_HANDOFF__ = metadata;
  }

  if (host && !paused) {
    if (ssrVideo.paused) {
      // Browsers without moveBefore (e.g. Safari/Firefox) synchronously pause
      // <video> on appendChild reparenting; resume muted while still parked so
      // playback continues during a lazy route download.
      tryResumeParkedVideo(ssrVideo);
    } else {
      // Some engines dispatch the reparenting pause asynchronously; listen once
      // while parked and detach immediately on adoption or disposal.
      const onParkedPause = () => {
        clearParkedResumeListener();
        if (activeHandoff?.element === ssrVideo && ssrVideo.paused) {
          tryResumeParkedVideo(ssrVideo);
        }
      };
      ssrVideo.addEventListener('pause', onParkedPause, { once: true });
      cleanupParkedResumeListener = () => {
        ssrVideo.removeEventListener('pause', onParkedPause);
      };
    }
  }

  scheduleOrphanCleanup(ORPHAN_CLEANUP_MS);
  return activeHandoff;
}

export function peekSsrVideoHandoff(): SsrVideoHandoff | null {
  if (activeHandoff) {
    if (activeHandoff.element?.error) {
      releaseSsrVideoHandoff();
      return null;
    }
    return {
      ...activeHandoff,
      src: resolveHandoffSrc(activeHandoff),
    };
  }
  if (typeof window !== 'undefined' && window.__DIVINE_SSR_VIDEO_HANDOFF__?.src) {
    return { ...window.__DIVINE_SSR_VIDEO_HANDOFF__ };
  }
  return null;
}

export function findMatchingSsrHandoffIndex(
  handoff: SsrVideoHandoff | null,
  candidateUrls: readonly string[],
  videoId?: string,
): number {
  if (!handoff) return -1;
  if (handoff.videoId && videoId && handoff.videoId !== videoId) return -1;
  const liveSrc = resolveHandoffSrc(handoff);
  if (!liveSrc) return -1;
  return candidateUrls.indexOf(liveSrc);
}

export function claimSsrVideoHandoff(
  candidateUrls: readonly string[],
  videoId?: string,
  options?: { disposeElement?: boolean },
): { handoff: SsrVideoHandoff; urlIndex: number } | null {
  const candidate = peekSsrVideoHandoff();
  const urlIndex = findMatchingSsrHandoffIndex(candidate, candidateUrls, videoId);
  if (!candidate || urlIndex < 0) return null;

  clearOrphanTimer();
  clearParkedResumeListener();
  const liveCurrentTime = candidate.element && Number.isFinite(candidate.element.currentTime)
    ? candidate.element.currentTime
    : candidate.currentTime;
  const claimed: SsrVideoHandoff = {
    ...candidate,
    src: resolveHandoffSrc(candidate),
    currentTime: liveCurrentTime,
  };
  activeHandoff = null;
  if (typeof window !== 'undefined') {
    delete window.__DIVINE_SSR_VIDEO_HANDOFF__;
  }
  if (options?.disposeElement && claimed.element) {
    disposeVideoElement(claimed.element);
    delete claimed.element;
  }
  return { handoff: claimed, urlIndex };
}

export function reparkSsrVideoElement(handoff: SsrVideoHandoff): void {
  clearParkedResumeListener();
  if (!handoff.element) return;
  const liveSrc = resolveHandoffSrc(handoff);
  if (handoff.element.error || liveSrc.startsWith('blob:')) {
    disposeVideoElement(handoff.element);
    return;
  }
  const host = getOrCreateParkingHost();
  if (!host) {
    disposeVideoElement(handoff.element);
    return;
  }

  const unmutedBeforeRepark = handoff.element.muted === false;
  const pausedBeforeRepark = handoff.element.paused;
  const currentTimeBeforeRepark = Number.isFinite(handoff.element.currentTime)
    ? handoff.element.currentTime
    : handoff.currentTime;
  // Mute immediately while parked so real unmounts never emit offscreen audio.
  handoff.element.muted = true;
  moveDomNode(host, handoff.element);
  activeHandoff = {
    ...handoff,
    src: liveSrc,
    currentTime: currentTimeBeforeRepark,
    paused: pausedBeforeRepark,
    unmutedBeforeHandoff: unmutedBeforeRepark,
  };
  if (typeof window !== 'undefined') {
    window.__DIVINE_SSR_VIDEO_HANDOFF__ = {
      src: activeHandoff.src,
      ...(activeHandoff.videoId ? { videoId: activeHandoff.videoId } : {}),
      currentTime: activeHandoff.currentTime,
      paused: activeHandoff.paused,
    };
  }
  // Dispose on the next turn if nothing re-claims synchronously (e.g. StrictMode remount).
  scheduleOrphanCleanup(0, { force: true });
}

export function releaseSsrVideoHandoff(): void {
  clearOrphanTimer();
  clearParkedResumeListener();
  const current = activeHandoff;
  activeHandoff = null;
  if (typeof window !== 'undefined') {
    delete window.__DIVINE_SSR_VIDEO_HANDOFF__;
  }
  if (current?.element) {
    disposeVideoElement(current.element);
  } else {
    cleanupEmptyParkingHost();
  }
}
