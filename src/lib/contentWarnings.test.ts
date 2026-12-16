// ABOUTME: Tests reading a creator's content-warning self-labels and the age rule web applies to them
// ABOUTME: Tag shapes match what divine-mobile's video_event_tags.dart publishes

import { describe, expect, it } from 'vitest';
import {
  contentWarningsRequireAge,
  getContentWarningBackdropUrl,
  getContentWarningFields,
  normalizeContentWarningLabel,
  parseContentWarningLabels,
  requiresAgeVerification,
} from './contentWarnings';

/** The tag group the app writes for these labels. */
function appTags(...labels: string[]): string[][] {
  return [
    ['content-warning', labels[0]],
    ['L', 'content-warning'],
    ...labels.map((label) => ['l', label, 'content-warning']),
  ];
}

describe('parseContentWarningLabels', () => {
  it('reads every label the app writes, once each', () => {
    expect(parseContentWarningLabels(appTags('gambling', 'flashing-lights'))).toEqual([
      'gambling',
      'flashing-lights',
    ]);
  });

  it('ignores labels in other namespaces', () => {
    expect(parseContentWarningLabels([
      ['l', 'en', 'ISO-639-1'],
      ['l', 'vine-archive'],
      ['t', 'nsfw'],
    ])).toEqual([]);
  });

  it('reads a NIP-36 tag on its own, with or without a reason', () => {
    expect(parseContentWarningLabels([['content-warning', 'spoiler']])).toEqual(['spoiler']);
    expect(parseContentWarningLabels([['content-warning']])).toEqual(['content-warning']);
  });

  it('skips malformed tags', () => {
    expect(parseContentWarningLabels([null, 'l', ['l', 7, 'content-warning'], ['l', '', 'content-warning']])).toEqual([]);
    expect(parseContentWarningLabels(undefined)).toEqual([]);
  });
});

describe('normalizeContentWarningLabel', () => {
  it('resolves other clients’ spellings to the app’s labels', () => {
    expect(normalizeContentWarningLabel(' Flashing_Lights ')).toBe('flashing-lights');
    expect(normalizeContentWarningLabel('hate speech')).toBe('hate');
    expect(normalizeContentWarningLabel('NSFW')).toBe('nudity');
  });

  it('folds a label it does not know into the generic warning', () => {
    expect(normalizeContentWarningLabel('spoilers for season two')).toBe('content-warning');
  });
});

describe('getContentWarningFields', () => {
  it('leaves the field off a video without warnings', () => {
    expect(getContentWarningFields([['t', 'cats']])).toEqual({});
    expect(getContentWarningFields(appTags('spoiler'))).toEqual({ contentWarnings: ['spoiler'] });
  });
});

describe('contentWarningsRequireAge', () => {
  it('shows flashing lights, spoilers and misleading videos to every viewer', () => {
    expect(contentWarningsRequireAge(['flashing-lights', 'spoiler', 'misleading'])).toBe(false);
  });

  it.each(['alcohol', 'tobacco', 'gambling', 'profanity'] as const)('age-gates %s', (label) => {
    expect(contentWarningsRequireAge(['spoiler', label])).toBe(true);
  });

  it('age-gates the generic warning and labels the server hides, should one reach web', () => {
    expect(contentWarningsRequireAge(['content-warning'])).toBe(true);
    expect(contentWarningsRequireAge(['violence'])).toBe(true);
  });
});

describe('requiresAgeVerification', () => {
  it('combines the server restriction with the creator labels', () => {
    expect(requiresAgeVerification({ ageRestricted: true })).toBe(true);
    expect(requiresAgeVerification({ contentWarnings: ['gambling'] })).toBe(true);
    expect(requiresAgeVerification({ ageRestricted: false, contentWarnings: ['flashing-lights'] })).toBe(false);
  });
});

describe('getContentWarningBackdropUrl', () => {
  const videoUrl = 'https://media.divine.video/abc';

  it('uses an image thumbnail', () => {
    expect(getContentWarningBackdropUrl({ videoUrl, thumbnailUrl: 'https://media.divine.video/abc.jpg' }))
      .toBe('https://media.divine.video/abc.jpg');
  });

  it.each([
    ['the video URL itself', videoUrl],
    ['a video file', 'https://cdn.example.com/clip.mp4?x=1'],
    ['a manifest with no file extension', 'https://cdn.divine.video/abc/manifest/video'],
  ])('skips a thumbnail that is %s, so none of the video loads before the reveal', (_name, thumbnailUrl) => {
    expect(getContentWarningBackdropUrl({ videoUrl, thumbnailUrl })).toBeUndefined();
  });

  it('skips an age-restricted thumbnail, which a plain <img> cannot authenticate', () => {
    expect(getContentWarningBackdropUrl({
      videoUrl,
      thumbnailUrl: 'https://media.divine.video/abc.jpg',
      ageRestricted: true,
    })).toBeUndefined();
  });

  it('has nothing to show without a thumbnail', () => {
    expect(getContentWarningBackdropUrl({ videoUrl })).toBeUndefined();
  });
});
