type RecoveryBrowser = {
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>;
  location: Pick<Location, 'reload'>;
  navigator: Pick<Navigator, 'onLine'>;
};

const RELOAD_KEY = `divine:module-load-reload:${__BUILD_TIME__}`;
const MODULE_LOAD_FAILURE = /^(?:Importing a module script failed\.?$|Failed to fetch dynamically imported module(?::|$)|error loading dynamically imported module(?::|$))/;

export function reloadAfterModuleLoadFailure(error: Error, browser: RecoveryBrowser): void {
  if (!(error instanceof TypeError) || !MODULE_LOAD_FAILURE.test(error.message) || !browser.navigator.onLine) {
    return;
  }

  try {
    if (browser.sessionStorage.getItem(RELOAD_KEY)) return;
    browser.sessionStorage.setItem(RELOAD_KEY, '1');
    browser.location.reload();
  } catch {
    return;
  }
}
