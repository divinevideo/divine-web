// ABOUTME: Ephemeral pill offering to jump back to Episode 1 when opening a series mid-way

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowCounterClockwise, X } from '@phosphor-icons/react';

interface SeriesStartNudgeProps {
  episodeNumber: number;
  onStartFromFirst: () => void;
  onDismiss: () => void;
  durationMs?: number;
}

export function SeriesStartNudge({
  episodeNumber,
  onStartFromFirst,
  onDismiss,
  durationMs = 8000,
}: SeriesStartNudgeProps) {
  const { t } = useTranslation();
  // WCAG 2.2.1: the timeout waits while the viewer is pointing at the nudge or has
  // focus in it, and starts over once they leave it.
  const [isHovered, setIsHovered] = useState(false);
  const [hasFocus, setHasFocus] = useState(false);
  const isHeld = isHovered || hasFocus;

  useEffect(() => {
    if (isHeld) return;
    const timer = window.setTimeout(onDismiss, durationMs);
    return () => window.clearTimeout(timer);
  }, [durationMs, isHeld, onDismiss]);

  return (
    <div
      role="status"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={() => setHasFocus(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHasFocus(false);
      }}
      className="mx-auto mb-2 flex w-max max-w-[calc(100%-1rem)] items-center gap-2 rounded-full border border-white/25 bg-black/85 px-3 py-1.5 text-xs text-white shadow-lg backdrop-blur-sm"
    >
      <span className="truncate font-medium">
        {t('series.startNudgePrompt', {
          episode: episodeNumber,
          defaultValue: 'Jumping in at Ep {{episode}}?',
        })}
      </span>
      <button
        type="button"
        onClick={onStartFromFirst}
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-green px-2.5 py-1 text-xs font-bold text-brand-dark-green transition-colors hover:bg-brand-green/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        <ArrowCounterClockwise className="h-3.5 w-3.5" aria-hidden="true" />
        {t('series.startFromFirstButton', { defaultValue: 'Start from Ep 1' })}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('series.dismissNudgeAria', { defaultValue: 'Dismiss' })}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white/80 hover:bg-white/15 hover:text-white"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
