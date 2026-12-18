// ABOUTME: End-of-strip bell tile for subscribing to new episodes of a series via kind 30000 d=notify

import { useTranslation } from 'react-i18next';
import { Bell, BellRinging } from '@phosphor-icons/react';
import { useLoginDialog } from '@/contexts/LoginDialogContext';
import { useSeriesNotifyBell } from '@/hooks/useSeriesNotifyBell';
import { useToast } from '@/hooks/useToast';
import { cn } from '@/lib/utils';

interface SeriesNotifyBellProps {
  seriesCoordinate: string;
  nextEpisodeNumber: number;
}

export function SeriesNotifyBell({ seriesCoordinate, nextEpisodeNumber }: SeriesNotifyBellProps) {
  const { t } = useTranslation();
  const { openLoginDialog } = useLoginDialog();
  const { toast } = useToast();
  const { status, isSubscribed, isPending, toggle } = useSeriesNotifyBell(seriesCoordinate);

  const disabled = status === 'loading' || status === 'unavailable' || isPending;

  const ariaLabel = isSubscribed
    ? t('series.notifySubscribedAria', {
        episode: nextEpisodeNumber,
        defaultValue: 'Stop notifications for Episode {{episode}}',
      })
    : t('series.notifySubscribeAria', {
        episode: nextEpisodeNumber,
        defaultValue: 'Notify me when Episode {{episode}} drops',
      });

  const handleClick = async () => {
    if (status === 'unauthenticated') {
      openLoginDialog();
      return;
    }
    const ok = await toggle();
    if (!ok) {
      toast({
        title: t('series.notifyErrorTitle', { defaultValue: 'Could not update notifications' }),
        description: t('series.notifyErrorDescription', {
          defaultValue: 'Relay trouble got in the way. Try again?',
        }),
        variant: 'destructive',
      });
    }
  };

  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={isSubscribed}
      aria-label={ariaLabel}
      onClick={() => void handleClick()}
      className={cn(
        'flex h-[72px] w-12 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-1 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-green disabled:opacity-45',
        isSubscribed
          ? 'border-brand-green bg-brand-green/20 text-brand-green'
          : 'border-white/40 bg-black/50 text-white/90 hover:border-white/75 hover:bg-black/75',
      )}
    >
      {isSubscribed ? (
        <BellRinging className="h-4 w-4" weight="fill" aria-hidden="true" />
      ) : (
        <Bell className="h-4 w-4" aria-hidden="true" />
      )}
      <span className="text-[10px] font-semibold leading-tight tabular-nums">
        {t('series.episodeShort', { number: nextEpisodeNumber, defaultValue: 'Ep {{number}}' })}
      </span>
    </button>
  );
}
