import { describe, expect, it } from 'vitest';

import {
  ArchiveLookupRejectedError,
  archiveMediaHash,
  checkArchiveMedia,
  isArchiveMediaBlocked,
  MissingArchiveHashError,
} from './archiveMedia';

describe('archiveMediaHash', () => {
  const hash = 'b'.repeat(64);
  const url = 'https://media.example/clip.mp4';
  const tagged = ['imeta', 'url https://media.example/other.webm', `x ${hash}`];

  it('does not use a different rendition’s hash for the chosen URL', () => {
    const event = { tags: [tagged, ['imeta', `url ${url}`]] };
    expect(archiveMediaHash({ event, stats: { sha256: hash } }, url)).toBeUndefined();
  });

  it('recognizes the chosen rendition’s own hash', () => {
    const event = { tags: [tagged, ['imeta', `url ${url}`, `x ${hash}`]] };
    expect(archiveMediaHash({ event }, url)).toBe(hash);
  });

  it('matches a split key/value imeta rendition', () => {
    const event = { tags: [tagged, ['imeta', 'url', url, 'x', hash]] };
    expect(archiveMediaHash({ event }, url)).toBe(hash);
  });

  it('rejects conflicting event hashes regardless of order', () => {
    const event = { tags: [['imeta', `url ${url}`], ['x', hash], ['x', 'a'.repeat(64)]] };
    expect(archiveMediaHash({ event }, url)).toBeUndefined();
  });

  it('does not borrow a sole different rendition’s event-level hash', () => {
    const event = { tags: [tagged, ['x', hash]] };
    expect(archiveMediaHash({ event, stats: { sha256: hash } }, url)).toBeUndefined();
  });

  it('reads the playback URL as a URL, including its default HTTPS port', () => {
    const media = `https://media.divine.video:443/${hash}/720p.mp4?download=1`;
    const event = { tags: [['imeta', `url ${media}`]] };
    expect(archiveMediaHash({ event }, media)).toBe(hash);
  });

  it('withholds an unrecognized Divine media path even with a summary hash', () => {
    const media = 'https://media.divine.video/unknown.mp4';
    const event = { tags: [['imeta', `url ${media}`]] };
    expect(archiveMediaHash({ event, stats: { sha256: hash } }, media)).toBeUndefined();
  });

  it.each(['', ' ', '  '])('withholds a conflicting hash for equivalent Divine URLs (%j)', (padding) => {
    const media = `https://media.divine.video/${'c'.repeat(64)}/720p.mp4`;
    const event = { tags: [['imeta', `url ${media}${padding}`, `x ${hash}`]] };
    expect(archiveMediaHash({ event }, media + padding)).toBeUndefined();
    expect(archiveMediaHash({ event }, media)).toBeUndefined();
  });
});

describe('checkArchiveMedia', () => {
  const sha256 = 'a'.repeat(64);
  const unscanned = { sha256, status: 'unknown', moderated: false, blocked: false, age_restricted: false };
  it('only permits an explicit safe verdict for reviewed collections', async () => {
    const read = (action?: string) => checkArchiveMedia(sha256, async () => Response.json(action ? {
      ...unscanned, moderated: true, status: action.toLowerCase(), action, quarantined: false, needs_review: action === 'REVIEW',
    } : unscanned), 'reviewed-only');
    await expect(read('SAFE')).resolves.toBe('public');
    await expect(read('REVIEW')).resolves.toBe('blocked');
    await expect(read()).resolves.toBe('blocked');
  });

  const check = (overrides: object) => checkArchiveMedia(sha256, async () =>
    Response.json({ ...unscanned, ...overrides }));

  it.each(['SAFE', 'REVIEW'])('keeps the %s action public on a direct link', async action => {
    await expect(check({ moderated: true, status: action.toLowerCase(), action, quarantined: false, needs_review: action === 'REVIEW' }))
      .resolves.toBe('public');
  });

  it.each([
    { status: undefined }, { status: 'error' }, { status: 'safe' },
    { status: 'safe', action: 'SAFE', needs_review: undefined },
    { status: 'safe', action: 'SAFE', needs_review: true },
    { status: 'error', action: 'SAFE' }, { status: 'review', action: 'SAFE' },
    { status: 'other', action: 'OTHER' }, { status: 'safe', action: 'SAFE', quarantined: undefined },
  ])('withholds incomplete or unrecognized scanned decisions (%j)', async fields => {
    await expect(check({ moderated: true, quarantined: false, needs_review: false, ...fields })).rejects.toThrow();
  });

  it('accepts the public API’s explicit unscanned response', async () => {
    await expect(check({})).resolves.toBe('public');
    await expect(check({ quarantined: false, needs_review: false })).resolves.toBe('public');
  });

  it.each([
    { sha256: 'b'.repeat(64) }, { status: 'error' }, { status: undefined }, { moderated: undefined },
    { age_restricted: true }, { action: 'AGE_RESTRICTED' },
    { blocked: undefined }, { age_restricted: undefined }, { action: 'SAFE' }, { moderated: true },
    { needs_review: true }, { needs_review: 'false' }, { quarantined: 'false' }, { quarantined: null },
  ])('withholds an incomplete or contradictory unscanned answer (%j)', async fields => {
    await expect(check(fields)).rejects.toThrow();
  });

  it.each([
    ['a mismatched hash', { sha256: 'b'.repeat(64) }],
    ['a contradictory unscanned answer', { age_restricted: true }],
    ['a malformed quarantined flag', { quarantined: 'false' }],
    ['a malformed needs_review flag', { needs_review: 'false' }],
    ['an unrecognized scanned action', { moderated: true, status: 'other', action: 'OTHER', quarantined: false, needs_review: false }],
  ])('marks %s as rejected, so repeating the lookup cannot help', async (_label, fields) => {
    await expect(check(fields)).rejects.toBeInstanceOf(ArchiveLookupRejectedError);
  });

  it('marks a missing hash as rejected', async () => {
    await expect(checkArchiveMedia(undefined, async () => Response.json(unscanned)))
      .rejects.toBeInstanceOf(MissingArchiveHashError);
    await expect(checkArchiveMedia(undefined, async () => Response.json(unscanned)))
      .rejects.toBeInstanceOf(ArchiveLookupRejectedError);
  });

  it.each([503, 404])('leaves a failed service request (%i) retryable', async status => {
    const error = await checkArchiveMedia(sha256, async () => new Response('', { status })).catch(e => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ArchiveLookupRejectedError);
  });

  it('marks an HTTP 200 moderation response with invalid JSON as rejected', async () => {
    await expect(
      checkArchiveMedia(sha256, async () => new Response('<html>bad</html>', { status: 200 })),
    ).rejects.toBeInstanceOf(ArchiveLookupRejectedError);
  });

  const age = {
    moderated: true, status: 'age_restricted', action: 'AGE_RESTRICTED',
    age_restricted: true, quarantined: false, needs_review: false,
  };

  it('requires age verification for a consistent age decision', async () => {
    await expect(check(age)).resolves.toBe('age');
  });

  it.each([
    { age_restricted: false }, { status: 'safe' }, { moderated: false }, { needs_review: true },
    { action: 'SAFE', status: 'safe' }, { quarantined: undefined },
  ])('withholds inconsistent age decisions (%j)', async fields => {
    await expect(check({ ...age, ...fields })).rejects.toThrow();
  });

  it.each([
    { blocked: true }, { quarantined: true }, { action: 'quarantine' }, { action: 'PERMANENT_BAN' },
  ])('preserves an explicit block (%j)', async fields => {
    await expect(check(fields)).resolves.toBe('blocked');
  });

  it('treats a deleted blob as blocked', async () => {
    // The public check-result shape for a DELETE decision.
    await expect(check({
      moderated: true, status: 'delete', action: 'DELETE',
      blocked: false, quarantined: false, age_restricted: false, needs_review: false,
    })).resolves.toBe('blocked');
  });
});

describe('isArchiveMediaBlocked', () => {
  const blocked = 'a'.repeat(64);
  const safe = 'b'.repeat(64);
  const answers: Record<string, object> = {
    [blocked]: { sha256: blocked, moderated: true, status: 'permanent_ban', action: 'PERMANENT_BAN', blocked: true, age_restricted: false, quarantined: false, needs_review: true },
    [safe]: { sha256: safe, moderated: true, status: 'safe', action: 'SAFE', blocked: false, age_restricted: false, quarantined: false, needs_review: false },
  };
  const request = async (url: string) => {
    const hash = url.slice(-64);
    return answers[hash] ? Response.json(answers[hash]) : new Response('', { status: 503 });
  };

  it('reports a block on any of the given blobs', async () => {
    await expect(isArchiveMediaBlocked([safe, blocked], request)).resolves.toBe(true);
  });

  it('does not treat a public, unavailable or missing answer as a block', async () => {
    await expect(isArchiveMediaBlocked([safe, 'c'.repeat(64), undefined], request)).resolves.toBe(false);
    await expect(isArchiveMediaBlocked([], request)).resolves.toBe(false);
  });
});
