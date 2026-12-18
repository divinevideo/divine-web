// ABOUTME: Responsive form for adding title, description, and hashtags to recorded videos
// ABOUTME: Handles video preview and publishing with metadata - mobile-first design

import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { X, Hash, CircleNotch as Loader2, Warning } from '@phosphor-icons/react';
import { useVideoUpload } from '@/hooks/useVideoUpload';
import { usePublishVideo } from '@/hooks/usePublishVideo';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppendEpisodesToSeries, useCreateSeries } from '@/hooks/useSeriesMutations';
import { SeriesPickerField, type SeriesSelection } from '@/components/series/SeriesPickerField';
import { generateVineId } from '@/lib/publishVideoTags';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import { buildSeriesCoordinate } from '@/lib/series';
import { SHORT_VIDEO_KIND } from '@/types/video';
import { Progress } from '@/components/ui/progress';
import { useToast } from '@/hooks/useToast';
import { isVideoMetadataOverLimit } from '@/lib/videoMetadataLimits';
import { cn } from '@/lib/utils';

interface VideoSegment {
  blob: Blob;
  blobUrl: string;
}

interface VideoMetadataFormProps {
  segments: VideoSegment[];
  onCancel: () => void;
  onPublished: () => void;
}

export function VideoMetadataForm({
  segments,
  onCancel,
  onPublished,
}: VideoMetadataFormProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [hashtagInput, setHashtagInput] = useState('');
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [seriesSelection, setSeriesSelection] = useState<SeriesSelection>({ mode: 'none' });
  const [pendingSeriesAttach, setPendingSeriesAttach] = useState<{
    targetSeries: VideoList;
    episodeCoordinate: string;
  } | null>(null);
  const [isDesktop, setIsDesktop] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  const { user } = useCurrentUser();
  const { uploadVideo, uploadProgress, isUploading } = useVideoUpload();
  const { mutateAsync: publishVideo, isPending: isPublishing } = usePublishVideo();
  const { mutateAsync: createSeries, isPending: isCreatingSeries } = useCreateSeries();
  const { mutateAsync: appendEpisodes, isPending: isAppendingEpisode } = useAppendEpisodesToSeries();

  const isProcessing = isUploading || isPublishing || isCreatingSeries || isAppendingEpisode;
  const isMetadataOverLimit = isVideoMetadataOverLimit({
    title,
    description,
    hashtags,
  });

  // Detect desktop
  useEffect(() => {
    const checkDesktop = () => {
      setIsDesktop(window.innerWidth >= 768);
    };
    checkDesktop();
    window.addEventListener('resize', checkDesktop);
    return () => window.removeEventListener('resize', checkDesktop);
  }, []);

  // Set up video preview
  useEffect(() => {
    if (videoRef.current && segments.length > 0) {
      videoRef.current.src = segments[0].blobUrl;
      videoRef.current.loop = true;
      videoRef.current.play().catch(console.error);
    }
  }, [segments]);

  // Add hashtag
  const addHashtag = () => {
    const tag = hashtagInput.trim().replace(/^#/, '').toLowerCase();
    if (tag && !hashtags.includes(tag)) {
      setHashtags([...hashtags, tag]);
      setHashtagInput('');
    }
  };

  // Remove hashtag
  const removeHashtag = (tag: string) => {
    setHashtags(hashtags.filter(t => t !== tag));
  };

  // Handle hashtag input key press
  const handleHashtagKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === ',') {
      e.preventDefault();
      addHashtag();
    }
  };

  // Publish video
  const handlePublish = async () => {
    if (!title.trim()) {
      toast({
        title: t('videoMetadataForm.titleRequiredTitle'),
        description: t('videoMetadataForm.titleRequiredDescription'),
        variant: 'destructive',
      });
      return;
    }

    if (isMetadataOverLimit) {
      toast({
        title: t('videoMetadataForm.publishErrorTitle'),
        description: t('videoMetadataForm.metadataLimitWarning'),
        variant: 'destructive',
      });
      return;
    }

    if (seriesSelection.mode === 'new' && !seriesSelection.name.trim()) {
      toast({
        title: t('series.createErrorTitle', { defaultValue: 'Could not create series' }),
        description: t('series.nameRequiredDescription', { defaultValue: 'Enter a name for your new series.' }),
        variant: 'destructive',
      });
      return;
    }

    // If the video already published but attaching it to the series failed, retry ONLY the append
    // so we never re-upload the video or mint a duplicate vineId.
    if (pendingSeriesAttach) {
      try {
        await appendEpisodes({
          ownerPubkey: pendingSeriesAttach.targetSeries.pubkey,
          listId: pendingSeriesAttach.targetSeries.id,
          episodeCoordinates: [pendingSeriesAttach.episodeCoordinate],
          knownSeries: pendingSeriesAttach.targetSeries,
        });
        setPendingSeriesAttach(null);
        toast({
          title: t('videoMetadataForm.publishSuccessTitle'),
          description: t('videoMetadataForm.publishSuccessDescription'),
        });
        onPublished();
      } catch {
        toast({
          title: t('series.attachErrorTitle', { defaultValue: 'Video is live, but series update failed' }),
          description: t('series.attachErrorDescription', {
            defaultValue: 'Your video published. Retry attaching it to the series without re-uploading.',
          }),
          variant: 'destructive',
        });
      }
      return;
    }

    let targetSeries = seriesSelection.mode === 'existing' ? seriesSelection.series : null;
    let publishedEpisodeCoordinate: string | null = null;

    try {
      // Step 0: If publishing into a new series, confirm series creation on relays first.
      if (seriesSelection.mode === 'new') {
        targetSeries = await createSeries({ name: seriesSelection.name.trim() });
        setSeriesSelection({ mode: 'existing', series: targetSeries });
      }

      // Step 1: Upload video to Blossom
      const uploadResult = await uploadVideo({
        segments,
        filename: `vine-${Date.now()}.webm`,
      });

      const vineId = generateVineId();
      const seriesCoordinate = targetSeries
        ? buildSeriesCoordinate(targetSeries.pubkey, targetSeries.id)
        : undefined;

      // Step 2: Publish to Nostr
      await publishVideo({
        content: description.trim(),
        videoUrl: uploadResult.url,
        title: title.trim(),
        duration: Math.round(uploadResult.duration / 1000), // Convert ms to seconds
        hashtags,
        vineId,
        seriesCoordinate,
      });

      if (targetSeries && user?.pubkey) {
        publishedEpisodeCoordinate = `${SHORT_VIDEO_KIND}:${user.pubkey.toLowerCase()}:${vineId}`;
      }
    } catch (error) {
      console.error('Failed to publish video:', error);
      toast({
        title: t('videoMetadataForm.publishErrorTitle'),
        description: error instanceof Error ? error.message : t('videoMetadataForm.publishErrorDescription'),
        variant: 'destructive',
      });
      return;
    }

    // Step 3: Append the published video's coordinate to the series list.
    // Separated from Step 2 so a relay failure here never triggers a duplicate video upload/publish.
    if (targetSeries && publishedEpisodeCoordinate) {
      try {
        await appendEpisodes({
          ownerPubkey: targetSeries.pubkey,
          listId: targetSeries.id,
          episodeCoordinates: [publishedEpisodeCoordinate],
          knownSeries: targetSeries,
        });
      } catch (error) {
        console.error('Failed to append published video to series:', error);
        setPendingSeriesAttach({
          targetSeries,
          episodeCoordinate: publishedEpisodeCoordinate,
        });
        toast({
          title: t('series.attachErrorTitle', { defaultValue: 'Video is live, but series update failed' }),
          description: t('series.attachErrorDescription', {
            defaultValue: 'Your video published. Retry attaching it to the series without re-uploading.',
          }),
          variant: 'destructive',
        });
        return;
      }
    }

    toast({
      title: t('videoMetadataForm.publishSuccessTitle'),
      description: t('videoMetadataForm.publishSuccessDescription'),
    });

    onPublished();
  };

  const currentProgress = isUploading 
    ? uploadProgress * 80 // Upload is 80% of total progress
    : isPublishing 
    ? 80 + (20) // Publishing is the final 20%
    : 0;

  // Form content
  const formContent = (
    <div className="flex flex-col h-full bg-background">
      {/* Video Preview - responsive aspect ratio */}
      <div className={cn(
        "relative bg-black flex-shrink-0",
        "aspect-[9/16] max-h-[50vh]",
        "md:aspect-video md:max-h-[40vh]"
      )}>
        <video
          ref={videoRef}
          className="w-full h-full object-contain"
          playsInline
          muted
          loop
        />
      </div>

      {/* Metadata Form - scrollable */}
      <div className="flex-1 overflow-y-auto pb-safe">
        <div className="p-4 space-y-4">
          {isMetadataOverLimit && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive"
            >
              <Warning className="h-4 w-4 mt-0.5 flex-shrink-0" />
              <span>{t('videoMetadataForm.metadataLimitWarning')}</span>
            </div>
          )}

          <div>
            <Label htmlFor="title">{t('videoMetadataForm.titleLabel')}</Label>
            <Input
              id="title"
              placeholder={t('videoMetadataForm.titlePlaceholder')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={isProcessing}
              className="mt-1.5"
            />
          </div>

          <div>
            <Label htmlFor="description">{t('videoMetadataForm.descriptionLabel')}</Label>
            <Textarea
              id="description"
              placeholder={t('videoMetadataForm.descriptionPlaceholder')}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              disabled={isProcessing}
              className="mt-1.5"
            />
          </div>

          <div>
            <Label htmlFor="hashtags">{t('videoMetadataForm.hashtagsLabel')}</Label>
            <div className="flex gap-2 mt-1.5">
              <div className="relative flex-1">
                <Hash className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  id="hashtags"
                  placeholder={t('videoMetadataForm.hashtagsPlaceholder')}
                  value={hashtagInput}
                  onChange={(e) => setHashtagInput(e.target.value)}
                  onKeyDown={handleHashtagKeyPress}
                  onBlur={addHashtag}
                  className="pl-8"
                  disabled={isProcessing}
                />
              </div>
              <Button
                onClick={addHashtag}
                variant="outline"
                size="sm"
                disabled={!hashtagInput.trim() || isProcessing}
              >
                {t('videoMetadataForm.addHashtagButton')}
              </Button>
            </div>

            {hashtags.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-2">
                {hashtags.map(tag => (
                  <Badge key={tag} variant="secondary" className="gap-1">
                    #{tag}
                    <button
                      onClick={() => removeHashtag(tag)}
                      className="ml-1 hover:text-destructive"
                      disabled={isProcessing}
                      type="button"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}
          </div>

          <SeriesPickerField
            value={seriesSelection}
            onChange={setSeriesSelection}
            disabled={isProcessing || Boolean(pendingSeriesAttach)}
          />

          {pendingSeriesAttach && (
            <div
              role="alert"
              className="space-y-3 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm"
            >
              <div className="flex items-start gap-2 text-destructive">
                <Warning className="h-4 w-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-semibold">
                    {t('series.attachErrorTitle', { defaultValue: 'Video is live, but series update failed' })}
                  </p>
                  <p className="text-muted-foreground">
                    {t('series.attachErrorDescription', {
                      defaultValue: 'Your video published. Retry attaching it to the series without re-uploading.',
                    })}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isProcessing}
                  onClick={() => {
                    setPendingSeriesAttach(null);
                    onPublished();
                  }}
                >
                  {t('series.finishWithoutAttachButton', { defaultValue: 'Done for now' })}
                </Button>
                <Button
                  type="button"
                  variant="sticker"
                  size="sm"
                  disabled={isProcessing}
                  onClick={() => void handlePublish()}
                >
                  {t('series.retryAttachButton', { defaultValue: 'Retry attaching' })}
                </Button>
              </div>
            </div>
          )}

          {/* Upload Progress */}
          {isProcessing && (
            <div className="space-y-2 pt-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">
                  {isUploading ? t('videoMetadataForm.statusUploading') : t('videoMetadataForm.statusPublishing')}
                </span>
                <span className="font-medium">{Math.round(currentProgress)}%</span>
              </div>
              <Progress value={currentProgress} className="h-2" />
            </div>
          )}
        </div>
      </div>

      {/* Action Buttons - fixed at bottom */}
      <div className="border-t bg-background flex-shrink-0">
        <div className="p-4 space-y-2">
          <Button
            onClick={handlePublish}
            className="w-full h-11"
            disabled={isProcessing || !title.trim() || isMetadataOverLimit}
          >
            {isProcessing ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {isUploading ? t('videoMetadataForm.uploadingButton') : t('videoMetadataForm.publishingButton')}
              </>
            ) : (
              t('videoMetadataForm.publishButton')
            )}
          </Button>

          <Button
            onClick={onCancel}
            variant="outline"
            className="w-full h-11"
            disabled={isProcessing}
          >
            {t('videoMetadataForm.cancelButton')}
          </Button>
        </div>
      </div>
    </div>
  );

  // Desktop: wrap in centered modal
  if (isDesktop) {
    return (
      <div className="fixed inset-0 bg-black/90 backdrop-blur-sm flex items-center justify-center p-safe-offset-4 z-50">
        <div className="relative w-full max-w-2xl max-h-[90vh] rounded-2xl overflow-hidden shadow-2xl bg-background">
          {formContent}
        </div>
      </div>
    );
  }

  // Mobile: full screen
  return formContent;
}
