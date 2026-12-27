import React, { useEffect, useMemo, useRef } from 'react';
import { NPool, type NostrEvent } from '@nostrify/nostrify';
import { WebsocketEvent } from 'websocket-ts';
import { NostrContext } from '@nostrify/react';
import { useQueryClient } from '@tanstack/react-query';

import { useAppContext } from '@/hooks/useAppContext';
import { debugLog, verboseLog } from '@/lib/debug';
import { createCachedNostr } from '@/lib/cachedNostr';
import { buildEventRouter, buildReqRouter } from '@/lib/relayRouting';
import { AwaitableRelay } from '@/lib/relaySocket';
import { relayUrlKey } from '@/lib/relayUrlPolicy';
import { VIEW_EVENT_KIND } from '@/types/video';
import {
  pickTopN,
  recordClose,
  recordError,
  recordOpen,
  recordPublish,
  recordReqFirstResponse,
  recordReqStart,
  recordReqStartClear,
  refreshSticky,
  reset as resetRelayHealth,
  snapshot as relayHealthSnapshot,
} from '@/lib/relayHealth';

interface NostrProviderProps {
  children: React.ReactNode;
}

const closedRelays = new WeakSet<object>();

function isRelayClosed(relay: unknown): boolean {
  return (
    typeof relay === 'object' &&
    relay !== null &&
    (closedRelays.has(relay) || (relay instanceof AwaitableRelay && relay.isClosed))
  );
}

function closeRelay(pool: NPool, url: string, logMessage: string): void {
  const relay = pool.relays.get(url);
  if (!relay) return;
  debugLog(logMessage, url);
  relay.close();
  // Keep the closed instance until re-enabling so a queued operation cannot reopen it.
  closedRelays.add(relay);
}

function evictClosedRelay(pool: NPool, url: string): void {
  const existing = pool.relays.get(url);
  if (isRelayClosed(existing)) {
    // NPool exposes its backing Map typed as ReadonlyMap; evicting the closed
    // instance only when re-enabling opens a fresh connection without allowing
    // reconnects while disabled.
    (pool.relays as Map<string, unknown>).delete(url);
  }
}

function openRelay(pool: NPool, url: string): void {
  evictClosedRelay(pool, url);
  pool.relay(url);
}

const NostrProvider: React.FC<NostrProviderProps> = (props) => {
  const { children } = props;
  const { config, presetRelays } = useAppContext();

  const queryClient = useQueryClient();

  // Create NPool instance only once
  const pool = useRef<NPool | undefined>(undefined);
  const cachedPool = useRef<NPool | undefined>(undefined);

  // Use refs so the pool always has the latest data
  const relayUrl = useRef<string>(config.relayUrl);
  const relayUrls = useRef<string[]>(config.relayUrls || [config.relayUrl]);
  const customRelayUrls = useRef<string[]>(config.customRelayUrls ?? []);
  const disabledPresetUrls = useRef<string[]>(config.disabledPresetUrls ?? []);

  const disabledRelayKeys = useMemo(
    () => new Set((config.disabledPresetUrls ?? []).map(relayUrlKey)),
    [config.disabledPresetUrls],
  );
  const enabledRoutingUrls = useMemo(() => {
    return Array.from(
      new Set([
        ...(config.relayUrls || [config.relayUrl]),
        ...(config.customRelayUrls ?? []),
      ]),
    ).filter((url) => !disabledRelayKeys.has(relayUrlKey(url)));
  }, [config.customRelayUrls, config.relayUrl, config.relayUrls, disabledRelayKeys]);

  const enabledRoutingUrlsRef = useRef<string[]>(enabledRoutingUrls);
  enabledRoutingUrlsRef.current = enabledRoutingUrls;

  // Defer pre-warming WebSocket connections until browser idle so initial load
  // gives Video #1 uncontested bandwidth. NPool still opens any relay on demand
  // if a query runs before idle.
  useEffect(() => {
    const prewarm = () => {
      if (!pool.current) return;
      const urls = enabledRoutingUrlsRef.current;
      debugLog('[NostrProvider] Pre-warming connections to:', urls);
      for (const url of urls) {
        openRelay(pool.current, url);
      }
      debugLog('[NostrProvider] Connections initiated');
    };

    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      const idleId = window.requestIdleCallback(prewarm, { timeout: 1500 });
      return () => {
        if (typeof window.cancelIdleCallback === 'function') {
          window.cancelIdleCallback(idleId);
        }
      };
    }

    const timerId = setTimeout(prewarm, 1500);
    return () => clearTimeout(timerId);
  }, []);

  // Update refs when config changes and close old relay connections
  useEffect(() => {
    const oldDisabledRelayKeys = new Set(disabledPresetUrls.current.map(relayUrlKey));
    const oldEnabledRoutingUrls = Array.from(
      new Set([...relayUrls.current, ...customRelayUrls.current]),
    ).filter((url) => !oldDisabledRelayKeys.has(relayUrlKey(url)));
    const oldDisabledPresetUrls = disabledPresetUrls.current;
    relayUrl.current = config.relayUrl;
    relayUrls.current = config.relayUrls || [config.relayUrl];
    customRelayUrls.current = config.customRelayUrls ?? [];
    disabledPresetUrls.current = config.disabledPresetUrls ?? [];

    const routingUrlsChanged =
      JSON.stringify(oldEnabledRoutingUrls) !== JSON.stringify(enabledRoutingUrls);
    const disabledUrlsChanged =
      JSON.stringify(oldDisabledPresetUrls) !== JSON.stringify(disabledPresetUrls.current);
    if ((routingUrlsChanged || disabledUrlsChanged) && pool.current) {
      debugLog('[NostrProvider] Relays changed from', oldEnabledRoutingUrls, 'to', enabledRoutingUrls);

      for (const oldUrl of oldEnabledRoutingUrls) {
        const remainsEnabledPreset = !disabledRelayKeys.has(relayUrlKey(oldUrl)) &&
          presetRelays?.some(({ url }) => url === oldUrl);
        if (!enabledRoutingUrls.includes(oldUrl) && !remainsEnabledPreset) {
          closeRelay(pool.current, oldUrl, '[NostrProvider] Closing old relay connection:');
        }
      }

      // NPool keys sockets by their literal URL. Apply the same URL identity
      // used by routing to every existing socket, including aliases.
      for (const [url, relay] of pool.current.relays) {
        const key = relayUrlKey(url);
        if (disabledRelayKeys.has(key) && !isRelayClosed(relay)) {
          closeRelay(pool.current, url, '[NostrProvider] Closing disabled preset relay connection:');
        } else if (!disabledRelayKeys.has(key) && oldDisabledRelayKeys.has(key)) {
          evictClosedRelay(pool.current, url);
        }
      }

      for (const url of enabledRoutingUrls) {
        debugLog('[NostrProvider] Opening relay connection:', url);
        openRelay(pool.current, url);
      }

      queryClient.resetQueries();
    }
  }, [
    config.relayUrl,
    config.relayUrls,
    config.customRelayUrls,
    config.disabledPresetUrls,
    disabledRelayKeys,
    enabledRoutingUrls,
    presetRelays,
    queryClient,
  ]);

  // Initialize NPool only once
  if (!pool.current) {
    debugLog('[NostrProvider] Creating NPool instance');
    const reqRouter = buildReqRouter({
      get relayUrl() { return relayUrl.current; },
      get relayUrls() { return relayUrls.current; },
      get customRelayUrls() { return customRelayUrls.current; },
      get disabledPresetUrls() { return disabledPresetUrls.current; },
      presetRelays,
      pickTopN,
      refreshSticky,
    });
    pool.current = new NPool({
      open(url: string) {
        verboseLog('[NostrProvider] Opening relay connection to:', url);
        const relay = new AwaitableRelay(url, {
          idleTimeout: false, // Disable idle timeout to prevent premature connection closure
          // Disabled to reduce console noise - enable for debugging relay issues
          // log: (log) => verboseLog(`[NRelay1:${log.ns}]`, log),
        });
        try {
          const socket = relay.socket;
          if (socket) {
            socket.addEventListener(WebsocketEvent.open, () => recordOpen(url));
            socket.addEventListener(WebsocketEvent.close, (_instance, ev) => {
              recordClose(url, ev?.wasClean === true);
            });
            socket.addEventListener(WebsocketEvent.error, () => recordError(url));
          }
        } catch {
          // socket wiring is best-effort; we still get telemetry from
          // req/publish wrappers below.
        }

        // Wrap relay.req to record per-URL latency for the relayHealth score.
        // Time from REQ start to first EVENT or EOSE per relay. Errors land via
        // the socket listeners above and don't reset the timer.
        const innerReq = relay.req.bind(relay);
        (relay as { req: typeof innerReq }).req = async function* (
          filters: Parameters<typeof innerReq>[0],
          opts?: Parameters<typeof innerReq>[1],
        ) {
          const reqHandle = recordReqStart(url);
          let resolved = false;
          try {
            for await (const msg of innerReq(filters, opts)) {
              if (!resolved && msg[0] === 'EVENT') {
                recordReqFirstResponse(reqHandle, true);
                resolved = true;
              } else if (!resolved && msg[0] === 'EOSE') {
                // A first-message EOSE means "I have no matching events" —
                // a healthy, empty result, NOT a failure. Counting it as an
                // error would penalize healthy relays that simply don't hold
                // the data when a query fans out across relays.
                recordReqFirstResponse(reqHandle, true);
                resolved = true;
              } else if (!resolved && msg[0] === 'CLOSED') {
                recordReqFirstResponse(reqHandle, false);
                resolved = true;
              }
              yield msg;
            }
          } finally {
            if (!resolved) recordReqStartClear(reqHandle);
          }
        };

        const innerEvent = relay.event.bind(relay);
        const publishRelayKey = relayUrlKey(url);
        const requireWritableRelay = () => {
          if (disabledPresetUrls.current.some((disabled) => relayUrlKey(disabled) === publishRelayKey)) {
            throw new Error('Relay is disabled');
          }
          if (isRelayClosed(relay)) throw new Error('Relay connection closed');
        };
        (relay as { event: typeof innerEvent }).event = async (
          event: NostrEvent,
          opts?: { signal?: AbortSignal },
        ) => {
          requireWritableRelay();
          try {
            // Views have a pace and a deadline. The socket's buffer knows neither, and
            // would send every view given up on at once when the connection is back.
            if (event.kind === VIEW_EVENT_KIND) {
              await relay.waitUntilOpen(opts?.signal);
              requireWritableRelay();
              // The relay send is synchronous even when its signal is aborted.
              opts?.signal?.throwIfAborted();
            }
            await innerEvent(event, opts);
            recordPublish(url, true);
          } catch (error) {
            recordPublish(url, false);
            throw error;
          }
        };

        verboseLog('[NostrProvider] NRelay1 instance created, readyState:', relay.socket?.readyState);
        return relay;
      },
      reqRouter,
      eventRouter: buildEventRouter({
        get relayUrl() { return relayUrl.current; },
        get relayUrls() { return relayUrls.current; },
        get customRelayUrls() { return customRelayUrls.current; },
        get disabledPresetUrls() { return disabledPresetUrls.current; },
        presetRelays,
        pickTopN,
      }),
    });

    // Wrap with caching layer for profile/contact queries
    cachedPool.current = createCachedNostr(pool.current, { getReadRoutes: reqRouter });
    debugLog('[NostrProvider] Wrapped NPool with caching layer');

    // Dev-only stats surface. Enabled when running in dev mode or when the
    // user has explicitly opted in via localStorage. Production users see
    // nothing; dev can inspect window.__DIVINE_RELAY_STATS__ in the console.
    if (typeof window !== 'undefined') {
      const enabled =
        import.meta.env.DEV ||
        window.localStorage.getItem('divine.debug.relays') === '1';
      if (enabled) {
        (window as unknown as { __DIVINE_RELAY_STATS__?: unknown }).__DIVINE_RELAY_STATS__ = {
          snapshot: () => relayHealthSnapshot(),
          reset: () => resetRelayHealth(),
          pickTopN: (urls: string[], n: number, kind?: number) => pickTopN(urls, n, kind),
        };
      }
    }
  }

  return (
    <NostrContext.Provider value={{ nostr: cachedPool.current || pool.current }}>
      {children}
    </NostrContext.Provider>
  );
};

export default NostrProvider;
