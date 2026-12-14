import { useState, useEffect, useRef, forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Lightning as Zap, Copy, Check, ArrowSquareOut as ExternalLink, Sparkle, Heart, Star, Rocket, ArrowLeft, X } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerClose,
} from '@/components/ui/drawer';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { ZAP_PRESET_AMOUNTS } from '@/config/wallet';
import { useAuthor } from '@/hooks/useAuthor';
import { useBatchedAuthors } from '@/hooks/useBatchedAuthors';
import { useCashuWallet } from '@/hooks/useCashuWallet';
import { useToast } from '@/hooks/useToast';
import { useVideoZaps } from '@/hooks/useVideoZaps';
import { useZaps, type IssuedZapInvoice } from '@/hooks/useZaps';
import { useWallet } from '@/hooks/useWallet';
import { useIsMobile } from '@/hooks/useIsMobile';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import type { VerifiedZapEntry } from '@/lib/zaps/verifyVideoZaps';
import type { ZapTarget } from '@/lib/zaps/zapTarget';
import QRCode from 'qrcode';

interface ZapDialogProps {
  target: ZapTarget;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const PRESET_ICONS = [Sparkle, Heart, Zap, Star, Rocket];
const presetAmounts = ZAP_PRESET_AMOUNTS.map((amount, index) => ({ amount, icon: PRESET_ICONS[index] ?? Zap }));
const DEFAULT_AMOUNT = 100;

function formatSatAmount(sats: number, locale?: string): string {
  return new Intl.NumberFormat(locale || undefined, { maximumFractionDigits: 3 }).format(sats);
}

interface ZapContentProps {
  issuedInvoice: IssuedZapInvoice | null;
  amount: number | string;
  comment: string;
  isZapping: boolean;
  qrCodeUrl: string;
  copied: boolean;
  hasWebLN: boolean;
  walletBalance: number | null;
  canReceive: boolean;
  canRetryEligibility: boolean;
  retryEligibility: () => void;
  isResolvingRecipient: boolean;
  recentZaps: VerifiedZapEntry[];
  lightningTotalSats: number;
  cashuTotalSats: number;
  hasMoreZaps: boolean;
  isFetchingMoreZaps: boolean;
  isLoadMoreZapsError: boolean;
  onLoadMoreZaps: () => void;
  handleZap: () => void;
  handleCopy: () => void;
  openInWallet: () => void;
  setAmount: (amount: number | string) => void;
  setComment: (comment: string) => void;
  inputRef: React.RefObject<HTMLInputElement>;
  payInvoiceWithWebLN: () => void;
}

function RecentZapRow({ entry, locale }: { entry: VerifiedZapEntry; locale?: string }) {
  const { t } = useTranslation();
  const attributedPubkey = entry.attributionVerified && entry.senderPubkey ? entry.senderPubkey : undefined;
  const author = useAuthor(attributedPubkey);
  const displayName = attributedPubkey
    ? resolveDisplayName(author.data?.metadata, attributedPubkey)
    : t('zapDialog.cashuNutzapLabel');

  return (
    <li className="flex items-start justify-between gap-2 text-xs">
      <div className="min-w-0 flex-1">
        <span className="font-medium text-foreground truncate block">{displayName}</span>
        {entry.attributionVerified && entry.comment && (
          <p className="text-muted-foreground break-words line-clamp-2">{entry.comment}</p>
        )}
      </div>
      <span className="shrink-0 font-medium text-foreground">
        {t('zapDialog.satsAmount', { amount: formatSatAmount(entry.amountSats, locale) })}
      </span>
    </li>
  );
}

// Moved ZapContent outside of ZapDialog to prevent re-renders causing focus loss
const ZapContent = forwardRef<HTMLDivElement, ZapContentProps>(({
  issuedInvoice,
  amount,
  comment,
  isZapping,
  qrCodeUrl,
  copied,
  hasWebLN,
  walletBalance,
  canReceive,
  canRetryEligibility,
  retryEligibility,
  isResolvingRecipient,
  recentZaps,
  lightningTotalSats,
  cashuTotalSats,
  hasMoreZaps,
  isFetchingMoreZaps,
  isLoadMoreZapsError,
  onLoadMoreZaps,
  handleZap,
  handleCopy,
  openInWallet,
  setAmount,
  setComment,
  inputRef,
  payInvoiceWithWebLN,
}, ref) => {
  const { t, i18n } = useTranslation();
  const locale = i18n?.resolvedLanguage || i18n?.language;
  return (
  <div ref={ref}>
    {issuedInvoice ? (
      <div className="flex flex-col h-full min-h-0">
        {/* Payment amount display */}
        <div className="text-center pt-4">
          <div className="text-2xl font-bold">{t('zapDialog.satsAmount', { amount: formatSatAmount(issuedInvoice.amount, locale) })}</div>
        </div>

        <Separator className="my-4" />

        <div className="flex flex-col justify-center min-h-0 flex-1 px-2">
          {/* QR Code */}
          <div className="flex justify-center">
            <Card className="p-3 [@media(max-height:680px)]:max-w-[65vw] max-w-[95vw] mx-auto">
              <CardContent className="p-0 flex justify-center">
                {qrCodeUrl ? (
                  <img
                    src={qrCodeUrl}
                    alt={t('zapDialog.qrCodeAlt')}
                    className="w-full h-auto aspect-square max-w-full object-contain"
                  />
                ) : (
                  <div className="w-full aspect-square bg-muted animate-pulse rounded" />
                )}
              </CardContent>
            </Card>
          </div>

          {/* Invoice input */}
          <div className="space-y-2 mt-4">
            <Label htmlFor="invoice">{t('zapDialog.lightningInvoice')}</Label>
            <div className="flex gap-2 min-w-0">
              <Input
                id="invoice"
                value={issuedInvoice.bolt11}
                readOnly
                className="font-mono text-xs min-w-0 flex-1 overflow-hidden text-ellipsis"
                onClick={(e) => e.currentTarget.select()}
              />
              <Button
                variant="outline"
                size="icon"
                onClick={handleCopy}
                className="shrink-0"
              >
                {copied ? (
                  <Check className="h-4 w-4 text-green-600 dark:text-green-400" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </Button>
            </div>
          </div>

          {/* Payment buttons */}
          <div className="space-y-3 mt-4">
            {hasWebLN && (
              <Button
                onClick={payInvoiceWithWebLN}
                disabled={isZapping}
                className="w-full"
                size="lg"
              >
                <Zap className="h-4 w-4 mr-2" />
                {isZapping ? t('zapDialog.processing') : t('zapDialog.payWithWebLN')}
              </Button>
            )}

            <Button
              variant="outline"
              onClick={openInWallet}
              className="w-full"
              size="lg"
            >
              <ExternalLink className="h-4 w-4 mr-2" />
              {t('zapDialog.openInLightningWallet')}
            </Button>

            <div className="text-xs sm:text-[.65rem] text-muted-foreground text-center">
              {t('zapDialog.scanOrCopyHelp')}
            </div>
          </div>
        </div>
      </div>
    ) : !isResolvingRecipient && !canReceive ? (
      <div className="px-4 py-8 text-center space-y-2" data-testid="zap-cannot-receive">
        <p className="font-medium">{t('zapDialog.cannotReceiveTitle')}</p>
        <p className="text-sm text-muted-foreground">{t('zapDialog.cannotReceiveDescription')}</p>
        {canRetryEligibility && (
          <div className="pt-2">
            <Button variant="outline" size="sm" onClick={retryEligibility}>
              {t('walletModal.retry')}
            </Button>
          </div>
        )}
      </div>
    ) : (
      <>
        <div className="grid gap-3 px-4 py-4 w-full overflow-hidden">
          <ToggleGroup
            type="single"
            value={String(amount)}
            disabled={isZapping}
            onValueChange={(value) => {
              if (value) {
                setAmount(parseInt(value, 10));
              }
            }}
            className="grid grid-cols-5 gap-1 w-full"
          >
            {presetAmounts.map(({ amount: presetAmount, icon: Icon }) => (
              <ToggleGroupItem
                key={presetAmount}
                value={String(presetAmount)}
                disabled={isZapping}
                className="flex flex-col h-auto min-w-0 text-xs px-1 py-2"
              >
                <Icon className="h-4 w-4 mb-1" />
                <span className="truncate">{presetAmount}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div className="flex items-center gap-2">
            <div className="h-px flex-1 bg-muted" />
            <span className="text-xs text-muted-foreground">{t('zapDialog.or')}</span>
            <div className="h-px flex-1 bg-muted" />
          </div>
          <Input
            ref={inputRef}
            id="custom-amount"
            type="number"
            placeholder={t('zapDialog.customAmountPlaceholder')}
            value={amount}
            disabled={isZapping}
            onChange={(e) => setAmount(e.target.value)}
            className="w-full text-sm"
          />
          <Textarea
            id="custom-comment"
            placeholder={t('zapDialog.commentPlaceholder')}
            value={comment}
            disabled={isZapping}
            onChange={(e) => setComment(e.target.value)}
            className="w-full resize-none text-sm"
            rows={2}
          />
        </div>
        <div className="px-4 pb-4 space-y-2">
          {walletBalance !== null && (
            <p className="text-xs text-muted-foreground text-center" data-testid="zap-wallet-balance">
              {t('zapDialog.walletBalance', { amount: formatSatAmount(walletBalance, locale) })}
            </p>
          )}
          <Button onClick={handleZap} className="w-full" disabled={isZapping || isResolvingRecipient} size="default">
            {isZapping ? (
              t('zapDialog.creatingInvoice')
            ) : (
              <>
                <Zap className="h-4 w-4 mr-2" />
                {t('zapDialog.zapSats', { amount })}
              </>
            )}
          </Button>
        </div>
      </>
    )}
    {!issuedInvoice && (recentZaps.length > 0 || hasMoreZaps || isLoadMoreZapsError) && (
      <div className="px-4 pb-4 space-y-2" data-testid="zap-recent-list">
        <Separator />
        {recentZaps.length > 0 && (
          <>
            {lightningTotalSats > 0 && (
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground pt-1">
                <Zap className="h-3.5 w-3.5" />
                <span>{t('zapDialog.recentZapsSummary', { total: formatSatAmount(lightningTotalSats, locale) })}</span>
              </div>
            )}
            {cashuTotalSats > 0 && (
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground pt-1">
                <Zap className="h-3.5 w-3.5" />
                <span>{t('zapDialog.cashuProofsSummary', { total: formatSatAmount(cashuTotalSats, locale) })}</span>
              </div>
            )}
            {recentZaps.some((entry) => !entry.attributionVerified) && (
              <p className="text-xs text-muted-foreground">
                {t('zapDialog.cashuProofsNote')}
              </p>
            )}
            <ul className="space-y-2 max-h-36 overflow-y-auto pr-1">
              {recentZaps.map((entry) => (
                <RecentZapRow key={entry.id} entry={entry} locale={locale} />
              ))}
            </ul>
          </>
        )}
        {(hasMoreZaps || isLoadMoreZapsError) && (
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-xs"
            onClick={onLoadMoreZaps}
            disabled={isFetchingMoreZaps}
          >
            {t('zapDialog.loadMoreZaps')}
          </Button>
        )}
      </div>
    )}
  </div>
  );
});
ZapContent.displayName = 'ZapContent';


export function ZapDialog({ target, open, onOpenChange }: ZapDialogProps) {
  const { t } = useTranslation();
  const setOpen = onOpenChange;
  const { toast } = useToast();
  const { webln, hasWebLN, detectWebLN } = useWallet();
  const { load: loadWallet, available: walletAvailable } = useCashuWallet();
  const {
    zap,
    payInvoiceWithWebLN,
    isZapping,
    issuedInvoice,
    invoice,
    resetInvoice,
    canReceive,
    canRetryEligibility,
    retryEligibility,
    isResolvingRecipient,
    walletBalance,
  } = useZaps(target, webln, () => setOpen(false), { enabled: open });
  const videoZaps = useVideoZaps(target, { enabled: open && Boolean(target.event) });
  const recentZapSenders = videoZaps.entries
    .filter((entry) => entry.attributionVerified && entry.senderPubkey)
    .map((entry) => entry.senderPubkey!);
  useBatchedAuthors(open ? recentZapSenders : []);
  const [amount, setAmount] = useState<number | string>(DEFAULT_AMOUNT);
  const [comment, setComment] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [qrCodeUrl, setQrCodeUrl] = useState<string>('');
  const inputRef = useRef<HTMLInputElement>(null);
  const isMobile = useIsMobile();

  // Signers that prompt only unlock the wallet when the user opens something that needs it.
  useEffect(() => {
    if (open && walletAvailable) {
      void loadWallet();
    }
  }, [open, walletAvailable, loadWallet]);

  // Detect WebLN when dialog opens
  useEffect(() => {
    if (open && !hasWebLN) {
      detectWebLN();
    }
  }, [open, hasWebLN, detectWebLN]);

  // Generate QR code
  useEffect(() => {
    let isCancelled = false;

    const generateQR = async () => {
      if (!invoice) {
        setQrCodeUrl('');
        return;
      }

      try {
        const url = await QRCode.toDataURL(invoice.toUpperCase(), {
          width: 512,
          margin: 2,
          color: {
            dark: '#000000',
            light: '#FFFFFF',
          },
        });

        if (!isCancelled) {
          setQrCodeUrl(url);
        }
      } catch (err) {
        if (!isCancelled) {
          console.error('Failed to generate QR code:', err);
        }
      }
    };

    generateQR();

    return () => {
      isCancelled = true;
    };
  }, [invoice]);

  const handleCopy = async () => {
    if (invoice) {
      await navigator.clipboard.writeText(invoice);
      setCopied(true);
      toast({
        title: t('zapDialog.invoiceCopiedTitle'),
        description: t('zapDialog.invoiceCopiedDescription'),
      });
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const openInWallet = () => {
    if (invoice) {
      const lightningUrl = `lightning:${invoice}`;
      window.open(lightningUrl, '_blank');
    }
  };

  useEffect(() => {
    setAmount(DEFAULT_AMOUNT);
    resetInvoice();
    setCopied(false);
    setQrCodeUrl('');
  }, [open, resetInvoice]);

  const handleZap = () => {
    const finalAmount = typeof amount === 'string' ? parseInt(amount, 10) : amount;
    zap(finalAmount, comment);
  };

  const contentProps = {
    issuedInvoice,
    amount,
    comment,
    isZapping,
    qrCodeUrl,
    copied,
    hasWebLN,
    walletBalance,
    canReceive,
    canRetryEligibility,
    retryEligibility,
    isResolvingRecipient,
    recentZaps: videoZaps.entries,
    lightningTotalSats: videoZaps.lightningTotalSats,
    cashuTotalSats: videoZaps.cashuTotalSats,
    hasMoreZaps: videoZaps.hasMore,
    isFetchingMoreZaps: videoZaps.isFetchingMore,
    isLoadMoreZapsError: videoZaps.isLoadMoreError,
    onLoadMoreZaps: videoZaps.loadMore,
    handleZap,
    handleCopy,
    openInWallet,
    setAmount,
    setComment,
    inputRef,
    payInvoiceWithWebLN,
  };

  if (isMobile) {
    // Use drawer for entire mobile flow, make it full-screen when showing invoice
    return (
      <Drawer
        open={open}
        onOpenChange={(newOpen) => {
          // Reset invoice when closing
          if (!newOpen) {
            resetInvoice();
            setQrCodeUrl('');
          }
          setOpen(newOpen);
        }}
        dismissible={true} // Always allow dismissal via drag
        snapPoints={invoice ? [0.5, 0.75, 0.98] : [0.98]}
        activeSnapPoint={invoice ? 0.98 : 0.98}
        modal={true}
        shouldScaleBackground={false}
        fadeFromIndex={0}
      >
        <DrawerContent
          key={invoice ? 'payment' : 'form'}
          className={cn(
            "transition-all duration-300",
            invoice ? "h-full max-h-screen" : "max-h-[98vh]"
          )}
          data-testid="zap-modal"
        >
          <DrawerHeader className="text-center relative">
            {/* Back button when showing invoice */}
            {invoice && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  resetInvoice();
                  setQrCodeUrl('');
                }}
                className="absolute left-4 top-4 flex items-center gap-2"
              >
                <ArrowLeft className="h-4 w-4" />
              </Button>
            )}

            {/* Close button */}
            <DrawerClose asChild>
              <Button
                variant="ghost"
                size="sm"
                className="absolute right-4 top-4"
              >
                <X className="h-4 w-4" />
                <span className="sr-only">{t('zapDialog.close')}</span>
              </Button>
            </DrawerClose>

            <DrawerTitle className="text-lg break-words pt-2">
              {invoice ? t('zapDialog.lightningPaymentTitle') : t('zapDialog.sendAZapTitle')}
            </DrawerTitle>
            <DrawerDescription className="text-sm break-words text-center">
              {invoice ? (
                t('zapDialog.payWithLightningDescription')
              ) : (
                t('zapDialog.sendAZapDescription')
              )}
            </DrawerDescription>
          </DrawerHeader>
          <div className="flex-1 overflow-y-auto px-4 pb-4">
            <ZapContent {...contentProps} />
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-[425px] max-h-[95vh] overflow-hidden" data-testid="zap-modal">
        <DialogHeader>
          <DialogTitle className="text-lg break-words">
            {invoice ? t('zapDialog.lightningPaymentTitle') : t('zapDialog.sendAZapTitle')}
          </DialogTitle>
          <DialogDescription className="text-sm text-center break-words">
            {invoice ? (
              t('zapDialog.payWithLightningDescription')
            ) : (
              t('zapDialog.sendAZapDescription')
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="overflow-y-auto">
          <ZapContent {...contentProps} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
