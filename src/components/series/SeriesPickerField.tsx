// ABOUTME: Publish-form picker allowing a creator to attach a new video to an existing or newly named series

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { FilmStrip } from '@phosphor-icons/react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useVideoLists } from '@/hooks/useVideoLists';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { isSeriesList } from '@/lib/series';

export type SeriesSelection =
  | { mode: 'none' }
  | { mode: 'existing'; series: VideoList }
  | { mode: 'new'; name: string };

interface SeriesPickerFieldProps {
  value: SeriesSelection;
  onChange: (value: SeriesSelection) => void;
  disabled?: boolean;
}

export function SeriesPickerField({ value, onChange, disabled = false }: SeriesPickerFieldProps) {
  const { t } = useTranslation();
  const { user } = useCurrentUser();
  const { data: lists } = useVideoLists(user?.pubkey);

  const creatorSeries = useMemo(() => {
    if (!user?.pubkey) return [];
    const owner = user.pubkey.toLowerCase();
    const base = (lists ?? [])
      .filter((list) => list.pubkey.toLowerCase() === owner && isSeriesList(list))
      .sort((a, b) => b.createdAt - a.createdAt);
    if (
      value.mode === 'existing'
      && value.series.pubkey.toLowerCase() === owner
      && !base.some((item) => item.id === value.series.id)
    ) {
      return [value.series, ...base];
    }
    return base;
  }, [lists, user?.pubkey, value]);

  const selectValue = value.mode === 'existing'
    ? `existing:${value.series.id}`
    : value.mode === 'new'
      ? 'new'
      : 'none';

  const handleSelectChange = (raw: string) => {
    if (raw === 'none') {
      onChange({ mode: 'none' });
      return;
    }
    if (raw === 'new') {
      onChange({ mode: 'new', name: value.mode === 'new' ? value.name : '' });
      return;
    }
    if (raw.startsWith('existing:')) {
      const id = raw.slice('existing:'.length);
      const found = creatorSeries.find((item) => item.id === id);
      if (found) {
        onChange({ mode: 'existing', series: found });
      }
    }
  };

  return (
    <div className="space-y-2">
      <Label htmlFor="publish-series-select" className="inline-flex items-center gap-1.5">
        <FilmStrip className="h-4 w-4 text-primary" aria-hidden="true" />
        <span>{t('series.partOfSeriesLabel', { defaultValue: 'Part of a series' })}</span>
      </Label>

      <select
        id="publish-series-select"
        value={selectValue}
        onChange={(event) => handleSelectChange(event.target.value)}
        disabled={disabled}
        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      >
        <option value="none">
          {t('series.noneOption', { defaultValue: 'Not part of a series' })}
        </option>
        {creatorSeries.map((series) => (
          <option key={series.id} value={`existing:${series.id}`}>
            {series.name}
          </option>
        ))}
        <option value="new">
          {t('series.newSeriesOption', { defaultValue: 'New series…' })}
        </option>
      </select>

      {value.mode === 'new' && (
        <Input
          value={value.name}
          onChange={(event) => onChange({ mode: 'new', name: event.target.value })}
          placeholder={t('series.newSeriesNamePlaceholder', { defaultValue: 'New series name' })}
          aria-label={t('series.newSeriesNamePlaceholder', { defaultValue: 'New series name' })}
          disabled={disabled}
        />
      )}
    </div>
  );
}
