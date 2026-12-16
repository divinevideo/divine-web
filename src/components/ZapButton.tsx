// ABOUTME: Zap trigger for a video or profile; renders from props alone
// ABOUTME: The dialog, wallet detection and relay reads load only after the first tap

import { lazy, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Lightning as Zap } from '@phosphor-icons/react';

import { LazyOverlay } from '@/components/LazyOverlay';
import { Button } from '@/components/ui/button';
import { isCashuWalletEnabled } from '@/config/wallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAccountEnforcement } from '@/hooks/useAccountEnforcement';
import { useProtectedMinorStatus } from '@/hooks/useProtectedMinorStatus';
import type { ZapTarget } from '@/lib/zaps/zapTarget';
import { cn } from '@/lib/utils';

const ZapDialog = lazy(() => import('@/components/ZapDialog').then((module) => ({ default: module.ZapDialog })));

interface ZapButtonProps {
  target: ZapTarget;
  className?: string;
}

/** Renders nothing, and runs no hooks, unless the wallet and zaps feature is switched on. */
export function ZapButton(props: ZapButtonProps) {
  return isCashuWalletEnabled() ? <EnabledZapButton {...props} /> : null;
}

function EnabledZapButton({ target, className }: ZapButtonProps) {
  const { t } = useTranslation();
  const { user } = useCurrentUser();
  const minor = useProtectedMinorStatus();
  // Reads the account's standing and never asks for it: there is a button on
  // every card, and asking signs a request. The app root asks, and so does the zap itself.
  const enforcement = useAccountEnforcement({ enabled: false });
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);

  // Hidden for signed-out viewers, on your own content, and (failing closed) for protected minors.
  if (!user || user.pubkey === target.pubkey) return null;
  if (!minor.isKnown || minor.state === 'protected') return null;
  // Hidden for an account known to be suspended, banned or closed. While that is
  // not known the button stays: the zap itself is refused until it is, with a
  // message, and hiding here would close an open dialog on one failed check.
  if (enforcement.state === 'enforced') return null;

  return (
    <>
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
      >
        <Zap className="h-4 w-4" />
      </Button>
      {everOpened && (
        <LazyOverlay open={open} onClose={() => setOpen(false)}>
          <ZapDialog target={target} open={open} onOpenChange={setOpen} />
        </LazyOverlay>
      )}
    </>
  );
}
