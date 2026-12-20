// ABOUTME: Unit tests for live edge-rendered <video> DOM handoff across React boot
import React, { Suspense, lazy, useLayoutEffect, useRef } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { SsrVideoHandoffFallback, SsrVideoHandoffWatcher } from '@/components/SsrVideoHandoffFallback';
import { usePageContentReady } from '@/hooks/usePageContentReady';
import {
  beginSsrRoutePending,
  captureSsrVideoHandoff,
  claimSsrVideoHandoff,
  cleanupEmptyParkingHost,
  findMatchingSsrHandoffIndex,
  isSsrVideoAdoptablePath,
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

  it('disposes an unclaimed parked video after the fallback safety timeout', () => {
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

    // Still alive at 1.5s while routes may still be booting
    vi.advanceTimersByTime(1500);
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(peekSsrVideoHandoff()).not.toBeNull();

    vi.advanceTimersByTime(13500);

    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(video.getAttribute('src')).toBeNull();
    expect(document.body.contains(video)).toBe(false);
    expect(peekSsrVideoHandoff()).toBeNull();
  });

  it('keeps a parked clip visible and alive across a delayed lazy route download (>1.5s) until adopted or declined', () => {
    vi.useFakeTimers();

    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.setAttribute('data-video-id', 'video-lazy');
    video.src = 'https://media.divine.video/lazy/720p.mp4';
    video.getBoundingClientRect = () => ({
      left: 120,
      top: 84,
      width: 360,
      height: 640,
      right: 480,
      bottom: 724,
      x: 120,
      y: 84,
      toJSON: () => ({}),
    });
    const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {});
    root.appendChild(video);
    document.body.appendChild(root);

    captureSsrVideoHandoff(root);
    const parkHost = document.querySelector<HTMLDivElement>('[data-divine-ssr-video-park="true"]');
    expect(parkHost).not.toBeNull();
    // Stays visible in the clip's captured viewport box while the lazy route downloads
    expect(parkHost?.style.left).toBe('120px');
    expect(parkHost?.style.top).toBe('84px');
    expect(parkHost?.style.width).toBe('360px');
    expect(parkHost?.style.height).toBe('640px');
    expect(parkHost?.style.opacity).not.toBe('0');

    // Simulate React <Suspense> fallback holding while VideoPage chunk downloads for 20s
    const endPending = beginSsrRoutePending();
    vi.advanceTimersByTime(20000);

    expect(pauseSpy).not.toHaveBeenCalled();
    expect(document.body.contains(video)).toBe(true);
    expect(peekSsrVideoHandoff()?.element).toBe(video);

    // Lazy route finishes downloading and adopts the exact live element
    endPending();
    const claimed = claimSsrVideoHandoff(['https://media.divine.video/lazy/720p.mp4'], 'video-lazy');
    expect(claimed?.handoff.element).toBe(video);
    expect(pauseSpy).not.toHaveBeenCalled();
  });

  it('classifies adoptable SSR video routes vs routes that should immediately release parked clips', () => {
    expect(isSsrVideoAdoptablePath('/')).toBe(true);
    expect(isSsrVideoAdoptablePath('/discovery')).toBe(true);
    expect(isSsrVideoAdoptablePath('/discovery/')).toBe(true);
    expect(isSsrVideoAdoptablePath('/discovery/classics')).toBe(true);
    expect(isSsrVideoAdoptablePath('/discovery/classics/')).toBe(true);
    expect(isSsrVideoAdoptablePath('/discovery/classics/play')).toBe(true);
    expect(isSsrVideoAdoptablePath('/discovery/classics/play/')).toBe(true);
    expect(isSsrVideoAdoptablePath('/video/abc123')).toBe(true);
    expect(isSsrVideoAdoptablePath('/video/example/')).toBe(true);

    expect(isSsrVideoAdoptablePath('/index.html')).toBe(false);
    expect(isSsrVideoAdoptablePath('/discovery/a/b/c')).toBe(false);
    expect(isSsrVideoAdoptablePath('/video/a/b')).toBe(false);
    expect(isSsrVideoAdoptablePath('/video/a/b/')).toBe(false);
    expect(isSsrVideoAdoptablePath('/home')).toBe(false);
    expect(isSsrVideoAdoptablePath('/search')).toBe(false);
    expect(isSsrVideoAdoptablePath('/profile/npub1abc')).toBe(false);
    expect(isSsrVideoAdoptablePath('/v/hBFP5LFKUOU')).toBe(false);
  });

  it('releases the parked overlay immediately on a real routed /index.html path instead of covering NotFound for 15s', () => {
    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.src = 'https://media.divine.video/index-html/480p.mp4';
    video.getBoundingClientRect = () => ({
      left: 100, top: 80, width: 360, height: 360, right: 460, bottom: 440, x: 100, y: 80, toJSON: () => ({}),
    });
    const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {});
    root.appendChild(video);
    document.body.appendChild(root);

    captureSsrVideoHandoff(root);
    expect(document.querySelector('[data-divine-ssr-video-park="true"]')).not.toBeNull();

    const { unmount } = render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/index.html'] },
        React.createElement(SsrVideoHandoffWatcher),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/:nip19',
            element: React.createElement('div', null, '404 - Page Not Found'),
          }),
        ),
      ),
    );

    expect(screen.getByText('404 - Page Not Found')).toBeTruthy();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(document.body.contains(video)).toBe(false);
    expect(document.querySelector('[data-divine-ssr-video-park="true"]')).toBeNull();
    expect(peekSsrVideoHandoff()).toBeNull();
    unmount();
  });

  it('survives a 20s delayed React.lazy route across nested AppRouter + AppLayout Suspense boundaries and disposes immediately on route decline or ErrorBoundary catch', async () => {
    vi.useFakeTimers();

    const root = document.createElement('div');
    const video = document.createElement('video');
    video.id = 'divine-ssr-video';
    video.setAttribute('data-video-id', 'video-suspense');
    video.src = 'https://media.divine.video/suspense/720p.mp4';
    Object.defineProperty(video, 'currentTime', { value: 2.75, writable: true, configurable: true });
    const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {});
    root.appendChild(video);
    document.body.appendChild(root);

    captureSsrVideoHandoff(root);

    let resolveLazy!: (mod: { default: React.ComponentType }) => void;
    const LazyVideoRoute = lazy(
      () => new Promise<{ default: React.ComponentType }>((resolve) => {
        resolveLazy = resolve;
      }),
    );

    let adoptedNode: HTMLVideoElement | null = null;
    let adoptedTime = 0;
    const AdopterRoute: React.FC = () => {
      const hostRef = useRef<HTMLDivElement | null>(null);
      useLayoutEffect(() => {
        const claimed = claimSsrVideoHandoff(
          ['https://media.divine.video/suspense/720p.mp4'],
          'video-suspense',
        );
        if (claimed?.handoff.element && hostRef.current) {
          adoptedNode = claimed.handoff.element;
          adoptedTime = claimed.handoff.currentTime;
          hostRef.current.appendChild(claimed.handoff.element);
          cleanupEmptyParkingHost();
        }
      }, []);
      usePageContentReady('ready');
      return React.createElement('div', { ref: hostRef, 'data-testid': 'adopted-slot' });
    };

    // Mirrors AppRouter (with SsrVideoHandoffWatcher on a trailing-slash /video/example/ URL)
    // wrapping AppLayout inner Suspense around Outlet
    const { unmount } = render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/video/example/'] },
        React.createElement(SsrVideoHandoffWatcher),
        React.createElement(
          Suspense,
          { fallback: React.createElement(SsrVideoHandoffFallback) },
          React.createElement(
            'div',
            { 'data-testid': 'app-layout-shell' },
            React.createElement(
              Suspense,
              { fallback: React.createElement(SsrVideoHandoffFallback) },
              React.createElement(
                Routes,
                null,
                React.createElement(Route, {
                  path: '/video/:id',
                  element: React.createElement(LazyVideoRoute),
                }),
              ),
            ),
          ),
        ),
      ),
    );

    // Advance 20s (past the 15s fallback timer) while inner AppLayout Suspense holds the lazy chunk
    await act(async () => {
      vi.advanceTimersByTime(20000);
    });
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(document.body.contains(video)).toBe(true);
    expect(peekSsrVideoHandoff()?.element).toBe(video);

    // Resolve the lazy route -> adopts live video with nonzero playback position preserved
    await act(async () => {
      resolveLazy({ default: AdopterRoute });
      await Promise.resolve();
    });
    expect(adoptedNode).toBe(video);
    expect(adoptedTime).toBe(2.75);
    expect(video.currentTime).toBe(2.75);
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(document.querySelector('[data-divine-ssr-video-park="true"]')).toBeNull();
    unmount();

    // Verify a route that settles with usePageContentReady without adopting disposes immediately
    const root2 = document.createElement('div');
    const declinedVideo = document.createElement('video');
    declinedVideo.id = 'divine-ssr-video';
    declinedVideo.src = 'https://media.divine.video/declined/720p.mp4';
    const declinedPauseSpy = vi.spyOn(declinedVideo, 'pause').mockImplementation(() => {});
    root2.appendChild(declinedVideo);
    document.body.appendChild(root2);

    captureSsrVideoHandoff(root2);
    const DecliningRoute: React.FC = () => {
      usePageContentReady('empty');
      return null;
    };
    const { unmount: unmountDeclined } = render(React.createElement(DecliningRoute));
    expect(declinedPauseSpy).toHaveBeenCalledTimes(1);
    expect(document.body.contains(declinedVideo)).toBe(false);
    expect(peekSsrVideoHandoff()).toBeNull();
    unmountDeclined();

    // Verify a rejected offline lazy route caught by ErrorBoundary disposes the parked host immediately (no 15s ghost overlay)
    const root3 = document.createElement('div');
    const failedVideo = document.createElement('video');
    failedVideo.id = 'divine-ssr-video';
    failedVideo.src = 'https://media.divine.video/offline/720p.mp4';
    failedVideo.getBoundingClientRect = () => ({
      left: 50, top: 50, width: 320, height: 568, right: 370, bottom: 618, x: 50, y: 50, toJSON: () => ({}),
    });
    const failedPauseSpy = vi.spyOn(failedVideo, 'pause').mockImplementation(() => {});
    root3.appendChild(failedVideo);
    document.body.appendChild(root3);

    captureSsrVideoHandoff(root3);
    expect(document.querySelector('[data-divine-ssr-video-park="true"]')).not.toBeNull();

    let rejectLazy!: (err: Error) => void;
    const OfflineLazyRoute = lazy(
      () => new Promise<{ default: React.ComponentType }>((_, reject) => {
        rejectLazy = reject;
      }),
    );
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount: unmountError } = render(
      React.createElement(
        ErrorBoundary,
        null,
        React.createElement(
          Suspense,
          { fallback: React.createElement(SsrVideoHandoffFallback) },
          React.createElement(OfflineLazyRoute),
        ),
      ),
    );

    await act(async () => {
      rejectLazy(new Error('Offline chunk failure'));
      await Promise.resolve();
    });

    // ErrorBoundary retry UI is visible and parked host/video were disposed immediately (without waiting 15s)
    expect(screen.getByText('Something went wrong')).toBeTruthy();
    expect(failedPauseSpy).toHaveBeenCalledTimes(1);
    expect(document.body.contains(failedVideo)).toBe(false);
    expect(document.querySelector('[data-divine-ssr-video-park="true"]')).toBeNull();
    expect(peekSsrVideoHandoff()).toBeNull();
    consoleErrorSpy.mockRestore();
    unmountError();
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

  it('resumes a previously playing parked clip muted before a lazy route resolves when appendChild pauses synchronously or asynchronously, catches refusals, keeps paused clips paused, and removes listeners on adoption/disposal', async () => {
    vi.useFakeTimers();

    // 1. Synchronous pause during appendChild while lazy route is still downloading
    const rootSync = document.createElement('div');
    const syncVideo = document.createElement('video');
    syncVideo.id = 'divine-ssr-video';
    syncVideo.setAttribute('data-video-id', 'video-sync-pause');
    syncVideo.src = 'https://media.divine.video/sync-pause/720p.mp4';
    syncVideo.muted = false;
    let syncPaused = false;
    Object.defineProperty(syncVideo, 'paused', { get: () => syncPaused, configurable: true });
    let syncPlayCalls = 0;
    let mutedWhenPlayCalled: boolean | null = null;
    syncVideo.play = () => {
      syncPlayCalls += 1;
      mutedWhenPlayCalled = syncVideo.muted;
      syncPaused = false;
      // Reject to prove refusal while parked is caught without unhandled rejection
      return Promise.reject(new DOMException('Blocked', 'NotAllowedError'));
    };
    rootSync.appendChild(syncVideo);
    document.body.appendChild(rootSync);

    const origAppend = Element.prototype.appendChild;
    const appendSpy = vi.spyOn(Element.prototype, 'appendChild').mockImplementation(function <T extends Node>(this: Element, child: T): T {
      if (child === (syncVideo as unknown as Node)) {
        syncPaused = true;
      }
      return origAppend.call(this, child) as T;
    });

    let resolveSyncLazy!: (mod: { default: React.ComponentType }) => void;
    const SyncLazyRoute = lazy(
      () => new Promise<{ default: React.ComponentType }>((resolve) => {
        resolveSyncLazy = resolve;
      }),
    );

    try {
      captureSsrVideoHandoff(rootSync);
    } finally {
      appendSpy.mockRestore();
    }

    const { unmount: unmountSync } = render(
      React.createElement(
        Suspense,
        { fallback: React.createElement(SsrVideoHandoffFallback) },
        React.createElement(SyncLazyRoute),
      ),
    );

    // Resumed muted while still parked BEFORE lazy import resolves
    await act(async () => {
      await Promise.resolve();
    });
    expect(syncPlayCalls).toBe(1);
    expect(mutedWhenPlayCalled).toBe(true);

    // Resolve and claim -> no lingering pause listener
    const claimedSync = claimSsrVideoHandoff(
      ['https://media.divine.video/sync-pause/720p.mp4'],
      'video-sync-pause',
    );
    expect(claimedSync?.handoff.element).toBe(syncVideo);
    syncPaused = true;
    syncVideo.dispatchEvent(new Event('pause'));
    expect(syncPlayCalls).toBe(1);

    await act(async () => {
      resolveSyncLazy({ default: () => null });
      await Promise.resolve();
    });
    unmountSync();

    // 2. Asynchronous pause fired after appendChild while lazy route is still downloading
    const rootAsync = document.createElement('div');
    const asyncVideo = document.createElement('video');
    asyncVideo.id = 'divine-ssr-video';
    asyncVideo.setAttribute('data-video-id', 'video-async-pause');
    asyncVideo.src = 'https://media.divine.video/async-pause/720p.mp4';
    asyncVideo.muted = false;
    let asyncPaused = false;
    Object.defineProperty(asyncVideo, 'paused', { get: () => asyncPaused, configurable: true });
    let asyncPlayCalls = 0;
    let asyncMutedWhenPlayed: boolean | null = null;
    asyncVideo.play = () => {
      asyncPlayCalls += 1;
      asyncMutedWhenPlayed = asyncVideo.muted;
      asyncPaused = false;
      return Promise.resolve();
    };
    rootAsync.appendChild(asyncVideo);
    document.body.appendChild(rootAsync);

    captureSsrVideoHandoff(rootAsync);

    let resolveAsyncLazy!: (mod: { default: React.ComponentType }) => void;
    const AsyncLazyRoute = lazy(
      () => new Promise<{ default: React.ComponentType }>((resolve) => {
        resolveAsyncLazy = resolve;
      }),
    );
    const { unmount: unmountAsync } = render(
      React.createElement(
        Suspense,
        { fallback: React.createElement(SsrVideoHandoffFallback) },
        React.createElement(AsyncLazyRoute),
      ),
    );

    expect(asyncPlayCalls).toBe(0);
    // Browser asynchronously pauses the reparented clip before lazy import resolves
    asyncPaused = true;
    asyncVideo.dispatchEvent(new Event('pause'));
    expect(asyncPlayCalls).toBe(1);
    expect(asyncMutedWhenPlayed).toBe(true);

    // Adoption removes listener; subsequent user pause must not trigger parked resume
    claimSsrVideoHandoff(['https://media.divine.video/async-pause/720p.mp4'], 'video-async-pause');
    asyncPaused = true;
    asyncVideo.dispatchEvent(new Event('pause'));
    expect(asyncPlayCalls).toBe(1);

    await act(async () => {
      resolveAsyncLazy({ default: () => null });
      await Promise.resolve();
    });
    unmountAsync();

    // 3. Previously paused clip stays paused and never calls play() while parked
    const rootPaused = document.createElement('div');
    const pausedVideo = document.createElement('video');
    pausedVideo.id = 'divine-ssr-video';
    pausedVideo.src = 'https://media.divine.video/already-paused/720p.mp4';
    Object.defineProperty(pausedVideo, 'paused', { value: true, configurable: true });
    const pausedPlaySpy = vi.fn(() => Promise.resolve());
    pausedVideo.play = pausedPlaySpy;
    rootPaused.appendChild(pausedVideo);
    document.body.appendChild(rootPaused);

    captureSsrVideoHandoff(rootPaused);
    pausedVideo.dispatchEvent(new Event('pause'));
    expect(pausedPlaySpy).not.toHaveBeenCalled();

    // 4. Disposal detaches async pause listener before pausing/tearing down
    const rootDispose = document.createElement('div');
    const disposeVideo = document.createElement('video');
    disposeVideo.id = 'divine-ssr-video';
    disposeVideo.src = 'https://media.divine.video/dispose-listener/720p.mp4';
    let disposePaused = false;
    Object.defineProperty(disposeVideo, 'paused', { get: () => disposePaused, configurable: true });
    const disposePlaySpy = vi.fn(() => Promise.resolve());
    disposeVideo.play = disposePlaySpy;
    disposeVideo.pause = () => {
      disposePaused = true;
      disposeVideo.dispatchEvent(new Event('pause'));
    };
    rootDispose.appendChild(disposeVideo);
    document.body.appendChild(rootDispose);

    captureSsrVideoHandoff(rootDispose);
    releaseSsrVideoHandoff();
    expect(disposePlaySpy).not.toHaveBeenCalled();
  });
});
