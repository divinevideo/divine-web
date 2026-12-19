// ABOUTME: Dialog for creating a new public manual video series with relay confirmation

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleNotch, FilmStrip } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useCreateSeries } from '@/hooks/useSeriesMutations';
import { useToast } from '@/hooks/useToast';
import type { VideoList } from '@/lib/parseVideoListFromEvent';

interface CreateSeriesDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (series: VideoList) => void;
}

export function CreateSeriesDialog({ open, onClose, onCreated }: CreateSeriesDialogProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const createSeries = useCreateSeries();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || createSeries.isPending) return;

    try {
      const created = await createSeries.mutateAsync({
        name: trimmed,
        description: description.trim() || undefined,
      });
      toast({
        title: t('series.createdTitle', { defaultValue: 'Series created' }),
        description: t('series.createdDescription', {
          name: created.name,
          defaultValue: '"{{name}}" is ready for episodes.',
        }),
      });
      setName('');
      setDescription('');
      onCreated?.(created);
      onClose();
    } catch (error) {
      toast({
        title: t('series.createErrorTitle', { defaultValue: 'Could not create series' }),
        description: error instanceof Error
          ? error.message
          : t('series.createErrorDescription', {
              defaultValue: 'No relay confirmed your series yet. Try again?',
            }),
        variant: 'destructive',
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <DialogContent className="max-w-md border-2 border-brand-dark-green sm:rounded-[22px]">
        <DialogHeader>
          <div className="mb-1 flex items-center gap-2 text-xs font-bold text-primary">
            <FilmStrip className="h-4 w-4" aria-hidden="true" />
            <span>{t('series.label', { defaultValue: 'Series' })}</span>
          </div>
          <DialogTitle className="font-display text-xl font-extrabold">
            {t('series.createDialogTitle', { defaultValue: 'Start a series' })}
          </DialogTitle>
          <DialogDescription>
            {t('series.createDialogDescription', {
              defaultValue: 'Group your loops into numbered episodes viewers can watch in order.',
            })}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="series-name">
              {t('series.nameLabel', { defaultValue: 'Series name' })}
            </Label>
            <Input
              id="series-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('series.namePlaceholder', { defaultValue: 'e.g. Midnight Kitchen' })}
              disabled={createSeries.isPending}
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="series-description">
              {t('series.descriptionLabel', { defaultValue: 'Description (optional)' })}
            </Label>
            <Textarea
              id="series-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t('series.descriptionPlaceholder', {
                defaultValue: 'What is this series about?',
              })}
              rows={3}
              disabled={createSeries.isPending}
            />
          </div>

          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={createSeries.isPending}>
              {t('series.cancel', { defaultValue: 'Cancel' })}
            </Button>
            <Button
              type="submit"
              variant="sticker"
              disabled={!name.trim() || createSeries.isPending}
            >
              {createSeries.isPending && (
                <CircleNotch className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              {t('series.createButton', { defaultValue: 'Create series' })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
