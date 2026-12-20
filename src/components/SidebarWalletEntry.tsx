// ABOUTME: The sidebar's wallet button, which opens the wallet panel
// ABOUTME: It fetches the panel's code on the first click, unless the account menu already prefetched it

import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { LazyOverlay } from '@/components/LazyOverlay';

// One fetch feeds both lazy components below, so they settle together: the loading notice can
// never outlast the panel's arrival, or go on saying "loading" after the fetch has failed.
let walletModalModule: Promise<typeof import('@/components/WalletModal')> | undefined;
const loadWalletModal = () => (walletModalModule ??= import('@/components/WalletModal'));
const WalletModal = lazy(() => loadWalletModal().then((m) => ({ default: m.WalletModal })));
// Suspends and fails exactly as the panel's code does, but renders nothing, so LazyOverlay can
// say that the panel is loading or offer a reload.
const WalletPanelLoadState = lazy(() => loadWalletModal().then(() => ({ default: () => null })));

interface SidebarWalletEntryProps {
  className: string;
  children: ReactNode;
}

export function SidebarWalletEntry({ className, children }: SidebarWalletEntryProps) {
  // Set by a click. Dismissing the loading notice clears it: nothing is then left mounted to
  // catch a download that fails later, which would reload the page under someone who has
  // moved on to something else.
  const [requested, setRequested] = useState(false);
  // A panel that crashes while open is replaced by the fallback below. A click on its button
  // starts a fresh boundary, so the panel opens again instead of the button doing nothing.
  const [attempt, setAttempt] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  // The notice is a dialog with no trigger to hand focus back to, and the button clicked to open
  // it has been swapped for another, so a keyboard user would be left on the page body.
  const refocusOnReturn = useRef(false);

  useEffect(() => {
    if (requested || !refocusOnReturn.current) return;
    refocusOnReturn.current = false;
    button.current?.focus();
  }, [requested]);

  const dismissNotice = () => {
    refocusOnReturn.current = true;
    setRequested(false);
  };

  if (!requested) {
    return (
      <button ref={button} type="button" className={className} onClick={() => setRequested(true)}>
        {children}
      </button>
    );
  }

  const renderWhileLoading = (busy: boolean) => (
    <>
      <button type="button" className={className} aria-busy={busy} onClick={() => setAttempt((n) => n + 1)}>
        {children}
      </button>
      <LazyOverlay onClose={dismissNotice}>
        <WalletPanelLoadState />
      </LazyOverlay>
    </>
  );

  return (
    <ErrorBoundary key={attempt} fallback={renderWhileLoading(false)}>
      <Suspense fallback={renderWhileLoading(true)}>
        <WalletModal defaultOpen>
          <button type="button" className={className}>
            {children}
          </button>
        </WalletModal>
      </Suspense>
    </ErrorBoundary>
  );
}
