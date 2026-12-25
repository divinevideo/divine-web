import { isDiscoveredAgeRestricted, markAgeRestricted } from '@/hooks/useAgeRestrictedPreference';
import { requiresAgeVerification } from '@/lib/contentWarnings';
import { isDivineMediaOrigin } from '@/lib/divineMediaUrls';
import type { ParsedVideoData } from '@/types/video';

const mediaExtensions: Record<string, string> = {
  'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'video/ogg': 'ogv', 'video/x-matroska': 'mkv', 'video/x-msvideo': 'avi', 'video/x-m4v': 'm4v',
};

function downloadExtension(blob: Blob, url: string): string | undefined {
  const mime = blob.type.split(';')[0].toLowerCase();
  if (Object.prototype.hasOwnProperty.call(mediaExtensions, mime)) return mediaExtensions[mime];
  if (mime && mime !== 'application/octet-stream') return undefined;
  return new URL(url).pathname.match(/\.(mp4|webm|gif|mov|ogv|ogg|mkv|avi|m4v)$/i)?.[1].toLowerCase();
}

/** Download only a complete public media file, never a playlist or error page. */
export async function downloadVideo(video: ParsedVideoData): Promise<void> {
  if (requiresAgeVerification(video) || isDiscoveredAgeRestricted(video)) throw new Error('Restricted video');
  const response = await fetch(video.videoUrl);
  if (response.status !== 200) {
    if ((response.status === 401 || response.status === 403) && isDivineMediaOrigin(response.url || video.videoUrl)) {
      markAgeRestricted(video);
    }
    throw new Error('Download failed');
  }
  const blob = await response.blob();
  const extension = downloadExtension(blob, video.videoUrl);
  if (!extension || !blob.size || isDiscoveredAgeRestricted(video)) throw new Error('Download unavailable');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = (video.title || video.id) + '.' + extension;
  try {
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(link.href);
  }
}
