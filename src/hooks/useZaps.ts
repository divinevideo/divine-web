// ABOUTME: Sends a zap to a creator, choosing how to pay: nutzap, Divine wallet, NWC, WebLN, or a QR invoice
// ABOUTME: Never tries a second way of paying once a payment's outcome is unknown

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { WebLNProvider } from 'webln';

import { API_CONFIG } from '@/config/api';
import { PRIMARY_RELAY } from '@/config/relays';
import { isNutzapSendEnabled } from '@/config/wallet';
import { useAppContext } from '@/hooks/useAppContext';
import { useAuthor } from '@/hooks/useAuthor';
import { useCashuWallet } from '@/hooks/useCashuWallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNWC } from '@/hooks/useNWCContext';
import { useToast } from '@/hooks/useToast';
import { WALLET_UNIT } from '@/lib/cashu/nip60';
import type { NutzapInfo } from '@/lib/cashu/nip61';
import {
  fetchVerifiedNutzapInfo,
  isRegressedNutzapInfo,
  type NutzapInfoRevision,
  type VerifiedNutzapInfo,
  type VerifiedNutzapInfoOutcome,
} from '@/lib/zaps/nutzapInfo';
import { NwcPaymentError } from '@/lib/zaps/nwcOutcome';
import { buildZapRequest, fetchZapInvoice, resolveZapEndpoint } from '@/lib/zaps/zapRequest';
import type { ZapTarget } from '@/lib/zaps/zapTarget';

const INVOICE_TIMEOUT_MS = 15000;
const NUTZAP_SEND_REFRESH_TIMEOUT_MS = 8000;
const NUTZAP_SEND_REST_TIMEOUT_MS = 2500;

/** Whether a recipient kind-10019 advertises at least one mint accepting sats (empty units means sat per NIP-61). */
function hasSatNutzapMint(info: NutzapInfo | null): boolean {
  return Boolean(info?.mints.some((mint) => mint.units.length === 0 || mint.units.includes(WALLET_UNIT)));
}

interface SendRoutingFloor {
  /** Highest verified kind-10019 revision seen for this recipient (active, expired, or withdrawn). */
  highestRevision?: NutzapInfoRevision;
  /**
   * Set when Funnelcake REST returns an authoritative `not_found` (404 withdrawal/expiry or 403 denial).
   * Prevents lagging WebSocket fallbacks (or stale in-flight REST responses started before the denial)
   * from re-enabling Cashu sends until a new Funnelcake REST lookup started after the denial returns
   * a non-regressed verified active kind-10019 event.
   */
  restDeniedOrWithdrawn: boolean;
  /** Monotonic counter incremented on every authoritative REST `not_found` denial for this recipient. */
  denialEpoch: number;
}

const MAX_TRACKED_SEND_FLOORS = 500;
const sendRoutingFloorsByClient = new WeakMap<QueryClient, Map<string, SendRoutingFloor>>();

function getSendRoutingFloors(queryClient: QueryClient): Map<string, SendRoutingFloor> {
  let floors = sendRoutingFloorsByClient.get(queryClient);
  if (!floors) {
    floors = new Map();
    sendRoutingFloorsByClient.set(queryClient, floors);
  }
  return floors;
}

function applySendRoutingOutcome(
  queryClient: QueryClient,
  pubkey: string,
  info: VerifiedNutzapInfo | null,
  outcome: VerifiedNutzapInfoOutcome | null,
  startedDenialEpoch: number,
): VerifiedNutzapInfo | null {
  const floors = getSendRoutingFloors(queryClient);
  const existing = floors.get(pubkey);
  const next: SendRoutingFloor = {
    highestRevision: existing?.highestRevision,
    restDeniedOrWithdrawn: existing?.restDeniedOrWithdrawn ?? false,
    denialEpoch: existing?.denialEpoch ?? 0,
  };

  const setFloor = (floor: SendRoutingFloor) => {
    if (floors.has(pubkey)) {
      floors.delete(pubkey);
    } else if (floors.size >= MAX_TRACKED_SEND_FLOORS) {
      const oldestKey = floors.keys().next().value;
      if (oldestKey !== undefined) floors.delete(oldestKey);
    }
    floors.set(pubkey, floor);
  };

  if (outcome?.kind === 'not_found') {
    next.restDeniedOrWithdrawn = true;
    next.denialEpoch += 1;
    setFloor(next);
    return null;
  }

  if (outcome?.kind === 'event') {
    if (next.highestRevision && isRegressedNutzapInfo(outcome.revision, next.highestRevision)) {
      return null;
    }
    // Always advance the cryptographically verified revision floor, even while a REST
    // denial is active, so REST cannot later clear the denial with an older superseded event.
    next.highestRevision = outcome.revision;
    if (outcome.source === 'ws') {
      setFloor(next);
      return next.restDeniedOrWithdrawn ? null : info;
    }
    if (outcome.active) {
      // Only a REST lookup started at or after the latest denial epoch may clear it.
      if (next.restDeniedOrWithdrawn && startedDenialEpoch < next.denialEpoch) {
        setFloor(next);
        return null;
      }
      next.restDeniedOrWithdrawn = false;
    }
    setFloor(next);
    return info;
  }

  if (info && next.restDeniedOrWithdrawn) {
    return null;
  }
  if (info && next.highestRevision && isRegressedNutzapInfo(info, next.highestRevision)) {
    return null;
  }
  return info;
}

const DEFINITE_WEBLN_REFUSAL_NAMES = new Set([
  'RejectionError',
  'MissingProviderError',
  'UnsupportedMethodError',
  'InvalidDataError',
  'RoutingError',
]);

/**
 * Treat a WebLN error as a definite non-payment refusal only when the provider
 * throws a known pre-payment WebLN refusal class/name, or a plain `Error` whose
 * entire message is an unambiguous standalone user refusal. Any named non-refusal
 * error (`TimeoutError`, `AbortError`, `TypeError`, `ConnectionError`, etc.) or
 * ambiguous message leaves settlement indeterminate and must stay pending.
 */
function isDefiniteWeblnRefusal(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (DEFINITE_WEBLN_REFUSAL_NAMES.has(error.name)) return true;
  if (error.name !== 'Error') return false;
  return /^user\s+(rejected|declined|cancell?ed|denied)(\s+(the\s+)?(request|payment|prompt))?\.?$/i.test(
    error.message.trim(),
  );
}

export interface IssuedZapInvoice {
  bolt11: string;
  amount: number;
}

export function useZaps(
  target: ZapTarget | null,
  webln: WebLNProvider | null,
  onZapSuccess?: () => void,
  options?: { enabled?: boolean },
) {
  const isEnabled = options?.enabled ?? true;
  const { t } = useTranslation();
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user, signer } = useCurrentUser();
  const { config } = useAppContext();
  const author = useAuthor(target?.pubkey);
  const { sendPayment, getActiveConnection } = useNWC();
  const { wallet, snapshot: walletSnapshot } = useCashuWallet();
  const [isZapping, setIsZapping] = useState(false);
  const [issuedInvoice, setIssuedInvoice] = useState<IssuedZapInvoice | null>(null);
  const apiUrl = API_CONFIG.funnelcake.baseUrl;

  const recipient = target?.pubkey;
  const lud16 = author.data?.metadata?.lud16;
  const lud06 = author.data?.metadata?.lud06;
  const hasLightningAddress = !!(lud16 || lud06);

  // Fetch recipient send routing while enforcing the shared QueryClient-scoped
  // monotonic revision floor and REST withdrawal/denial state across dialog
  // instances so a lagging relay fallback cannot roll back a newer signed
  // kind-10019 revision or re-enable Cashu sends after an authoritative REST miss.
  const fetchSendRouting = useCallback(async (
    targetPubkey: string,
    fetchOptions: { signal?: AbortSignal; restTimeoutMs?: number },
  ): Promise<VerifiedNutzapInfo | null> => {
    const startedDenialEpoch = getSendRoutingFloors(queryClient).get(targetPubkey)?.denialEpoch ?? 0;
    let outcome: VerifiedNutzapInfoOutcome | null = null;
    const info = await fetchVerifiedNutzapInfo({
      apiUrl,
      nostr: nostr as Parameters<typeof fetchVerifiedNutzapInfo>[0]['nostr'],
      pubkey: targetPubkey,
      signal: fetchOptions.signal,
      restTimeoutMs: fetchOptions.restTimeoutMs,
      allowInsecureLocal: import.meta.env.DEV,
      requireComplete: true,
      onOutcome: (observed) => {
        outcome = observed;
      },
    });
    return applySendRoutingOutcome(queryClient, targetPubkey, info, outcome, startedDenialEpoch);
  }, [apiUrl, nostr, queryClient]);

  // Payment routing is fetched fresh from REST (`GET /api/users/{pubkey}/events/10019`,
  // `no-store`) in its own non-retained cache entry, and re-fetched right before
  // committing ecash so replaced, expired, or withdrawn routing is never reused.
  const nutzapInfoQuery = useQuery<VerifiedNutzapInfo | null>({
    queryKey: ['nutzap-info-send', recipient ?? ''],
    enabled: isEnabled && !!recipient && isNutzapSendEnabled(),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
    queryFn: ({ signal }) => fetchSendRouting(recipient!, { signal }),
  });
  const nutzapInfo = nutzapInfoQuery.isSuccess && !nutzapInfoQuery.isFetching
    ? (nutzapInfoQuery.data ?? null)
    : null;

  // Verify live NIP-57 LNURL zap eligibility whenever the dialog opens so a
  // stale or zap-disabled Lightning address does not fail only on submit, and a
  // transient LNURL outage is retried on reopen or explicit retry.
  const zapEndpointQuery = useQuery<string | null>({
    queryKey: ['zap-endpoint', recipient ?? '', lud16 ?? '', lud06 ?? ''],
    enabled: isEnabled && !!recipient && hasLightningAddress,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
    queryFn: ({ signal }) => resolveZapEndpoint({ lud16, lud06 }, signal),
  });
  const hasUsableLightningRoute = zapEndpointQuery.isSuccess && !zapEndpointQuery.isFetching && Boolean(zapEndpointQuery.data);
  const hasUsableCashuRoute = hasSatNutzapMint(nutzapInfo);

  const isResolvingRecipient = author.isLoading
    || (isEnabled && Boolean(author.isFetching))
    || (isEnabled && isNutzapSendEnabled() && nutzapInfoQuery.isFetching)
    || (isEnabled && hasLightningAddress && zapEndpointQuery.isFetching);
  const canReceive = hasUsableLightningRoute || hasUsableCashuRoute;
  const canRetryEligibility = Boolean(recipient);

  // Refresh the creator's profile whenever the dialog opens/reopens so a newly
  // added Lightning address bypasses useAuthor's 30-minute profile cache.
  const lastRefreshedRecipientRef = useRef<string | null>(null);
  const authorRefetchRef = useRef(author.refetch);
  authorRefetchRef.current = author.refetch;
  useEffect(() => {
    if (!isEnabled || !recipient) {
      lastRefreshedRecipientRef.current = null;
      return;
    }
    if (lastRefreshedRecipientRef.current !== recipient) {
      lastRefreshedRecipientRef.current = recipient;
      void authorRefetchRef.current?.({ cancelRefetch: false });
    }
  }, [isEnabled, recipient]);

  const retryEligibility = useCallback(() => {
    if (!recipient) return;
    void authorRefetchRef.current?.({ cancelRefetch: false });
    if (hasLightningAddress) {
      void zapEndpointQuery.refetch();
    }
    if (isNutzapSendEnabled()) {
      void nutzapInfoQuery.refetch();
    }
  }, [hasLightningAddress, nutzapInfoQuery, recipient, zapEndpointQuery]);

  useEffect(() => () => {
    setIsZapping(false);
    setIssuedInvoice(null);
  }, []);

  const zap = async (amount: number, comment: string) => {
    if (!Number.isSafeInteger(amount) || amount <= 0) return;

    if (!user || !signer) {
      toast({ title: t('zapDialog.loginTitle'), description: t('zapDialog.loginDescription'), variant: 'destructive' });
      return;
    }
    if (!target) return;

    const succeed = (description: string) => {
      setIssuedInvoice(null);
      if (target.event) {
        void queryClient.invalidateQueries({ queryKey: ['video-zaps', target.event.id] });
      }
      toast({ title: t('zapDialog.zappedTitle'), description });
      onZapSuccess?.();
    };
    const stopAsPending = () => {
      setIssuedInvoice(null);
      toast({ title: t('zapDialog.pendingTitle'), description: t('zapDialog.pendingDescription') });
      onZapSuccess?.();
    };

    setIsZapping(true);
    setIssuedInvoice(null);
    try {
      // An earlier nutzap to this target that was never heard back from comes
      // first, whatever the balance is now: it may already have gone through.
      const earlier = wallet ? await wallet.settleEarlierNutzap(target) : null;
      if (earlier?.status === 'paid') {
        return succeed(t('zapDialog.zappedFromWalletDescription', { amount: earlier.delivered ?? amount }));
      }
      if (earlier) return stopAsPending();

      // 1. Nutzap: refresh recipient routing before and again inside the wallet
      // lock right before locking ecash so replaced, withdrawn, or expired kind
      // 10019 routing is never used even if waiting on another tab's wallet lock.
      let nutzapStorageError: string | undefined;
      if (wallet && isNutzapSendEnabled() && recipient) {
        const refreshRouting = () => fetchSendRouting(recipient, {
          signal: AbortSignal.timeout(NUTZAP_SEND_REFRESH_TIMEOUT_MS),
          restTimeoutMs: NUTZAP_SEND_REST_TIMEOUT_MS,
        });
        let freshNutzapInfo: VerifiedNutzapInfo | null = null;
        try {
          freshNutzapInfo = await refreshRouting();
        } catch {
          freshNutzapInfo = null;
        }
        if (freshNutzapInfo && wallet.canNutzap(freshNutzapInfo, amount)) {
          const sent = await wallet.sendNutzap(freshNutzapInfo, amount, target, comment, { refreshRouting });
          if (sent.status === 'paid') {
            return succeed(t('zapDialog.zappedFromWalletDescription', { amount: sent.delivered ?? amount }));
          }
          if (sent.status === 'unknown') return stopAsPending();
          if (sent.reason === 'storage-error') {
            nutzapStorageError = sent.message ?? '';
          }
        }
      }

      // 2. Lightning zap: get an invoice for a signed zap request.
      const endpoint = await resolveZapEndpoint({ lud16, lud06 });
      if (!endpoint) {
        if (nutzapStorageError !== undefined) {
          toast({
            title: t('zapDialog.walletStorageFailedTitle'),
            description: t('zapDialog.walletStorageFailedDescription'),
            variant: 'destructive',
          });
          return;
        }
        toast({
          title: t('zapDialog.cannotReceiveTitle'),
          description: t('zapDialog.cannotReceiveDescription'),
          variant: 'destructive',
        });
        return;
      }
      const amountMsat = amount * 1000;
      const zapRequest = await signer.signEvent(buildZapRequest({
        target,
        amountMsat,
        relays: [PRIMARY_RELAY.url, config.relayUrl],
        comment,
      }));
      const newInvoice = await fetchZapInvoice(endpoint, amountMsat, zapRequest, AbortSignal.timeout(INVOICE_TIMEOUT_MS));

      // 3. Pay it. Move to the next way of paying only after a definite failure.
      // Skip the Divine wallet melt when this send already hit an explicit
      // pre-dispatch storage failure so broken browser storage cannot throw
      // before NWC, WebLN, or the manual invoice fallback.
      if (nutzapStorageError === undefined && wallet && walletSnapshot.status === 'ready' && walletSnapshot.total > amount) {
        const paid = await wallet.payInvoice(newInvoice, { maxAmount: amount });
        if (paid.status === 'paid') return succeed(t('zapDialog.zappedFromWalletDescription', { amount }));
        if (paid.status === 'unknown') return stopAsPending();
      }

      const nwcConnection = getActiveConnection();
      if (nwcConnection?.connectionString && nwcConnection.isConnected) {
        try {
          await sendPayment(nwcConnection, newInvoice);
          return succeed(t('zapDialog.zappedDescription', { amount }));
        } catch (error) {
          console.error('NWC payment failed:', error);
          // Over a relay, most failures leave the outcome open. Only a definite one may fall through.
          if (!(error instanceof NwcPaymentError && error.outcome === 'failed')) return stopAsPending();
          toast({
            title: t('zapDialog.nwcFailedTitle'),
            description: t('zapDialog.railFailedDescription', { error: error instanceof Error ? error.message : '' }),
            variant: 'destructive',
          });
        }
      }

      if (webln) {
        try {
          await webln.sendPayment(newInvoice);
          return succeed(t('zapDialog.zappedDescription', { amount }));
        } catch (error) {
          console.error('WebLN payment failed:', error);
          if (!isDefiniteWeblnRefusal(error)) return stopAsPending();
          toast({
            title: t('zapDialog.weblnFailedTitle'),
            description: t('zapDialog.railFailedDescription', { error: error instanceof Error ? error.message : '' }),
            variant: 'destructive',
          });
        }
      }

      // 4. No wallet paid it: show the invoice to pay by hand.
      setIssuedInvoice({ bolt11: newInvoice, amount });
    } catch (error) {
      console.error('Zap error:', error);
      toast({
        title: t('zapDialog.failedTitle'),
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    } finally {
      setIsZapping(false);
    }
  };

  /** Pay the already-issued Lightning invoice directly via WebLN without restarting the zap flow. */
  const payInvoiceWithWebLN = async () => {
    if (!issuedInvoice || !webln || isZapping) return;
    setIsZapping(true);
    try {
      await webln.sendPayment(issuedInvoice.bolt11);
      setIssuedInvoice(null);
      if (target?.event) {
        void queryClient.invalidateQueries({ queryKey: ['video-zaps', target.event.id] });
      }
      toast({
        title: t('zapDialog.zappedTitle'),
        description: t('zapDialog.zappedDescription', { amount: issuedInvoice.amount }),
      });
      onZapSuccess?.();
    } catch (error) {
      console.error('WebLN payment failed:', error);
      if (!isDefiniteWeblnRefusal(error)) {
        setIssuedInvoice(null);
        toast({ title: t('zapDialog.pendingTitle'), description: t('zapDialog.pendingDescription') });
        onZapSuccess?.();
        return;
      }
      toast({
        title: t('zapDialog.weblnFailedTitle'),
        description: t('zapDialog.weblnRetryFailedDescription'),
        variant: 'destructive',
      });
    } finally {
      setIsZapping(false);
    }
  };

  const resetInvoice = useCallback(() => {
    setIssuedInvoice(null);
  }, []);

  return {
    zap,
    payInvoiceWithWebLN,
    isZapping,
    issuedInvoice,
    invoice: issuedInvoice?.bolt11 ?? null,
    resetInvoice,
    canReceive,
    canRetryEligibility,
    retryEligibility,
    isResolvingRecipient,
    nutzapInfo,
    walletBalance: walletSnapshot.status === 'ready' ? walletSnapshot.total : null,
  };
}
