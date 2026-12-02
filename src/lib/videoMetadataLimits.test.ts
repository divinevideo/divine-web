// ABOUTME: Unit tests for the 64 KB combined video metadata UTF-8 byte limit

import { describe, expect, it } from 'vitest';
import {
  MAX_VIDEO_METADATA_BYTES,
  getVideoMetadataUtf8Bytes,
  isVideoMetadataOverLimit,
} from './videoMetadataLimits';

describe('videoMetadataLimits', () => {
  it('allows descriptions well over 1,000 characters within the 64 KB budget', () => {
    const input = {
      title: 'A longer title past 100 characters '.repeat(5),
      description: 'a'.repeat(5_000),
      hashtags: ['vine', 'loop'],
    };

    expect(getVideoMetadataUtf8Bytes(input)).toBeLessThan(MAX_VIDEO_METADATA_BYTES);
    expect(isVideoMetadataOverLimit(input)).toBe(false);
  });

  it('measures multi-byte UTF-8 characters accurately', () => {
    // Each 🎉 is 4 bytes in UTF-8
    const bytes = getVideoMetadataUtf8Bytes({
      title: '🎉',
      description: '  🎉🎉  ',
      hashtags: ['🎉'],
    });

    expect(bytes).toBe(16);
  });

  it('enforces the exact 64 KB boundary across title, description, and hashtags', () => {
    const atLimit = {
      title: 't'.repeat(1_000),
      description: 'd'.repeat(MAX_VIDEO_METADATA_BYTES - 1_004),
      hashtags: ['abcd'],
    };
    const overLimit = {
      ...atLimit,
      hashtags: ['abcde'],
    };

    expect(getVideoMetadataUtf8Bytes(atLimit)).toBe(MAX_VIDEO_METADATA_BYTES);
    expect(isVideoMetadataOverLimit(atLimit)).toBe(false);
    expect(getVideoMetadataUtf8Bytes(overLimit)).toBe(MAX_VIDEO_METADATA_BYTES + 1);
    expect(isVideoMetadataOverLimit(overLimit)).toBe(true);
  });
});
