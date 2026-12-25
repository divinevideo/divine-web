// ABOUTME: Reads the content warnings a creator puts on their own video and decides how web gates them
// ABOUTME: Mirrors divine-mobile's ContentLabel parsing and the Funnelcake warn-only allowlist

import type { ParsedVideoData } from '@/types/video';
import { isVideoThumbnailUrl } from '@/lib/videoThumbnail';

/** The NIP-32 namespace of a creator's content-warning self-labels. */
export const CONTENT_WARNING_NAMESPACE = 'content-warning';

/**
 * The label values the Divine app writes, as `divine-mobile`'s `ContentLabel`
 * names them. `content-warning` is the generic "sensitive" label; anything a
 * reader does not recognise is folded into it.
 */
export const CONTENT_WARNING_LABELS = [
  'nudity',
  'sexual',
  'porn',
  'graphic-media',
  'violence',
  'self-harm',
  'drugs',
  'alcohol',
  'tobacco',
  'gambling',
  'profanity',
  'hate',
  'harassment',
  'flashing-lights',
  'ai-generated',
  'deepfake',
  'spam',
  'scam',
  'spoiler',
  'misleading',
  'content-warning',
] as const;

export type ContentWarningLabel = typeof CONTENT_WARNING_LABELS[number];

// A known age gate follows the address. Media auth can follow only the
// same event and sources, including what the player can switch to on error.
export type VideoMediaSources = Pick<ParsedVideoData,
  'id' | 'videoUrl' | 'hlsUrl' | 'fallbackVideoUrls' | 'thumbnailUrl' | 'sha256' | 'textTrackRef'>;

export function mediaAuthKey(video: Pick<VideoMediaSources, 'id'> & Partial<VideoMediaSources>): string {
  return JSON.stringify([video.id, video.videoUrl, video.hlsUrl, video.fallbackVideoUrls ?? [],
    video.thumbnailUrl, video.sha256, video.textTrackRef]);
}

// A reveal applies only to the labels the viewer saw, regardless of order.
export function contentWarningRevealKey(video: Pick<ParsedVideoData, 'id' | 'contentWarnings'>): string | null {
  if (!video.contentWarnings?.length) return null;
  return JSON.stringify([video.id, [...new Set(video.contentWarnings)].sort()]);
}

const KNOWN_LABELS: ReadonlySet<string> = new Set(CONTENT_WARNING_LABELS);

/** Moderation spellings other clients use, resolved as `ContentLabel.fromValue` does. */
const LABEL_ALIASES: Readonly<Record<string, ContentWarningLabel>> = {
  'sexual-content': 'sexual',
  pornography: 'porn',
  explicit: 'porn',
  'graphic-violence': 'graphic-media',
  gore: 'graphic-media',
  nsfw: 'nudity',
  offensive: 'hate',
  'hate-speech': 'hate',
  'recreational-drug': 'drugs',
  weapon: 'violence',
};

/**
 * Labels shown behind a warning without an age gate. This is Funnelcake's
 * `SELF_LABEL_WARN_ONLY_VALUES` minus the four 18+ categories (#1184): every
 * other label, including the generic and unknown ones, needs an age-verified
 * viewer, so a misspelled or new label fails closed.
 */
const WARN_ONLY_LABELS: ReadonlySet<ContentWarningLabel> = new Set([
  'flashing-lights',
  'spoiler',
  'misleading',
]);

/**
 * The canonical label for one tag value, or `null` for an empty one.
 * An unrecognised value becomes the generic `content-warning` label: the
 * creator asked for a warning even if this reader cannot name it.
 */
export function normalizeContentWarningLabel(value: string): ContentWarningLabel | null {
  const normalized = value.trim().toLowerCase().replace(/_/g, '-').replace(/\s+/g, '-');
  if (!normalized) return null;

  const canonical = LABEL_ALIASES[normalized] ?? normalized;
  return KNOWN_LABELS.has(canonical) ? canonical as ContentWarningLabel : 'content-warning';
}

/**
 * The content warnings on a video event, deduplicated, in tag order.
 *
 * Reads NIP-32 `["l", value, "content-warning"]` labels and the NIP-36
 * `["content-warning", reason]` tag the app writes beside them. A NIP-36 tag
 * without a reason still marks the video as sensitive.
 */
export function parseContentWarningLabels(tags: readonly unknown[] | undefined): ContentWarningLabel[] {
  if (!Array.isArray(tags)) return [];

  const labels = new Set<ContentWarningLabel>();
  for (const tag of tags) {
    if (!Array.isArray(tag)) continue;
    const [name, value, namespace] = tag;

    if (name === 'l' && namespace === CONTENT_WARNING_NAMESPACE && typeof value === 'string') {
      const label = normalizeContentWarningLabel(value);
      if (label) labels.add(label);
    } else if (name === CONTENT_WARNING_NAMESPACE) {
      const label = typeof value === 'string' ? normalizeContentWarningLabel(value) : null;
      labels.add(label ?? 'content-warning');
    }
  }

  return [...labels];
}

/** The content warnings of a video's tags, for `ParsedVideoData`. */
export function getContentWarningFields(
  tags: readonly unknown[] | undefined,
): { contentWarnings?: ContentWarningLabel[] } {
  const contentWarnings = parseContentWarningLabels(tags);
  return contentWarnings.length > 0 ? { contentWarnings } : {};
}

/** Whether any of these labels keeps the video from viewers who have not confirmed they are 18+. */
export function contentWarningsRequireAge(labels: readonly ContentWarningLabel[] | undefined): boolean {
  return !!labels?.some((label) => !WARN_ONLY_LABELS.has(label));
}

/** The `contentWarningOverlay.labels` key of each label. */
const LABEL_KEYS: Readonly<Record<ContentWarningLabel, string>> = {
  nudity: 'nudity',
  sexual: 'sexual',
  porn: 'porn',
  'graphic-media': 'graphicMedia',
  violence: 'violence',
  'self-harm': 'selfHarm',
  drugs: 'drugs',
  alcohol: 'alcohol',
  tobacco: 'tobacco',
  gambling: 'gambling',
  profanity: 'profanity',
  hate: 'hate',
  harassment: 'harassment',
  'flashing-lights': 'flashingLights',
  'ai-generated': 'aiGenerated',
  deepfake: 'deepfake',
  spam: 'spam',
  scam: 'scam',
  spoiler: 'spoiler',
  misleading: 'misleading',
  'content-warning': 'sensitive',
};

/** The i18n key of a label's display name, for the overlay and for text that stands in for it. */
export function contentWarningLabelKey(label: ContentWarningLabel): string {
  return `contentWarningOverlay.labels.${LABEL_KEYS[label]}`;
}

/**
 * The image a content-warning overlay may blur behind itself, if any.
 *
 * Parsers fall back to the video URL when an event has no thumbnail, so a
 * thumbnail that is really the video is skipped: none of the video loads before
 * the viewer reveals it. An age-restricted thumbnail is skipped too, because a
 * plain `<img>` cannot send the auth header it needs.
 */
export function getContentWarningBackdropUrl(
  video: Pick<ParsedVideoData, 'thumbnailUrl' | 'videoUrl' | 'ageRestricted'>,
): string | undefined {
  const { thumbnailUrl } = video;
  if (!thumbnailUrl || video.ageRestricted) return undefined;
  return isVideoThumbnailUrl(thumbnailUrl, video.videoUrl) ? undefined : thumbnailUrl;
}

/**
 * Whether the viewer must be a confirmed adult to see this video: Funnelcake
 * restricted it, or its creator labeled it with an 18+ category.
 *
 * Only for gating what the viewer sees. Whether media requests carry an auth
 * header stays on `ageRestricted` alone, since self-labeled media is public.
 */
export function requiresAgeVerification(
  video: Pick<ParsedVideoData, 'ageRestricted' | 'inheritedAgeRestriction' | 'contentWarnings'>,
): boolean {
  return video.ageRestricted === true || video.inheritedAgeRestriction === true || contentWarningsRequireAge(video.contentWarnings);
}
