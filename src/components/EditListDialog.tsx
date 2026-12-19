// ABOUTME: Dialog component for editing existing video lists
// ABOUTME: Allows users to modify list metadata including name, description, cover image, and settings

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useCreateVideoList, type PlayOrder, type VideoList } from '@/hooks/useVideoLists';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CircleNotch as Loader2, FloppyDisk as Save, X } from '@phosphor-icons/react';
import { useToast } from '@/hooks/useToast';
import { isSeriesList } from '@/lib/series';

interface EditListDialogProps {
  open: boolean;
  onClose: () => void;
  list: VideoList & { authorizingOwner?: VideoList };
  lookupRelays?: string[];
}

export function EditListDialog({ open, onClose, list, lookupRelays }: EditListDialogProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const updateList = useCreateVideoList();
  const isSeries = isSeriesList(list);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [playOrder, setPlayOrder] = useState<PlayOrder>('chronological');
  const [tags, setTags] = useState<string[]>([]);
  const [currentTag, setCurrentTag] = useState('');
  const [removeCollaborators, setRemoveCollaborators] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Creating collaborators is not offered, but an owner can still take away
  // the access of the ones a list already names.
  const hasCollaborators =
    !!list.isCollaborative && (list.allowedCollaborators?.length ?? 0) > 0;

  // Reset form fields when list prop changes
  useEffect(() => {
    if (list) {
      setName(list.name || '');
      setDescription(list.description || '');
      setImageUrl(list.image || '');
      setPlayOrder(list.playOrder || 'chronological');
      setTags(list.tags || []);
      setCurrentTag('');
      setRemoveCollaborators(false);
    }
  }, [list]);

  const handleAddTag = () => {
    if (currentTag.trim() && !tags.includes(currentTag.trim())) {
      setTags([...tags, currentTag.trim()]);
      setCurrentTag('');
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setTags(tags.filter(tag => tag !== tagToRemove));
  };

  const handleSave = async () => {
    if (!name.trim()) {
      toast({
        title: t('editListDialog.toastNameRequiredTitle'),
        description: t('editListDialog.toastNameRequiredDescription'),
        variant: 'destructive',
      });
      return;
    }

    setIsSaving(true);
    try {
      const authorizingOwner = list.authorizingOwner;
      await updateList.mutateAsync({
        mode: 'edit',
        id: list.id,
        name,
        description: description || undefined,
        image: imageUrl || undefined,
        videoCoordinates: [],
        members: list.members,
        sourceTags: list.sourceTags,
        tags: tags.length > 0 ? tags : undefined,
        playOrder,
        // Keep what the list already has unless the owner removed them.
        isCollaborative: removeCollaborators ? false : list.isCollaborative,
        allowedCollaborators: removeCollaborators ? [] : list.allowedCollaborators,
        thumbnailEventId: list.thumbnailEventId,
        relays: lookupRelays,
        editBase: {
          ownerCreatedAt: authorizingOwner?.createdAt ?? list.createdAt,
          ownerEventId: authorizingOwner?.eventId ?? list.eventId,
          contentCreatedAt: list.createdAt,
          contentEventId: list.eventId,
          contentPubkey: list.pubkey,
          isCollaborative: Boolean(list.isCollaborative),
          allowedCollaborators: list.allowedCollaborators,
        },
      });

      toast({
        title: t('editListDialog.toastSavedTitle'),
        description: t('editListDialog.toastSavedDescription', { name }),
      });

      onClose();
    } catch {
      toast({
        title: t('editListDialog.toastSaveFailedTitle'),
        description: t('editListDialog.toastSaveFailedDescription'),
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(newOpen) => {
      if (!isSaving && !newOpen) {
        onClose();
      }
    }}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('editListDialog.title')}</DialogTitle>
          <DialogDescription>
            {t('editListDialog.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pr-2">
          <div className="space-y-2">
            <Label htmlFor="edit-name">{t('editListDialog.nameLabel')}</Label>
            <Input
              id="edit-name"
              placeholder={t('editListDialog.namePlaceholder')}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={isSaving}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="edit-description">{t('editListDialog.descriptionLabel')}</Label>
            <Textarea
              id="edit-description"
              placeholder={t('editListDialog.descriptionPlaceholder')}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              disabled={isSaving}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="edit-image">{t('editListDialog.imageLabel')}</Label>
            <Input
              id="edit-image"
              type="url"
              placeholder={t('editListDialog.imagePlaceholder')}
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              disabled={isSaving}
            />
            {imageUrl && (
              <div className="mt-2 rounded overflow-hidden border">
                <img
                  src={imageUrl}
                  alt={t('editListDialog.coverPreviewAlt')}
                  className="w-full h-32 object-cover"
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = 'none';
                  }}
                />
              </div>
            )}
          </div>

          {!isSeries && <div className="space-y-2">
            <Label htmlFor="edit-play-order">{t('editListDialog.playOrderLabel')}</Label>
            <Select value={playOrder} onValueChange={(value) => setPlayOrder(value as PlayOrder)} disabled={isSaving}>
              <SelectTrigger id="edit-play-order">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="chronological">{t('editListDialog.playOrderChronological')}</SelectItem>
                <SelectItem value="reverse">{t('editListDialog.playOrderReverse')}</SelectItem>
                <SelectItem value="manual">{t('editListDialog.playOrderManual')}</SelectItem>
                <SelectItem value="shuffle">{t('editListDialog.playOrderShuffle')}</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t('editListDialog.playOrderHelp')}
            </p>
          </div>}

          <div className="space-y-2">
            <Label htmlFor="edit-tags">{t('editListDialog.tagsLabel')}</Label>
            <div className="flex gap-2">
              <Input
                id="edit-tags"
                placeholder={t('editListDialog.tagsPlaceholder')}
                value={currentTag}
                onChange={(e) => setCurrentTag(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddTag();
                  }
                }}
                disabled={isSaving}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddTag}
                disabled={!currentTag.trim() || isSaving}
              >
                {t('editListDialog.addTagButton')}
              </Button>
            </div>
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-2">
                {tags.map(tag => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 px-2 py-1 bg-secondary text-secondary-foreground rounded-md text-sm"
                  >
                    #{tag}
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(tag)}
                      className="hover:text-destructive"
                      disabled={isSaving}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {!isSeries && hasCollaborators && (
            <div className="space-y-2">
              <Label>{t('editListDialog.collaboratorsLabel')}</Label>
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  {removeCollaborators
                    ? t('editListDialog.collaboratorsRemovedHelp')
                    : t('editListDialog.collaboratorsHelp')}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setRemoveCollaborators(!removeCollaborators)}
                  disabled={isSaving}
                  className="shrink-0"
                >
                  {removeCollaborators
                    ? t('editListDialog.keepCollaboratorsButton')
                    : t('editListDialog.removeCollaboratorsButton')}
                </Button>
              </div>
            </div>
          )}

          <div className="flex gap-2 pt-4 sticky bottom-0 bg-background">
            <Button
              variant="outline"
              onClick={onClose}
              disabled={isSaving}
              className="flex-1"
            >
              {t('editListDialog.cancelButton')}
            </Button>
            <Button
              onClick={handleSave}
              disabled={!name.trim() || isSaving}
              className="flex-1"
            >
              {isSaving ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  {t('editListDialog.savingButton')}
                </>
              ) : (
                <>
                  <Save className="h-4 w-4 mr-2" />
                  {t('editListDialog.saveButton')}
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
