// ABOUTME: Unit tests for live edge-rendered <video> DOM handoff across React boot
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureSsrVideoHandoff,
  claimSsrVideoHandoff,
  cleanupEmptyParkingHost,
  findMatchingSsrHandoffIndex,
  peekSsrVideoHandoff,
  releaseSsrVideoHandoff,
  reparkSsrVideoElement,
} from './ssrVideoHandoff';

describe('ssrVideoHandoff', () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    releaseSsrVideoHandoff();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('parks #divine-ssr-video outside #root before React clears #root and hands off the exact DOM node', () => {
    const root = document.createElement('div');
    root.id = 'root';
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.setAttribute('data-video-id', 'video-123');
    video.src = 'https://media.divine.video/abc/480p.mp4';
    Object.defineProperty(video, 'currentTime', { value: 1.75, configurable: true });
    Object.defineProperty(video, 'paused', { value: false, configurable: true });
    root.appendChild(video);
    document.body.appendChild(root);

    const captured = captureSsrVideoHandoff(root);
    expect(captured).not.toBeNull();
    expect(captured?.element).toBe(video);
    expect(video.id).toBe('');
    expect(video.muted).toBe(true);
    expect(root.contains(video)).toBe(false);
    expect(document.body.contains(video)).toBe(true);

    // Simulating createRoot(root).render(...) wiping #root keeps the live <video> intact.
    root.innerHTML = '';
    expect(document.body.contains(video)).toBe(true);

    const claimed = claimSsrVideoHandoff(
      ['https://media.divine.video/abc/480p.mp4', 'https://media.divine.video/abc'],
      'video-123',
    );
    expect(claimed?.urlIndex).toBe(0);
    expect(claimed?.handoff.element).toBe(video);
    expect(peekSsrVideoHandoff()).toBeNull();
    expect(window.__DIVINE_SSR_VIDEO_HANDOFF__).toBeUndefined();
  });

  it('matches fallback original URL when the edge video already fell back before React mounted', () => {
    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.setAttribute('data-video-id', 'video-fallback');
    video.src = 'https://media.divine.video/abc';
    root.appendChild(video);
    document.body.appendChild(root);

    captureSsrVideoHandoff(root);

    const claimed = claimSsrVideoHandoff(
      ['https://media.divine.video/abc/480p.mp4', 'https://media.divine.video/abc'],
      'video-fallback',
    );
    expect(claimed?.urlIndex).toBe(1);
    expect(claimed?.handoff.element).toBe(video);
  });

  it('rejects handoff when data-video-id belongs to a different video', () => {
    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.setAttribute('data-video-id', 'video-A');
    video.src = 'https://media.divine.video/shared/480p.mp4';
    root.appendChild(video);
    document.body.appendChild(root);

    captureSsrVideoHandoff(root);

    expect(
      findMatchingSsrHandoffIndex(peekSsrVideoHandoff(), ['https://media.divine.video/shared/480p.mp4'], 'video-B'),
    ).toBe(-1);
    expect(
      claimSsrVideoHandoff(['https://media.divine.video/shared/480p.mp4'], 'video-B'),
    ).toBeNull();
  });

  it('ignores #divine-ssr-video when bootstrap skipped loading src (e.g. logged-in visitor)', () => {
    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.setAttribute('data-src', 'https://media.divine.video/abc/480p.mp4');
    root.appendChild(video);
    document.body.appendChild(root);

    expect(captureSsrVideoHandoff(root)).toBeNull();
    expect(peekSsrVideoHandoff()).toBeNull();
  });

  it('ignores #divine-ssr-video when it already errored so VideoPlayer runs full auth/HLS fallback', () => {
    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.src = 'https://media.divine.video/broken/480p.mp4';
    Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true });
    root.appendChild(video);
    document.body.appendChild(root);

    expect(captureSsrVideoHandoff(root)).toBeNull();
    expect(peekSsrVideoHandoff()).toBeNull();
  });

  it('disposes an unclaimed parked video after the orphan timeout', () => {
    vi.useFakeTimers();

    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.src = 'https://media.divine.video/orphan/480p.mp4';
    const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(video, 'load').mockImplementation(() => {});
    root.appendChild(video);
    document.body.appendChild(root);

    captureSsrVideoHandoff(root);
    expect(document.body.contains(video)).toBe(true);

    vi.advanceTimersByTime(1500);

    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(video.getAttribute('src')).toBeNull();
    expect(document.body.contains(video)).toBe(false);
    expect(peekSsrVideoHandoff()).toBeNull();
  });

  it('supports synchronous StrictMode re-claim via reparkSsrVideoElement and disposes on real unmount', () => {
    vi.useFakeTimers();

    const root = document.createElement('div');
    const host = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.src = 'https://media.divine.video/strict/480p.mp4';
    const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(video, 'load').mockImplementation(() => {});
    root.appendChild(video);
    document.body.appendChild(root);
    document.body.appendChild(host);

    captureSsrVideoHandoff(root);
    const firstClaim = claimSsrVideoHandoff(['https://media.divine.video/strict/480p.mp4']);
    expect(firstClaim?.handoff.element).toBe(video);
    host.appendChild(video);
    cleanupEmptyParkingHost();

    // StrictMode unmount -> immediate synchronous remount re-claims without pausing
    reparkSsrVideoElement(firstClaim!.handoff);
    const secondClaim = claimSsrVideoHandoff(['https://media.divine.video/strict/480p.mp4']);
    expect(secondClaim?.handoff.element).toBe(video);
    host.appendChild(video);
    cleanupEmptyParkingHost();
    vi.advanceTimersByTime(100);
    expect(pauseSpy).not.toHaveBeenCalled();

    // Real unmount: no synchronous re-claim -> disposed on next tick
    reparkSsrVideoElement(secondClaim!.handoff);
    vi.advanceTimersByTime(1);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(document.body.contains(video)).toBe(false);
  });

  it('disposes an errored video immediately in reparkSsrVideoElement instead of re-publishing it', () => {
    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.src = 'https://media.divine.video/failed-later/480p.mp4';
    root.appendChild(video);
    document.body.appendChild(root);

    captureSsrVideoHandoff(root);
    const claimed = claimSsrVideoHandoff(['https://media.divine.video/failed-later/480p.mp4']);
    expect(claimed?.handoff.element).toBe(video);

    Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true });
    reparkSsrVideoElement(claimed!.handoff);

    expect(peekSsrVideoHandoff()).toBeNull();
    expect(window.__DIVINE_SSR_VIDEO_HANDOFF__).toBeUndefined();
    expect(document.body.contains(video)).toBe(false);
  });

  it('rejects and disposes a parked video that errors between capture and claim', () => {
    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.src = 'https://media.divine.video/failed-while-parked/480p.mp4';
    root.appendChild(video);
    document.body.appendChild(root);

    captureSsrVideoHandoff(root);
    Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true });

    expect(claimSsrVideoHandoff(['https://media.divine.video/failed-while-parked/480p.mp4'])).toBeNull();
    expect(peekSsrVideoHandoff()).toBeNull();
    expect(window.__DIVINE_SSR_VIDEO_HANDOFF__).toBeUndefined();
    expect(document.body.contains(video)).toBe(false);
  });

  it('captures paused state before reparking moves the element (so appendChild pauses do not clobber paused=false)', () => {
    const root = document.createElement('div');
    const host = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.src = 'https://media.divine.video/repark-paused/480p.mp4';
    let isPaused = false;
    Object.defineProperty(video, 'paused', { get: () => isPaused, configurable: true });
    root.appendChild(video);
    document.body.appendChild(root);
    document.body.appendChild(host);

    captureSsrVideoHandoff(root);
    const claimed = claimSsrVideoHandoff(['https://media.divine.video/repark-paused/480p.mp4']);
    host.appendChild(video);
    cleanupEmptyParkingHost();

    // Simulate appendChild pausing the video as soon as it is moved into the parking host
    const origAppend = Element.prototype.appendChild;
    const appendSpy = vi.spyOn(Element.prototype, 'appendChild').mockImplementation(function <T extends Node>(this: Element, child: T): T {
      if (child === (video as unknown as Node)) {
        isPaused = true;
      }
      return origAppend.call(this, child) as T;
    });

    try {
      reparkSsrVideoElement(claimed!.handoff);
      expect(peekSsrVideoHandoff()?.paused).toBe(false);
    } finally {
      appendSpy.mockRestore();
    }
  });

  it('disposes the parked <video> and parking host on metadata-only claim ({ disposeElement: true })', () => {
    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.setAttribute('data-video-id', 'video-meta-only');
    video.src = 'https://media.divine.video/meta-only/720p.mp4';
    let time = 1.25;
    Object.defineProperty(video, 'currentTime', { get: () => time, configurable: true });
    Object.defineProperty(video, 'paused', { value: false, configurable: true });
    const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(video, 'load').mockImplementation(() => {});
    root.appendChild(video);
    document.body.appendChild(root);

    captureSsrVideoHandoff(root);
    // Simulate playback advancing while parked before the fallback player claims metadata
    time = 2.4;

    const claimed = claimSsrVideoHandoff(
      ['https://media.divine.video/meta-only/720p.mp4'],
      'video-meta-only',
      { disposeElement: true },
    );

    expect(claimed).not.toBeNull();
    expect(claimed?.handoff.currentTime).toBe(2.4);
    expect(claimed?.handoff.element).toBeUndefined();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(video.getAttribute('src')).toBeNull();
    expect(document.body.contains(video)).toBe(false);
    expect(document.querySelector('[data-divine-ssr-video-park="true"]')).toBeNull();
    expect(peekSsrVideoHandoff()).toBeNull();
  });
});
