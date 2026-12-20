// ABOUTME: Router helpers for holding or releasing a parked SSR <video> across lazy routes and navigation
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import {
  beginSsrRoutePending,
  isSsrVideoAdoptablePath,
  releaseSsrVideoHandoff,
} from '@/lib/ssrVideoHandoff';

/**
 * Releases any parked edge-rendered <video> immediately when the initial route
 * does not adopt SSR video playback (including /index.html -> NotFound) or when
 * the user navigates to another route.
 */
export function SsrVideoHandoffWatcher() {
  const { pathname, search } = useLocation();
  const initialRouteRef = useRef(`${pathname}${search}`);

  useEffect(() => {
    const currentRoute = `${pathname}${search}`;
    if (!isSsrVideoAdoptablePath(pathname) || currentRoute !== initialRouteRef.current) {
      releaseSsrVideoHandoff();
    }
  }, [pathname, search]);

  return null;
}

/**
 * Keeps a parked edge-rendered <video> alive and visible while a lazy route
 * chunk (such as VideoPage) is still downloading across nested Suspense
 * boundaries (AppRouter and AppLayout).
 */
export function SsrVideoHandoffFallback() {
  useLayoutEffect(() => beginSsrRoutePending(), []);
  return null;
}
