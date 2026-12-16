// ABOUTME: Shared 64 KB UTF-8 byte budget for video metadata (title, description, hashtags)
// ABOUTME: Mirrors divine-mobile's 64 KB combined metadata constraint

export const MAX_VIDEO_METADATA_BYTES = 64 * 1024;

const utf8Encoder = new TextEncoder();

export interface VideoMetadataSizeInput {
  title: string;
  description: string;
  hashtags: readonly string[];
}

export function getVideoMetadataUtf8Bytes({
  title,
  description,
  hashtags,
}: VideoMetadataSizeInput): number {
  let total =
    utf8Encoder.encode(title.trim()).length +
    utf8Encoder.encode(description.trim()).length;

  for (const tag of hashtags) {
    total += utf8Encoder.encode(tag).length;
  }

  return total;
}

export function isVideoMetadataOverLimit(input: VideoMetadataSizeInput): boolean {
  return getVideoMetadataUtf8Bytes(input) > MAX_VIDEO_METADATA_BYTES;
}
