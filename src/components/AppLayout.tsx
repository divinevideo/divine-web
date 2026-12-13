import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ArrowLeft, CircleNotch } from '@phosphor-icons/react';
import { AppHeader } from '@/components/AppHeader';
import { BottomNav } from '@/components/BottomNav';
import { AppSidebar } from '@/components/AppSidebar';
import { Button } from '@/components/ui/button';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { prefetchWhenIdle } from '@/lib/prefetchWhenIdle';
import { useAppContext } from '@/hooks/useAppContext';
import { useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import {
  buildCompilationPlayPath,
  clearCompilationPlaybackParams,
  formatCompilationAnchor,
  isCompilationPlayPath,
  parseCompilationPlaybackParams,
  stripCompilationPlayPath,
  supportsCompilationPlayPath,
} from '@/lib/compilationPlayback';

const loadFullscreenFeed = () => import('@/components/FullscreenFeed');
const FullscreenFeed = lazy(() =>
  loadFullscreenFeed().then((m) => ({ default: m.FullscreenFeed }))
);

/**
 * Stands in for the fullscreen feed while its chunk downloads. It is a modal, like the
 * feed it stands in for: the page underneath is inert and focus stays inside, so the
 * viewer can't change the page out from under a pending request. Escape or the back
 * button closes it, as they close the feed.
 */
function FullscreenFeedLoading({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black outline-none"
          aria-describedby={undefined}
          data-testid="fullscreen-feed-loading"
        >
          <DialogPrimitive.Title className="sr-only">{t('lazyOverlay.loading')}</DialogPrimitive.Title>
          <CircleNotch className="h-8 w-8 animate-spin text-white" aria-hidden="true" />
          <Button
            variant="ghost"
            size="icon"
            className="absolute top-safe-offset-4 left-safe-offset-4 bg-black/50 hover:bg-black/70 text-white backdrop-blur-sm rounded-full w-10 h-10"
            aria-label={t('uiDialog.close')}
            onClick={onClose}
            data-testid="fullscreen-feed-loading-close"
          >
            <ArrowLeft className="h-5 w-5" />
          </Button>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Runs a callback once mounted: closes a failed fullscreen request, or marks the feed shown. */
function RunOnMount({ onMount }: { onMount: () => void }) {
  useEffect(() => {
    onMount();
  }, [onMount]);
  return null;
}
export function AppLayout() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { isRecording } = useAppContext();
  const { state: fullscreenState, exitFullscreen, onLoadMore, hasMore } = useFullscreenFeed();
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const compilationRequest = parseCompilationPlaybackParams(searchParams, {
    pathname: location.pathname,
    hash: location.hash,
  });

  // A fullscreen request belongs to the history entry it was opened on. If the viewer
  // leaves that entry (Back button, keyboard) before the lazy feed first shows, the
  // request is abandoned: the feed must not appear late over another page. This is
  // decided while rendering, so it also holds when the chunk arrives in the same update
  // as the navigation. A page rewriting its own URL in place (a replace on the same path,
  // as Search does to normalize its query) keeps the request.
  const { isOpen, requestId } = fullscreenState;
  const [fullscreenOrigin, setFullscreenOrigin] = useState<{
    requestId: number;
    locationKey: string;
    pathname: string;
  } | null>(null);
  const fullscreenShownRef = useRef<number | null>(null);
  if (!isOpen && fullscreenOrigin !== null) {
    setFullscreenOrigin(null);
  } else if (isOpen && fullscreenOrigin?.requestId !== requestId) {
    setFullscreenOrigin({ requestId, locationKey: location.key, pathname: location.pathname });
  } else if (
    fullscreenOrigin !== null
    && fullscreenOrigin.locationKey !== location.key
    && navigationType === 'REPLACE'
    && fullscreenOrigin.pathname === location.pathname
  ) {
    setFullscreenOrigin({ ...fullscreenOrigin, locationKey: location.key });
  }
  const fullscreenAbandoned = isOpen
    && fullscreenOrigin?.requestId === requestId
    && fullscreenOrigin.locationKey !== location.key
    && fullscreenShownRef.current !== requestId;
  const markFullscreenShown = useCallback(() => {
    fullscreenShownRef.current = requestId;
  }, [requestId]);

  useEffect(() => {
    if (fullscreenAbandoned) {
      exitFullscreen(requestId);
    }
  }, [fullscreenAbandoned, exitFullscreen, requestId]);

  // The provider outlives this layout, including when a destination opens its own request.
  const openRequestRef = useRef<number | null>(null);
  openRequestRef.current = isOpen ? requestId : null;
  useEffect(() => () => {
    const openRequest = openRequestRef.current;
    if (openRequest !== null && fullscreenShownRef.current !== openRequest) {
      exitFullscreen(openRequest);
    }
  }, [exitFullscreen]);

  // The fullscreen feed is kept out of the entry chunk; fetch it once the page is idle
  // so opening fullscreen is instant and survives a deploy that replaces its file.
  useEffect(() => {
    prefetchWhenIdle([loadFullscreenFeed]);
  }, []);

  const handleCloseFullscreen = useCallback(() => {
    exitFullscreen(requestId);

    const livePathname = window.location.pathname;
    const liveParams = new URLSearchParams(window.location.search);
    const liveIsPlayPath = isCompilationPlayPath(livePathname) || isCompilationPlayPath(location.pathname);

    if (liveIsPlayPath) {
      const targetPathname = stripCompilationPlayPath(
        isCompilationPlayPath(livePathname) ? livePathname : location.pathname,
      );
      const nextParams = new URLSearchParams(liveParams);
      clearCompilationPlaybackParams(nextParams);
      const nextSearch = nextParams.toString() ? `?${nextParams.toString()}` : '';
      navigate(`${targetPathname}${nextSearch}`, { replace: true });
      return;
    }

    const currentRequest = parseCompilationPlaybackParams(liveParams);
    if (!currentRequest.play && !parseCompilationPlaybackParams(searchParams).play) {
      return;
    }

    const nextParams = new URLSearchParams(liveParams);
    clearCompilationPlaybackParams(nextParams);
    setSearchParams(nextParams, { replace: true });
  }, [exitFullscreen, location.pathname, navigate, requestId, searchParams, setSearchParams]);

  const handleCompilationVideoChange = useCallback((videoId: string, index: number) => {
    const livePathname = window.location.pathname;
    if (isCompilationPlayPath(livePathname)) {
      const nextHash = formatCompilationAnchor({ index });
      if (nextHash === window.location.hash) {
        return;
      }

      window.history.replaceState(
        window.history.state,
        '',
        `${livePathname}${window.location.search}${nextHash}`,
      );
      return;
    }

    const liveParams = new URLSearchParams(window.location.search);
    const currentRequest = parseCompilationPlaybackParams(liveParams);
    if (!currentRequest.play) {
      return;
    }

    const nextParams = new URLSearchParams(liveParams);
    nextParams.set('video', videoId);
    nextParams.delete('start');
    const nextSearch = nextParams.toString() ? `?${nextParams.toString()}` : '';
    if (nextSearch === window.location.search) {
      return;
    }

    window.history.replaceState(
      window.history.state,
      '',
      `${livePathname}${nextSearch}${window.location.hash}`,
    );
  }, []);

  const handleCompilationAutoAdvanceChange = useCallback((enabled: boolean, activeIndex?: number) => {
    const livePathname = window.location.pathname;
    const liveParams = new URLSearchParams(window.location.search);

    if (enabled) {
      const canUsePlayPath = supportsCompilationPlayPath(livePathname);
      if (canUsePlayPath) {
        const nextPath = buildCompilationPlayPath(livePathname);
        const nextParams = new URLSearchParams(liveParams);
        clearCompilationPlaybackParams(nextParams);
        const nextSearch = nextParams.toString() ? `?${nextParams.toString()}` : '';
        const nextHash = formatCompilationAnchor({ index: activeIndex ?? 0 });
        const nextUrl = `${nextPath}${nextSearch}${nextHash}`;
        if (nextUrl === `${livePathname}${window.location.search}${window.location.hash}`) {
          return;
        }
        window.history.replaceState(window.history.state, '', nextUrl);
        return;
      }

      const nextParams = new URLSearchParams(liveParams);
      nextParams.set('play', 'compilation');
      const nextSearch = nextParams.toString() ? `?${nextParams.toString()}` : '';
      if (nextSearch === window.location.search) {
        return;
      }
      window.history.replaceState(
        window.history.state,
        '',
        `${livePathname}${nextSearch}${window.location.hash}`,
      );
      return;
    }

    if (isCompilationPlayPath(livePathname)) {
      return;
    }

    const nextParams = new URLSearchParams(liveParams);
    clearCompilationPlaybackParams(nextParams);
    const nextSearch = nextParams.toString() ? `?${nextParams.toString()}` : '';
    if (nextSearch === window.location.search) {
      return;
    }

    window.history.replaceState(
      window.history.state,
      '',
      `${livePathname}${nextSearch}${window.location.hash}`,
    );
  }, []);

  return (
    <>
      {/* Sidebar - desktop only (fixed position) */}
      <AppSidebar className="hidden md:flex" />

      {/* Main content area - offset by sidebar width on desktop */}
      <div className="flex min-h-screen flex-col bg-background md:ml-[240px]">
        {/* Header - mobile only (sidebar replaces it on desktop) */}
        <AppHeader className="md:hidden" />

        {/* Main content */}
        <main className="flex-1 pb-safe-offset-16 md:pb-0">
          <Suspense fallback={null}>
            <Outlet />
          </Suspense>
        </main>

        {/* Bottom nav - mobile only */}
        {!isRecording && <BottomNav />}
      </div>

      {/* Fullscreen video feed overlay */}
      {fullscreenState.isOpen && !fullscreenAbandoned && (
        <ErrorBoundary key={requestId} fallback={<RunOnMount onMount={handleCloseFullscreen} />}>
          <Suspense fallback={<FullscreenFeedLoading onClose={handleCloseFullscreen} />}>
            <FullscreenFeed
              videos={fullscreenState.videos}
              startIndex={fullscreenState.startIndex}
              onClose={handleCloseFullscreen}
              onLoadMore={onLoadMore}
              hasMore={hasMore}
              autoAdvance={compilationRequest.play}
              onAutoAdvanceChange={handleCompilationAutoAdvanceChange}
              onVideoChange={handleCompilationVideoChange}
            />
            <RunOnMount onMount={markFullscreenShown} />
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  );
}

export default AppLayout;
