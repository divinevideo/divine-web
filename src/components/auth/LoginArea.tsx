// NOTE: This file is stable and usually should not be modified.
// It is important that all functionality in this file is preserved, and should only be modified if explicitly requested.

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { User } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button.tsx';
import LoginDialog from './LoginDialog';
import { useLoggedInAccounts } from '@/hooks/useLoggedInAccounts';
import { AccountSwitcher } from './AccountSwitcher';
import { cn } from '@/lib/utils';
import { useLoginDialog } from '@/contexts/LoginDialogContext';
import { consumeRegistrationDialogRequest, consumeSignInDialogRequest } from '@/lib/registrationDialogRequest';

export interface LoginAreaProps {
  className?: string;
}

export function LoginArea({ className }: LoginAreaProps) {
  const { t } = useTranslation();
  const { currentUser } = useLoggedInAccounts();
  const { isOpen: globalLoginDialogOpen, closeLoginDialog } = useLoginDialog();
  const [localLoginDialogOpen, setLocalLoginDialogOpen] = useState(false);
  const [localInitialTab, setLocalInitialTab] = useState<'register' | 'signin'>('signin');

  useEffect(() => {
    const requestedRegistration = consumeRegistrationDialogRequest();
    const requestedSignIn = consumeSignInDialogRequest();
    if (requestedRegistration) {
      setLocalInitialTab('register');
      setLocalLoginDialogOpen(true);
    } else if (requestedSignIn) {
      setLocalInitialTab('signin');
      setLocalLoginDialogOpen(true);
    }
  }, []);

  // Combine global and local dialog open states
  const loginDialogOpen = globalLoginDialogOpen || localLoginDialogOpen;

  // When local dialog closes, also close global dialog
  const handleCloseLoginDialog = () => {
    setLocalLoginDialogOpen(false);
    closeLoginDialog();
  };

  const handleLogin = () => {
    handleCloseLoginDialog();
  };

  return (
    <div className={cn("inline-flex items-center justify-center gap-2", className)}>
      {currentUser ? (
        <AccountSwitcher onAddAccountClick={() => {
          setLocalInitialTab('signin');
          setLocalLoginDialogOpen(true);
        }} />
      ) : (
        <Button
          onClick={() => {
            setLocalInitialTab('signin');
            setLocalLoginDialogOpen(true);
          }}
          variant="sticker"
          className='flex items-center gap-2 px-4 py-2 font-medium transition-all animate-scale-in'
        >
          <User className='w-4 h-4' />
          <span className='truncate'>{t('auth.logIn')}</span>
        </Button>
      )}

      <LoginDialog
        initialTab={localLoginDialogOpen ? localInitialTab : 'signin'}
        isOpen={loginDialogOpen}
        onClose={handleCloseLoginDialog}
        onLogin={handleLogin}
      />
    </div>
  );
}
