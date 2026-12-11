// ABOUTME: Settings page for content moderation
// ABOUTME: Manage mute lists, view report history, and configure filtering

import { useQueryClient } from '@tanstack/react-query';
import { useState, useEffect } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMuteList, useMuteItem, useUnmuteItem, useReportHistory, MUTE_LIST_KIND } from '@/hooks/useModeration';
import { useBlockedPubkeys, useUnblockUser } from '@/hooks/useBlockList';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAuthor } from '@/hooks/useAuthor';
import { useNostr } from '@nostrify/react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { SectionHeader } from '@/components/brand/SectionHeader';
import { AgeRestrictedPreferenceCard } from '@/components/AgeRestrictedPreferenceCard';
import { SyncedAdultContentCard } from '@/components/SyncedAdultContentCard';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Shield, UserMinus as UserX, Hash, TextAa as Type, Plus, Flag, Trash as Trash2, WarningCircle as AlertCircle } from '@phosphor-icons/react';
import { useToast } from '@/hooks/useToast';
import { MuteType, REPORT_REASON_LABELS, type MuteItem } from '@/types/moderation';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { getSafeProfileImage } from '@/lib/imageUtils';
import {
  getFunnelcakeApiModeOverride,
  resolveFunnelcakeBaseUrl,
  setFunnelcakeApiModeOverride,
  type FunnelcakeApiMode,
} from '@/config/api';
import { resetAllFunnelcakeCircuits } from '@/lib/funnelcakeHealth';
import { formatDistanceToNow } from '@/lib/dateFormat';
import { nip19 } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';

/**
 * A user row in the moderation lists.
 *
 * Pass `confirmDescription` to put the action behind a confirmation dialog.
 * Every unmute uses one: web cannot tell an ordinary mute from a Block another
 * client set, so lifting the p-tag may remove state that client depends on.
 * Unblocking skips it — web recorded that block itself, so the provenance is
 * already known and the profile-level dialog already covers it.
 */
function MutedUserItem({ pubkey, reason, onUnmute, actionLabel, confirmDescription }: {
  pubkey: string;
  reason?: string;
  onUnmute: () => void;
  actionLabel: string;
  confirmDescription?: string;
}) {
  const { t } = useTranslation();
  const author = useAuthor(pubkey);
  const authorMetadata = author.data?.metadata;
  const authorName = resolveDisplayName(authorMetadata, pubkey);

  return (
    <div className="flex items-center justify-between gap-3 p-3 rounded-lg border">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar size="md">
          <AvatarImage src={getSafeProfileImage(authorMetadata?.picture)} />
          <AvatarFallback>{authorName[0]?.toUpperCase()}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="font-medium truncate">{authorName}</p>
          {reason && (
            <p className="text-xs text-muted-foreground truncate">{reason}</p>
          )}
        </div>
      </div>
      {confirmDescription ? (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="outline" size="sm">
              <AlertCircle className="h-4 w-4 mr-2" />
              {t('moderationSettings.reviewBeforeUnmute')}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('moderationSettings.confirmUnmuteTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {confirmDescription}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('moderationSettings.confirmUnmuteCancel')}</AlertDialogCancel>
              <AlertDialogAction onClick={onUnmute}>
                {t('moderationSettings.confirmUnmuteAction')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          onClick={onUnmute}
        >
          <Trash2 className="h-4 w-4 mr-2" />
          {actionLabel}
        </Button>
      )}
    </div>
  );
}

/**
 * One provenance group inside the muted-users card. Web-authored mutes and
 * entries of unknown origin get separate headings so the user can see which
 * ones another client may still depend on.
 */
function MutedUserSection({
  title,
  description,
  users,
  emptyText,
  renderUser,
}: {
  title: string;
  description: string;
  users: MuteItem[];
  emptyText: string;
  renderUser: (item: MuteItem) => ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <SectionHeader as="h3" className="text-base">{title}</SectionHeader>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {users.length > 0 ? (
        <div className="space-y-2">
          {users.map(renderUser)}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground py-3">
          {emptyText}
        </p>
      )}
    </section>
  );
}


export default function ModerationSettingsPage() {
  const { t } = useTranslation();
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data: muteList = [], isLoading: muteListLoading } = useMuteList();
  const { data: reportHistory = [] } = useReportHistory();
  const muteItem = useMuteItem();
  const unmuteItem = useUnmuteItem();
  const unblockUser = useUnblockUser();
  const blockedPubkeys = useBlockedPubkeys();

  const [muteType, setMuteType] = useState<MuteType>(MuteType.USER);
  const [muteValue, setMuteValue] = useState('');
  const [muteReason, setMuteReason] = useState('');
  const [showDebug, setShowDebug] = useState(false);
  const [rawMuteEvent, setRawMuteEvent] = useState<NostrEvent | null>(null);
  const [funnelcakeApiMode, setFunnelcakeApiMode] = useState<FunnelcakeApiMode>(() => getFunnelcakeApiModeOverride());

  const allMutedUsers = muteList.filter(item => item.type === MuteType.USER);
  const blockedUsers = allMutedUsers.filter(item => blockedPubkeys.has(item.value));
  const mutedUsers = allMutedUsers.filter(item => !blockedPubkeys.has(item.value));
  // Split the remaining mutes by local provenance. `unknown` entries may be
  // Blocks another Divine client set, so they carry the stronger warning.
  const webMutedUsers = mutedUsers.filter(item => item.origin === 'web');
  const unknownMutedUsers = mutedUsers.filter(item => item.origin !== 'web');
  const mutedHashtags = muteList.filter(item => item.type === MuteType.HASHTAG);
  const mutedKeywords = muteList.filter(item => item.type === MuteType.KEYWORD);
  const effectiveFunnelcakeBaseUrl = resolveFunnelcakeBaseUrl({
    mode: funnelcakeApiMode,
    hostname: window.location.hostname,
    envBaseUrl: import.meta.env.VITE_FUNNELCAKE_API_URL,
  });

  // Fetch raw mute list event for debugging
  useEffect(() => {
    if (!user || !showDebug) return;

    const fetchRawEvent = async () => {
      try {
        const events = await nostr.query([{
          kinds: [MUTE_LIST_KIND],
          authors: [user.pubkey],
          limit: 1
        }], { signal: AbortSignal.timeout(5000) });

        if (events.length > 0) {
          setRawMuteEvent(events[0]);
          console.log('[ModerationSettingsPage] Raw mute event:', events[0]);
        } else {
          setRawMuteEvent(null);
          console.log('[ModerationSettingsPage] No mute event found');
        }
      } catch (error) {
        console.error('[ModerationSettingsPage] Error fetching raw event:', error);
      }
    };

    fetchRawEvent();
  }, [user, showDebug, nostr, muteList.length]); // Re-fetch when mute list changes

  const handleFunnelcakeApiModeChange = async (nextMode: FunnelcakeApiMode) => {
    setFunnelcakeApiModeOverride(nextMode);
    setFunnelcakeApiMode(nextMode);
    resetAllFunnelcakeCircuits();
    await queryClient.invalidateQueries();
    toast({
      title: t('moderationSettings.toastFunnelcakeUpdatedTitle'),
      description: t('moderationSettings.toastFunnelcakeUpdatedDescription', {
        url: resolveFunnelcakeBaseUrl({
          mode: nextMode,
          hostname: window.location.hostname,
          envBaseUrl: import.meta.env.VITE_FUNNELCAKE_API_URL,
        }),
      }),
    });
  };

  const handleMute = async () => {
    if (!muteValue.trim()) {
      toast({
        title: t('moderationSettings.toastErrorTitle'),
        description: t('moderationSettings.toastErrorEnterValue'),
        variant: 'destructive',
      });
      return;
    }

    try {
      let value = muteValue.trim();

      // Handle npub conversion for users
      if (muteType === MuteType.USER) {
        try {
          if (value.startsWith('npub')) {
            const decoded = nip19.decode(value);
            if (decoded.type === 'npub') {
              value = decoded.data;
            }
          }
        } catch {
          toast({
            title: t('moderationSettings.toastErrorTitle'),
            description: t('moderationSettings.toastErrorInvalidNpub'),
            variant: 'destructive',
          });
          return;
        }

        if (value === user?.pubkey) {
          toast({
            title: t('moderationSettings.toastErrorTitle'),
            description: t('moderationSettings.toastErrorMuteYourself'),
            variant: 'destructive',
          });
          return;
        }
      }

      await muteItem.mutateAsync({
        type: muteType,
        value,
        reason: muteReason.trim() || undefined
      });

      toast({
        title: t('moderationSettings.toastMutedTitle'),
        description: t('moderationSettings.toastMutedDescription'),
      });

      // Reset form
      setMuteValue('');
      setMuteReason('');
    } catch {
      toast({
        title: t('moderationSettings.toastErrorTitle'),
        description: t('moderationSettings.toastMuteFailed'),
        variant: 'destructive',
      });
    }
  };

  const handleUnmute = async (type: MuteType, value: string) => {
    try {
      await unmuteItem.mutateAsync({ type, value });
      toast({
        title: t('moderationSettings.toastUnmutedTitle'),
        description: t('moderationSettings.toastUnmutedDescription'),
      });
    } catch {
      toast({
        title: t('moderationSettings.toastErrorTitle'),
        description: t('moderationSettings.toastUnmuteFailed'),
        variant: 'destructive',
      });
    }
  };

  const handleUnblock = async (value: string) => {
    try {
      await unblockUser.mutateAsync({ targetPubkey: value });
      toast({
        title: t('moderationSettings.toastUnblockedTitle'),
        description: t('moderationSettings.toastUnblockedDescription'),
      });
    } catch {
      toast({
        title: t('moderationSettings.toastErrorTitle'),
        description: t('moderationSettings.toastUnblockFailed'),
        variant: 'destructive',
      });
    }
  };

  if (!user) {
    return (
      <div className="container max-w-4xl mx-auto px-4 py-8 space-y-6">
        <AgeRestrictedPreferenceCard />
        <Card>
          <CardContent className="py-12 text-center">
            <Shield className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
            <p className="text-lg font-medium mb-2">{t('moderationSettings.authRequiredTitle')}</p>
            <p className="text-muted-foreground">
              {t('moderationSettings.authRequiredDescription')}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container max-w-4xl mx-auto px-4 py-8">
      <div className="mb-8">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-3xl font-bold flex items-center gap-2 mb-2">
              <Shield className="h-8 w-8" />
              {t('moderationSettings.heading')}
            </h1>
            <p className="text-muted-foreground">
              {t('moderationSettings.subheading')}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowDebug(!showDebug)}
            className="text-foreground"
          >
            {showDebug ? t('moderationSettings.hideDebugInfo') : t('moderationSettings.showDebugInfo')}
          </Button>
        </div>

        {/* Debug Panel */}
        {showDebug && (
          <Card className="mt-4 border-yellow-500/50 bg-yellow-50 dark:bg-yellow-950/20">
            <CardHeader>
              <CardTitle className="text-sm">{t('moderationSettings.debugInformation')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm font-mono">
              <div>
                <strong>{t('moderationSettings.debugUserPubkey')}</strong> {user?.pubkey || t('moderationSettings.debugNotLoggedIn')}
              </div>
              <div>
                <strong>{t('moderationSettings.debugMuteListLoading')}</strong> {muteListLoading ? t('moderationSettings.yes') : t('moderationSettings.no')}
              </div>
              <div className="pt-2 border-t border-yellow-600/50 space-y-2">
                <div>
                  <strong>{t('moderationSettings.debugFunnelcakeApiMode')}</strong>
                </div>
                <div className="flex flex-col gap-2 text-foreground not-italic font-sans">
                  <Label htmlFor="funnelcake-api-mode">{t('moderationSettings.funnelcakeApiLabel')}</Label>
                  <select
                    id="funnelcake-api-mode"
                    aria-label={t('moderationSettings.funnelcakeApiLabel')}
                    className="h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={funnelcakeApiMode}
                    onChange={(event) => {
                      void handleFunnelcakeApiModeChange(event.target.value as FunnelcakeApiMode);
                    }}
                  >
                    <option value="auto">{t('moderationSettings.apiModeAuto')}</option>
                    <option value="production">{t('moderationSettings.apiModeProduction')}</option>
                    <option value="staging">{t('moderationSettings.apiModeStaging')}</option>
                  </select>
                  <p className="text-xs text-muted-foreground">
                    {t('moderationSettings.apiModeAutoHelp')}
                  </p>
                  <div className="text-xs">
                    <strong>{t('moderationSettings.debugEffectiveBaseUrl')}</strong> {effectiveFunnelcakeBaseUrl}
                  </div>
                </div>
              </div>
              <div>
                <strong>{t('moderationSettings.debugTotalMuteItems')}</strong> {muteList.length}
              </div>
              <div>
                <strong>{t('moderationSettings.debugMutedUsersLabel')}</strong> {mutedUsers.length}
                {mutedUsers.length > 0 && (
                  <div className="ml-4 mt-1 text-xs break-all">
                    {mutedUsers.map(item => (
                      <div key={item.value} className="py-1">
                        • {item.value} {item.reason && `(${item.reason})`}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <strong>{t('moderationSettings.debugMutedHashtagsLabel')}</strong> {mutedHashtags.length}
                {mutedHashtags.length > 0 && (
                  <div className="ml-4 mt-1 text-xs">
                    {mutedHashtags.map(item => (
                      <span key={item.value} className="mr-2">#{item.value}</span>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <strong>{t('moderationSettings.debugMutedKeywordsLabel')}</strong> {mutedKeywords.length}
                {mutedKeywords.length > 0 && (
                  <div className="ml-4 mt-1 text-xs">
                    {mutedKeywords.map(item => (
                      <span key={item.value} className="mr-2">"{item.value}"</span>
                    ))}
                  </div>
                )}
              </div>
              <div className="pt-2 border-t border-yellow-600/50">
                <strong>{t('moderationSettings.debugParsedMuteList')}</strong>
                <pre className="mt-2 p-2 bg-black/10 rounded text-xs overflow-auto max-h-40">
                  {JSON.stringify(muteList, null, 2)}
                </pre>
              </div>
              {rawMuteEvent && (
                <div className="pt-2 border-t border-yellow-600/50">
                  <strong>{t('moderationSettings.debugRawNostrEvent')}</strong>
                  <pre className="mt-2 p-2 bg-black/10 rounded text-xs overflow-auto max-h-60">
                    {String(JSON.stringify(rawMuteEvent, null, 2))}
                  </pre>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      <div className="mb-6 space-y-6">
        <SyncedAdultContentCard />
        <AgeRestrictedPreferenceCard />
      </div>

      {/* Status Card */}
      <Card className="mb-6 border-blue-500/50 bg-blue-50 dark:bg-blue-950/20">
        <CardContent className="py-4">
          <div className="flex items-start gap-3">
            <Shield className="h-5 w-5 text-blue-600 mt-0.5" />
            <div className="flex-1">
              <p className="font-medium text-sm">
                {t('moderationSettings.moderationStatusLabel')} {muteListLoading ? t('moderationSettings.statusLoading') : t('moderationSettings.statusActive')}
              </p>
              <div className="text-xs text-muted-foreground mt-1 space-y-1">
                <div>
                  • <strong>{blockedUsers.length}</strong> {t('moderationSettings.statusUsersBlockedSuffix')}
                </div>
                <div>
                  • <strong>{mutedUsers.length}</strong> {t('moderationSettings.statusUsersMutedSuffix')}
                </div>
                <div>
                  • <strong>{mutedHashtags.length}</strong> {t('moderationSettings.statusHashtagsMutedSuffix')}
                </div>
                <div>
                  • <strong>{mutedKeywords.length}</strong> {t('moderationSettings.statusKeywordsMutedSuffix')}
                </div>
                {muteList.length > 0 && (
                  <div className="text-green-600 dark:text-green-400 mt-2">
                    {t('moderationSettings.statusFilteringActive')}
                  </div>
                )}
                {muteList.length === 0 && !muteListLoading && (
                  <div className="text-muted-foreground mt-2">
                    {t('moderationSettings.statusNoFilters')}
                  </div>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="mute-list" className="space-y-6">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="mute-list" className="gap-2">
            <UserX className="h-4 w-4" />
            <span className="hidden sm:inline">{t('moderationSettings.tabMuteList')}</span>
          </TabsTrigger>
          <TabsTrigger value="reports" className="gap-2">
            <Flag className="h-4 w-4" />
            <span className="hidden sm:inline">{t('moderationSettings.tabMyReports')}</span>
          </TabsTrigger>
        </TabsList>

        {/* Mute List Tab */}
        <TabsContent value="mute-list" className="space-y-6">
          {/* Add to Mute List */}
          <Card>
            <CardHeader>
              <CardTitle>{t('moderationSettings.addToMuteListTitle')}</CardTitle>
              <CardDescription>
                {t('moderationSettings.addToMuteListDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="mute-type">{t('moderationSettings.typeLabel')}</Label>
                  <Select value={muteType} onValueChange={(value) => setMuteType(value as MuteType)}>
                    <SelectTrigger id="mute-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={MuteType.USER}>
                        <div className="flex items-center gap-2">
                          <UserX className="h-4 w-4" />
                          {t('moderationSettings.typeUserOption')}
                        </div>
                      </SelectItem>
                      <SelectItem value={MuteType.HASHTAG}>
                        <div className="flex items-center gap-2">
                          <Hash className="h-4 w-4" />
                          {t('moderationSettings.typeHashtagOption')}
                        </div>
                      </SelectItem>
                      <SelectItem value={MuteType.KEYWORD}>
                        <div className="flex items-center gap-2">
                          <Type className="h-4 w-4" />
                          {t('moderationSettings.typeKeywordOption')}
                        </div>
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="mute-value">
                    {muteType === MuteType.USER && t('moderationSettings.valueLabelUser')}
                    {muteType === MuteType.HASHTAG && t('moderationSettings.valueLabelHashtag')}
                    {muteType === MuteType.KEYWORD && t('moderationSettings.valueLabelKeyword')}
                  </Label>
                  <Input
                    id="mute-value"
                    placeholder={
                      muteType === MuteType.USER ? t('moderationSettings.placeholderUser') :
                      muteType === MuteType.HASHTAG ? t('moderationSettings.placeholderHashtag') :
                      t('moderationSettings.placeholderKeyword')
                    }
                    value={muteValue}
                    onChange={(e) => setMuteValue(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="mute-reason">{t('moderationSettings.reasonLabel')}</Label>
                <Input
                  id="mute-reason"
                  placeholder={t('moderationSettings.reasonPlaceholder')}
                  value={muteReason}
                  onChange={(e) => setMuteReason(e.target.value)}
                />
              </div>

              <Button onClick={handleMute} disabled={!muteValue.trim() || muteItem.isPending}>
                <Plus className="h-4 w-4 mr-2" />
                {t('moderationSettings.addToMuteListButton')}
              </Button>
            </CardContent>
          </Card>

          {/* Blocked Users */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Shield className="h-5 w-5" />
                {t('moderationSettings.blockedUsersTitle', { count: blockedUsers.length })}
              </CardTitle>
              <CardDescription>
                {t('moderationSettings.blockedUsersDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {muteListLoading ? (
                <div className="space-y-2">
                  {[...Array(3)].map((_, i) => (
                    <Skeleton key={i} className="h-16 w-full" />
                  ))}
                </div>
              ) : blockedUsers.length > 0 ? (
                <div className="space-y-2">
                  {blockedUsers.map((item) => (
                    <MutedUserItem
                      key={item.value}
                      pubkey={item.value}
                      reason={item.reason}
                      actionLabel={t('moderationSettings.unblock')}
                      onUnmute={() => handleUnblock(item.value)}
                    />
                  ))}
                </div>
              ) : (
                <p className="text-center text-muted-foreground py-8">
                  {t('moderationSettings.noBlockedUsers')}
                </p>
              )}
            </CardContent>
          </Card>

          {/* Muted Users */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <UserX className="h-5 w-5" />
                {t('moderationSettings.mutedUsersTitle', { count: mutedUsers.length })}
              </CardTitle>
              <CardDescription>
                {t('moderationSettings.mutedUsersDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {muteListLoading ? (
                <div className="space-y-2">
                  {[...Array(3)].map((_, i) => (
                    <Skeleton key={i} className="h-16 w-full" />
                  ))}
                </div>
              ) : mutedUsers.length > 0 ? (
                <div className="space-y-6">
                  <MutedUserSection
                    title={t('moderationSettings.mutedHereTitle', { count: webMutedUsers.length })}
                    description={t('moderationSettings.mutedHereDescription')}
                    users={webMutedUsers}
                    emptyText={t('moderationSettings.noWebMutedUsers')}
                    renderUser={(item) => (
                      <MutedUserItem
                        key={item.value}
                        pubkey={item.value}
                        reason={item.reason}
                        actionLabel={t('moderationSettings.unmute')}
                        onUnmute={() => handleUnmute(MuteType.USER, item.value)}
                        confirmDescription={t('moderationSettings.confirmWebUnmuteDescription')}
                      />
                    )}
                  />
                  <MutedUserSection
                    title={t('moderationSettings.mutedElsewhereTitle', { count: unknownMutedUsers.length })}
                    description={t('moderationSettings.mutedElsewhereDescription')}
                    users={unknownMutedUsers}
                    emptyText={t('moderationSettings.noUnknownMutedUsers')}
                    renderUser={(item) => (
                      <MutedUserItem
                        key={item.value}
                        pubkey={item.value}
                        reason={item.reason}
                        actionLabel={t('moderationSettings.unmute')}
                        onUnmute={() => handleUnmute(MuteType.USER, item.value)}
                        confirmDescription={t('moderationSettings.confirmUnmuteDescription')}
                      />
                    )}
                  />
                </div>
              ) : (
                <p className="text-center text-muted-foreground py-8">
                  {t('moderationSettings.noMutedUsers')}
                </p>
              )}
            </CardContent>
          </Card>

          {/* Muted Hashtags */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Hash className="h-5 w-5" />
                {t('moderationSettings.mutedHashtagsTitle', { count: mutedHashtags.length })}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {mutedHashtags.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {mutedHashtags.map((item) => (
                    <Badge key={item.value} variant="secondary" className="gap-2">
                      #{item.value}
                      <button
                        onClick={() => handleUnmute(MuteType.HASHTAG, item.value)}
                        className="hover:text-destructive"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="text-center text-muted-foreground py-8">
                  {t('moderationSettings.noMutedHashtags')}
                </p>
              )}
            </CardContent>
          </Card>

          {/* Muted Keywords */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Type className="h-5 w-5" />
                {t('moderationSettings.mutedKeywordsTitle', { count: mutedKeywords.length })}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {mutedKeywords.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {mutedKeywords.map((item) => (
                    <Badge key={item.value} variant="secondary" className="gap-2">
                      {item.value}
                      <button
                        onClick={() => handleUnmute(MuteType.KEYWORD, item.value)}
                        className="hover:text-destructive"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="text-center text-muted-foreground py-8">
                  {t('moderationSettings.noMutedKeywords')}
                </p>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Reports Tab */}
        <TabsContent value="reports" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>{t('moderationSettings.reportHistoryTitle')}</CardTitle>
              <CardDescription>
                {t('moderationSettings.reportHistoryDescription', { count: reportHistory.length })}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {reportHistory.length > 0 ? (
                <div className="space-y-4">
                  {reportHistory.map((report) => (
                    <div key={report.reportId} className="border rounded-lg p-4">
                      <div className="flex items-start justify-between mb-2">
                        <div className="flex items-center gap-2">
                          <Flag className="h-4 w-4 text-destructive" />
                          <span className="font-medium">
                            {REPORT_REASON_LABELS[report.reason]}
                          </span>
                        </div>
                        <span className="text-xs text-muted-foreground">
                          {formatDistanceToNow(report.createdAt * 1000, { addSuffix: true })}
                        </span>
                      </div>
                      {report.details && (
                        <p className="text-sm text-muted-foreground mt-2">
                          {report.details}
                        </p>
                      )}
                      <div className="flex gap-2 mt-2 text-xs text-muted-foreground">
                        {report.eventId && (
                          <span className="font-mono">{t('moderationSettings.reportEventLabel', { id: `${report.eventId.slice(0, 8)}...` })}</span>
                        )}
                        {report.pubkey && (
                          <span className="font-mono">{t('moderationSettings.reportUserLabel', { id: `${report.pubkey.slice(0, 8)}...` })}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-12">
                  <AlertCircle className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                  <p className="text-muted-foreground">
                    {t('moderationSettings.noReportsYet')}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
