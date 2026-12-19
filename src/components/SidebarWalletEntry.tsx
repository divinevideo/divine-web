// ABOUTME: The sidebar's wallet button, which opens the wallet panel
// ABOUTME: The panel's code is fetched on the first click, so no page pays for it up front

import { lazy, Suspense, useState, type ReactNode } from 'react';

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
  const [requested, setRequested] = useState(false);
  // Whether the click that asked for the panel still stands when its code arrives.
  const [wanted, setWanted] = useState(true);

  if (!requested) {
    return (
      <button type="button" className={className} onClick={() => setRequested(true)}>
        {children}
      </button>
    );
  }

  const renderWhileLoading = (busy: boolean) => (
    <>
      <button type="button" className={className} aria-busy={busy} onClick={() => setWanted(true)}>
        {children}
      </button>
      <LazyOverlay open={wanted} onClose={() => setWanted(false)}>
        <WalletPanelLoadState />
      </LazyOverlay>
    </>
  );

  return (
    <ErrorBoundary fallback={renderWhileLoading(false)}>
      <Suspense fallback={renderWhileLoading(true)}>
        <WalletModal defaultOpen={wanted}>
          <button type="button" className={className}>
            {children}
          </button>
        </WalletModal>
      </Suspense>
    </ErrorBoundary>
  );
}
