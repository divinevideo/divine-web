// ABOUTME: Tells whether a video's thumbnail URL is really the video, not an image
// ABOUTME: getThumbnailUrl falls back to the video URL when an event names no image

/** A URL that points at a video file or an HLS/DASH manifest. */
const VIDEO_URL_PATTERN = /\.(mp4|webm|mov|m3u8|mpd|avi|mkv|ogv|ogg)($|\?|#)/i;

/**
 * Whether a thumbnail URL points at video rather than an image: the video URL
 * itself, a video file, or a streaming manifest. Such a URL needs a `<video>`
 * element to show a frame, and an `<img>` request for it downloads the video.
 */
export function isVideoThumbnailUrl(thumbnailUrl: string, videoUrl?: string): boolean {
  return thumbnailUrl === videoUrl
    || VIDEO_URL_PATTERN.test(thumbnailUrl)
    || thumbnailUrl.includes('/manifest/');
}
