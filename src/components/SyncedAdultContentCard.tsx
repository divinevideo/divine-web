// ABOUTME: Account-synced Adult Content (NSFW) controls for Moderation Settings
// ABOUTME: Web-only management surface synced to mobile apps via NIP-78

import { useTranslation } from 'react-i18next';
import { LockSimple } from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  useSyncedAdultPreferences,
  type SyncedAdultPreferencesState,
} from '@/hooks/useSyncedAdultPreferences';
import { useToast } from '@/hooks/useToast';
import type { AdultContentCategory, ContentFilterPreference } from '@/lib/accountPreferences';

const PREFERENCE_OPTIONS: readonly ContentFilterPreference[] = ['show', 'warn', 'hide'];

function PreferenceRow({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: ContentFilterPreference;
  disabled: boolean;
  onChange: (next: ContentFilterPreference) => void;
}) {
  const { t } = useTranslation();
  const labels: Record<ContentFilterPreference, string> = {
    show: t('moderationSettings.nsfwFilterShow'),
    warn: t('moderationSettings.nsfwFilterWarn'),
    hide: t('moderationSettings.nsfwFilterHide'),
  };

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <span className={disabled ? 'text-sm text-muted-foreground' : 'text-sm font-medium'}>
        {label}
      </span>
      <div className="inline-flex rounded-md border p-0.5 gap-1" role="group" aria-label={label}>
        {PREFERENCE_OPTIONS.map((option) => (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={value === option ? 'default' : 'ghost'}
            disabled={disabled}
            aria-pressed={value === option}
            onClick={() => {
              if (option !== value) onChange(option);
            }}
          >
            {labels[option]}
          </Button>
        ))}
      </div>
    </div>
  );
}

function RetryNotice({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-lg border p-3">
      <p className="text-sm text-muted-foreground">{message}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {t('moderationSettings.nsfwRetryButton')}
      </Button>
    </div>
  );
}

function SyncedAdultContentBody({
  prefs,
  onToggleAdult,
  onCategoryChange,
}: {
  prefs: SyncedAdultPreferencesState;
  onToggleAdult: (checked: boolean) => void;
  onCategoryChange: (category: AdultContentCategory, next: ContentFilterPreference) => void;
}) {
  const { t } = useTranslation();
  if (prefs.isLoading) return <Skeleton className="h-24 w-full" />;
  if (prefs.isProtectedMinor) {
    return <p className="text-sm text-muted-foreground">{t('moderationSettings.nsfwLockedForMinor')}</p>;
  }
  if (prefs.isMinorUnknown) {
    return (
      <RetryNotice
        message={t('moderationSettings.nsfwStatusUnknown')}
        onRetry={prefs.retry}
      />
    );
  }
  if (!prefs.canSync) {
    return <p className="text-sm text-muted-foreground">{t('moderationSettings.nsfwSignerUnsupported')}</p>;
  }
  if (prefs.isError) {
    return (
      <RetryNotice
        message={t('moderationSettings.nsfwLoadFailed')}
        onRetry={prefs.retry}
      />
    );
  }
  const controlsDisabled = prefs.isSaving;
  const filtersDisabled = controlsDisabled || !prefs.isAdultVerified;

  return (
    <>
      <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
        <div className="space-y-0.5">
          <Label htmlFor="nsfw-adult-confirm" className="text-sm font-medium">
            {t('moderationSettings.nsfwConfirmAdultLabel')}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t('moderationSettings.nsfwConfirmAdultHint')}
          </p>
        </div>
        <Switch
          id="nsfw-adult-confirm"
          checked={prefs.isAdultVerified}
          disabled={controlsDisabled}
          onCheckedChange={onToggleAdult}
        />
      </div>
      <div className="space-y-3 pt-1">
        <PreferenceRow
          label={t('contentWarningOverlay.labels.nudity')}
          value={prefs.nudity}
          disabled={filtersDisabled}
          onChange={(next) => onCategoryChange('nudity', next)}
        />
        <PreferenceRow
          label={t('contentWarningOverlay.labels.sexual')}
          value={prefs.sexual}
          disabled={filtersDisabled}
          onChange={(next) => onCategoryChange('sexual', next)}
        />
      </div>
    </>
  );
}

export function SyncedAdultContentCard() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const prefs = useSyncedAdultPreferences();

  const runSave = async (action: () => Promise<void>) => {
    try {
      await action();
      toast({ title: t('moderationSettings.nsfwSavedToast') });
    } catch {
      toast({
        title: t('moderationSettings.toastErrorTitle'),
        description: t('moderationSettings.nsfwSaveFailedToast'),
        variant: 'destructive',
      });
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <LockSimple className="h-5 w-5" />
          {t('moderationSettings.nsfwCardTitle')}
        </CardTitle>
        <CardDescription>{t('moderationSettings.nsfwCardDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SyncedAdultContentBody
          prefs={prefs}
          onToggleAdult={(checked) => void runSave(() => prefs.setAdultVerified(checked))}
          onCategoryChange={(cat, next) => void runSave(() => prefs.setCategoryPreference(cat, next))}
        />
      </CardContent>
    </Card>
  );
}
