// ABOUTME: Zap trigger for a video or profile; renders from props alone
// ABOUTME: The dialog, wallet detection and relay reads load only after the first tap

import { lazy, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Lightning as Zap } from '@phosphor-icons/react';

import { LazyOverlay } from '@/components/LazyOverlay';
import { Button } from '@/components/ui/button';
import { isCashuWalletEnabled } from '@/config/wallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useProtectedMinorStatus } from '@/hooks/useProtectedMinorStatus';
import type { ZapTarget } from '@/lib/zaps/zapTarget';
import { cn } from '@/lib/utils';

const ZapDialog = lazy(() => import('@/components/ZapDialog').then((module) => ({ default: module.ZapDialog })));

interface ZapButtonProps {
  target: ZapTarget;
  className?: string;
  /** Whether to show the trigger button when the dialog is closed. */
  showTrigger?: boolean;
  /** Whether the creator currently has an active payment route; false keeps history reachable. */
  canSend?: boolean;
}

/** Renders nothing, and runs no hooks, unless the wallet and zaps feature is switched on. */
export function ZapButton(props: ZapButtonProps) {
  return isCashuWalletEnabled() ? <EnabledZapButton {...props} /> : null;
}

function EnabledZapButton({ target, className, showTrigger = true, canSend = true }: ZapButtonProps) {
  const { t } = useTranslation();
  const { user } = useCurrentUser();
  const minor = useProtectedMinorStatus();
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);

  // Hidden for signed-out viewers, on your own content, and (failing closed) for protected minors.
  if (!user || user.pubkey === target.pubkey) return null;
  if (!minor.isKnown || minor.state === 'protected') return null;

  // When routing disappears while closed, render nothing. If the dialog is
  // already open (for example holding an issued invoice), keep it mounted until
  // the user dismisses it.
  if (!showTrigger && !open) return null;

  return (
    <>
      {showTrigger && (
        <Button
          variant="ghost"
          size="sm"
          className={cn('gap-2', className)}
          onClick={() => {
            setEverOpened(true);
            setOpen(true);
          }}
          aria-label={t('zapDialog.zapButtonLabel')}
          data-testid="zap-button"
          data-can-send={canSend ? 'true' : 'false'}
        >
          <Zap className="h-4 w-4" />
        </Button>
      )}
      {everOpened && (
        <LazyOverlay open={open} onClose={() => setOpen(false)}>
          <ZapDialog target={target} open={open} onOpenChange={setOpen} />
        </LazyOverlay>
      )}
    </>
  );
}
