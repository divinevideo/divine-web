/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
 * If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { requestRegistrationDialog, requestSignInDialog } from '@/lib/registrationDialogRequest';

function consumeAuthHashRequest(): void {
  if (window.location.hash === '#signup' || window.location.hash === '#login') {
    requestRegistrationDialog();
    history.replaceState(null, '', window.location.pathname + window.location.search);
  } else if (window.location.hash === '#signin') {
    requestSignInDialog();
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
}

consumeAuthHashRequest();

// Initialize Sentry FIRST for error tracking
import { initializeSentry } from './lib/sentry';
initializeSentry();

// Hydrate login state from cross-subdomain cookie (before React renders)
import { hydrateLoginFromCookie } from '@/lib/crossSubdomainAuth';
hydrateLoginFromCookie();

import { createRoot } from 'react-dom/client';
import { IconContext } from '@phosphor-icons/react';
import { initializeI18n, initializeI18nSync } from '@/lib/i18n';
import { cleanupServiceWorkersAndCaches } from '@/lib/serviceWorkerCleanup';

// Import polyfills first
import './lib/polyfills.ts';

// Initialize English synchronously so React can mount on the first tick;
// non-English locales start lazy loading early and wait on the promise below.
const syncI18n = initializeI18nSync();
if (!syncI18n) {
  void initializeI18n();
}

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { captureSsrVideoHandoff } from '@/lib/ssrVideoHandoff';
import App from './App.tsx';
import './index.css';

// Import custom fonts
import '@fontsource-variable/inter';

if ('serviceWorker' in navigator || 'caches' in window) {
  window.addEventListener('load', () => {
    void cleanupServiceWorkersAndCaches();
  });
}

function renderApp(): void {
  consumeAuthHashRequest();
  const rootEl = document.getElementById('root')!;
  captureSsrVideoHandoff(rootEl);
  createRoot(rootEl).render(
    <ErrorBoundary>
      {/* Phosphor Icons default to weight="regular" (1.5px stroke); we set
          weight="bold" app-wide so icons approximate the visual heft of the
          Lucide defaults we migrated from. Per-icon overrides (e.g.
          weight="fill" for active liked hearts) still work. */}
      <IconContext.Provider value={{ weight: 'bold', mirrored: false }}>
        <App />
      </IconContext.Provider>
    </ErrorBoundary>
  );
}

if (syncI18n) {
  renderApp();
} else {
  initializeI18n().finally(renderApp);
}
