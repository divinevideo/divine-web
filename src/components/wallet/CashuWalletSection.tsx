// ABOUTME: The built-in Divine wallet panel: balance, mint, and topping up with a Lightning invoice
// ABOUTME: First-pass UI inside the existing wallet modal

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Check, Lightning, Plus } from '@phosphor-icons/react';
import QRCode from 'qrcode';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getDefaultCashuMints } from '@/config/wallet';
import { useCashuWallet } from '@/hooks/useCashuWallet';
import { useToast } from '@/hooks/useToast';

const DEPOSIT_POLL_MS = 3000;
const DEFAULT_DEPOSIT_SATS = 1000;

function mintLabel(mint: string): string {
  try {
    const url = new URL(mint);
    return `${url.host}${url.pathname === '/' ? '' : url.pathname}`;
  } catch {
    return mint;
  }
}

export function CashuWalletSection() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { available, restricted, checkFailed, confirmStanding, wallet, snapshot, load } = useCashuWallet({ active: true });
  const [mintUrl, setMintUrl] = useState(() => getDefaultCashuMints()[0] ?? '');
  const [isAddingMint, setIsAddingMint] = useState(false);
  const [depositAmount, setDepositAmount] = useState<string>(String(DEFAULT_DEPOSIT_SATS));
  const [isCreatingDeposit, setIsCreatingDeposit] = useState(false);
  const [qrCodeUrl, setQrCodeUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [isCollectingHeld, setIsCollectingHeld] = useState(false);

  const deposit = snapshot.deposits[snapshot.deposits.length - 1];
  const depositQuote = deposit?.quote;
  const depositMint = deposit?.mint;
  const depositRequest = deposit?.request;
  const depositSats = deposit?.amount;
  const checking = useRef(false);

  useEffect(() => {
    if (available) void load();
  }, [available, load]);

  // Collect the deposit as soon as its invoice is paid.
  useEffect(() => {
    if (!wallet || !depositQuote) return;
    let stopped = false;
    const check = async () => {
      // One check at a time: a slow mint or signer must not pile up a queue.
      if (checking.current) return;
      checking.current = true;
      try {
        const landed = await wallet.checkDeposit(depositQuote, depositMint);
        if (landed && !stopped) {
          toast({
            title: t('walletModal.depositLandedTitle'),
            description: t('walletModal.depositLandedDescription', { amount: (depositSats ?? 0).toLocaleString() }),
          });
        }
      } catch (error) {
        console.warn('[cashu] Deposit check failed', error);
      } finally {
        checking.current = false;
      }
    };
    const timer = setInterval(check, DEPOSIT_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [wallet, depositQuote, depositMint, depositSats, toast, t]);

  useEffect(() => {
    let cancelled = false;
    setQrCodeUrl('');
    if (!depositRequest) return;
    QRCode.toDataURL(depositRequest.toUpperCase(), { width: 512, margin: 2 })
      .then((url) => {
        if (!cancelled) setQrCodeUrl(url);
      })
      .catch((error) => console.error('Failed to generate QR code:', error));
    return () => {
      cancelled = true;
    };
  }, [depositRequest]);

  if (restricted) {
    return (
      <section className="space-y-4 px-4" data-testid="cashu-wallet-paused">
        <div>
          <h3 className="font-medium">{t('walletModal.divineWallet')}</h3>
          <p className="text-sm text-muted-foreground">{t('walletModal.walletPaused')}</p>
        </div>
      </section>
    );
  }
  if (checkFailed) {
    // Not a restriction: the account's standing could not be checked. Say so, and let the person try again.
    return (
      <section className="space-y-4 px-4" data-testid="cashu-wallet-check-failed">
        <div>
          <h3 className="font-medium">{t('walletModal.divineWallet')}</h3>
          <p className="text-sm text-muted-foreground">{t('walletModal.walletCheckFailed')}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void confirmStanding()}>
          {t('walletModal.retry')}
        </Button>
      </section>
    );
  }
  if (!available) return null;

  const handleAddMint = async () => {
    if (!wallet || !mintUrl.trim()) return;
    setIsAddingMint(true);
    try {
      await wallet.addMint(mintUrl);
      setMintUrl('');
    } catch (error) {
      toast({
        title: t('walletModal.mintAddFailedTitle'),
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    } finally {
      setIsAddingMint(false);
    }
  };

  const handleDeposit = async () => {
    const amount = parseInt(depositAmount, 10);
    if (!wallet || !Number.isSafeInteger(amount) || amount <= 0) return;
    setIsCreatingDeposit(true);
    try {
      await wallet.startDeposit(amount);
    } catch (error) {
      toast({
        title: t('walletModal.depositFailedTitle'),
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    } finally {
      setIsCreatingDeposit(false);
    }
  };

  // Nutzaps from blocked or muted accounts are never collected unasked. This is the asking.
  const handleCollectHeld = async () => {
    if (!wallet) return;
    setIsCollectingHeld(true);
    try {
      if ((await confirmStanding()) !== 'allowed') return;
      await wallet.claimNutzaps({ includeBlocked: true });
    } catch {
      toast({ description: t('walletModal.walletError'), variant: 'destructive' });
    } finally {
      setIsCollectingHeld(false);
    }
  };

  const handleCancelDeposit = async () => {
    if (!wallet || !deposit) return;
    try {
      await wallet.dismissDeposit(deposit.quote, deposit.mint);
    } catch (error) {
      // The deposit stays on screen: say why nothing happened.
      console.warn('[cashu] Could not cancel the deposit', error);
      toast({ description: t('walletModal.walletError'), variant: 'destructive' });
    }
  };

  const handleCopy = async () => {
    if (!deposit) return;
    await navigator.clipboard.writeText(deposit.request);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const addMintForm = (
    <div className="space-y-2">
      <Label htmlFor="cashu-mint-url">{t('walletModal.mintUrlLabel')}</Label>
      <div className="flex gap-2">
        <Input
          id="cashu-mint-url"
          placeholder="https://"
          value={mintUrl}
          onChange={(event) => setMintUrl(event.target.value)}
          className="min-w-0 flex-1"
        />
        <Button variant="outline" onClick={handleAddMint} disabled={isAddingMint || !mintUrl.trim()} className="shrink-0">
          <Plus className="h-4 w-4 mr-1" />
          {t('walletModal.addMint')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('walletModal.mintHelp')}</p>
    </div>
  );

  return (
    <section className="space-y-4 px-4" data-testid="cashu-wallet-section">
      <div>
        <h3 className="font-medium">{t('walletModal.divineWallet')}</h3>
        <p className="text-xs text-muted-foreground">{t('walletModal.divineWalletDescription')}</p>
      </div>

      {(snapshot.status === 'idle' || snapshot.status === 'loading') && (
        <p className="text-sm text-muted-foreground" data-testid="cashu-wallet-loading">{t('walletModal.walletLoading')}</p>
      )}

      {snapshot.status === 'unavailable' && (
        <p className="text-sm text-muted-foreground">{t('walletModal.walletUnavailable')}</p>
      )}

      {snapshot.status === 'error' && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">{t('walletModal.walletError')}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>{t('walletModal.retry')}</Button>
        </div>
      )}

      {snapshot.status === 'needs-mint' && addMintForm}

      {snapshot.status === 'ready' && (
        <>
          <div className="p-4 border rounded-lg">
            <p className="text-3xl font-bold" data-testid="cashu-wallet-balance">
              {t('zapDialog.satsAmount', { amount: snapshot.total.toLocaleString() })}
            </p>
            {snapshot.pendingTotal > 0 && (
              <p className="text-xs text-muted-foreground">
                {t('walletModal.pendingAmount', { amount: snapshot.pendingTotal.toLocaleString() })}
              </p>
            )}
            <ul className="mt-2 space-y-1">
              {snapshot.mints.map((mint) => (
                <li key={mint} className="flex justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate">{mintLabel(mint)}</span>
                  <span className="shrink-0">{(snapshot.balances[mint] ?? 0).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          </div>

          {snapshot.heldNutzaps.count > 0 && (
            <div className="space-y-2 rounded-lg border p-3" data-testid="cashu-wallet-held-nutzaps">
              <p className="text-xs text-muted-foreground">
                {t('walletModal.blockedNutzapsNote', { amount: snapshot.heldNutzaps.total.toLocaleString() })}
              </p>
              <Button variant="outline" size="sm" onClick={handleCollectHeld} disabled={isCollectingHeld}>
                {t('walletModal.collectBlockedNutzaps')}
              </Button>
            </div>
          )}

          {deposit ? (
            <div className="space-y-3">
              <p className="text-sm">{t('walletModal.depositInvoiceHelp', { amount: deposit.amount.toLocaleString() })}</p>
              <div className="flex justify-center">
                {qrCodeUrl ? (
                  <img src={qrCodeUrl} alt={t('walletModal.depositQrAlt')} className="w-56 h-56 rounded-lg" />
                ) : (
                  <div className="w-56 h-56 bg-muted animate-pulse rounded-lg" />
                )}
              </div>
              <div className="flex gap-2 min-w-0">
                <Input value={deposit.request} readOnly className="font-mono text-xs min-w-0 flex-1" onClick={(event) => event.currentTarget.select()} />
                <Button variant="outline" size="icon" onClick={handleCopy} className="shrink-0" aria-label={t('walletModal.copyInvoice')}>
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                </Button>
              </div>
              <Button variant="ghost" size="sm" className="w-full" onClick={() => void handleCancelDeposit()}>
                {t('walletModal.cancelDeposit')}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="cashu-deposit-amount">{t('walletModal.depositAmountLabel')}</Label>
              <div className="flex gap-2">
                <Input
                  id="cashu-deposit-amount"
                  type="number"
                  min={1}
                  value={depositAmount}
                  onChange={(event) => setDepositAmount(event.target.value)}
                  className="min-w-0 flex-1"
                />
                <Button onClick={handleDeposit} disabled={isCreatingDeposit} className="shrink-0">
                  <Lightning className="h-4 w-4 mr-1" />
                  {t('walletModal.deposit')}
                </Button>
              </div>
            </div>
          )}

          <p className="text-xs text-muted-foreground">{t('walletModal.localOnlyNote')}</p>
        </>
      )}
    </section>
  );
}
