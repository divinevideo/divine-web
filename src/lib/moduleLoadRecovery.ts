type RecoveryBrowser = {
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>;
  location: Pick<Location, 'reload'>;
  navigator: Pick<Navigator, 'onLine'>;
};

const RELOAD_KEY = `divine:module-load-reload:${__BUILD_TIME__}`;
const MODULE_LOAD_FAILURE = /^(?:Importing a module script failed\.?$|Failed to fetch dynamically imported module(?::|$)|error loading dynamically imported module(?::|$)|.+ is not a valid JavaScript MIME type(?:$|\.|\s))/;
// Vite throws a plain Error when a lazy module's stylesheet is missing.
const STYLESHEET_LOAD_FAILURE = /^Unable to preload CSS for /;

// React logs the original error just before the boundary runs. Sentry keeps
// that first capture, so attach the eventual outcome to the same error object.
export type RecoveryDecision = { outcome: string; expiresAt: number };
const outcomes = new WeakMap<Error, Promise<RecoveryDecision>>();

export function beginRecoveryReport(error: Error): (outcome: string) => void {
  let finish!: (outcome: string) => void;
  outcomes.set(error, new Promise<RecoveryDecision>(resolve => {
    finish = outcome => resolve({ outcome, expiresAt: Date.now() + 10 * 60_000 });
  }));
  return finish;
}

export async function getRecoveryOutcome(error: Error) {
  await Promise.resolve();
  return outcomes.get(error);
}

export function isModuleLoadFailure(error: unknown): error is Error {
  // React hands over whatever was thrown, which can be null.
  if (!(error instanceof Error)) return false;
  return (error instanceof TypeError && MODULE_LOAD_FAILURE.test(error.message))
    || STYLESHEET_LOAD_FAILURE.test(error.message);
}

export const MAX_MANIFEST_FAILURES = 3;
export const RECOVERY_PROBE_PATH = '/manifest.webmanifest?module-recovery=1';

// An online event can mean only that a network interface came up. Check a
// small static file before risking the current document on a captive portal.
export async function canReachApp(signal: AbortSignal, attempts: { failures: number }): Promise<boolean> {
  for (const delay of [0, 2000, 4000]) {
    if (attempts.failures >= MAX_MANIFEST_FAILURES) return false;
    if (delay && !signal.aborted) await waitForRetry(delay, signal);
    if (signal.aborted) return false;
    try {
      const response = await fetch(RECOVERY_PROBE_PATH, {
        mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      });
      if (response.ok && (await response.json())?.short_name === 'Divine') return true;
    } catch {
      // Offline, slow response or the network returned a login page.
    }
    if (signal.aborted) return false;
    attempts.failures++;
  }
  return false;
}

function waitForRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, delay);
    signal.addEventListener('abort', done, { once: true });
  });
}

export function reloadAfterModuleLoadFailure(error: unknown, browser: RecoveryBrowser) {
  if (!isModuleLoadFailure(error)) return;
  if (!browser.navigator.onLine) return 'offline';

  try {
    if (browser.sessionStorage.getItem(RELOAD_KEY)) return 'already-tried';
    browser.sessionStorage.setItem(RELOAD_KEY, '1');
    browser.location.reload();
    return 'reloading';
  } catch {
    return 'unavailable';
  }
}
