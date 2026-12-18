// ABOUTME: Discovery feed page showing public videos with tabs for Classics, Hot, and Hashtags
// ABOUTME: Each video tab uses a moderated or curated feed source
// ABOUTME: For You tab shows personalized recommendations when user is logged in

import { type ComponentProps, type ComponentType, lazy, Suspense, useContext, useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { isPopularRestorationsEnabled } from '@/config/feed';
import { PagePerformanceContext } from '@/contexts/PagePerformanceContext';
import { useSubdomainNavigate } from '@/hooks/useSubdomainNavigate';
import { VideoFeed } from '@/components/VideoFeed';
import { DiscoverySeo } from '@/components/DiscoverySeo';
import { VerifiedOnlyToggle } from '@/components/VerifiedOnlyToggle';
import { ClassicVinersRow } from '@/components/ClassicVinersRow';
import { SmartLink } from '@/components/SmartLink';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { buttonVariants } from '@/components/ui/button-variants';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Star, Hash, Flame, Sparkle as Sparkles, FilmStrip } from '@phosphor-icons/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useCategories } from '@/hooks/useCategories';
import { useFeaturedTab } from '@/hooks/useFeaturedTab';
import { useFunnelcakeSupport } from '@/hooks/useVideoProvider';
import { useWatchHistoryScope } from '@/hooks/useWatchHistoryScope';
import { getTranslatedCategoryLabel } from '@/lib/constants/categoryLabels';
import { cn } from '@/lib/utils';
import { trackEvent } from '@/lib/analytics';
import { DEFAULT_FEATURED_TAB_EMOJI } from '@/lib/featuredTabsTransform';
import { isCompilationPlayPath, stripCompilationPlayPath } from '@/lib/compilationPlayback';
import type { ResolvedFeaturedTab } from '@/types/featuredTabs';

const HashtagExplorer = lazy(() =>
  import('@/components/HashtagExplorer').then((m) => ({ default: m.HashtagExplorer }))
);

const SeriesDiscoveryTab = lazy(() =>
  import('@/components/series/SeriesDiscoveryTab').then((m) => ({ default: m.SeriesDiscoveryTab }))
);

interface DiscoveryTabItem {
  value: string;
  label: string;
  Icon: ComponentType<{ className?: string }>;
  pillLabel?: string | null;
  featuredTab?: ResolvedFeaturedTab;
}

// The featured tab's glyph — an editorial emoji rather than a Phosphor icon.
// Below `sm` every trigger is icon-only, so on a phone this is the entire tab
// and it carries the identity the hidden label would otherwise. `aria-hidden`
// because the trigger already names itself through `aria-label`; without it a
// screen reader would announce the emoji's own description alongside that name.
//
// The emoji comes from the featured config, set by admins in the dashboard and
// validated as exactly one emoji by parseFeaturedTabEmoji; when the config has
// none, or one that failed validation, the default is shown. Named for the slot
// rather than any glyph: the emoji is editorial and changes per campaign, and
// identifiers that spell out a campaign do not belong in a public repository.
function FeaturedGlyph({ emoji = null, className }: { emoji?: string | null; className?: string }) {
  return (
    <span
      className={cn('inline-flex items-center justify-center text-base leading-none', className)}
      aria-hidden="true"
    >
      {emoji ?? DEFAULT_FEATURED_TAB_EMOJI}
    </span>
  );
}

function insertFeaturedTab(
  tabs: DiscoveryTabItem[],
  featuredTab: ResolvedFeaturedTab | null,
  featuredLabel: string
): DiscoveryTabItem[] {
  if (!featuredTab) return tabs;

  const item: DiscoveryTabItem = {
    value: featuredTab.slug,
    label: featuredLabel,
    Icon: FeaturedGlyph,
    pillLabel: featuredTab.pillLabel,
    featuredTab,
  };
  const targetIndex = tabs.findIndex((tab) => tab.value === 'classics');

  if (targetIndex === -1) {
    return [...tabs, item];
  }

  const insertAt = targetIndex + 1;
  return [
    ...tabs.slice(0, insertAt),
    item,
    ...tabs.slice(insertAt),
  ];
}

function DiscoveryTabContent({
  activeTab,
  ...props
}: ComponentProps<typeof TabsContent> & { activeTab: string }) {
  const { tab } = useParams<{ tab: string }>();
  const { pathname } = useLocation();
  const reportReady = useContext(PagePerformanceContext);
  const effectiveTab = tab?.toLowerCase() || activeTab;
  if (isCompilationPlayPath(pathname) && effectiveTab !== props.value) return null;
  return (
    <PagePerformanceContext.Provider value={effectiveTab === props.value ? reportReady : null}>
      <TabsContent {...props} />
    </PagePerformanceContext.Provider>
  );
}

export function DiscoveryPage() {
  const navigate = useSubdomainNavigate();
  const location = useLocation();
  const { pathname } = location;
  const { t } = useTranslation();
  const params = useParams<{ tab?: string }>();
  const { user, isAuthPending } = useCurrentUser();
  const isLoggedIn = !!user?.pubkey;
  const { data: categories } = useCategories();
  const { apiUrl: featuredApiUrl } = useFunnelcakeSupport();
  const { tab: featuredTab, isResolved: isFeaturedConfigResolved } = useFeaturedTab({
    apiUrl: featuredApiUrl,
  });

  const baseTabs = useMemo<DiscoveryTabItem[]>(() => {
    const tabs: DiscoveryTabItem[] = [
      {
        value: 'classics',
        label: t('discovery.classic'),
        Icon: Star,
      },
      {
        value: 'hot',
        label: t('discovery.hot'),
        Icon: Flame,
      },
      {
        value: 'series',
        label: t('discovery.series', { defaultValue: 'Series' }),
        Icon: FilmStrip,
      },
      {
        value: 'hashtags',
        label: t('discovery.tags'),
        Icon: Hash,
      },
    ];

    return isLoggedIn
      ? [
          {
            value: 'foryou',
            label: t('discovery.forYou'),
            Icon: Sparkles,
          },
          ...tabs,
        ]
      : tabs;
  }, [isLoggedIn, t]);

  const tabItems = useMemo(
    () => insertFeaturedTab(baseTabs, featuredTab, t('discovery.featured')),
    [baseTabs, featuredTab, t]
  );

  const allowedTabs = useMemo(() => {
    return tabItems.map((tab) => tab.value);
  }, [tabItems]);

  const routeTab = (params.tab || '').toLowerCase();
  // Support legacy 'top' route by mapping to 'classics'
  const normalizedTab = routeTab === 'top' ? 'classics' : routeTab;
  // Default to 'foryou' for logged-in users, 'classics' for anonymous
  const defaultTab = isLoggedIn ? 'foryou' : 'classics';
  const initialTab = allowedTabs.includes(normalizedTab) ? normalizedTab : defaultTab;
  const [selectedTab, setActiveTab] = useState(initialTab);
  const implicitCompilationTab = isCompilationPlayPath(pathname) && !routeTab;
  const activeTab = implicitCompilationTab ? defaultTab : selectedTab;
  const [searchParams, setSearchParams] = useSearchParams();
  const verifiedOnly = searchParams.get('verified') === '1';
  const unwatchedOnly = searchParams.get('unwatched') === '1';
  const setFilter = (name: 'verified' | 'unwatched', enabled: boolean) => {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (enabled) next.set(name, '1');
      else next.delete(name);
      return next;
    }, { replace: true });
  };
  // Held through a token renewal so the feed doesn't re-filter under the viewer.
  const { scope: watchHistoryScope } = useWatchHistoryScope();

  // Note: We no longer force relay changes here as it causes navigation delays
  // The default relay (relay.divine.video) is already configured in App.tsx
  // and supports NIP-50 search required for discovery features

  // Sync state when URL param changes
  useEffect(() => {
    // Handle legacy 'top' route by redirecting to 'classics'
    if (routeTab === 'top') {
      const playSuffix = isCompilationPlayPath(pathname) ? '/play' : '';
      navigate(`/discovery/classics${playSuffix}${location.search}${location.hash}`, { replace: true });
      return;
    }
    if (allowedTabs.includes(normalizedTab)) {
      setActiveTab(normalizedTab);
    }
  }, [routeTab, normalizedTab, allowedTabs, navigate, pathname, location.search, location.hash]);

  useEffect(() => {
    if (!isFeaturedConfigResolved || isAuthPending) return;
    if (!allowedTabs.includes(activeTab)) {
      setActiveTab(defaultTab);
      navigate(`/discovery/${defaultTab}`, { replace: true });
    }
  }, [
    activeTab,
    allowedTabs,
    defaultTab,
    isFeaturedConfigResolved,
    isAuthPending,
    navigate,
  ]);

  // A slug that no configuration claims — expired campaign, shared link, typo —
  // otherwise renders the default tab while the address bar keeps the dead
  // route, so a reload or a re-share carries the phantom slug onward.
  //
  // Both guards below are about not mistaking "still loading" for "no such
  // tab", because this navigates with `replace` and so destroys the original
  // URL. An unknown slug may still be a live featured tab until the config
  // resolves; and there is no user while sign-in is still loading (a hosted
  // session resolving, or a saved extension login waiting for the extension),
  // so `foryou` is briefly absent from `allowedTabs` — redirecting then would
  // replace a logged-in reader's bookmark. AppRouter and AnalyticsPage guard
  // that same transient state.
  useEffect(() => {
    if (!routeTab || !isFeaturedConfigResolved || isAuthPending) return;
    if (allowedTabs.includes(normalizedTab)) return;

    navigate(`/discovery/${defaultTab}`, { replace: true });
  }, [
    routeTab,
    normalizedTab,
    allowedTabs,
    defaultTab,
    isFeaturedConfigResolved,
    isAuthPending,
    navigate,
  ]);

  useEffect(() => {
    if (!params.tab && stripCompilationPlayPath(pathname) === pathname && pathname !== '/') {
      navigate(`/discovery/${defaultTab}${location.search}${location.hash}`, { replace: true });
    }
  }, [params.tab, navigate, defaultTab, pathname, location.search, location.hash]);

  // Keyed on the identifiers rather than the resolved object: the config poll
  // hands back a fresh object every refresh, which would otherwise re-count an
  // impression every few minutes for a viewer who never left the tab.
  const featuredTabId = featuredTab?.id;
  const featuredTabSlug = featuredTab?.slug;
  useEffect(() => {
    if (featuredTabId && activeTab === featuredTabSlug) {
      trackEvent('featured_tab_impression', {
        featured_tab_id: featuredTabId,
      });
    }
  }, [activeTab, featuredTabId, featuredTabSlug]);

  const activeTabItem = tabItems.find((tab) => tab.value === activeTab);

  return (
    <div className="container mx-auto px-4 py-6">
      {pathname !== '/' && <DiscoverySeo pathname={pathname} />}
      <div className={activeTab === 'hashtags' ? 'max-w-6xl mx-auto' : activeTab === 'series' ? 'max-w-4xl mx-auto' : 'max-w-2xl mx-auto'}>
        <header className="mb-6 space-y-4">
          <div className="mb-4 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h1 className="text-2xl font-bold">{t('discovery.title')}</h1>
              <p className="text-muted-foreground">{t('discovery.subtitle')}</p>
            </div>
            {activeTab !== 'hashtags' && activeTab !== 'series' && (
              <div className="space-y-2 sm:w-60 sm:shrink-0">
                <div className="flex flex-wrap items-start gap-x-4 gap-y-3 sm:flex-col">
                  <VerifiedOnlyToggle
                    enabled={verifiedOnly}
                    onToggle={enabled => setFilter('verified', enabled)}
                    descriptionId={verifiedOnly ? 'verified-only-hint' : undefined}
                  />
                  {activeTab === 'classics' && (
                    <div className="flex items-center gap-2">
                      <Switch id="unwatched-classics" checked={unwatchedOnly} onCheckedChange={enabled => setFilter('unwatched', enabled)} aria-describedby="unwatched-classics-hint" />
                      <Label htmlFor="unwatched-classics" className="cursor-pointer text-sm text-foreground">
                        {t('discovery.unwatchedOnly')}
                      </Label>
                    </div>
                  )}
                </div>
                {verifiedOnly && (
                  <p id="verified-only-hint" className="text-xs text-muted-foreground">
                    {t('discovery.verifiedOnlyHint')}
                  </p>
                )}
                {activeTab === 'classics' && (
                  <p id="unwatched-classics-hint" className="text-xs text-muted-foreground">
                    {t('discovery.unwatchedClassicsHint')}
                  </p>
                )}
              </div>
            )}
          </div>
        </header>

        {/* Mobile category pills - visible on small screens only */}
        {categories && categories.length > 0 && (
          <div className="lg:hidden -mx-4 px-4 overflow-x-auto scrollbar-hide">
            <div className="flex gap-2 pb-2">
              {categories.slice(0, 12).map(cat => (
                <button
                  key={cat.name}
                  onClick={() => navigate(`/category/${cat.name}`)}
                  className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-background px-3 py-1.5 text-sm transition-colors hover:bg-muted hover:border-primary"
                >
                  <span>{cat.config?.emoji || ''}</span>
                  <span>{getTranslatedCategoryLabel(cat.name, t)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <Tabs
          value={implicitCompilationTab && isAuthPending ? '' : activeTab}
          onValueChange={(val) => {
            if (allowedTabs.includes(val)) {
              setActiveTab(val);
              navigate(`/discovery/${val}${location.search}`);
            }
          }}
          className="space-y-6"
        >
          {/*
            Equal `1fr` columns used to clip the featured pill: only the
            featured trigger carries a third child, so it needed more room than
            the average column it was allotted and the pill was the child that
            gave. The featured trigger now sizes to its content and the rest
            share what is left.
          */}
          <TabsList className="flex w-full gap-1">
            {tabItems.map(({ value, label, Icon, pillLabel, featuredTab: featuredConfig }) => (
              <TabsTrigger
                key={value}
                value={value}
                className={cn(
                  'min-w-0 gap-1.5 px-2 sm:gap-2 sm:px-4',
                  featuredConfig ? 'group shrink-0' : 'flex-1'
                )}
                aria-label={pillLabel ? `${label}: ${pillLabel}` : label}
              >
                {featuredConfig ? (
                  // The emoji travels as a prop on a stable component type. An
                  // `Icon` built from the config here would be a new type on
                  // every render, and React would remount the glyph each time.
                  <FeaturedGlyph emoji={featuredConfig.emoji} className="h-4 w-4 shrink-0" />
                ) : (
                  <Icon className="h-4 w-4 shrink-0" />
                )}
                <span className="hidden min-w-0 truncate sm:inline" title={label}>{label}</span>
                {pillLabel && (
                  /*
                    A sticker rather than a chip: the old `bg-background/80` sat
                    on the muted tab bar with almost no separation. Opaque brand
                    yellow with dark-green ink clears AA against both the muted
                    bar and the green active trigger, and needs no dark-mode
                    variant because both tokens are theme-invariant.

                    Between `sm` and `md` the pill shows only on the active
                    trigger: measured at a 640px viewport, keeping it open there
                    truncates the "For You" and "Classic" labels. From `md` up
                    there is room for it to simply stay open. The toggle is
                    `display` rather than an animated `max-width` because
                    `max-w-0` cannot crush the border and padding below ~16px,
                    which left a yellow sliver on the furled pill.

                    `max-w-[9rem]` is a backstop, not the usual case: pill labels
                    are capped at 24 characters by parseFeaturedTabPillLabel.
                  */
                  <span
                    data-testid="featured-tab-pill"
                    className="hidden max-w-[9rem] shrink-0 truncate rounded-full border-2 border-brand-dark-green bg-brand-yellow px-1.5 py-0.5 text-[10px] font-semibold leading-none text-brand-dark-green sm:group-data-[state=active]:inline-block md:inline-block"
                    title={pillLabel}
                  >
                    {pillLabel}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>

          {isLoggedIn && (
            <DiscoveryTabContent value="foryou" activeTab={activeTab} className="mt-0 space-y-6">
              <VideoFeed
                feedType="foryou"
                verifiedOnly={verifiedOnly}
                data-testid="video-feed-foryou"
                className="space-y-6"
                key="foryou"
              />
            </DiscoveryTabContent>
          )}

          <DiscoveryTabContent value="classics" activeTab={activeTab} className="mt-0 space-y-6">
            {/* Classic Viners horizontal row */}
            <ClassicVinersRow />
            {isPopularRestorationsEnabled() && (
              <SmartLink to="/discovery/classics/restored" className={buttonVariants({ variant: 'outline' })}>
                {t('recentRestorations.title')}
              </SmartLink>
            )}

            <VideoFeed
              feedType="classics"
              verifiedOnly={verifiedOnly}
              accent="violet"
              data-testid="video-feed-classics"
              className="space-y-6"
              unwatchedOnly={unwatchedOnly}
              watchHistoryScope={watchHistoryScope}
              // Not keyed by account: sign-in resolving must not remount a playing feed.
              key={`classics-${unwatchedOnly}`}
            />
          </DiscoveryTabContent>

          <DiscoveryTabContent value="hot" activeTab={activeTab} className="mt-0 space-y-6">
            <VideoFeed
              feedType="trending"
              sortMode="hot"
              verifiedOnly={verifiedOnly}
              accent="pink"
              data-testid="video-feed-hot"
              className="space-y-6"
              key="hot"
            />
          </DiscoveryTabContent>

          <DiscoveryTabContent value="series" activeTab={activeTab} className="mt-0 space-y-6">
            {activeTab === 'series' && (
              <Suspense fallback={null}>
                <SeriesDiscoveryTab />
              </Suspense>
            )}
          </DiscoveryTabContent>

          <DiscoveryTabContent value="hashtags" activeTab={activeTab} className="mt-0 space-y-6">
            {activeTab === 'hashtags' && (
              <Suspense fallback={null}>
                <HashtagExplorer />
              </Suspense>
            )}
          </DiscoveryTabContent>

          {activeTabItem?.featuredTab && (
            <DiscoveryTabContent value={activeTabItem.featuredTab.slug} activeTab={activeTab} className="mt-0 space-y-6">
              {activeTabItem.featuredTab.sponsorName && (
                <div className="flex justify-center">
                  {/*
                    inline-block, not inline-flex: the copy below renders as a
                    text node next to a <bdi> element, and a flex container
                    would make those two flex items and discard the trailing
                    space of the text one — welding the sponsor name onto the
                    word before it. Nothing here needs flex.
                  */}
                  <span className="inline-block max-w-full rounded-full border border-border bg-background px-3 py-1 text-center text-sm font-medium text-foreground">
                    {/* bdi keeps Latin sponsor names stable inside RTL disclosure copy. */}
                    <Trans
                      i18nKey="discovery.sponsoredBy"
                      values={{ sponsorName: activeTabItem.featuredTab.sponsorName }}
                      components={{ bdi: <bdi /> }}
                    />
                  </span>
                </div>
              )}
              <VideoFeed
                feedType="featured"
                featuredTabId={activeTabItem.featuredTab.id}
                verifiedOnly={verifiedOnly}
                data-testid="video-feed-featured"
                className="space-y-6"
                key={activeTabItem.featuredTab.id}
              />
            </DiscoveryTabContent>
          )}
        </Tabs>
      </div>
    </div>
  );
}

export default DiscoveryPage;
