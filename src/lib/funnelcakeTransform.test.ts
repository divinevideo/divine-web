import { describe, expect, it } from 'vitest';
import { mergeVideoStats, parseFullEvent, restoreExactRow, transformFunnelcakeResponse, transformFunnelcakeVideo, transformToVideoPage } from './funnelcakeTransform';
import type { FunnelcakeVideoRaw, FunnelcakeResponse } from '@/types/funnelcake';
import type { ParsedVideoData } from '@/types/video';

function makeRawVideo(overrides: Partial<FunnelcakeVideoRaw> = {}): FunnelcakeVideoRaw {
  return {
    id: 'video-1',
    pubkey: 'pubkey-1',
    created_at: 1700000000,
    kind: 34236,
    d_tag: 'vine-id',
    title: 'Test title',
    content: 'Test content',
    video_url: 'https://media.divine.video/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.mp4',
    ...overrides,
  };
}

/**
 * Unwrap a transform that is expected to succeed. The transform returns null for
 * a row with no `d` tag; these cases all supply one, so unwrapping keeps the
 * assertions flat. The guard itself is covered separately below.
 */
function transformOk(raw: FunnelcakeVideoRaw): ParsedVideoData {
  const video = transformFunnelcakeVideo(raw);
  if (!video) throw new Error('expected the row to transform');
  return video;
}

describe('transformFunnelcakeVideo', () => {
  it('keeps title hashtags and adds normalized event hashtags without duplicates', () => {
    const video = transformOk(makeRawVideo({
      title: 'A #Classic #Clip',
      tags: [['t', 'CLASSIC'], ['t', ' #Restored '], ['t'], ['d', 'ignored']],
    }));

    expect(video.hashtags).toEqual(['classic', 'clip', 'restored']);
  });

  it('treats direct lookup videos with a platform tag as archived Vine imports', () => {
    const video = transformOk(makeRawVideo({
      tags: [
        ['platform', 'vine'],
        ['d', 'vine-id'],
      ],
    }));

    expect(video.isVineMigrated).toBe(true);
    expect(video.origin).toEqual({
      platform: 'vine',
      externalId: 'vine-id',
    });
  });

  it('prefers the Vine origin tag external id over the d tag', () => {
    const video = transformOk(makeRawVideo({
      d_tag: 'addressable-d-tag',
      tags: [
        ['origin', 'vine', 'origin-id', 'https://vine.co/v/origin-id'],
        ['d', 'addressable-d-tag'],
      ],
    }));

    expect(video.isVineMigrated).toBe(true);
    expect(video.origin).toEqual({
      platform: 'vine',
      externalId: 'origin-id',
    });
  });

  it('prefers archived Vine loop tags over current Divine loop fields', () => {
    const video = transformOk(makeRawVideo({
      platform: 'vine',
      loops: 28,
      content: 'Original stats: 296,752 loops - 5,753 likes',
      tags: [
        ['platform', 'vine'],
        ['loops', '296752'],
        ['d', '592tnaPXh6z'],
      ],
    }));

    expect(video.loopCount).toBe(296752);
  });

  it.each([
    { tags: [['loops', '1,00']], content: 'A restored Vine' },
    { content: 'Original stats: -9,000 loops' },
    { content: 'Original stats: 1.5 loops' },
  ])('does not display malformed archived counts from %o', (raw) => {
    const video = transformOk(makeRawVideo({ platform: 'vine', loops: 0, ...raw }));

    expect(video.loopCount).toBe(0);
  });

  it('reads a valid archived count from the caption when the loop tag is malformed', () => {
    const video = transformOk(makeRawVideo({
      platform: 'vine',
      loops: 28,
      content: 'Original stats: 9,000 loops',
      tags: [['loops', '1,00']],
    }));

    expect(video.loopCount).toBe(9000);
  });

  it('preserves native Divine loop counts separately from view starts', () => {
    const video = transformOk(makeRawVideo({
      platform: '',
      classic: false,
      loops: 11,
      views: 23,
    }));

    expect(video.isVineMigrated).toBe(false);
    expect(video.loopCount).toBe(11);
    expect(video.divineViewCount).toBe(23);
  });

  it('preserves the age-restricted flag from the API payload', () => {
    const video = transformOk(makeRawVideo({
      age_restricted: true,
    }));

    expect(video.ageRestricted).toBe(true);
  });

  it('sums embedded_* and current engagement counts (v2 schema)', () => {
    // v2 /api/v2/videos returns BOTH families: `embedded_*` is archive-import
    // stats (Vine), `reactions|comments|reposts` is current Nostr engagement.
    // We sum them so the visible numbers reflect total activity (archive +
    // current), and native videos with no archive history still show real
    // current counts.
    const native = transformOk(makeRawVideo({
      embedded_likes: 0,
      embedded_comments: 0,
      embedded_reposts: 0,
      reactions: 24,
      comments: 9,
      reposts: 3,
    }));

    expect(native.likeCount).toBe(24);
    expect(native.commentCount).toBe(9);
    expect(native.repostCount).toBe(3);

    const archived = transformOk(makeRawVideo({
      embedded_likes: 138577,
      embedded_comments: 3014,
      embedded_reposts: 37586,
      reactions: 10,
      comments: 0,
      reposts: 0,
    }));

    expect(archived.likeCount).toBe(138587);
    expect(archived.commentCount).toBe(3014);
    expect(archived.repostCount).toBe(37586);
  });

  // Regression guard: list endpoints (/api/videos, /api/users/{pubkey}/videos,
  // discovery, etc.) omit Nostr `tags`, so proofMode arrives undefined and the
  // verification dialog must lazy-fetch the single-video endpoint to recover
  // it. See VideoVerificationDetailsDialog.tsx.
  it('returns proofMode undefined when tags are absent (list endpoint shape)', () => {
    const video = transformOk(makeRawVideo());
    expect(video.proofMode).toBeUndefined();
  });

  it('maps compact proof summary when list endpoint omits tags', () => {
    const video = transformOk(makeRawVideo({
      proof: {
        status: 'present',
        level: 'basic_proof',
        checked_at: 1779494400,
        version: 1,
        checks: {
          proofmode_present: true,
          proofmode_parse_ok: true,
          pgp_signature_present: true,
          pgp_signature_valid: null,
          device_attestation_present: false,
          device_attestation_valid: null,
          c2pa_manifest_present: false,
          c2pa_manifest_valid: null,
        },
      },
    }));

    expect(video.proofMode?.level).toBe('basic_proof');
    expect(video.proofMode?.manifest).toBe('summary:present');
    expect(video.proofMode?.pgpFingerprint).toBe('summary:present');
    expect(video.proofMode?.deviceAttestation).toBeUndefined();
    expect(video.proofMode?.c2paManifestId).toBeUndefined();
  });

  it('uses compact proof summary when full event tags contain no proof data', () => {
    const video = transformOk(makeRawVideo({
      tags: [
        ['d', 'vine-id-1'],
        ['title', 'Plain tagged video'],
      ],
      proof: {
        status: 'present',
        level: 'basic_proof',
        checked_at: 1779494400,
        version: 1,
        checks: {
          proofmode_present: true,
          proofmode_parse_ok: true,
          pgp_signature_present: true,
          pgp_signature_valid: null,
        },
      },
    }));

    expect(video.proofMode?.level).toBe('basic_proof');
    expect(video.proofMode?.manifest).toBe('summary:present');
    expect(video.proofMode?.pgpFingerprint).toBe('summary:present');
  });

  it('ignores invalid compact proof summaries', () => {
    const video = transformOk(makeRawVideo({
      proof: {
        status: 'invalid',
        version: 1,
        checks: {
          proofmode_present: true,
          proofmode_parse_ok: false,
          pgp_signature_present: true,
          pgp_signature_valid: false,
          device_attestation_present: true,
          device_attestation_valid: false,
          c2pa_manifest_present: true,
          c2pa_manifest_valid: false,
        },
      },
    }));

    expect(video.proofMode).toBeUndefined();
  });

  it('defaults verified compact proof summaries to verified_web when level is missing', () => {
    const video = transformOk(makeRawVideo({
      proof: {
        status: 'verified',
        checked_at: 1779494400,
        version: 1,
        checks: {
          proofmode_present: true,
          proofmode_parse_ok: true,
          pgp_signature_present: true,
          pgp_signature_valid: true,
          device_attestation_present: true,
          device_attestation_valid: true,
          c2pa_manifest_present: true,
          c2pa_manifest_valid: true,
        },
      },
    }));

    expect(video.proofMode?.level).toBe('verified_web');
    expect(video.proofMode?.manifest).toBe('summary:present');
    expect(video.proofMode?.pgpFingerprint).toBe('summary:present');
    expect(video.proofMode?.deviceAttestation).toBe('summary:present');
    expect(video.proofMode?.c2paManifestId).toBe('summary:present');
  });

  it('caps verified_* summary levels to basic_proof when status is not verified', () => {
    const present = transformOk(makeRawVideo({
      proof: {
        status: 'present',
        level: 'verified_mobile',
        version: 1,
        checks: {
          proofmode_present: true,
          proofmode_parse_ok: true,
        },
      },
    }));

    expect(present.proofMode?.level).toBe('basic_proof');
  });

  it('honors verified_* summary levels when status is verified', () => {
    const video = transformOk(makeRawVideo({
      proof: {
        status: 'verified',
        level: 'verified_mobile',
        version: 1,
        checks: {
          proofmode_present: true,
          proofmode_parse_ok: true,
          device_attestation_present: true,
          device_attestation_valid: true,
        },
      },
    }));

    expect(video.proofMode?.level).toBe('verified_mobile');
  });

  it('accepts a verified summary without usable components at the default level', () => {
    const video = transformOk(makeRawVideo({
      proof: {
        status: 'verified',
        version: 1,
        checks: {
          proofmode_present: false,
          proofmode_parse_ok: null,
          pgp_signature_present: true,
          pgp_signature_valid: false,
          device_attestation_present: false,
          device_attestation_valid: null,
          c2pa_manifest_present: false,
          c2pa_manifest_valid: null,
        },
      },
    }));

    expect(video.proofVerdict).toBe('verified');
    expect(video.proofMode).toEqual({ level: 'verified_web' });
  });

  it('does not mark explicitly invalid proof components as present', () => {
    const video = transformOk(makeRawVideo({
      proof: {
        status: 'present',
        version: 1,
        checks: {
          proofmode_present: true,
          proofmode_parse_ok: false,
          pgp_signature_present: true,
          pgp_signature_valid: false,
          device_attestation_present: true,
          device_attestation_valid: false,
          c2pa_manifest_present: true,
          c2pa_manifest_valid: false,
        },
      },
    }));

    expect(video.proofMode).toBeUndefined();
  });

  it('reads a status it does not know as a rejection', () => {
    const video = transformOk(makeRawVideo({
      proof: {
        status: 'partial',
        level: 'verified_web',
        version: 1,
        checks: {
          c2pa_manifest_present: true,
          c2pa_manifest_valid: null,
        },
      },
    }));

    expect(video.proofVerdict).toBe('rejected');
    expect(video.proofMode).toBeUndefined();
  });

  describe('with proof tags on the row', () => {
    const proofTags = [
      ['d', 'vine-id'],
      ['verification', 'verified_mobile'],
      ['device_attestation', 'attest-blob'],
      ['proofmode', '{"videoHash":"abc"}'],
    ];

    it.each([
      ['invalid', { status: 'invalid', version: 1, checks: {} }],
      ['an unknown status', { status: 'unverified', version: 1, checks: {} }],
      ['a failed check', { status: 'present', version: 1, checks: { device_attestation_valid: false } }],
    ])('keeps a rejection on the parsed video (%s)', (_name, proof) => {
      for (const row of [
        { tags: proofTags },
        { event_json: JSON.stringify({ tags: proofTags }) },
      ]) {
        const video = transformOk(makeRawVideo({ ...row, proof }));

        expect(video.proofVerdict).toBe('rejected');
        expect(video.proofMode).toBeUndefined();
      }
    });

    it('takes the level from a verified answer', () => {
      const video = transformOk(makeRawVideo({
        tags: proofTags,
        proof: { status: 'verified', level: 'verified_web', version: 1, checks: {} },
      }));

      expect(video.proofVerdict).toBe('verified');
      expect(video.proofMode?.level).toBe('verified_web');
      expect(video.proofMode?.deviceAttestation).toBe('attest-blob');
    });

    it.each(['present', 'unknown'])('keeps the level of the tags for %s', (status) => {
      const video = transformOk(makeRawVideo({
        tags: proofTags,
        proof: { status, level: 'basic_proof', version: 1, checks: { proofmode_present: true, proofmode_parse_ok: true } },
      }));

      expect(video.proofVerdict).toBe('undecided');
      expect(video.proofMode?.level).toBe('verified_mobile');
    });

    it('keeps the level of the tags without an answer', () => {
      const video = transformOk(makeRawVideo({ tags: proofTags }));

      expect(video).not.toHaveProperty('proofVerdict');
      expect(video.proofMode?.level).toBe('verified_mobile');
    });
  });

  it('keeps a rejection when a duplicate row of the same event lacks the answer', () => {
    const withoutAnswer = makeRawVideo({ tags: [['d', 'vine-id'], ['verification', 'verified_mobile']] });
    const rejected = makeRawVideo({ proof: { status: 'invalid', version: 1, checks: {} } });

    for (const rows of [[withoutAnswer, rejected], [rejected, withoutAnswer]]) {
      const [video, ...rest] = transformFunnelcakeResponse(rows);

      expect(rest).toHaveLength(0);
      expect(video.proofVerdict).toBe('rejected');
      expect(video.proofMode).toBeUndefined();
    }
  });

  it('does not carry a rejection over to another revision of the same video', () => {
    const [video] = transformFunnelcakeResponse([
      makeRawVideo({ id: 'video-2', tags: [['d', 'vine-id'], ['verification', 'verified_mobile']] }),
      makeRawVideo({ id: 'video-1', proof: { status: 'invalid', version: 1, checks: {} } }),
    ]);

    expect(video.id).toBe('video-2');
    expect(video.proofVerdict).toBeUndefined();
    expect(video.proofMode?.level).toBe('verified_mobile');
  });

  it('extracts proofMode when verification tags are present (single-video shape)', () => {
    const video = transformOk(makeRawVideo({
      tags: [
        ['d', 'vine-id'],
        ['verification', 'verified_mobile'],
        ['c2pa_manifest_id', 'urn:c2pa:test'],
        ['device_attestation', 'attest-blob'],
        ['proofmode', '{"videoHash":"abc"}'],
      ],
    }));

    expect(video.proofMode?.level).toBe('verified_mobile');
    expect(video.proofMode?.c2paManifestId).toBe('urn:c2pa:test');
    expect(video.proofMode?.deviceAttestation).toBe('attest-blob');
  });

  it('merges compact proof summary presence markers when bulky proof tags are stripped', () => {
    const video = transformOk(makeRawVideo({
      tags: [
        ['d', 'trimmed-proof-video'],
        ['verification', 'verified_mobile'],
        ['pgp_fingerprint', 'ABCD1234'],
      ],
      proof: {
        version: 1,
        status: 'verified',
        level: 'verified_mobile',
        checks: {
          proofmode_present: true,
          proofmode_parse_ok: true,
          device_attestation_present: true,
          device_attestation_valid: true,
          pgp_signature_present: true,
          pgp_signature_valid: true,
        },
      },
    }));

    expect(video.proofMode?.level).toBe('verified_mobile');
    expect(video.proofMode?.pgpFingerprint).toBe('ABCD1234');
    expect(video.proofMode?.manifest).toBe('summary:present');
    expect(video.proofMode?.deviceAttestation).toBe('summary:present');
  });

  it('maps the raw Nostr content (description) to video.content, not the title', () => {
    const video = transformOk(makeRawVideo({
      title: 'First Divine Compilation 2026!',
      content: 'I just made the world’s first divine compilation.\n\nLink: https://youtu.be/abc',
    }));

    expect(video.title).toBe('First Divine Compilation 2026!');
    expect(video.content).toBe('I just made the world’s first divine compilation.\n\nLink: https://youtu.be/abc');
  });

  it('leaves video.content empty when the API response has no content field', () => {
    const video = transformOk(makeRawVideo({
      title: 'A title with no description',
      content: undefined,
    }));

    expect(video.title).toBe('A title with no description');
    expect(video.content).toBe('');
  });
});

describe('transformFunnelcakeVideo stickers', () => {
  const sticker = ['sticker', 'mention', 'A'.repeat(64), '0.5 0.5 0.2 0.1', '0', '', '', '', 'Alex'];

  it('reads the sticker tags of the row', () => {
    const video = transformOk(makeRawVideo({ tags: [['d', 'vine-id'], sticker] }));

    expect(video.stickers).toEqual([
      expect.objectContaining({ kind: 'mention', target: 'a'.repeat(64), label: 'Alex' }),
    ]);
  });

  it('reads them from the full event when the row carries one', () => {
    const video = transformOk(makeRawVideo({
      event_json: JSON.stringify({ tags: [['d', 'vine-id'], sticker, ['A', `34236:${'b'.repeat(64)}:root`]] }),
    }));

    expect(video.stickers).toHaveLength(1);
    expect(video.replyRootRouteId).toBe(`34236:${'b'.repeat(64)}:root`);
  });

  it('leaves them out for a row without tags', () => {
    expect(transformOk(makeRawVideo())).not.toHaveProperty('stickers');
  });
});

describe('transformFunnelcakeVideo content warnings', () => {
  it('reads the creator labels of the row without marking it server age-restricted', () => {
    const video = transformOk(makeRawVideo({
      tags: [
        ['d', 'vine-id'],
        ['content-warning', 'gambling'],
        ['L', 'content-warning'],
        ['l', 'gambling', 'content-warning'],
        ['l', 'flashing-lights', 'content-warning'],
      ],
    }));

    expect(video.contentWarnings).toEqual(['gambling', 'flashing-lights']);
    expect(video.ageRestricted).toBe(false);
  });
});

describe('transformFunnelcakeVideo addressable coordinate guard', () => {
  it('drops a row with no d tag, matching the relay parse path', () => {
    // videoParser skips kind-34236 events with no d tag; every row here becomes
    // a kind 34236, so a row with no d tag has no coordinate to be addressed by.
    expect(transformFunnelcakeVideo(makeRawVideo({ d_tag: '' }))).toBeNull();
  });

  it('drops a row that omits d_tag entirely', () => {
    expect(transformFunnelcakeVideo(makeRawVideo({ d_tag: undefined }))).toBeNull();
  });

  it('recovers the d tag from top-level tags when the row omits d_tag', () => {
    const video = transformFunnelcakeVideo(makeRawVideo({
      d_tag: '',
      tags: [['d', 'recovered-from-tags']],
    }));

    expect(video?.vineId).toBe('recovered-from-tags');
  });

  it('recovers the d tag from event_json when the row omits d_tag', () => {
    const video = transformFunnelcakeVideo(makeRawVideo({
      d_tag: '',
      event_json: JSON.stringify({ tags: [['d', 'recovered-from-event-json']] }),
    }));

    expect(video?.vineId).toBe('recovered-from-event-json');
  });

  it('keeps the top-level d_tag when both sources carry one', () => {
    const video = transformFunnelcakeVideo(makeRawVideo({
      d_tag: 'top-level',
      tags: [['d', 'from-tags']],
    }));

    expect(video?.vineId).toBe('top-level');
  });
});

describe('transformFunnelcakeResponse', () => {
  it('drops coordinate-less rows instead of surfacing unaddressable videos', () => {
    const videos = transformFunnelcakeResponse([
      makeRawVideo({ id: 'has-d-tag', d_tag: 'vine-a' }),
      makeRawVideo({ id: 'no-d-tag', d_tag: '' }),
    ]);

    expect(videos.map(v => v.id)).toEqual(['has-d-tag']);
  });
});

describe('parseFullEvent', () => {
  const verificationTags = [
    ['d', 'vine-id'],
    ['verification', 'verified_mobile'],
  ];

  const fullEventPayload = {
    id: 'json-id',
    pubkey: 'json-pubkey',
    created_at: 1800000000,
    kind: 34236,
    tags: verificationTags,
    content: 'from event_json',
    sig: 'json-sig',
  };

  it('parses a string event_json payload', () => {
    const event = parseFullEvent(
      makeRawVideo({ event_json: JSON.stringify(fullEventPayload) }),
      'video-1',
      'pubkey-1',
    );

    expect(event).toEqual(fullEventPayload);
  });

  it('passes through an object event_json payload', () => {
    const event = parseFullEvent(
      makeRawVideo({ event_json: fullEventPayload }),
      'video-1',
      'pubkey-1',
    );

    expect(event).toEqual(fullEventPayload);
  });

  it('falls back to top-level tags when event_json is malformed', () => {
    const event = parseFullEvent(
      makeRawVideo({ event_json: '{not valid json', tags: verificationTags }),
      'video-1',
      'pubkey-1',
    );

    expect(event?.id).toBe('video-1');
    expect(event?.pubkey).toBe('pubkey-1');
    expect(event?.tags).toEqual(verificationTags);
  });

  it('returns undefined when event_json is malformed and no tags exist', () => {
    const event = parseFullEvent(
      makeRawVideo({ event_json: '{not valid json' }),
      'video-1',
      'pubkey-1',
    );

    expect(event).toBeUndefined();
  });

  it('defaults missing event fields from the raw payload', () => {
    const event = parseFullEvent(
      makeRawVideo({ event_json: { tags: verificationTags } }),
      'video-1',
      'pubkey-1',
    );

    expect(event).toEqual({
      id: 'video-1',
      pubkey: 'pubkey-1',
      created_at: 1700000000,
      kind: 34236,
      tags: verificationTags,
      content: 'Test content',
      sig: '',
    });
  });

  it('feeds event_json tags into proofMode extraction', () => {
    const video = transformOk(makeRawVideo({
      event_json: JSON.stringify(fullEventPayload),
    }));

    expect(video.proofMode?.level).toBe('verified_mobile');
  });
});

function makeResponse(overrides: Partial<FunnelcakeResponse> = {}): FunnelcakeResponse {
  return {
    videos: [makeRawVideo()],
    has_more: true,
    next_cursor: 'abc123',
    ...overrides,
  };
}

describe('transformToVideoPage', () => {
  it('keeps raw positions across duplicate and dropped rows for sharing', () => {
    const repeated = makeRawVideo({ id: 'first', d_tag: 'clip' });
    const target = makeRawVideo({ id: 'last', d_tag: 'selected' });
    const rows = [...Array(14).fill(repeated), makeRawVideo({ d_tag: '', tags: [] }), target];
    const page = transformToVideoPage(rows, 'offset', 16);
    expect(page.videos.map(row => [row.id, row.navigationIndex])).toEqual([['first', 16], ['last', 31]]);
  });

  it('normalizes bare edge-injected video arrays', () => {
    const page = transformToVideoPage([makeRawVideo()]);

    expect(page.videos).toHaveLength(1);
    expect(page.videos[0]?.id).toBe('video-1');
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeUndefined();
  });

  describe('cursor type (recommendations)', () => {
    it('returns raw cursor string when cursorType is cursor', () => {
      const page = transformToVideoPage(makeResponse({ next_cursor: 'opaque-cursor-xyz' }), 'cursor');
      expect(page.rawCursor).toBe('opaque-cursor-xyz');
      expect(page.nextCursor).toBeUndefined();
      expect(page.offset).toBeUndefined();
    });

    it('returns no rawCursor when has_more is false', () => {
      const page = transformToVideoPage(makeResponse({ has_more: false, next_cursor: 'opaque-cursor-xyz' }), 'cursor');
      expect(page.rawCursor).toBeUndefined();
      expect(page.hasMore).toBe(false);
    });

    it('returns no rawCursor when next_cursor is null/undefined', () => {
      const page = transformToVideoPage(makeResponse({ has_more: true, next_cursor: undefined }), 'cursor');
      expect(page.rawCursor).toBeUndefined();
    });
  });

  describe('offset type', () => {
    it('parses next_cursor as integer offset', () => {
      const page = transformToVideoPage(makeResponse({ next_cursor: '24' }), 'offset');
      expect(page.offset).toBe(24);
      expect(page.rawCursor).toBeUndefined();
    });
  });

  describe('timestamp type (default)', () => {
    it('parses next_cursor as numeric timestamp', () => {
      const page = transformToVideoPage(makeResponse({ next_cursor: '1700000000' }), 'timestamp');
      expect(page.nextCursor).toBe(1700000000);
      expect(page.rawCursor).toBeUndefined();
      expect(page.offset).toBeUndefined();
    });
  });

  // divine-web#380: infinite scroll re-arms only when its `dataLength` moves,
  // and `videos` has already lost the rows that duplicated within the page and
  // any that `transformFunnelcakeResponse` had to drop. The count the feed
  // paginates on should not depend on how many rows survived that, so the row
  // count the API returned travels alongside the parsed list.
  describe('fetchedRows', () => {
    it('reports the rows the API returned, not the parsed ones', () => {
      const duplicate = makeRawVideo();
      const page = transformToVideoPage(makeResponse({ videos: [duplicate, duplicate] }));

      expect(page.videos).toHaveLength(1);
      expect(page.fetchedRows).toBe(2);
    });

    it('counts bare edge-injected arrays too', () => {
      expect(transformToVideoPage([makeRawVideo()]).fetchedRows).toBe(1);
    });

    it('is 0 when the response carries no videos array', () => {
      expect(transformToVideoPage(makeResponse({ videos: undefined })).fetchedRows).toBe(0);
    });
  });

  it('stops pagination when has_more is false', () => {
    const page = transformToVideoPage(makeResponse({ has_more: false }));
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeUndefined();
    expect(page.offset).toBeUndefined();
    expect(page.rawCursor).toBeUndefined();
  });
});

describe('transformFunnelcakeVideo sha256', () => {
  const urlHash = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const bodyHash = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

  it('prefers a well-formed backend hash over the URL-derived one', () => {
    expect(transformOk(makeRawVideo({ sha256: bodyHash })).sha256).toBe(bodyHash);
    expect(transformOk(makeRawVideo({ sha256: bodyHash.toUpperCase() })).sha256).toBe(bodyHash);
  });

  it('falls back to the URL when the backend hash is malformed', () => {
    // A truthy non-hash must not shadow the derivation: moderation lookups
    // return null for anything that is not 64 hex, so the age-gate check
    // would silently no-op.
    expect(transformOk(makeRawVideo({ sha256: 'not-a-hash' })).sha256).toBe(urlHash);
    expect(transformOk(makeRawVideo({ sha256: bodyHash.slice(0, 63) })).sha256).toBe(urlHash);
    expect(transformOk(makeRawVideo({ sha256: '  ' })).sha256).toBe(urlHash);
  });

  it('still derives from the URL when the backend sends no hash', () => {
    expect(transformOk(makeRawVideo()).sha256).toBe(urlHash);
  });
});

describe('mergeVideoStats', () => {
  it('refreshes native Divine loop counts from stats', () => {
    const video = transformOk(makeRawVideo({
      platform: '',
      classic: false,
      loops: 2,
      views: 7,
    }));

    const merged = mergeVideoStats(video, { loops: 11 });

    expect(merged.loopCount).toBe(11);
  });
});

describe('source event kind', () => {
  it('preserves the actual kind for standard sharing and address resolution', () => {
    const video = transformFunnelcakeVideo({
      id: 'e'.repeat(64), pubkey: 'a'.repeat(64), kind: 34235,
      created_at: 1, content: '', d_tag: 'clip', video_url: 'https://example.com/clip.mp4',
    } as Parameters<typeof transformFunnelcakeVideo>[0]);
    expect(video?.kind).toBe(34235);
  });
});

describe('regular video detail references', () => {
  it('admits regular videos without a d tag only for an explicit detail lookup', () => {
    const raw = {
      id: 'e'.repeat(64), pubkey: 'a'.repeat(64), kind: 22,
      created_at: 1, content: '', video_url: 'https://example.com/clip.mp4',
    } as Parameters<typeof transformFunnelcakeVideo>[0];
    expect(transformFunnelcakeVideo(raw)).toBeNull();
    const video = transformFunnelcakeVideo(raw, { allowRegularVideos: true });
    expect(video?.id).toBe(raw.id);
    expect(video?.kind).toBe(22);
    expect(video?.vineId).toBeNull();
  });
});

describe('transformFunnelcakeResponse same-page moderation deduplication', () => {
  it('does not transfer media auth to a changed HLS manifest on a duplicate', () => {
    const [video] = transformFunnelcakeResponse([
      makeRawVideo({ hls_url: 'https://media.example/new.m3u8' }),
      makeRawVideo({ hls_url: 'https://media.example/old.m3u8', age_restricted: true }),
    ]);
    expect(video.ageRestricted).toBeFalsy();
    expect(video.inheritedAgeRestriction).toBe(true);
  });

  it('preserves the viewer gate and contentWarnings when an unflagged duplicate precedes a flagged row', () => {
    const videos = transformFunnelcakeResponse([
      makeRawVideo({
        id: '1'.repeat(64),
        pubkey: 'a'.repeat(64),
        d_tag: 'shared-vine',
      }),
      makeRawVideo({
        id: '2'.repeat(64),
        pubkey: 'a'.repeat(64),
        d_tag: 'shared-vine',
        age_restricted: true,
        tags: [['d', 'shared-vine'], ['l', 'nudity', 'content-warning']],
      }),
    ]);

    expect(videos).toHaveLength(1);
    expect(videos[0].id).toBe('1'.repeat(64));
    expect(videos[0].inheritedAgeRestriction).toBe(true);
    expect(videos[0].ageRestricted).toBeFalsy();
    expect(videos[0].contentWarnings).toEqual(['nudity']);
  });

  it('retains verified proof only for unchanged exact media with no new verdict', () => {
    const direct = transformOk(makeRawVideo());
    const row: ParsedVideoData = { ...direct, proofVerdict: 'verified', proofMode: { level: 'verified_web' } };
    expect(restoreExactRow(direct, row)).toMatchObject({ proofMode: row.proofMode, proofVerdict: 'verified' });
    expect(restoreExactRow({ ...direct, proofVerdict: 'rejected' }, row).proofMode).toBeUndefined();
    expect(restoreExactRow({ ...direct, videoUrl: 'https://media.example/other.mp4' }, row).proofMode).toBeUndefined();
    expect(restoreExactRow({ ...direct, id: 'new-id' }, row).proofMode).toBeUndefined();
    expect(restoreExactRow(row, { ...direct, proofVerdict: 'rejected' }).proofMode).toBeUndefined();
  });

  it('retains the archive identity supplied only on the exact list row', () => {
    const row = { ...transformOk(makeRawVideo({ classic: true, loops: 45 })),
      originalVineTimestamp: 1_400_000_000, duration: 6, navigationIndex: 21,
    };
    const direct = transformOk(makeRawVideo({ classic: false, video_url: 'https://media.example/new.mp4' }));
    expect(restoreExactRow(direct, row)).toMatchObject({
      isVineMigrated: true, origin: row.origin, loopCount: 45, videoUrl: direct.videoUrl,
      originalVineTimestamp: 1_400_000_000, duration: 6, navigationIndex: 21,
    });
  });

  it('retains the validated series from a list row when restoring the same event', () => {
    const pubkey = 'a'.repeat(64);
    const series = '30005:' + pubkey + ':my-series';
    const row = transformOk(makeRawVideo({ pubkey, series }));
    const direct = transformOk(makeRawVideo({ pubkey, video_url: 'https://media.example/new.mp4' }));
    expect(restoreExactRow(direct, row)).toMatchObject({ seriesCoordinate: series, videoUrl: direct.videoUrl });
  });

  it('extracts valid same-author seriesCoordinate from API series field or marked event tags', () => {
    const author = 'a'.repeat(64);
    const other = 'b'.repeat(64);
    const fromField = transformFunnelcakeVideo(makeRawVideo({
      id: '3'.repeat(64),
      pubkey: author,
      d_tag: 'ep-1',
      series: `30005:${author}:my-series`,
    }));
    const fromTag = transformFunnelcakeVideo(makeRawVideo({
      id: '4'.repeat(64),
      pubkey: author,
      d_tag: 'ep-2',
      tags: [
        ['d', 'ep-2'],
        ['a', `30005:${author}:from-tag`, '', 'series'],
      ],
    }));
    const foreignSeries = transformFunnelcakeVideo(makeRawVideo({
      id: '5'.repeat(64),
      pubkey: author,
      d_tag: 'ep-3',
      series: `30005:${other}:not-mine`,
    }));

    expect(fromField?.seriesCoordinate).toBe(`30005:${author}:my-series`);
    expect(fromTag?.seriesCoordinate).toBe(`30005:${author}:from-tag`);
    expect(foreignSeries?.seriesCoordinate).toBeUndefined();
  });
});
