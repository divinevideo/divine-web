// ABOUTME: Sends a zap to a creator, choosing how to pay: nutzap, Divine wallet, NWC, WebLN, or a QR invoice
// ABOUTME: Never tries a second way of paying once a payment's outcome is unknown

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { WebLNProvider } from 'webln';

import { PRIMARY_RELAY } from '@/config/relays';
import { isNutzapSendEnabled } from '@/config/wallet';
import { useAppContext } from '@/hooks/useAppContext';
import { useAuthor } from '@/hooks/useAuthor';
import { useCashuWallet } from '@/hooks/useCashuWallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNWC } from '@/hooks/useNWCContext';
import { useToast } from '@/hooks/useToast';
import { KIND_NUTZAP_INFO } from '@/lib/cashu/nip60';
import { parseNutzapInfo, type NutzapInfo } from '@/lib/cashu/nip61';
import { NwcPaymentError } from '@/lib/zaps/nwcOutcome';
import { buildZapRequest, fetchZapInvoice, resolveZapEndpoint } from '@/lib/zaps/zapRequest';
import type { ZapTarget } from '@/lib/zaps/zapTarget';

const NUTZAP_INFO_TIMEOUT_MS = 5000;
const INVOICE_TIMEOUT_MS = 15000;

/** A timeout says nothing about whether the wallet paid; it must not be treated as a failure. */
function isUnknownOutcome(error: unknown): boolean {
  return error instanceof Error && /timed? ?out|timeout/i.test(error.message);
}

export function useZaps(
  target: ZapTarget | null,
  webln: WebLNProvider | null,
  onZapSuccess?: () => void,
) {
  const { t } = useTranslation();
  const { nostr } = useNostr();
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
  const [invoice, setInvoice] = useState<string | null>(null);

  const recipient = target?.pubkey;
  const lud16 = author.data?.metadata?.lud16;
  const lud06 = author.data?.metadata?.lud06;
  const hasLightningAddress = !!(lud16 || lud06);

  // The API does not serve kind 10019 yet, so this is one relay read per
  // opened zap dialog. It is never issued per feed card.
  const nutzapInfoQuery = useQuery<NutzapInfo | null>({
    queryKey: ['nutzap-info', recipient ?? ''],
    enabled: !!recipient && isNutzapSendEnabled(),
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const events = await nostr.query(
        [{ kinds: [KIND_NUTZAP_INFO], authors: [recipient!], limit: 1 }],
        { signal: AbortSignal.any([signal, AbortSignal.timeout(NUTZAP_INFO_TIMEOUT_MS)]), relays: [PRIMARY_RELAY.url] },
      );
      const newest = events.sort((a, b) => b.created_at - a.created_at)[0];
      return newest ? parseNutzapInfo(newest, { allowInsecureLocal: import.meta.env.DEV }) : null;
    },
  });
  const nutzapInfo = nutzapInfoQuery.data ?? null;

  const isResolvingRecipient = author.isLoading || (nutzapInfoQuery.isLoading && nutzapInfoQuery.fetchStatus !== 'idle');
  const canReceive = hasLightningAddress || nutzapInfo !== null;

  useEffect(() => () => {
    setIsZapping(false);
    setInvoice(null);
  }, []);

  const zap = async (amount: number, comment: string) => {
    if (!Number.isSafeInteger(amount) || amount <= 0) return;

    if (!user || !signer) {
      toast({ title: t('zapDialog.loginTitle'), description: t('zapDialog.loginDescription'), variant: 'destructive' });
      return;
    }
    if (!target) return;
    if (zapping.current) return;

    const succeed = (description: string) => {
      setInvoice(null);
      toast({ title: t('zapDialog.zappedTitle'), description });
      onZapSuccess?.();
    };
    const stopAsPending = () => {
      setInvoice(null);
      toast({ title: t('zapDialog.pendingTitle'), description: t('zapDialog.pendingDescription') });
      onZapSuccess?.();
    };
    // Say why a zap is refused: a restriction, or a check that could not be made. Not the same thing.
    const refuse = (standing: 'restricted' | 'unknown') => {
      const restricted = standing === 'restricted';
      setInvoice(null);
      toast({
        title: t(restricted ? 'zapDialog.pausedTitle' : 'zapDialog.checkFailedTitle'),
        description: t(restricted ? 'zapDialog.pausedDescription' : 'zapDialog.checkFailedDescription'),
        variant: 'destructive',
      });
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
    setInvoice(null);
    try {
      // Before any way of paying: an account that may not send zaps must not
      // reach an outside wallet either, and "could not check" is not permission.
      const standing = await confirmStanding();
      if (standing !== 'allowed') return refuse(standing);
      // The wallet as it is now. The one this was rendered with may predate
      // the check above, when the account had no wallet yet.
      const wallet = await openWallet();

      // An earlier nutzap to this target that was never heard back from comes
      // first, whatever the balance is now: it may already have gone through.
      const earlier = wallet ? await wallet.settleEarlierNutzap(target) : null;
      if (earlier?.status === 'paid') {
        return succeed(t('zapDialog.zappedFromWalletDescription', { amount: earlier.delivered ?? amount }));
      }
      if (earlier) return stopAsPending();

      // 1. Nutzap: ecash straight to the creator's wallet, no Lightning hop.
      if (wallet && nutzapInfo && wallet.canNutzap(nutzapInfo, amount)) {
        const sent = await wallet.sendNutzap(nutzapInfo, amount, target, comment);
        if (sent.status === 'paid') {
          return succeed(t('zapDialog.zappedFromWalletDescription', { amount: sent.delivered ?? amount }));
        }
        if (sent.status === 'unknown') return stopAsPending();
        if (sent.reason === 'paused') return stopAsPaused();
      }

      // 2. Lightning zap: get an invoice for a signed zap request.
      const endpoint = await resolveZapEndpoint({ lud16, lud06 });
      if (!endpoint) {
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
      const balance = wallet?.getSnapshot();
      if (wallet && balance?.status === 'ready' && balance.total > amount) {
        const paid = await wallet.payInvoice(newInvoice, { maxAmount: amount });
        if (paid.status === 'paid') return succeed(t('zapDialog.zappedFromWalletDescription', { amount }));
        if (paid.status === 'unknown') return stopAsPending();
        if (paid.reason === 'paused') return stopAsPaused();
      }

      // The built-in wallet asks whether the account may still pay each time it
      // is used. An outside wallet does not, so it is asked once more here. The
      // answer comes from the last check unless that is over a minute old.
      const stillAllowed = await confirmStanding();
      if (stillAllowed !== 'allowed') return refuse(stillAllowed);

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
          if (isUnknownOutcome(error)) return stopAsPending();
          toast({
            title: t('zapDialog.weblnFailedTitle'),
            description: t('zapDialog.railFailedDescription', { error: error instanceof Error ? error.message : '' }),
            variant: 'destructive',
          });
        }
      }

      // 4. No wallet paid it: show the invoice to pay by hand.
      setInvoice(newInvoice);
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
    setInvoice(null);
  }, []);

  return {
    zap,
    isZapping,
    invoice,
    setInvoice,
    resetInvoice,
    canReceive,
    isResolvingRecipient,
    walletBalance: walletSnapshot.status === 'ready' ? walletSnapshot.total : null,
  };
}
