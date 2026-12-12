/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
 * If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

// NOTE: This file should normally not be modified unless you are adding a new provider.
// To add new routes, edit the AppRouter.tsx file.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createHead, UnheadProvider } from '@unhead/react/client';
import { InferSeoMetaPlugin } from '@unhead/addons';
import { Suspense } from 'react';
import NostrProvider from '@/components/NostrProvider';
import { EventCachePreloader } from '@/components/EventCachePreloader';
import { SentryUserSync } from '@/components/SentryUserSync';
import { DivineJWTWindowNostr } from '@/components/DivineJWTWindowNostr';
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NostrLoginProvider } from '@nostrify/react/login';
import { AppProvider } from '@/components/AppProvider';
import { LocaleDirectionProvider } from '@/components/LocaleDirectionProvider';
import { NWCProvider } from '@/contexts/NWCContext';
import { isCashuWalletEnabled } from '@/config/wallet';
import { CashuWalletAutoInit } from '@/components/wallet/CashuWalletAutoInit';
import { AppConfig } from '@/contexts/AppContext';
import { VideoPlaybackProvider } from '@/contexts/VideoPlaybackContext';
import { FullscreenFeedProvider } from '@/contexts/FullscreenFeedContext';
import AppRouter from './AppRouter';
import { PRIMARY_RELAY, PRESET_RELAYS, toLegacyFormat } from '@/config/relays';
import { resolveRelayUrl, resolveRelayUrls } from '@/lib/simRelay';

const head = createHead({
  plugins: [
    InferSeoMetaPlugin(),
  ],
});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 60000, // 1 minute
      gcTime: 300000, // 5 minutes - don't cache forever, allows recovery from failed queries
    },
  },
});

const defaultConfig: AppConfig = {
  theme: "system",
  // Sim-suppression: in divine-brain virtual-persona PR runs the
  // override flips this to wss://relay.staging.divine.video. In prod
  // (no flag set) the default is unchanged.
  relayUrl: resolveRelayUrl(PRIMARY_RELAY.url),
  relayUrls: resolveRelayUrls([
    'wss://relay.divine.video',
  ]),
  customRelayUrls: [],
  disabledPresetUrls: [],
};

const presetRelays = toLegacyFormat(PRESET_RELAYS);

export function App() {
  return (
    <UnheadProvider head={head}>
      <LocaleDirectionProvider>
        <AppProvider storageKey="nostr:app-config" defaultConfig={defaultConfig} presetRelays={presetRelays}>
          <QueryClientProvider client={queryClient}>
            <NostrLoginProvider storageKey='nostr:login'>
              <NostrProvider>
                <DivineJWTWindowNostr />
                <EventCachePreloader />
                <SentryUserSync />
                <NWCProvider>
                  {isCashuWalletEnabled() ? <CashuWalletAutoInit /> : null}
                  <VideoPlaybackProvider>
                    <FullscreenFeedProvider>
                      <TooltipProvider>
                        <Toaster />
                        <Sonner />
                        <Suspense>
                          <AppRouter />
                        </Suspense>
                      </TooltipProvider>
                    </FullscreenFeedProvider>
                  </VideoPlaybackProvider>
                </NWCProvider>
              </NostrProvider>
            </NostrLoginProvider>
          </QueryClientProvider>
        </AppProvider>
      </LocaleDirectionProvider>
    </UnheadProvider>
  );
}

export default App;
