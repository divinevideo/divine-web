// ABOUTME: Sends a zap to a creator, choosing how to pay: nutzap, Divine wallet, NWC, WebLN, or a QR invoice
// ABOUTME: Never tries a second way of paying once a payment's outcome is unknown

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { WebLNProvider } from 'webln';

import { API_CONFIG } from '@/config/api';
import { PRIMARY_RELAY } from '@/config/relays';
import { isNutzapSendEnabled } from '@/config/wallet';
import { useAppContext } from '@/hooks/useAppContext';
import { useAuthor } from '@/hooks/useAuthor';
import { type AccountStanding, useCashuWallet } from '@/hooks/useCashuWallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNWC } from '@/hooks/useNWCContext';
import { useToast } from '@/hooks/useToast';
import { WALLET_UNIT } from '@/lib/cashu/nip60';
import type { NutzapInfo } from '@/lib/cashu/nip61';
import {
  fetchVerifiedNutzapInfo,
  type NutzapInfoRelayClient,
  type VerifiedNutzapInfo,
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
  const { snapshot: walletSnapshot, confirmStanding, openWallet } = useCashuWallet();
  const [isZapping, setIsZapping] = useState(false);
  // Set before the first wait, so a second tap cannot start a second payment
  // while the first is still checking the account. State alone is too slow for that.
  const zapping = useRef(false);
  const [issuedInvoice, setIssuedInvoice] = useState<IssuedZapInvoice | null>(null);
  const apiUrl = API_CONFIG.funnelcake.baseUrl;

  const recipient = target?.pubkey;
  const lud16 = author.data?.metadata?.lud16;
  const lud06 = author.data?.metadata?.lud06;
  const hasLightningAddress = !!(lud16 || lud06);

  const fetchSendRouting = useCallback(async (
    targetPubkey: string,
    fetchOptions: { signal?: AbortSignal; restTimeoutMs?: number },
  ): Promise<VerifiedNutzapInfo | null> => fetchVerifiedNutzapInfo({
    apiUrl,
    nostr: nostr as NutzapInfoRelayClient,
    pubkey: targetPubkey,
    signal: fetchOptions.signal,
    restTimeoutMs: fetchOptions.restTimeoutMs,
    allowInsecureLocal: import.meta.env.DEV,
    requireComplete: true,
  }), [apiUrl, nostr]);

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

  // Say why a zap is refused: a restriction, or a check that could not be made. Not the same thing.
  const refuse = (standing: 'restricted' | 'unknown') => {
    const restricted = standing === 'restricted';
    setIssuedInvoice(null);
    toast({
      title: t(restricted ? 'zapDialog.pausedTitle' : 'zapDialog.checkFailedTitle'),
      description: t(restricted ? 'zapDialog.pausedDescription' : 'zapDialog.checkFailedDescription'),
      variant: 'destructive',
    });
  };

  const zap = async (amount: number, comment: string) => {
    if (!Number.isSafeInteger(amount) || amount <= 0) return;

    if (!user || !signer) {
      toast({ title: t('zapDialog.loginTitle'), description: t('zapDialog.loginDescription'), variant: 'destructive' });
      return;
    }
    if (!target) return;
    if (zapping.current) return;

    const succeed = (description: string) => {
      setIssuedInvoice(null);
      if (target.event) {
        void queryClient.invalidateQueries({ queryKey: ['video-zaps-raw', target.event.id] });
      }
      toast({ title: t('zapDialog.zappedTitle'), description });
      onZapSuccess?.();
    };
    const stopAsPending = () => {
      setIssuedInvoice(null);
      toast({ title: t('zapDialog.pendingTitle'), description: t('zapDialog.pendingDescription') });
      onZapSuccess?.();
    };
    // The built-in wallet stopped because the account may no longer pay: it was
    // restricted, or its standing could no longer be confirmed, after the check
    // above. No other wallet may pay instead.
    const stopAsPaused = async () => {
      const standing = await confirmStanding();
      refuse(standing === 'restricted' ? 'restricted' : 'unknown');
    };

    zapping.current = true;
    setIsZapping(true);
    setIssuedInvoice(null);
    try {
      // Before any way of paying: an account that may not send zaps must not
      // reach an outside wallet either, and "could not check" is not permission.
      const standing = await confirmStanding();
      if (standing !== 'allowed') return refuse(standing);
      // The wallet as it is now. The one this was rendered with may predate
      // the check above, when the account had no wallet yet.
      const wallet = await openWallet();
      if (wallet === 'account-changed') return refuse('unknown');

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
          // Asked again after the routing refresh, which can take seconds. The
          // wallet stops itself only when paused, which a renewed signer, another
          // account signing in or the dialog going away never sets.
          const allowedToNutzap = await confirmStanding();
          if (allowedToNutzap !== 'allowed') return refuse(allowedToNutzap);
          const sent = await wallet.sendNutzap(freshNutzapInfo, amount, target, comment, { refreshRouting });
          if (sent.status === 'paid') {
            return succeed(t('zapDialog.zappedFromWalletDescription', { amount: sent.delivered ?? amount }));
          }
          if (sent.status === 'unknown') return stopAsPending();
          if (sent.reason === 'paused') return stopAsPaused();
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
      const balance = wallet?.getSnapshot();
      if (nutzapStorageError === undefined && wallet && balance?.status === 'ready' && balance.total > amount) {
        // Asked again after the invoice fetch, for the same reason as before a nutzap.
        const allowedToPay = await confirmStanding();
        if (allowedToPay !== 'allowed') return refuse(allowedToPay);
        const paid = await wallet.payInvoice(newInvoice, { maxAmount: amount });
        if (paid.status === 'paid') return succeed(t('zapDialog.zappedFromWalletDescription', { amount }));
        if (paid.status === 'unknown') return stopAsPending();
        if (paid.reason === 'paused') return stopAsPaused();
      }

      // An outside wallet never asks whether the account may still pay, so it is
      // asked here, after any attempt by the built-in wallet. The answer comes
      // from the last check unless that is over a minute old.
      const stillAllowed = await confirmStanding();
      if (stillAllowed !== 'allowed') return refuse(stillAllowed);

      const nwcConnection = getActiveConnection();
      let triedNwc = false;
      if (nwcConnection?.connectionString && nwcConnection.isConnected) {
        triedNwc = true;
        // The first NWC payment after a page load fetches the wallet tools,
        // which can take seconds, so NWC asks once more before it sends.
        let standingAtNwc: AccountStanding | undefined;
        try {
          await sendPayment(nwcConnection, newInvoice, {
            mayPay: async () => {
              // Not permission until the check answers: one that fails leaves this unknown.
              standingAtNwc = 'unknown';
              standingAtNwc = await confirmStanding();
              return standingAtNwc === 'allowed';
            },
          });
          return succeed(t('zapDialog.zappedDescription', { amount }));
        } catch (error) {
          // Stopped before sending: no other wallet may pay instead.
          if (standingAtNwc && standingAtNwc !== 'allowed') return refuse(standingAtNwc);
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

      let triedWebln = false;
      if (webln) {
        // NWC can take a while to fail, and the account may have been
        // restricted meanwhile, so the answer above is checked again.
        if (triedNwc) {
          const allowedAfterNwc = await confirmStanding();
          if (allowedAfterNwc !== 'allowed') return refuse(allowedAfterNwc);
        }
        triedWebln = true;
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

      // 4. No wallet paid it: show the invoice to pay by hand. That is a way of
      // paying too, and an outside wallet can take a while to fail, so after
      // one was tried the account is asked about once more.
      if (triedNwc || triedWebln) {
        const allowedToShowInvoice = await confirmStanding();
        if (allowedToShowInvoice !== 'allowed') return refuse(allowedToShowInvoice);
      }
      setIssuedInvoice({ bolt11: newInvoice, amount });
    } catch (error) {
      console.error('Zap error:', error);
      toast({
        title: t('zapDialog.failedTitle'),
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    } finally {
      zapping.current = false;
      setIsZapping(false);
    }
  };

  /** Pay the already-issued Lightning invoice directly via WebLN without restarting the zap flow. */
  const payInvoiceWithWebLN = async () => {
    if (!issuedInvoice || !webln || zapping.current) return;
    zapping.current = true;
    setIsZapping(true);
    try {
      const standing = await confirmStanding();
      if (standing !== 'allowed') {
        refuse(standing);
        return;
      }
      if (target) {
        const wallet = await openWallet();
        if (wallet === 'account-changed') return refuse('unknown');
        const earlier = wallet ? await wallet.settleEarlierNutzap(target) : null;
        if (earlier?.status === 'paid') {
          setIssuedInvoice(null);
          if (target.event) {
            void queryClient.invalidateQueries({ queryKey: ['video-zaps-raw', target.event.id] });
          }
          toast({
            title: t('zapDialog.zappedTitle'),
            description: t('zapDialog.zappedFromWalletDescription', { amount: earlier.delivered ?? issuedInvoice.amount }),
          });
          onZapSuccess?.();
          return;
        }
        if (earlier) {
          setIssuedInvoice(null);
          toast({ title: t('zapDialog.pendingTitle'), description: t('zapDialog.pendingDescription') });
          onZapSuccess?.();
          return;
        }
      }
      // Recheck standing right before paying through an outside wallet, matching zap().
      const stillAllowed = await confirmStanding();
      if (stillAllowed !== 'allowed') {
        refuse(stillAllowed);
        return;
      }
      try {
        await webln.sendPayment(issuedInvoice.bolt11);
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
        return;
      }
      setIssuedInvoice(null);
      if (target?.event) {
        void queryClient.invalidateQueries({ queryKey: ['video-zaps-raw', target.event.id] });
      }
      toast({
        title: t('zapDialog.zappedTitle'),
        description: t('zapDialog.zappedDescription', { amount: issuedInvoice.amount }),
      });
      onZapSuccess?.();
    } catch (error) {
      console.error('Zap error:', error);
      toast({
        title: t('zapDialog.failedTitle'),
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    } finally {
      zapping.current = false;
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
