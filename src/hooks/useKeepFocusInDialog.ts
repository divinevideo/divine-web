// ABOUTME: Keeps the focus inside an open dialog or drawer when its focused control gets disabled
// ABOUTME: Takes the ref forwarded to the content element and returns the one to put on it

import { useCallback, useEffect, useState, type ForwardedRef } from 'react';

/**
 * Moves the focus to the dialog when its focused control gets disabled, such as a
 * submit button while it sends. Browsers drop it to the page body then, and Radix
 * leaves it there, so the page's own shortcuts would act behind the open dialog.
 */
export function useKeepFocusInDialog(forwardedRef: ForwardedRef<HTMLDivElement>) {
  const [dialog, setDialog] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!dialog) return;
    const isOnDisabledControl = () => {
      const focused = document.activeElement;
      return dialog.contains(focused) && !!focused?.matches(':disabled');
    };
    let frame = 0;
    const observer = new MutationObserver(() => {
      if (!isOnDisabledControl()) return;
      cancelAnimationFrame(frame);
      // Browsers drop the focus by the next frame, unless the control is enabled again first.
      frame = requestAnimationFrame(() => {
        if (document.activeElement === document.body || isOnDisabledControl()) {
          dialog.focus({ preventScroll: true });
        }
      });
    });
    observer.observe(dialog, { attributeFilter: ['disabled'], subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [dialog]);

  return useCallback((node: HTMLDivElement | null) => {
    setDialog(node);
    if (typeof forwardedRef === 'function') forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  }, [forwardedRef]);
}
