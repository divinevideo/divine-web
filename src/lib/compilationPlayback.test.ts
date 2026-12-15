import { describe, expect, it } from 'vitest';
import {
  buildCompilationPlaybackUrl,
  buildCompilationPlayPath,
  clearCompilationPlaybackParams,
  formatCompilationAnchor,
  getCompilationStartIndex,
  isCompilationPlayPath,
  needsMoreVideosForCompilationStart,
  parseCompilationAnchor,
  parseCompilationPlaybackParams,
  stripCompilationPlayPath,
  supportsCompilationPlayPath,
} from '@/lib/compilationPlayback';

describe('compilationPlayback', () => {
  it('builds short /play#anchor urls while preserving source query params', () => {
    expect(buildCompilationPlaybackUrl('/', { start: 0 })).toBe('/play#1');
    expect(buildCompilationPlaybackUrl('/u/example-creator', { start: 2 })).toBe('/u/example-creator/play#3');
    expect(buildCompilationPlaybackUrl('/discovery/classics', { start: 0 })).toBe('/discovery/classics/play#1');
    expect(
      buildCompilationPlaybackUrl('/discovery/hot', { start: 0, extraParams: { sort: 'hot' } })
    ).toBe('/discovery/hot/play?sort=hot#1');
    expect(
      buildCompilationPlaybackUrl('/search?q=twerking&filter=videos', { start: 0 })
    ).toBe('/search/play?q=twerking&filter=videos#1');
    expect(
      buildCompilationPlaybackUrl('/?play=compilation&video=old', { videoId: 'eWzUVxe5tdm' })
    ).toBe('/play#eWzUVxe5tdm');
  });

  it('falls back to ?play=compilation on routes without a registered /play twin', () => {
    expect(supportsCompilationPlayPath('/')).toBe(true);
    expect(supportsCompilationPlayPath('/u/example-creator')).toBe(true);
    expect(supportsCompilationPlayPath('/discovery/hot')).toBe(true);
    expect(supportsCompilationPlayPath('/discovery/classics/restored')).toBe(false);
    expect(supportsCompilationPlayPath('/video/vid-1')).toBe(false);
    expect(supportsCompilationPlayPath('/t/cats')).toBe(false);
    expect(supportsCompilationPlayPath('/series/abc')).toBe(false);

    expect(
      buildCompilationPlaybackUrl('/video/vid-1', { videoId: 'vid-1' })
    ).toBe('/video/vid-1?play=compilation&video=vid-1');
    expect(
      buildCompilationPlaybackUrl('/t/cats', { start: 2 })
    ).toBe('/t/cats?play=compilation&start=2');
  });

  it('detects, appends, and strips /play path suffixes cleanly', () => {
    expect(isCompilationPlayPath('/play')).toBe(true);
    expect(isCompilationPlayPath('/u/alice/play')).toBe(true);
    expect(isCompilationPlayPath('/u/alice/play/')).toBe(true);
    expect(isCompilationPlayPath('/u/player')).toBe(false);
    expect(isCompilationPlayPath('/u/play')).toBe(false);
    expect(isCompilationPlayPath('/list/abc/play')).toBe(false);
    expect(isCompilationPlayPath('/Profile/abc/PLAY')).toBe(true);
    expect(buildCompilationPlaybackUrl('/u/play', { start: 0 })).toBe('/u/play/play#1');

    expect(buildCompilationPlayPath('/')).toBe('/play');
    expect(buildCompilationPlayPath('/play')).toBe('/play');
    expect(buildCompilationPlayPath('/list/abc/favs/')).toBe('/list/abc/favs/play');

    expect(stripCompilationPlayPath('/play')).toBe('/');
    expect(stripCompilationPlayPath('/u/alice/play')).toBe('/u/alice');
    expect(stripCompilationPlayPath('/discovery/classics/play')).toBe('/discovery/classics');
  });

  it('parses both /play#anchor and legacy ?play=compilation urls', () => {
    expect(
      parseCompilationPlaybackParams(new URLSearchParams(), { pathname: '/play', hash: '#12' })
    ).toEqual({
      play: true,
      start: 11,
      videoId: undefined,
      isPlayPath: true,
    });

    expect(
      parseCompilationPlaybackParams(new URLSearchParams(), { pathname: '/play', hash: '#eWzUVxe5tdm' })
    ).toEqual({
      play: true,
      start: undefined,
      videoId: 'eWzUVxe5tdm',
      isPlayPath: true,
    });

    expect(
      parseCompilationPlaybackParams(new URLSearchParams(), { pathname: '/play', hash: '' })
    ).toEqual({
      play: true,
      start: undefined,
      videoId: undefined,
      isPlayPath: true,
    });

    expect(
      parseCompilationPlaybackParams(new URLSearchParams('q=twerking&play=compilation&video=video-7'))
    ).toEqual({
      play: true,
      start: undefined,
      videoId: 'video-7',
      isPlayPath: false,
    });
  });

  it('uses a play-route anchor in preference to legacy params and ignores hashes on legacy routes', () => {
    const params = new URLSearchParams('play=compilation&video=video-7');
    expect(parseCompilationPlaybackParams(params, { pathname: '/search/play', hash: '#3' }))
      .toMatchObject({ play: true, start: 2, videoId: undefined });
    expect(parseCompilationPlaybackParams(params, { pathname: '/search', hash: '#results' }))
      .toMatchObject({ play: true, videoId: 'video-7' });
  });

  it('formats and parses 1-based numeric anchors and clip id anchors', () => {
    expect(formatCompilationAnchor({ index: 0 })).toBe('#1');
    expect(formatCompilationAnchor({ index: 11 })).toBe('#12');
    expect(formatCompilationAnchor({ videoId: 'eWzUVxe5tdm' })).toBe('#eWzUVxe5tdm');
    expect(parseCompilationAnchor('#1')).toEqual({ start: 0 });
    expect(parseCompilationAnchor('#12')).toEqual({ start: 11 });
    expect(parseCompilationAnchor('#0')).toEqual({ videoId: '0' });
    expect(parseCompilationAnchor(formatCompilationAnchor({ videoId: '12345' })))
      .toEqual({ videoId: '12345' });
    expect(parseCompilationAnchor('#eWzUVxe5tdm')).toEqual({ videoId: 'eWzUVxe5tdm' });
  });

  it('clears legacy compilation params while preserving the source page query state', () => {
    const params = new URLSearchParams('q=twerking&filter=videos&play=compilation&start=0&video=video-2');

    clearCompilationPlaybackParams(params);

    expect(params.toString()).toBe('q=twerking&filter=videos');
  });

  it('resolves start positions by index, event id, or vineId and detects unloaded targets', () => {
    const videos = [
      { id: 'video-1', vineId: 'vine-a' },
      { id: 'video-2', vineId: 'vine-b' },
    ];

    expect(getCompilationStartIndex({ play: true, start: 1 }, videos)).toBe(1);
    expect(getCompilationStartIndex({ play: true, videoId: 'video-2' }, videos)).toBe(1);
    expect(getCompilationStartIndex({ play: true, videoId: 'vine-b' }, videos)).toBe(1);
    expect(getCompilationStartIndex({ play: true, videoId: 'missing' }, videos)).toBe(-1);

    // Exact event id match takes precedence over an earlier clip whose vineId matches it.
    const colliding = [
      { id: 'other-event', vineId: 'exact-event-id' },
      { id: 'exact-event-id', vineId: 'classic-d' },
    ];
    expect(getCompilationStartIndex({ play: true, videoId: 'exact-event-id' }, colliding)).toBe(1);

    // Legacy ?play=compilation&video=<64-hex-d-tag> links still match by vineId without hanging pagination.
    const hexDTag = 'd'.repeat(64);
    const page1WithHexDTag = [{ id: 'a'.repeat(64), vineId: hexDTag }];
    const legacyHexRequest = parseCompilationPlaybackParams(new URLSearchParams(`play=compilation&video=${hexDTag}`));
    expect(legacyHexRequest).toEqual({ play: true, start: undefined, videoId: hexDTag, isPlayPath: false });
    expect(needsMoreVideosForCompilationStart(legacyHexRequest, page1WithHexDTag)).toBe(false);
    expect(getCompilationStartIndex(legacyHexRequest, page1WithHexDTag)).toBe(0);

    // Explicit exact-event handoffs (#event:<id> / ?play=compilation&event=<id>) keep paginating past a vineId collision.
    const exactPlayUrl = buildCompilationPlaybackUrl('/search?q=cats', { videoId: hexDTag, exactEventId: true });
    expect(exactPlayUrl).toBe(`/search/play?q=cats#event:${hexDTag}`);
    const exactPlayRequest = parseCompilationPlaybackParams(new URLSearchParams('q=cats'), {
      pathname: '/search/play',
      hash: `#event:${hexDTag}`,
    });
    expect(exactPlayRequest).toEqual({
      play: true,
      start: undefined,
      videoId: hexDTag,
      exactEventId: true,
      isPlayPath: true,
    });
    expect(needsMoreVideosForCompilationStart(exactPlayRequest, page1WithHexDTag)).toBe(true);
    expect(getCompilationStartIndex(exactPlayRequest, page1WithHexDTag)).toBe(-1);
    expect(needsMoreVideosForCompilationStart(
      exactPlayRequest,
      [...page1WithHexDTag, { id: hexDTag, vineId: 'classic-d' }],
    )).toBe(false);

    const exactLegacyUrl = buildCompilationPlaybackUrl('/v/legacy123?source=search&q=cats', {
      videoId: hexDTag,
      exactEventId: true,
    });
    expect(exactLegacyUrl).toBe(`/v/legacy123?source=search&q=cats&play=compilation&event=${hexDTag}`);
    expect(parseCompilationPlaybackParams(new URLSearchParams(`play=compilation&event=${hexDTag}`))).toEqual({
      play: true,
      start: undefined,
      videoId: hexDTag,
      exactEventId: true,
      isPlayPath: false,
    });

    // Non-exact videoIds literally starting with "event:" round-trip without setting exactEventId.
    const literalAnchor = formatCompilationAnchor({ videoId: 'event:clip-1' });
    expect(parseCompilationAnchor(literalAnchor)).toEqual({ videoId: 'event:clip-1' });

    expect(needsMoreVideosForCompilationStart({ play: true, start: 1 }, videos)).toBe(false);
    expect(needsMoreVideosForCompilationStart({ play: true, start: 5 }, videos)).toBe(true);
    expect(needsMoreVideosForCompilationStart({ play: true, videoId: 'missing' }, videos)).toBe(true);
  });
});
