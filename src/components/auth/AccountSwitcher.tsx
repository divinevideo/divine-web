// NOTE: This file is stable and usually should not be modified.
// It is important that all functionality in this file is preserved, and should only be modified if explicitly requested.

import { lazy, Suspense, useEffect } from 'react';
import { CaretDown as ChevronDown, SignOut as LogOut, User as UserIcon, UserPlus, User, Gear as Settings, LinkSimple as Link2, CloudArrowUp as Server, Export, Wallet } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { isCashuWalletEnabled } from '@/config/wallet';
import { prefetchWhenIdle } from '@/lib/prefetchWhenIdle';
import { useNostrLogin } from '@nostrify/react/login';
import { useLoggedInAccounts, type Account } from '@/hooks/useLoggedInAccounts';
import { useDivineSession } from '@/hooks/useDivineSession';
import { clearLoginCookie, clearJwtCookie } from '@/lib/crossSubdomainAuth';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { getSafeProfileImage } from '@/lib/imageUtils';
import { getLocalNsecLogin } from '@/lib/localNsecAccount';
import { OVERLAY_LAYERS } from '@/lib/overlayLayers';
import { API_CONFIG } from '@/config/api';
import { RelaySelector } from '@/components/RelaySelector';
import { AccountSupporterStatus } from '@/components/AccountSupporterStatus';
import { LocalNsecBanner } from './LocalNsecBanner';

// The wallet panel and everything it pulls in stay out of the startup bundle; they load
// only where the built-in wallet is switched on.
const loadWalletModal = () => import('@/components/WalletModal');
const WalletModal = lazy(() => loadWalletModal().then((m) => ({ default: m.WalletModal })));

interface AccountSwitcherProps {
  onAddAccountClick: () => void;
}

export function AccountSwitcher({ onAddAccountClick }: AccountSwitcherProps) {
  const { t } = useTranslation();
  const { logins } = useNostrLogin();
  const { currentUser, otherUsers, setLogin, removeLogin } = useLoggedInAccounts();
  const { clearSession } = useDivineSession();
  const navigate = useNavigate();
  const hasCurrentUser = !!currentUser;

  useEffect(() => {
    // Fetched once the page is idle, so the first tap on the wallet item opens the panel at once.
    if (hasCurrentUser && isCashuWalletEnabled()) prefetchWhenIdle([loadWalletModal]);
  }, [hasCurrentUser]);

  if (!currentUser) return null;

  const localNsecLogin = getLocalNsecLogin(logins, currentUser.pubkey);

  const isJwtCurrentUser = currentUser.id.startsWith('jwt:');

  const getDisplayName = (account: Account): string => {
    return resolveDisplayName(account.metadata, account.pubkey);
  }

  const handleMyProfileClick = () => {
    const npub = nip19.npubEncode(currentUser.pubkey);
    navigate(`/profile/${npub}`);
  };

  const handleAccountPortabilityClick = () => {
    const url = API_CONFIG.accountPortability.url;
    if (url.startsWith('/')) {
      navigate(url);
      return;
    }

    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleLogout = () => {
    if (isJwtCurrentUser) {
      clearSession();
      clearJwtCookie();
      clearLoginCookie();
      return;
    }

    removeLogin(currentUser.id);
  };

  const walletMenuItem = isCashuWalletEnabled() ? (
    <DropdownMenuItem
      className='flex items-center gap-2 cursor-pointer p-2 rounded-md'
      onSelect={(e) => e.preventDefault()}
    >
      <Wallet className='w-4 h-4' />
      <span>{t('walletModal.walletSettings')}</span>
    </DropdownMenuItem>
  ) : null;

  return (
    <div className='account-switcher w-full min-w-0 max-w-full space-y-3'>
      {/* #182: the banner gates itself for protected minors. It must render
          unconditionally here so a restricted flip keeps it mounted (rendering
          null) and its command-boundary re-checks stay live; a gate at this
          level would unmount it mid-flight (dcadenas review on #476). */}
      {localNsecLogin ? <LocalNsecBanner nsec={localNsecLogin.data.nsec} /> : null}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button className='flex w-full min-w-0 items-center gap-3 rounded-full p-3 text-foreground transition-all hover:bg-accent'>
            <Avatar size="md">
              <AvatarImage src={getSafeProfileImage(currentUser.metadata.picture)} alt={getDisplayName(currentUser)} />
              <AvatarFallback>{getDisplayName(currentUser).charAt(0)}</AvatarFallback>
            </Avatar>
            <div className='hidden min-w-0 flex-1 truncate text-left md:block'>
              <p className='font-medium text-sm truncate'>{getDisplayName(currentUser)}</p>
              <AccountSupporterStatus />
            </div>
            <ChevronDown className='w-4 h-4 text-muted-foreground' />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className='w-56 p-2 animate-scale-in' onCloseAutoFocus={(e) => e.preventDefault()}>
          <DropdownMenuItem
            onClick={handleMyProfileClick}
            className='flex items-center gap-2 cursor-pointer p-2 rounded-md'
          >
            <User className='w-4 h-4' />
            <span>{t('accountSwitcher.myProfile')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => navigate('/settings/moderation')}
            className='flex items-center gap-2 cursor-pointer p-2 rounded-md'
          >
            <Settings className='w-4 h-4' />
            <span>{t('accountSwitcher.settings')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => navigate('/settings/linked-accounts')}
            className='flex items-center gap-2 cursor-pointer p-2 rounded-md'
          >
            <Link2 className='w-4 h-4' />
            <span>{t('accountSwitcher.linkedAccounts')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => navigate('/settings/relays')}
            className='flex items-center gap-2 cursor-pointer p-2 rounded-md'
          >
            <Server className='w-4 h-4' />
            <span>{t('accountSwitcher.relays', 'Relays')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={handleAccountPortabilityClick}
            className='flex items-center gap-2 cursor-pointer p-2 rounded-md'
          >
            <Export className='w-4 h-4' />
            <span>{t('accountSwitcher.accountPortability', 'Move your account')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => navigate('/supporters')} className='flex items-center gap-2 cursor-pointer p-2 rounded-md'>
            <span>{t('supporters.title')}</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t('accountSwitcher.switchRelay')}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={(e) => e.preventDefault()} className='p-2'>
            <RelaySelector className='w-full' contentClassName={OVERLAY_LAYERS.nestedOverlayFloating} />
          </DropdownMenuItem>
          {!isJwtCurrentUser ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t('accountSwitcher.switchAccount')}</DropdownMenuLabel>
              {otherUsers.map((user) => (
                <DropdownMenuItem
                  key={user.id}
                  onClick={() => setLogin(user.id)}
                  className='flex items-center gap-2 cursor-pointer p-2 rounded-md'
                >
                  <Avatar size="sm">
                    <AvatarImage src={getSafeProfileImage(user.metadata.picture)} alt={getDisplayName(user)} />
                    <AvatarFallback>{getDisplayName(user)?.charAt(0) || <UserIcon />}</AvatarFallback>
                  </Avatar>
                  <div className='flex-1 truncate'>
                    <p className='text-sm font-medium'>{getDisplayName(user)}</p>
                  </div>
                  {user.id === currentUser.id && <div className='w-2 h-2 rounded-full bg-primary'></div>}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
            </>
          ) : null}
          {/* Wallet entry point; shown only where the built-in wallet is switched on. Until the
              panel's code arrives, or if it fails to load, the item shows without opening it. */}
          {walletMenuItem ? (
            <ErrorBoundary fallback={walletMenuItem}>
              <Suspense fallback={walletMenuItem}>
                <WalletModal>{walletMenuItem}</WalletModal>
              </Suspense>
            </ErrorBoundary>
          ) : null}
          {!isJwtCurrentUser ? (
            <DropdownMenuItem
              onClick={onAddAccountClick}
              className='flex items-center gap-2 cursor-pointer p-2 rounded-md'
            >
              <UserPlus className='w-4 h-4' />
              <span>{t('accountSwitcher.addAnotherAccount')}</span>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            onClick={handleLogout}
            className='flex items-center gap-2 cursor-pointer p-2 rounded-md text-red-500'
          >
            <LogOut className='w-4 h-4' />
            <span>{t('accountSwitcher.logOut')}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
