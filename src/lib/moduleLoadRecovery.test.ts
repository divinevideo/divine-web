import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reloadAfterModuleLoadFailure } from '@/lib/moduleLoadRecovery';

function createBrowser() {
  return {
    sessionStorage,
    location: { reload: vi.fn() },
    navigator: { onLine: true },
  };
}

describe('module load recovery', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it.each([
    'Importing a module script failed.',
    'Failed to fetch dynamically imported module: https://example.test/assets/page.js',
    'error loading dynamically imported module: https://example.test/assets/page.js',
    "'text/html' is not a valid JavaScript MIME type.",
    "'text/html' is not a valid JavaScript MIME type for module script 'https://divine.video/assets/AuthenticityPage-abc123.js'.",
  ])('reloads for a browser module-loading failure: %s', message => {
    const browser = createBrowser();

    reloadAfterModuleLoadFailure(new TypeError(message), browser);

    expect(browser.location.reload).toHaveBeenCalledOnce();
  });

  it('reloads when the stylesheet of a lazy module is missing', () => {
    const browser = createBrowser();

    reloadAfterModuleLoadFailure(new Error('Unable to preload CSS for /assets/page-abc123.css'), browser);

    expect(browser.location.reload).toHaveBeenCalledOnce();
  });

  it.each([null, undefined, 'Unable to preload CSS for /assets/page.css', { message: 1 }])(
    'ignores a thrown value that is not an error: %s',
    thrown => {
      const browser = createBrowser();

      expect(() => reloadAfterModuleLoadFailure(thrown, browser)).not.toThrow();
      expect(browser.location.reload).not.toHaveBeenCalled();
    },
  );

  it('limits automatic recovery across reloads of the same build', () => {
    const first = createBrowser();
    const error = new TypeError('Importing a module script failed.');

    expect(reloadAfterModuleLoadFailure(error, first)).toBe('reloading');
    expect(first.location.reload).toHaveBeenCalledOnce();

    const reloaded = createBrowser();
    expect(reloadAfterModuleLoadFailure(error, reloaded)).toBe('already-tried');

    expect(reloaded.location.reload).not.toHaveBeenCalled();
  });

  it('passes through errors thrown by module code', () => {
    const browser = createBrowser();

    reloadAfterModuleLoadFailure(new TypeError('Cannot read properties of undefined'), browser);

    expect(browser.location.reload).not.toHaveBeenCalled();
  });

  it('keeps the app open when the browser is offline', () => {
    const browser = createBrowser();
    browser.navigator.onLine = false;

    expect(reloadAfterModuleLoadFailure(new TypeError('Importing a module script failed.'), browser)).toBe('offline');
    expect(browser.location.reload).not.toHaveBeenCalled();
  });

  it('avoids a reload loop when the browser will not store the guard', () => {
    const browser = {
      ...createBrowser(),
      sessionStorage: {
        getItem: () => null,
        setItem: () => {
          throw new DOMException('Storage access denied', 'SecurityError');
        },
      },
    };

    reloadAfterModuleLoadFailure(new TypeError('Importing a module script failed.'), browser);

    expect(browser.location.reload).not.toHaveBeenCalled();
  });
});
