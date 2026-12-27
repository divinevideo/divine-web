import { nip19 } from 'nostr-tools';
import { useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import type { BunkerLogin } from '@/lib/bunkerSigner';
import { pairSigner } from '@/lib/signerPairing';

interface SignerPairingProps {
  onConfirm: (login: BunkerLogin) => void;
  onCancel: () => void;
}

export function SignerPairing({ onConfirm, onCancel }: SignerPairingProps) {
  const { t } = useTranslation();
  const [link, setLink] = useState('');
  const [image, setImage] = useState('');
  const [login, setLogin] = useState<BunkerLogin>();
  const [failed, setFailed] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const fail = () => {
      if (signal.aborted) return;
      controller.abort();
      setFailed(true);
    };
    pairSigner(signal, (uri) => {
      setLink(uri);
      void import('qrcode').then(({ toDataURL }) => toDataURL(uri, { width: 600, margin: 4 }))
        .then((data) => { if (!signal.aborted) setImage(data); }, fail);
    }).then((result) => { if (!signal.aborted) setLogin(result); }, fail);
    return () => controller.abort();
  }, []);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  }

  return (
    <div className="space-y-3 text-center" aria-live="polite">
      {failed ? (
        <p role="alert">{t('loginDialog.pairFailed')}</p>
      ) : login ? (
        <>
          <p className="break-all font-mono text-sm">{nip19.npubEncode(login.pubkey)}</p>
          <Button className="w-full" onClick={() => onConfirm(login)}>{t('loginDialog.tabSignIn')}</Button>
        </>
      ) : (
        <>
          <p className="text-sm">{t('loginDialog.scanSigner')}</p>
          {image ? <img src={image} alt={t('loginDialog.pairSigner')} className="mx-auto w-64 max-w-full rounded-xl" /> : t('loginDialog.connecting')}
          <div className="flex flex-wrap justify-center gap-2">
            <Button disabled={!link} onClick={() => window.location.assign(link)}>{t('loginDialog.openSigner')}</Button>
            <Button variant="outline" disabled={!link} onClick={copyLink}>
              {copied ? t('viewSourceDialog.copied') : t('loginDialog.copyLink')}
            </Button>
          </div>
          {copyFailed && <input aria-label={t('loginDialog.copyLink')} className="w-full bg-background" readOnly value={link} onFocus={(e) => e.target.select()} />}
        </>
      )}
      <Button variant="ghost" onClick={onCancel}>{t('loginDialog.cancel')}</Button>
    </div>
  );
}
