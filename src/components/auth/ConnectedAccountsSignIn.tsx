// ABOUTME: Signed-out destination for links to Connected accounts.
// ABOUTME: Open the shared login dialog without leaving the requested URL.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import LoginDialog from './LoginDialog';

export function ConnectedAccountsSignIn() {
  const { t } = useTranslation();
  // The header and sidebar both listen to the global trigger. Open just this dialog.
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <div className="container max-w-4xl mx-auto px-4 py-8">
      <Card>
        <CardContent className="py-12 text-center">
          <h1 className="text-2xl font-bold">{t('linkedAccountsSettings.heading')}</h1>
          <p className="my-4 text-muted-foreground">{t('linkedAccountsSettings.authRequiredDescription')}</p>
          <Button onClick={() => setOpen(true)}>{t('auth.logIn')}</Button>
        </CardContent>
      </Card>
      <LoginDialog isOpen={open} onClose={close} onLogin={close} />
    </div>
  );
}
