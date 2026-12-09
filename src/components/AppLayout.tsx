import { lazy, Suspense, useCallback, useEffect } from 'react';
import { Outlet, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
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
  clearCompilationPlaybackParams,
  parseCompilationPlaybackParams,
} from '@/lib/compilationPlayback';

const loadFullscreenFeed = () => import('@/components/FullscreenFeed');
const FullscreenFeed = lazy(() =>
  loadFullscreenFeed().then((m) => ({ default: m.FullscreenFeed }))
);

/**
 * Stands in for the fullscreen feed while its chunk downloads. It covers the page the
 * way the feed will, so the viewer can't navigate away and have the feed appear late
 * over another page, and it can be closed like the feed.
 */
function FullscreenFeedLoading({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black"
      data-testid="fullscreen-feed-loading"
    >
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
    </div>
  );
}

/** Closes the fullscreen request when its chunk failed, so the page stays usable. */
function CloseOnMount({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    onClose();
  }, [onClose]);
  return null;
}

export function AppLayout() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { isRecording } = useAppContext();
  const { state: fullscreenState, exitFullscreen, onLoadMore, hasMore } = useFullscreenFeed();
  const compilationRequest = parseCompilationPlaybackParams(searchParams);

  // The fullscreen feed is kept out of the entry chunk; fetch it once the page is idle
  // so opening fullscreen is instant and survives a deploy that replaces its file.
  useEffect(() => {
    prefetchWhenIdle([loadFullscreenFeed]);
  }, []);

  const handleCloseFullscreen = useCallback(() => {
    exitFullscreen();

    const currentRequest = parseCompilationPlaybackParams(searchParams);
    if (!currentRequest.play) {
      return;
    }

    const nextParams = new URLSearchParams(searchParams);
    clearCompilationPlaybackParams(nextParams);
    setSearchParams(nextParams, { replace: true });
  }, [exitFullscreen, searchParams, setSearchParams]);

  const handleCompilationVideoChange = useCallback((videoId: string) => {
    const currentRequest = parseCompilationPlaybackParams(searchParams);
    if (!currentRequest.play) {
      return;
    }

    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('video', videoId);
    nextParams.delete('start');
    if (nextParams.toString() === searchParams.toString()) {
      return;
    }

    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams]);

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
      {fullscreenState.isOpen && (
        <ErrorBoundary fallback={<CloseOnMount onClose={handleCloseFullscreen} />}>
          <Suspense fallback={<FullscreenFeedLoading onClose={handleCloseFullscreen} />}>
            <FullscreenFeed
              videos={fullscreenState.videos}
              startIndex={fullscreenState.startIndex}
              onClose={handleCloseFullscreen}
              onLoadMore={onLoadMore}
              hasMore={hasMore}
              autoAdvance={compilationRequest.play}
              onVideoChange={handleCompilationVideoChange}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  );
}

export default AppLayout;
