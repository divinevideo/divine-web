// ABOUTME: Tests for the Start from Ep 1 nudge's auto-dismiss timing
// ABOUTME: The timer must wait while the viewer is reaching for or reading the nudge

import { I18nextProvider } from 'react-i18next';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18nSync } from '@/lib/i18n';
import { SeriesStartNudge } from './SeriesStartNudge';

const i18n = initializeI18nSync({ languages: ['en'] })!;

function renderNudge(onDismiss: () => void) {
  return render(
    <I18nextProvider i18n={i18n}>
      <SeriesStartNudge episodeNumber={3} onStartFromFirst={vi.fn()} onDismiss={onDismiss} />
    </I18nextProvider>,
  );
}

describe('SeriesStartNudge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('dismisses itself after 8 seconds when left alone', () => {
    const onDismiss = vi.fn();
    renderNudge(onDismiss);

    act(() => vi.advanceTimersByTime(7_999));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('holds while a keyboard or screen-reader user has focus in it', () => {
    // WCAG 2.2.1: a prompt that times out must not vanish while it is being used.
    const onDismiss = vi.fn();
    renderNudge(onDismiss);

    fireEvent.focus(screen.getByRole('button', { name: /Start from Ep 1/i }));
    act(() => vi.advanceTimersByTime(30_000));
    expect(onDismiss).not.toHaveBeenCalled();

    fireEvent.blur(screen.getByRole('button', { name: /Start from Ep 1/i }));
    act(() => vi.advanceTimersByTime(8_000));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('holds while the pointer rests on it', () => {
    const onDismiss = vi.fn();
    renderNudge(onDismiss);

    fireEvent.mouseEnter(screen.getByRole('status'));
    act(() => vi.advanceTimersByTime(30_000));
    expect(onDismiss).not.toHaveBeenCalled();

    fireEvent.mouseLeave(screen.getByRole('status'));
    act(() => vi.advanceTimersByTime(8_000));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
