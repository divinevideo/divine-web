// ABOUTME: Covers a video its creator labeled (flashing lights, spoiler, gambling, …) until the viewer chooses to see it
// ABOUTME: Shown in place of the media, so nothing plays or loads behind it before the viewer reveals it

import { useTranslation } from 'react-i18next';
import { Warning } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import type { ContentWarningLabel } from '@/lib/contentWarnings';
import { cn } from '@/lib/utils';

/** The `contentWarningOverlay.labels` key of each label. */
const LABEL_KEYS: Readonly<Record<ContentWarningLabel, string>> = {
  nudity: 'nudity',
  sexual: 'sexual',
  porn: 'porn',
  'graphic-media': 'graphicMedia',
  violence: 'violence',
  'self-harm': 'selfHarm',
  drugs: 'drugs',
  alcohol: 'alcohol',
  tobacco: 'tobacco',
  gambling: 'gambling',
  profanity: 'profanity',
  hate: 'hate',
  harassment: 'harassment',
  'flashing-lights': 'flashingLights',
  'ai-generated': 'aiGenerated',
  deepfake: 'deepfake',
  spam: 'spam',
  scam: 'scam',
  spoiler: 'spoiler',
  misleading: 'misleading',
  'content-warning': 'sensitive',
};

interface ContentWarningOverlayProps {
  labels: readonly ContentWarningLabel[];
  /** Reveals the video. Without it the overlay only names the warnings, as on a grid tile that opens the video. */
  onReveal?: () => void;
  thumbnailUrl?: string;
  className?: string;
}

export function ContentWarningOverlay({
  labels,
  onReveal,
  thumbnailUrl,
  className,
}: ContentWarningOverlayProps) {
  const { t } = useTranslation();
  const heading = t('contentWarningOverlay.heading');

  return (
    <div
      role="group"
      aria-label={heading}
      className={cn(
        'absolute inset-0 flex flex-col items-center justify-center overflow-hidden bg-neutral-950 px-4 py-6 text-center text-white',
        className,
      )}
      data-testid="content-warning-overlay"
    >
      {thumbnailUrl && (
        <img
          src={thumbnailUrl}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full scale-110 object-cover opacity-30 blur-2xl"
        />
      )}
      <div className="relative z-10 flex max-w-xs flex-col items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-full border border-white/20 bg-white/10">
          <Warning className="h-5 w-5" />
        </div>
        <p className="text-sm font-semibold">{heading}</p>
        <ul className="flex flex-wrap justify-center gap-1.5">
          {labels.map((label) => (
            <li key={label} className="rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-xs">
              {t(`contentWarningOverlay.labels.${LABEL_KEYS[label]}`)}
            </li>
          ))}
        </ul>
        {labels.includes('flashing-lights') && (
          <p className="text-xs text-white/80">{t('contentWarningOverlay.flashingLightsNotice')}</p>
        )}
        {onReveal && (
          <Button
            type="button"
            variant="secondary"
            className="bg-white text-black hover:bg-white/90"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onReveal();
            }}
          >
            {t('contentWarningOverlay.viewAnyway')}
          </Button>
        )}
      </div>
    </div>
  );
}
