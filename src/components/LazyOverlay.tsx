import { Suspense, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

interface LazyOverlayProps {
  children: ReactNode;
  onClose: () => void;
  open?: boolean;
}

export function LazyOverlay({ children, onClose, open = true }: LazyOverlayProps) {
  const { t } = useTranslation();

  function renderFallback(failed: boolean) {
    if (!open) return null;

    return (
      <Dialog open onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{t(failed ? 'lazyOverlay.loadFailed' : 'lazyOverlay.loading')}</DialogTitle>
          {failed && <Button onClick={() => window.location.reload()}>{t('lazyOverlay.reloadPage')}</Button>}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <ErrorBoundary fallback={renderFallback(true)}>
      <Suspense fallback={renderFallback(false)}>{children}</Suspense>
    </ErrorBoundary>
  );
}
