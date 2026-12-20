// ABOUTME: Suspense fallback that holds a parked SSR <video> across lazy route downloads
import { useLayoutEffect } from 'react';
import { beginSsrRoutePending } from '@/lib/ssrVideoHandoff';

/**
 * Keeps a parked edge-rendered <video> alive and visible while a lazy route
 * chunk (such as VideoPage) is still downloading across nested Suspense
 * boundaries (AppRouter and AppLayout).
 */
export function SsrVideoHandoffFallback() {
  useLayoutEffect(() => beginSsrRoutePending(), []);
  return null;
}
