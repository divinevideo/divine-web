// ABOUTME: Tests telling a thumbnail URL that is really the video apart from an image
// ABOUTME: Covers the video-URL fallback, video files and extensionless manifests

import { describe, expect, it } from 'vitest';
import { isVideoThumbnailUrl } from './videoThumbnail';

describe('isVideoThumbnailUrl', () => {
  const videoUrl = 'https://media.divine.video/abc';

  it('treats an image as an image', () => {
    expect(isVideoThumbnailUrl('https://media.divine.video/abc.jpg', videoUrl)).toBe(false);
  });

  it.each([
    ['the video URL itself', videoUrl],
    ['a video file', 'https://cdn.example.com/clip.mp4?x=1'],
    ['a manifest with no file extension', 'https://cdn.divine.video/abc/manifest/video'],
  ])('treats %s as video', (_name, thumbnailUrl) => {
    expect(isVideoThumbnailUrl(thumbnailUrl, videoUrl)).toBe(true);
  });
});
