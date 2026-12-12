import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVideoPlayback } from '@/hooks/useVideoPlayback';
import { VideoPlaybackProvider } from './VideoPlaybackContext';

function Harness() {
  const { activeVideoId, setActiveVideo, setUserPaused, setVisibilitySuspended, unregisterVideo, updateVideoVisibility, userPausedVideoId } = useVideoPlayback();

  return (
    <div>
      <div data-testid="active-video-id">{activeVideoId ?? ''}</div>
      <div data-testid="user-paused-video-id">{userPausedVideoId ?? ''}</div>
      <button
        type="button"
        onClick={() => setVisibilitySuspended(true)}
      >
        suspend-visibility
      </button>
      <button
        type="button"
        onClick={() => setVisibilitySuspended(false)}
      >
        resume-visibility
      </button>
      <button type="button" onClick={() => setVisibilitySuspended(true, 'inline-auto-play')}>
        suspend-inline-scroll
      </button>
      <button type="button" onClick={() => setVisibilitySuspended(false, 'inline-auto-play')}>
        resume-inline-scroll
      </button>
      <button
        type="button"
        onClick={() => setUserPaused('fullscreen:video-1', true)}
      >
        pause-fullscreen
      </button>
      <button
        type="button"
        onClick={() => setActiveVideo('fullscreen:video-1')}
      >
        reactivate-fullscreen
      </button>
      <button type="button" onClick={() => unregisterVideo('fullscreen:video-1')}>
        unregister-fullscreen
      </button>
      <button
        type="button"
        onClick={() => setActiveVideo('fullscreen:video-1')}
      >
        activate-fullscreen
      </button>
      <button
        type="button"
        onClick={() => updateVideoVisibility('video-1', 1)}
      >
        inline-visible
      </button>
      <button
        type="button"
        onClick={() => updateVideoVisibility('fullscreen:video-1', 1)}
      >
        fullscreen-visible
      </button>
    </div>
  );
}

function IdentityHarness() {
  const playback = useVideoPlayback();
  const initialValue = useRef(playback);
  const initialFunctions = useRef({
    registerVideo: playback.registerVideo,
    setActiveVideo: playback.setActiveVideo,
    setUserPaused: playback.setUserPaused,
    unregisterVideo: playback.unregisterVideo,
    updateVideoVisibility: playback.updateVideoVisibility,
  });
  const functionsAreStable = Object.entries(initialFunctions.current).every(
    ([name, fn]) => playback[name as keyof typeof initialFunctions.current] === fn
  );

  return (
    <div>
      <div data-testid="functions-stable">{String(functionsAreStable)}</div>
      <div data-testid="value-stable">{String(initialValue.current === playback)}</div>
    </div>
  );
}

describe('VideoPlaybackContext', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the fullscreen video active when fullscreen and inline videos are equally visible', async () => {
    render(
      <VideoPlaybackProvider>
        <Harness />
      </VideoPlaybackProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'activate-fullscreen' }));
    fireEvent.click(screen.getByRole('button', { name: 'inline-visible' }));
    fireEvent.click(screen.getByRole('button', { name: 'fullscreen-visible' }));

    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    expect(screen.getByTestId('active-video-id')).toHaveTextContent('fullscreen:video-1');
  });

  it('does not resume inline visibility selection until fullscreen releases its own hold', () => {
    render(<VideoPlaybackProvider><Harness /></VideoPlaybackProvider>);

    fireEvent.click(screen.getByRole('button', { name: 'suspend-inline-scroll' }));
    fireEvent.click(screen.getByRole('button', { name: 'suspend-visibility' }));
    fireEvent.click(screen.getByRole('button', { name: 'activate-fullscreen' }));
    fireEvent.click(screen.getByRole('button', { name: 'inline-visible' }));
    fireEvent.click(screen.getByRole('button', { name: 'resume-inline-scroll' }));
    expect(screen.getByTestId('active-video-id')).toHaveTextContent('fullscreen:video-1');

    fireEvent.click(screen.getByRole('button', { name: 'resume-visibility' }));
    expect(screen.getByTestId('active-video-id')).toHaveTextContent('video-1');
  });

  it('keeps context actions stable across provider rerenders', () => {
    const { rerender } = render(
      <VideoPlaybackProvider>
        <IdentityHarness />
      </VideoPlaybackProvider>
    );

    rerender(
      <VideoPlaybackProvider>
        <IdentityHarness />
      </VideoPlaybackProvider>
    );

    expect(screen.getByTestId('functions-stable')).toHaveTextContent('true');
    expect(screen.getByTestId('value-stable')).toHaveTextContent('true');
  });

  it('keeps a user pause when the same video is activated again', () => {
    render(
      <VideoPlaybackProvider>
        <Harness />
      </VideoPlaybackProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'activate-fullscreen' }));
    fireEvent.click(screen.getByRole('button', { name: 'pause-fullscreen' }));
    fireEvent.click(screen.getByRole('button', { name: 'reactivate-fullscreen' }));

    expect(screen.getByTestId('user-paused-video-id')).toHaveTextContent('fullscreen:video-1');
  });

  it('clears a user pause when its player unregisters', () => {
    render(
      <VideoPlaybackProvider>
        <Harness />
      </VideoPlaybackProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'pause-fullscreen' }));
    fireEvent.click(screen.getByRole('button', { name: 'unregister-fullscreen' }));

    expect(screen.getByTestId('user-paused-video-id')).toBeEmptyDOMElement();
  });

  it('clears a user pause when another video becomes active', () => {
    render(
      <VideoPlaybackProvider>
        <Harness />
      </VideoPlaybackProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'activate-fullscreen' }));
    fireEvent.click(screen.getByRole('button', { name: 'pause-fullscreen' }));
    expect(screen.getByTestId('user-paused-video-id')).toHaveTextContent('fullscreen:video-1');

    fireEvent.click(screen.getByRole('button', { name: 'inline-visible' }));
    act(() => vi.advanceTimersByTime(150));

    expect(screen.getByTestId('active-video-id')).toHaveTextContent('video-1');
    expect(screen.getByTestId('user-paused-video-id')).toBeEmptyDOMElement();
  });

  it('prevents background visibility updates from stealing playback while suspended and resumes on exit', () => {
    render(
      <VideoPlaybackProvider>
        <Harness />
      </VideoPlaybackProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'inline-visible' }));
    expect(screen.getByTestId('active-video-id')).toHaveTextContent('video-1');

    fireEvent.click(screen.getByRole('button', { name: 'suspend-visibility' }));
    fireEvent.click(screen.getByRole('button', { name: 'activate-fullscreen' }));
    fireEvent.click(screen.getByRole('button', { name: 'inline-visible' }));
    act(() => vi.advanceTimersByTime(150));

    expect(screen.getByTestId('active-video-id')).toHaveTextContent('fullscreen:video-1');

    fireEvent.click(screen.getByRole('button', { name: 'resume-visibility' }));
    expect(screen.getByTestId('active-video-id')).toHaveTextContent('video-1');
  });

  it('cancels a pending visibility switch when setActiveVideo is called explicitly', () => {
    render(
      <VideoPlaybackProvider>
        <Harness />
      </VideoPlaybackProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'activate-fullscreen' }));
    fireEvent.click(screen.getByRole('button', { name: 'inline-visible' }));
    // Explicit activation before the debounce timer fires must win.
    fireEvent.click(screen.getByRole('button', { name: 'reactivate-fullscreen' }));
    act(() => vi.advanceTimersByTime(150));

    expect(screen.getByTestId('active-video-id')).toHaveTextContent('fullscreen:video-1');
  });

  it('hands off playback synchronously to a pre-buffered next video element', () => {
    const firstPlay = vi.fn().mockResolvedValue(undefined);
    const firstPause = vi.fn();
    const secondPlay = vi.fn().mockResolvedValue(undefined);
    const secondPause = vi.fn();

    const firstVideo = document.createElement('video');
    Object.defineProperty(firstVideo, 'paused', { configurable: true, value: false });
    Object.defineProperty(firstVideo, 'readyState', { configurable: true, value: 4 });
    firstVideo.play = firstPlay;
    firstVideo.pause = firstPause;

    const secondVideo = document.createElement('video');
    Object.defineProperty(secondVideo, 'paused', { configurable: true, value: true });
    Object.defineProperty(secondVideo, 'readyState', { configurable: true, value: 4 });
    secondVideo.play = secondPlay;
    secondVideo.pause = secondPause;

    let observedActiveBeforeCommit: string | null = null;
    let handOffResult = false;

    function HandOffHarness() {
      const { activeVideoId, getActiveVideoId, handOffPlayback, registerVideo, setActiveVideo, setGlobalMuted } = useVideoPlayback();
      return (
        <div>
          <div data-testid="active-video-id">{activeVideoId ?? ''}</div>
          <button
            type="button"
            onClick={() => {
              registerVideo('fullscreen:video-1', firstVideo);
              registerVideo('fullscreen:video-2', secondVideo);
              setGlobalMuted(false);
              setActiveVideo('fullscreen:video-1');
            }}
          >
            setup
          </button>
          <button
            type="button"
            onClick={() => {
              handOffResult = handOffPlayback?.('fullscreen:video-2') ?? false;
              observedActiveBeforeCommit = getActiveVideoId?.() ?? null;
            }}
          >
            handoff
          </button>
        </div>
      );
    }

    render(
      <VideoPlaybackProvider>
        <HandOffHarness />
      </VideoPlaybackProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'handoff' }));

    expect(handOffResult).toBe(true);
    expect(observedActiveBeforeCommit).toBe('fullscreen:video-2');
    expect(firstPause).toHaveBeenCalledTimes(1);
    expect(secondVideo.muted).toBe(false);
    expect(secondPlay).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('active-video-id')).toHaveTextContent('fullscreen:video-2');
  });

  it('activates the next video without calling play synchronously when it is not buffered yet', () => {
    const unbufferedVideo = document.createElement('video');
    Object.defineProperty(unbufferedVideo, 'paused', { configurable: true, value: true });
    Object.defineProperty(unbufferedVideo, 'readyState', { configurable: true, value: 0 });
    const playSpy = vi.fn().mockResolvedValue(undefined);
    unbufferedVideo.play = playSpy;

    let handOffResult = true;

    function HandOffHarness() {
      const { activeVideoId, handOffPlayback, registerVideo } = useVideoPlayback();
      return (
        <div>
          <div data-testid="active-video-id">{activeVideoId ?? ''}</div>
          <button
            type="button"
            onClick={() => {
              registerVideo('fullscreen:video-2', unbufferedVideo);
              handOffResult = handOffPlayback?.('fullscreen:video-2') ?? false;
            }}
          >
            handoff-unbuffered
          </button>
        </div>
      );
    }

    render(
      <VideoPlaybackProvider>
        <HandOffHarness />
      </VideoPlaybackProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'handoff-unbuffered' }));

    expect(handOffResult).toBe(false);
    expect(playSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('active-video-id')).toHaveTextContent('fullscreen:video-2');
  });
});
