// ABOUTME: Vitest unit tests for parseImetaTag and transformVideoApiResponse
import { describe, expect, it } from 'vitest';
import { nip19 } from 'nostr-tools';
import { extractVideoMetadata } from '../../src/lib/videoParser';
import {
  addressableVideoLookup,
  isAddressableVideoRouteId,
  isValidAuthorPubkey,
  matchesVideoLookup,
  parseImetaTag,
  progressive720pUrl,
  transformVideoApiResponse,
} from './videoMetadata.js';

describe('isValidAuthorPubkey', () => {
  it('accepts 64-character hex pubkeys in any case', () => {
    expect(isValidAuthorPubkey('a'.repeat(64))).toBe(true);
    expect(isValidAuthorPubkey('A'.repeat(64))).toBe(true);
  });

  it.each([null, undefined, '', 'abc', 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)])(
    'rejects invalid author param %s',
    (value) => {
      expect(isValidAuthorPubkey(value)).toBe(false);
    },
  );
});

describe('isAddressableVideoRouteId', () => {
  it('does not submit encoded Nostr references as bare d tags to the API', () => {
    expect(isAddressableVideoRouteId('naddr1qqvxxmrfwqkkvun0d5kkzmn0w35x2u3dvdkxjetwwspzp242424242424242424242424242424242424242424242424242qvzqqqy9hsc93kfd')).toBe(true);
  });
  const pubkey = 'a'.repeat(64);
  const dTag = 'c'.repeat(64);

  it('recognises the kind:pubkey:d route id the app writes for an author-named video', () => {
    expect(isAddressableVideoRouteId(`34236:${pubkey}:${dTag}`)).toBe(true);
    expect(isAddressableVideoRouteId(`34236:${pubkey.toUpperCase()}:folder%2Fclip`)).toBe(true);
  });

  it('recognises it when the separators arrive percent-encoded', () => {
    expect(isAddressableVideoRouteId(`34236%3A${pubkey}%3A${dTag}`)).toBe(true);
  });

  it('recognises it with an empty d tag or one that starts with a line break', () => {
    expect(isAddressableVideoRouteId(`34236:${pubkey}:`)).toBe(true);
    expect(isAddressableVideoRouteId(`34236:${pubkey}:%0Aclip`)).toBe(true);
  });

  it.each([
    ['an event id', 'e'.repeat(64)],
    ['a d tag', dTag],
    ['a legacy vine id', 'hBFP5LFKUOU'],
    ['a short-pubkey look-alike', `34236:abc:${dTag}`],
    ['a malformed escape', '%E0%A4%A'],
  ])('leaves %s to the normal lookup', (_label, id) => {
    expect(isAddressableVideoRouteId(id)).toBe(false);
  });
});

describe('addressableVideoLookup', () => {
  const pubkey = 'a'.repeat(64);
  const otherPubkey = 'b'.repeat(64);
  const eventId = 'e'.repeat(64);
  const dTag = 'c'.repeat(64);

  it('looks up an naddr by its d tag and requires its kind and author', () => {
    const lookup = addressableVideoLookup(nip19.naddrEncode({ kind: 34236, pubkey, identifier: dTag }));

    expect(lookup).toEqual({ lookupId: dTag, kind: 34236, pubkey, dTag });
    expect(matchesVideoLookup(lookup, { id: eventId, pubkey, kind: 34236, dTag })).toBe(true);
    expect(matchesVideoLookup(lookup, { id: eventId, pubkey: otherPubkey, kind: 34236, dTag })).toBe(false);
    expect(matchesVideoLookup(lookup, { id: eventId, pubkey, kind: 34235, dTag })).toBe(false);
    expect(matchesVideoLookup(lookup, { id: eventId, pubkey, kind: 34236, dTag: 'other' })).toBe(false);
  });

  it('looks up a percent-encoded kind:pubkey:d coordinate the same way', () => {
    const lookup = addressableVideoLookup(`34236%3A${pubkey.toUpperCase()}%3Afolder%2Fclip`);

    expect(lookup).toEqual({ lookupId: 'folder/clip', kind: null, pubkey, dTag: 'folder/clip' });
  });

  it('holds a raw coordinate to its kind except for the historical kind 34236', () => {
    const shortVideo = addressableVideoLookup(`34236:${pubkey}:${dTag}`);
    const normalVideo = addressableVideoLookup(`34235:${pubkey}:${dTag}`);

    expect(matchesVideoLookup(shortVideo, { id: eventId, pubkey, kind: 34235, dTag })).toBe(true);
    expect(matchesVideoLookup(shortVideo, { id: eventId, pubkey: otherPubkey, kind: 34236, dTag })).toBe(false);
    expect(matchesVideoLookup(normalVideo, { id: eventId, pubkey, kind: 34236, dTag })).toBe(false);
  });

  it('keeps non-video address kinds out of the address lookup', () => {
    expect(addressableVideoLookup(`21:${pubkey}:${dTag}`)).toEqual({ lookupId: null });
    expect(addressableVideoLookup(nip19.naddrEncode({ kind: 21, pubkey, identifier: dTag }))).toEqual({ lookupId: null });
  });

  it('looks up an nevent or note by its event ID and requires that ID', () => {
    const nevent = addressableVideoLookup(nip19.neventEncode({ id: eventId, kind: 34236, author: pubkey }));
    const note = addressableVideoLookup(nip19.noteEncode(eventId));

    expect(nevent).toEqual({ lookupId: eventId, eventId, kind: 34236, pubkey });
    expect(note).toEqual({ lookupId: eventId, eventId, kind: null, pubkey: null });
    expect(matchesVideoLookup(note, { id: eventId, pubkey: otherPubkey, kind: 22, dTag: 'x' })).toBe(true);
    expect(matchesVideoLookup(note, { id: 'f'.repeat(64), pubkey, kind: 34236, dTag: eventId })).toBe(false);
    expect(matchesVideoLookup(nevent, { id: eventId, pubkey: otherPubkey, kind: 34236, dTag: 'x' })).toBe(false);
    expect(matchesVideoLookup(nevent, { id: eventId, pubkey, kind: 34235, dTag: 'x' })).toBe(false);
  });

  it('has nothing to look up for an empty d tag or an unreadable reference', () => {
    expect(addressableVideoLookup(`34236:${pubkey}:`)).toEqual({ lookupId: null });
    expect(addressableVideoLookup('naddr1notavalidreference')).toEqual({ lookupId: null });
    expect(matchesVideoLookup({ lookupId: null }, { id: eventId, pubkey, kind: 34236, dTag })).toBe(false);
  });

  it('leaves ordinary event IDs and d tags to the plain lookup', () => {
    expect(addressableVideoLookup(eventId)).toBeNull();
    expect(addressableVideoLookup('hBFP5LFKUOU')).toBeNull();
  });
});

describe('parseImetaTag', () => {
  it('returns empty object when tag is null or not an imeta tag', () => {
    expect(parseImetaTag(null)).toEqual({});
    expect(parseImetaTag(['t', 'foo'])).toEqual({});
  });

  it('parses url, mime, dim, and image-dim', () => {
    const tag = ['imeta',
      'url https://media.example/video.mp4',
      'm video/mp4',
      'image https://media.example/thumb.jpg',
      'dim 720x1280',
      'image-dim 1280x720'];
    expect(parseImetaTag(tag)).toEqual({
      url: 'https://media.example/video.mp4',
      m: 'video/mp4',
      image: 'https://media.example/thumb.jpg',
      dim: '720x1280',
      'image-dim': '1280x720',
    });
  });

  it('handles values that contain spaces (joined back together)', () => {
    const tag = ['imeta', 'alt A long alt text with spaces'];
    expect(parseImetaTag(tag)).toEqual({ alt: 'A long alt text with spaces' });
  });

  it('skips entries without a value', () => {
    const tag = ['imeta', 'url', 'm video/mp4'];
    expect(parseImetaTag(tag)).toEqual({ m: 'video/mp4' });
  });

  it('parses separate key/value elements (Format 2) including multiword alt values', () => {
    const tag = [
      'imeta',
      'url', 'https://media.example/video.mp4',
      'm', 'video/mp4',
      'image', 'https://media.example/thumb.jpg',
      'alt', 'A fun multiword alt description',
    ];
    expect(parseImetaTag(tag)).toEqual({
      url: 'https://media.example/video.mp4',
      m: 'video/mp4',
      image: 'https://media.example/thumb.jpg',
      alt: 'A fun multiword alt description',
    });
  });
});

describe('transformVideoApiResponse', () => {
  const baseEvent = {
    id: 'abc',
    pubkey: 'def',
    kind: 34236,
    content: 'hello',
    tags: [],
  };

  it('returns null when there is no event', () => {
    expect(transformVideoApiResponse({})).toBeNull();
    expect(transformVideoApiResponse({ event: null })).toBeNull();
  });

  it('extracts videoUrl, mime, and dimensions from imeta', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [
          ['title', 'My Video'],
          ['imeta',
            'url https://media.example/video.mp4',
            'm video/mp4',
            'image https://media.example/thumb.jpg',
            'dim 720x1280'],
        ],
      },
      stats: {},
    });
    expect(result?.videoUrl).toBe('https://media.example/video.mp4');
    expect(result?.videoMime).toBe('video/mp4');
    expect(result?.videoWidth).toBe(720);
    expect(result?.videoHeight).toBe(1280);
    expect(result?.thumbnail).toBe('https://media.example/thumb.jpg');
    expect(result?.imageWidth).toBe(720);
    expect(result?.imageHeight).toBe(1280);
  });

  it('uses image-dim for image dimensions when present', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [
          ['imeta',
            'url https://media.example/video.mp4',
            'image https://media.example/thumb.jpg',
            'dim 720x1280',
            'image-dim 1200x630'],
        ],
      },
      stats: {},
    });
    expect(result?.imageWidth).toBe(1200);
    expect(result?.imageHeight).toBe(630);
  });

  it('returns sensible defaults when imeta is missing', () => {
    const result = transformVideoApiResponse({
      event: { ...baseEvent, tags: [['title', 'No imeta']] },
      stats: {},
    });
    expect(result?.videoUrl).toBeNull();
    expect(result?.videoMime).toBeNull();
    expect(result?.videoWidth).toBeNull();
    expect(result?.videoHeight).toBeNull();
    expect(result?.title).toBe('No imeta');
  });

  it('falls back to defaultOgImage when imeta has no image', () => {
    const result = transformVideoApiResponse({
      event: { ...baseEvent, tags: [['title', 'X']] },
      stats: {},
    }, { defaultOgImage: 'https://divine.video/og.png' });
    expect(result?.thumbnail).toBe('https://divine.video/og.png');
  });

  it('builds engagement-stats description when no content/summary/alt', () => {
    const result = transformVideoApiResponse({
      event: { ...baseEvent, content: '', tags: [] },
      stats: { reactions: 10, comments: 3, reposts: 2 },
    });
    expect(result?.description).toBe('10 ❤️ • 3 💬 • 2 🔁 on Divine');
  });

  it('returns visible video-page stats and author avatar from the direct video API shape', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [
          ['title', 'Classic loop'],
          ['loops', '296,752'],
        ],
      },
      stats: {
        reactions: 10,
        comments: 3,
        reposts: 2,
        embedded_loops: 123456,
        author_name: 'Alice',
        author_avatar: 'https://example.com/avatar.jpg',
      },
    });

    expect(result).toMatchObject({
      authorName: 'Alice',
      authorAvatar: 'https://example.com/avatar.jpg',
      reactions: 10,
      comments: 3,
      reposts: 2,
      loops: 123456,
    });
  });

  it('keeps embedded_reposts separate from stats.reposts so totals are not double-counted', () => {
    const result = transformVideoApiResponse({
      event: baseEvent,
      stats: {
        embedded_reposts: 45,
      },
    });

    expect(result?.reposts).toBe(0);
    expect(result?.embedded_reposts).toBe(45);
  });

  it('falls back to loop tags when embedded loop stats are absent', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [['loop_count', '42']],
      },
      stats: {},
    });

    expect(result?.loops).toBe(42);
  });

  it('uses the origin tag external id for Vine alternate links', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [['origin', 'vine', 'origin-id', 'https://vine.co/v/origin-id']],
      },
      stats: {},
    });

    expect(result?.originExternalId).toBe('origin-id');
  });

  it('falls back to the d tag for legacy platform Vine events', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [
          ['platform', 'vine'],
          ['d', 'legacy-d-id'],
        ],
      },
      stats: {},
    });

    expect(result?.originExternalId).toBe('legacy-d-id');
  });

  it('does not set originExternalId for non-Vine events', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [['origin', 'youtube', 'external-id']],
      },
      stats: {},
    });

    expect(result?.originExternalId).toBeNull();
  });

  it('preserves event created_at and age_restricted flag for VideoObject and gating', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        created_at: 1700000123,
      },
      stats: {
        age_restricted: true,
      },
    });

    expect(result?.created_at).toBe(1700000123);
    expect(result?.age_restricted).toBe(true);
  });

  it('ranks MP4 above an earlier WebM imeta to match client extractVideoMetadata', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [
          ['imeta', 'url https://media.example/clip.webm', 'm video/webm', 'dim 720x1280', 'blurhash L123'],
          ['imeta', 'url https://media.example/clip.mp4', 'm video/mp4'],
        ],
      },
      stats: {},
    });

    expect(result?.videoUrl).toBe('https://media.example/clip.mp4');
    expect(result?.video_url).toBe('https://media.example/clip.mp4');
    expect(result?.videoMime).toBe('video/mp4');
    // Backfills missing non-URL metadata from other imeta tags
    expect(result?.dim).toBe('720x1280');
    expect(result?.blurhash).toBe('L123');
  });

  it('prefers the second MP4 imeta when only it carries a poster image (matching client ranking)', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [
          ['imeta', 'url https://media.example/first.mp4', 'm video/mp4', 'dim 1080x1920'],
          ['imeta', 'url https://media.example/second.mp4', 'm video/mp4', 'image https://media.example/poster.jpg'],
        ],
      },
      stats: {},
    });

    expect(result?.videoUrl).toBe('https://media.example/second.mp4');
    expect(result?.video_url).toBe('https://media.example/second.mp4');
    expect(result?.thumbnail).toBe('https://media.example/poster.jpg');
    expect(result?.dim).toBe('1080x1920');
  });

  it('skips audio/* and vine.co imeta entries completely without backfilling poster, dim, blurhash, or hash', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [
          [
            'imeta',
            'url https://vine.co/v/dead.mp4',
            'm video/mp4',
            'image https://vine.co/dead-poster.jpg',
            'dim 480x480',
            'blurhash LDead123',
            `x ${'b'.repeat(64)}`,
          ],
          ['imeta', 'url https://media.example/audio.mp4', 'm audio/mp4', `x ${'a'.repeat(64)}`],
          ['imeta', 'url https://media.example/playable.mp4', 'm video/mp4'],
        ],
      },
      stats: {},
    });

    expect(result?.videoUrl).toBe('https://media.example/playable.mp4');
    expect(result?.thumbnail).toBeNull();
    expect(result?.dim).toBeNull();
    expect(result?.blurhash).toBeNull();
    expect(result?.sha256).toBeNull();
  });

  it('picks Format 2 MP4 with multiword alt over an earlier Format 1 WebM (matching client extractVideoMetadata)', () => {
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [
          ['imeta', 'url https://media.example/clip.webm', 'm video/webm'],
          ['imeta', 'url', 'https://media.example/clip.mp4', 'm', 'video/mp4', 'alt', 'A multiword caption here'],
        ],
      },
      stats: {},
    });

    expect(result?.videoUrl).toBe('https://media.example/clip.mp4');
    expect(result?.video_url).toBe('https://media.example/clip.mp4');
    expect(result?.videoMime).toBe('video/mp4');
  });

  it('keeps MIME type and x hash tied to the selected URL instead of copying from an alternate HLS or WebM imeta', () => {
    const altHash = 'c'.repeat(64);
    const result = transformVideoApiResponse({
      event: {
        ...baseEvent,
        tags: [
          ['imeta', 'url https://cdn.example/clip.mp4'],
          [
            'imeta',
            'url https://cdn.example/stream.m3u8',
            'm application/vnd.apple.mpegurl',
            `x ${altHash}`,
            'image https://cdn.example/poster.jpg',
            'dim 720x1280',
          ],
        ],
      },
      stats: {},
    });

    expect(result?.videoUrl).toBe('https://cdn.example/clip.mp4');
    expect(result?.videoMime).toBeNull();
    expect(result?.sha256).toBeNull();
    // Shared visual metadata still backfills cleanly
    expect(result?.thumbnail).toBe('https://cdn.example/poster.jpg');
    expect(result?.dim).toBe('720x1280');
  });

  it.each([
    [
      'Format 2 MP4 with empty optional alt',
      [
        ['imeta', 'url https://media.example/clip.webm', 'm video/webm'],
        ['imeta', 'url', 'https://media.example/clip.mp4', 'm', 'video/mp4', 'alt', ''],
      ],
      'video/mp4',
    ],
    [
      'Format 2 MP4 with parameterized codecs MIME',
      [
        ['imeta', 'url https://media.example/clip.webm', 'm video/webm'],
        ['imeta', 'url', 'https://media.example/clip.mp4', 'm', 'video/mp4; codecs="avc1.42E01E"'],
      ],
      'video/mp4; codecs="avc1.42E01E"',
    ],
  ])('matches client extractVideoMetadata for WebM followed by %s', (_label, tags, expectedMime) => {
    const event = {
      ...baseEvent,
      created_at: 1700000000,
      sig: '0'.repeat(128),
      tags,
    };
    const clientMeta = extractVideoMetadata(event);
    const edgeMeta = transformVideoApiResponse({ event, stats: {} });

    expect(clientMeta?.url).toBe('https://media.example/clip.mp4');
    expect(edgeMeta?.videoUrl).toBe(clientMeta?.url);
    expect(edgeMeta?.video_url).toBe(clientMeta?.url);
    expect(edgeMeta?.videoMime).toBe(expectedMime);
  });
});

describe('progressive720pUrl', () => {
  const hash = 'b'.repeat(64);

  it('returns the 720p MP4 of an original Divine blob', () => {
    expect(progressive720pUrl(`https://media.divine.video/${hash}`))
      .toBe(`https://media.divine.video/${hash}/720p.mp4`);
    expect(progressive720pUrl(`https://media.divine.video/${hash}.mp4`))
      .toBe(`https://media.divine.video/${hash}/720p.mp4`);
  });

  it('returns null for other hosts, renditions and non-hash paths', () => {
    expect(progressive720pUrl(`https://cdn.example.com/${hash}`)).toBeNull();
    expect(progressive720pUrl(`https://media.divine.video/${hash}/480p.mp4`)).toBeNull();
    expect(progressive720pUrl('https://media.divine.video/x.mp4')).toBeNull();
    expect(progressive720pUrl(null)).toBeNull();
  });
});
