import { useContext, useEffect } from 'react';

import { PagePerformanceContext, type ContentOutcome } from '@/contexts/PagePerformanceContext';
import { releaseSsrVideoHandoff } from '@/lib/ssrVideoHandoff';

export function usePageContentReady(outcome: ContentOutcome | null) {
  const report = useContext(PagePerformanceContext);
  useEffect(() => {
    if (!outcome) return;
    report?.(outcome);
    // Runs after VideoPlayer's synchronous useLayoutEffect adoption pass, so any
    // parked SSR <video> still present here was declined by the settled route.
    releaseSsrVideoHandoff();
  }, [outcome, report]);
}
