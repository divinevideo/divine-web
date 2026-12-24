type RecoveryBrowser = {
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>;
  location: Pick<Location, 'reload'>;
  navigator: Pick<Navigator, 'onLine'>;
};

const RELOAD_KEY = `divine:module-load-reload:${__BUILD_TIME__}`;
const MODULE_LOAD_FAILURE = /^(?:Importing a module script failed\.?$|Failed to fetch dynamically imported module(?::|$)|error loading dynamically imported module(?::|$)|.+ is not a valid JavaScript MIME type(?:$|\.|\s))/;
// Vite throws a plain Error when a lazy module's stylesheet is missing.
const STYLESHEET_LOAD_FAILURE = /^Unable to preload CSS for /;

function isModuleLoadFailure(error: unknown): boolean {
  // React hands over whatever was thrown, which can be null.
  if (!(error instanceof Error)) return false;
  return (error instanceof TypeError && MODULE_LOAD_FAILURE.test(error.message))
    || STYLESHEET_LOAD_FAILURE.test(error.message);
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
