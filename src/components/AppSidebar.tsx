// ABOUTME: TikTok-style left sidebar navigation for desktop
// ABOUTME: Shows main nav, login/signup, expandable Divine links section

import { Link, useLocation } from 'react-router-dom';
import { House as Home, Compass, MagnifyingGlass as Search, Bell, User, Sun, Moon, CaretDown as ChevronDown, Headphones, ChartBar as BarChart3, Gear, Wallet, SquaresFour as LayoutGrid, Rss, ChatCircle as MessageCircle, TrendUp, Handshake, Heart, Trophy, ChatsCircle, Television } from '@phosphor-icons/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCategories } from '@/hooks/useCategories';
import { nip19 } from 'nostr-tools';

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { useTheme } from '@/hooks/useTheme';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useUnreadNotificationCount } from '@/hooks/useNotifications';
import { useDmCapability, useUnreadDmCount } from '@/hooks/useDirectMessages';
import { useSubdomainNavigate } from '@/hooks/useSubdomainNavigate';
import { getSubdomainUser } from '@/hooks/useSubdomainUser';
import { LoginArea } from '@/components/auth/LoginArea';
import { cn } from '@/lib/utils';
import { isChatEnabled } from '@/lib/chat/config';
import { feedUrls } from '@/lib/feedUrls';
import { usePlatformStats } from '@/hooks/usePlatformStats';
import { LanguageMenu } from '@/components/LanguageMenu';
import { SocialLinks } from '@/components/SocialLinks';
import { getTranslatedCategoryLabel } from '@/lib/constants/categoryLabels';
import { getSupportDmConversationPath } from '@/lib/dmAccessPolicy';
import { APP_STORE_URL, PLAY_STORE_URL } from '@/lib/mobileStoreLinks';
import { SmartLink } from '@/components/SmartLink';
import { SidebarWalletEntry } from '@/components/SidebarWalletEntry';
import { isCashuWalletEnabled } from '@/config/wallet';
import { DIVINE_TV_URL } from '@/config/divineServices';

type NavItemProps = {
  icon: React.ReactNode;
  label: string;
  isActive?: boolean;
} & ({ to: string; onClick?: never } | { to?: never; onClick: () => void });

function navItemClassName(isActive?: boolean) {
  return cn(
    "group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-[15px] transition-all duration-150",
    isActive
      ? "bg-primary text-primary-foreground font-medium brand-offset-shadow-sm-dark"
      : "text-muted-foreground font-normal hover:bg-muted hover:text-foreground hover:font-medium"
  );
}

/**
 * The account the wallet entry is for: the signed-in account, held while a hosted session
 * renews. `useCurrentUser` reports nobody for that round trip, and without the hold the entry
 * and a panel opened from it would be torn down and rebuilt. Any other change goes through at
 * once, a sign-in still being looked up included, so a panel opened for one account is never
 * carried into the next.
 */
function useWalletAccount(pubkey: string | undefined, isRenewingSession: boolean): string | undefined {
  const [account, setAccount] = useState(pubkey);
  const renewing = isRenewingSession && !pubkey;
  if (!renewing && account !== pubkey) setAccount(pubkey);
  return account;
}

function NavItem({ icon, label, onClick, isActive, to }: NavItemProps) {
  const className = navItemClassName(isActive);
  const content = (
    <>
      <span className={cn(
        "transition-transform duration-150",
        to !== undefined && "shrink-0",
        !isActive && "group-hover:scale-105"
      )}>
        {icon}
      </span>
      <span>{label}</span>
    </>
  );

  if (to !== undefined) {
    return (
      <SmartLink
        to={to}
        aria-current={isActive ? 'page' : undefined}
        className={cn(className, 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')}
      >
        {content}
      </SmartLink>
    );
  }

  return (
    <button onClick={onClick} className={className}>
      {content}
    </button>
  );
}

export function AppSidebar({ className }: { className?: string }) {
  const navigate = useSubdomainNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const subdomainUser = getSubdomainUser();
  const { displayTheme, setTheme } = useTheme();
  const { user, isRenewingSession } = useCurrentUser();
  const walletAccount = useWalletAccount(user?.pubkey, isRenewingSession);
  const { canUseDirectMessages } = useDmCapability();
  const { data: unreadCount } = useUnreadNotificationCount();
  const { data: unreadDmCount } = useUnreadDmCount();
  const [categoriesOpen, setCategoriesOpen] = useState(true);
  const [rssOpen, setRssOpen] = useState(false);
  const [divineOpen, setDivineOpen] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);

  const { data: platformStats } = usePlatformStats();
  const { data: categories } = useCategories();
  // Funnelcake answers 200 with vine_videos: 0 when its count query fails, so a
  // zero means the total is unknown. Show nothing rather than "0 Vines recovered".
  const vineVideos = platformStats?.vine_videos;
  const classicVinesRecovered = vineVideos ? vineVideos.toLocaleString() : undefined;

  // Prerendered routes are served from a directory (dist/services/index.html),
  // and Cloudflare Pages 308-redirects /services to /services/. Match the
  // trailing-slash form too so a direct hit highlights the same nav item that
  // an in-app navigation does.
  const isActive = (path: string) =>
    location.pathname === path || location.pathname === `${path}/`;
  const isDiscoveryActive = () =>
    location.pathname === '/discovery' || location.pathname.startsWith('/discovery/');
  const isPopularActive = () => location.pathname === '/popular';
  const isMessagesActive = () =>
    location.pathname === '/messages' || location.pathname.startsWith('/messages/');
  const isChatActive = () =>
    location.pathname === '/chat' || location.pathname.startsWith('/chat/');
  const isCategoryActive = (name: string) => location.pathname === `/category/${name}`;
  const isSettingsActive = () => location.pathname.startsWith('/settings/');

  const toggleTheme = () => {
    setTheme(displayTheme === 'dark' ? 'light' : 'dark');
  };

  const profilePath = user?.pubkey
    ? `/profile/${nip19.npubEncode(user.pubkey)}`
    : null;

  return (
    <aside
      className={cn(
        "fixed left-0 top-0 z-40 flex h-svh w-[240px] flex-col border-r border-border bg-background py-safe pl-safe",
        className
      )}
    >
      {/* Logo - Fixed */}
      <div className="flex h-14 shrink-0 items-center px-5">
        <button
          onClick={() => navigate('/')}
          aria-label="Go to home"
          className="transition-opacity hover:opacity-80"
        >
          <img
            src="/divine-logo.svg"
            alt="Divine"
            className="h-[22px]"
          />
        </button>
      </div>

      {/* Scrollable Content Area */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden">
        {/* Account - first, so the account menu (profile, settings, wallet, log out)
            is in view when the page opens. One place for signed-in and signed-out
            alike: moving it between the two would rebuild it mid sign-in. It scrolls
            with the rest because a browser-only account shows a tall backup notice here.
            The top padding keeps the Log in button's hover lift and focus ring clear of
            the scroll area's edge, which clips them: 2px of lift plus a 4px ring. */}
        <div className="px-4 pt-1.5 pb-4">
          {subdomainUser ? (
            <a
              href={`https://${subdomainUser.apexDomain}/`}
              className="flex w-full items-center justify-center rounded-lg border border-border h-11 text-[15px] font-medium text-foreground transition-colors hover:border-primary hover:text-primary"
            >
              {t('auth.logInOnDivine')}
            </a>
          ) : (
            <LoginArea
              className={cn(
                "flex-col gap-2.5 w-full",
                // Layout only: fill sidebar width, center, tweak height/type.
                // Do NOT override the button's border/radius here — the sticker
                // variant (the Divine brand-compliant hero treatment) provides
                // its own 2px dark-green border, 14px radius, and offset shadow.
                // Forcing a plain rounded-lg or border-border here would clobber
                // the brand look (and did, until 2026-04-17).
                "[&>button]:w-full [&>button]:justify-center [&>button]:h-11 [&>button]:text-[15px]",
                "[&_.account-switcher]:w-full"
              )}
            />
          )}
        </div>

        {/* App Store Badges */}
        <div className="flex flex-col gap-2 px-5 pb-2">
          <a
            href={APP_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Download Divine on the App Store"
            className="block transition-opacity hover:opacity-80"
          >
            <img
              src="/store-badges/app-store-badge.svg"
              alt="Download on the App Store"
              className="h-10 w-auto"
            />
          </a>
          <a
            href={PLAY_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Get Divine on Google Play"
            className="block transition-opacity hover:opacity-80"
          >
            <img
              src="/store-badges/google-play-badge.png"
              alt="Get it on Google Play"
              className="h-[58px] w-auto -ml-[10px]"
            />
          </a>
        </div>

        {/* Main Navigation */}
        <nav className="flex flex-col gap-0.5 px-3 pt-2">
          <NavItem
            icon={<Heart className="h-[18px] w-[18px]" weight={isActive('/supporters') ? 'fill' : 'bold'} />}
            label={t('supporters.title')}
            onClick={() => navigate('/supporters')}
            isActive={isActive('/supporters')}
          />

          <NavItem
            icon={<Search className="h-[18px] w-[18px]" weight={isActive('/search') ? 'fill' : 'bold'} />}
            label={t('nav.search')}
            onClick={() => navigate('/search')}
            isActive={isActive('/search')}
          />

          {(!subdomainUser || user) && (
            <NavItem
              icon={<Home className="h-[18px] w-[18px]" weight={isActive('/') ? 'fill' : 'bold'} />}
              label={t('nav.home')}
              onClick={() => navigate('/')}
              isActive={isActive('/')}
            />
          )}

          <NavItem
            icon={<Compass className="h-[18px] w-[18px]" weight={isDiscoveryActive() ? 'fill' : 'bold'} />}
            label={t('nav.discover')}
            onClick={() => navigate('/discovery')}
            isActive={isDiscoveryActive()}
          />

          <NavItem
            icon={<TrendUp className="h-[18px] w-[18px]" weight={isPopularActive() ? 'fill' : 'bold'} />}
            label={t('nav.popular')}
            onClick={() => navigate('/popular')}
            isActive={isPopularActive()}
          />

          <NavItem
            icon={<Trophy className="h-[18px] w-[18px]" weight={isActive('/leaderboard') ? 'fill' : 'bold'} />}
            label={t('leaderboardPage.heading')}
            onClick={() => navigate('/leaderboard')}
            isActive={isActive('/leaderboard')}
          />

          <NavItem
            icon={<LayoutGrid className="h-[18px] w-[18px]" weight={isActive('/services') ? 'fill' : 'bold'} />}
            label={t('nav.services')}
            onClick={() => navigate('/services')}
            isActive={isActive('/services')}
          />

          <a
            href={DIVINE_TV_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(navItemClassName(), 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')}
          >
            <span className="shrink-0 transition-transform duration-150 group-hover:scale-105">
              <Television className="h-[18px] w-[18px]" weight="bold" />
            </span>
            <span>Divine TV</span>
          </a>

          {isChatEnabled() && (
            <NavItem
              icon={<ChatsCircle className="h-[18px] w-[18px]" weight={isChatActive() ? 'fill' : 'bold'} />}
              label={t('nav.communityChat')}
              onClick={() => navigate('/chat')}
              isActive={isChatActive()}
            />
          )}

          {user && canUseDirectMessages && (
            <NavItem
              icon={
                <div className="relative">
                  <MessageCircle className="h-[18px] w-[18px]" weight={isMessagesActive() ? 'fill' : 'bold'} />
                  {(unreadDmCount ?? 0) > 0 && (
                    <span className="absolute -top-1 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-0.5 text-[9px] font-bold text-primary-foreground">
                      {(unreadDmCount ?? 0) > 99 ? '99+' : unreadDmCount}
                    </span>
                  )}
                </div>
              }
              label={t('support.messageSupportTitle')}
              onClick={() => navigate(getSupportDmConversationPath())}
              isActive={isMessagesActive()}
            />
          )}

          {user && (
            <NavItem
              icon={
                <div className="relative">
                  <Bell className="h-[18px] w-[18px]" weight={isActive('/notifications') ? 'fill' : 'bold'} />
                  {(unreadCount ?? 0) > 0 && (
                    <span className="absolute -top-1 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-0.5 text-[9px] font-bold text-destructive-foreground">
                      {(unreadCount ?? 0) > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </div>
              }
              label={t('nav.notifications')}
              onClick={() => navigate('/notifications')}
              isActive={isActive('/notifications')}
            />
          )}

          {user && (
            <NavItem
              icon={<Handshake className="h-[18px] w-[18px]" weight={location.pathname === '/collabs' || location.pathname.startsWith('/collabs/') ? 'fill' : 'bold'} />}
              label="Collabs"
              onClick={() => navigate('/collabs')}
              isActive={location.pathname === '/collabs' || location.pathname.startsWith('/collabs/')}
            />
          )}

          {user && profilePath && (
            <NavItem
              icon={<User className="h-[18px] w-[18px]" weight={location.pathname === profilePath ? 'fill' : 'bold'} />}
              label={t('nav.profile')}
              onClick={() => navigate(profilePath)}
              isActive={location.pathname === profilePath}
            />
          )}

          {user && (
            <NavItem
              icon={<BarChart3 className="h-[18px] w-[18px]" weight={isActive('/analytics') ? 'fill' : 'bold'} />}
              label={t('nav.analytics')}
              onClick={() => navigate('/analytics')}
              isActive={isActive('/analytics')}
            />
          )}

          {walletAccount && isCashuWalletEnabled() && (
            // Keyed by account: switching accounts rebuilds the entry, and discards what an open
            // panel held for the previous one.
            <SidebarWalletEntry key={walletAccount} className={navItemClassName()}>
              <span className="transition-transform duration-150 group-hover:scale-105">
                <Wallet className="h-[18px] w-[18px]" weight="bold" />
              </span>
              <span>{t('walletModal.lightningWalletTitle')}</span>
            </SidebarWalletEntry>
          )}

          {user && (
            <NavItem
              icon={<Gear className="h-[18px] w-[18px]" weight={isSettingsActive() ? 'fill' : 'bold'} />}
              label={t('accountSwitcher.settings')}
              onClick={() => navigate('/settings/moderation')}
              isActive={isSettingsActive()}
            />
          )}
        </nav>

        {/* Categories */}
        {categories && categories.length > 0 && (
          <div className="mt-4 px-3">
            <Collapsible open={categoriesOpen} onOpenChange={setCategoriesOpen}>
              <CollapsibleTrigger asChild>
                <button
                  className="group flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[13px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
                >
                  <LayoutGrid className="h-4 w-4" />
                  <span>{t('discovery.categories')}</span>
                  <ChevronDown className={cn(
                    "ml-auto h-3.5 w-3.5 transition-transform duration-200",
                    categoriesOpen && "rotate-180"
                  )} />
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down">
                <div className="flex flex-col gap-0.5 pt-1">
                  {categories.slice(0, 12).map(cat => (
                    <button
                      key={cat.name}
                      onClick={() => navigate(`/category/${cat.name}`)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[14px] transition-all duration-150",
                        isCategoryActive(cat.name)
                          ? "bg-primary text-primary-foreground font-medium brand-offset-shadow-sm-dark"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      )}
                    >
                      <span className="text-base leading-none w-5 text-center">
                        {cat.config?.emoji || ''}
                      </span>
                      <span>{getTranslatedCategoryLabel(cat.name, t)}</span>
                    </button>
                  ))}
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        )}

        <div className="mt-4 px-3">
          <Collapsible open={rssOpen} onOpenChange={setRssOpen}>
            <CollapsibleTrigger asChild>
              <button
                className="group flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[13px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
              >
                <Rss className="h-4 w-4 text-orange-500" />
                <span>{t('rss.title')}</span>
                <ChevronDown className={cn(
                  "ml-auto h-3.5 w-3.5 transition-transform duration-200",
                  rssOpen && "rotate-180"
                )} />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down">
              <div className="flex flex-col gap-0.5 pt-1">
                <a
                  href={feedUrls.latest()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[14px] text-muted-foreground hover:bg-muted hover:text-foreground transition-all duration-150"
                >
                  <Rss className="h-3.5 w-3.5 text-orange-500" />
                  <span>{t('rss.latestVideos')}</span>
                </a>
                <a
                  href={feedUrls.trending()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[14px] text-muted-foreground hover:bg-muted hover:text-foreground transition-all duration-150"
                >
                  <Rss className="h-3.5 w-3.5 text-orange-500" />
                  <span>{t('rss.trending')}</span>
                </a>
                {user && profilePath && (
                  <a
                    href={feedUrls.userFeed(nip19.npubEncode(user.pubkey))}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[14px] text-muted-foreground hover:bg-muted hover:text-foreground transition-all duration-150"
                  >
                    <Rss className="h-3.5 w-3.5 text-orange-500" />
                    <span>{t('rss.yourFeed')}</span>
                  </a>
                )}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>

        {/* Theme Toggle */}
        <div className="mt-4 px-3">
          <button
            onClick={toggleTheme}
            className="group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-[15px] font-normal text-muted-foreground transition-all duration-150 hover:bg-muted hover:text-foreground hover:font-medium"
          >
            <span className="transition-transform duration-150 group-hover:scale-105">
              {displayTheme === 'dark' ? (
                <Sun className="h-[18px] w-[18px]" />
              ) : (
                <Moon className="h-[18px] w-[18px]" />
              )}
            </span>
            <span>{displayTheme === 'dark' ? t('theme.lightMode') : t('theme.darkMode')}</span>
          </button>
        </div>

        <LanguageMenu variant="sidebar" className="mt-4" />

        {/* Social media — visible on every page, not just About/ProofMode. */}
        <SocialLinks className="mt-6 px-4 flex-wrap gap-y-2" iconClassName="dark:invert" />

        {/* Footer Section - flows naturally, no pinning */}
        <div className="mt-6 px-4">
        {/* Expandable Divine Section */}
        <Collapsible open={divineOpen} onOpenChange={setDivineOpen}>
          <CollapsibleTrigger asChild>
            <button
              className="group flex w-full items-start justify-between gap-2 py-1.5 text-left text-[13px] font-semibold text-foreground transition-colors hover:text-primary"
              style={{ fontFamily: "'Bricolage Grotesque', system-ui, sans-serif" }}
            >
              <div className="min-w-0">
                <div>{t('footer.aboutDivine')}</div>
              </div>
              <ChevronDown className={cn(
                "mt-0.5 h-3.5 w-3.5 shrink-0 transition-transform duration-200",
                divineOpen && "rotate-180"
              )} />
            </button>
          </CollapsibleTrigger>
          {classicVinesRecovered && (
            <SmartLink
              to="/archive"
              className="block rounded-sm py-2 text-[11px] font-normal text-muted-foreground underline decoration-muted-foreground/60 underline-offset-4 transition-colors hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('footer.vinesRecovered', { count: classicVinesRecovered })}
            </SmartLink>
          )}
          <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 py-2 text-[12px] font-normal text-foreground">
              <a
                href="https://about.divine.video/"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-primary"
              >
                {t('menu.about')}
              </a>
              <a
                href="https://about.divine.video/news/"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-primary"
              >
                {t('menu.news')}
              </a>
              <a
                href="https://about.divine.video/blog/"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-primary"
              >
                {t('menu.blog')}
              </a>
              <a
                href="https://about.divine.video/faqs/"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-primary"
              >
                {t('menu.faq')}
              </a>
              <a
                href="https://about.divine.video/media-resources/"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-primary"
              >
                {t('menu.mediaResources')}
              </a>
              <Link
                to="/services"
                className="transition-colors hover:text-primary"
              >
                {t('nav.services')}
              </Link>
              <a
                href={DIVINE_TV_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-sm transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Divine TV
              </a>
              <Link
                to="/merch"
                className="transition-colors hover:text-primary"
              >
                {t('menu.merch')}
              </Link>
            </div>
          </CollapsibleContent>
        </Collapsible>

        {/* Expandable Terms and open source Section */}
        <Collapsible open={termsOpen} onOpenChange={setTermsOpen}>
          <CollapsibleTrigger asChild>
            <button
              className="group flex w-full items-center gap-1 py-1.5 text-[13px] font-semibold text-foreground transition-colors hover:text-primary"
              style={{ fontFamily: "'Bricolage Grotesque', system-ui, sans-serif" }}
            >
              <span>{t('footer.termsAndOpenSource')}</span>
              <ChevronDown className={cn(
                "h-3.5 w-3.5 transition-transform duration-200",
                termsOpen && "rotate-180"
              )} />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 py-2 text-[12px] font-normal text-foreground">
              <button
                onClick={() => navigate('/terms')}
                className="transition-colors hover:text-primary"
              >
                {t('menu.terms')}
              </button>
              <button
                onClick={() => navigate('/privacy')}
                className="transition-colors hover:text-primary"
              >
                {t('menu.privacy')}
              </button>
              <button
                onClick={() => navigate('/safety')}
                className="transition-colors hover:text-primary"
              >
                {t('menu.safety')}
              </button>
              <button
                onClick={() => navigate('/family')}
                className="transition-colors hover:text-primary"
              >
                {t('menu.familyResources')}
              </button>
              <button
                onClick={() => navigate('/kids')}
                className="transition-colors hover:text-primary"
              >
                {t('menu.kidsPolicy')}
              </button>
              <button
                onClick={() => navigate('/exit')}
                className="transition-colors hover:text-primary"
              >
                {t('menu.accountPortability')}
              </button>
              <button
                onClick={() => navigate('/delete-account')}
                className="transition-colors hover:text-primary"
              >
                {t('menu.deleteAccount')}
              </button>
              <button
                onClick={() => navigate('/dmca')}
                className="transition-colors hover:text-primary"
              >
                {t('menu.dmca')}
              </button>
              <button
                onClick={() => navigate('/open-source')}
                className="transition-colors hover:text-primary"
              >
                {t('menu.openSource')}
              </button>
              <a
                href="https://opencollective.com/aos-collective/contribute/divine-keepers-95646"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-primary"
              >
                {t('menu.donate')}
              </a>
            </div>
          </CollapsibleContent>
        </Collapsible>

        {/* Help - standalone link */}
        <button
          onClick={() => navigate('/support')}
          className="flex items-center gap-2 py-1.5 text-[13px] font-semibold text-foreground transition-colors hover:text-primary"
          style={{ fontFamily: "'Bricolage Grotesque', system-ui, sans-serif" }}
        >
          <Headphones className="h-3.5 w-3.5" />
          <span>{t('menu.help')}</span>
        </button>

        {/* Copyright */}
        <div className="mt-3 pb-4 text-[11px] font-normal text-foreground">
          {t('footer.copyright')}
        </div>
        </div>
      </div>
    </aside>
  );
}

export default AppSidebar;
