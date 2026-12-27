import { nip19 } from 'nostr-tools';
import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { SHORT_VIDEO_KIND } from '@/types/video';
import {
  buildAddressableRoute,
  buildAddressableEventPath,
  buildAddressableVideoPath,
  buildEventPath,
  buildListPath,
  buildPeopleListPath,
  buildResolvedEventRoute,
  buildVideoPath,
  isListEventKind,
  isNoteEventKind,
} from './eventRouting';

function makeEvent(overrides: Partial<NostrEvent>): NostrEvent {
  return {
    id: 'e'.repeat(64),
    pubkey: 'f'.repeat(64),
    created_at: 1,
    kind: 1,
    tags: [],
    content: '',
    sig: '0'.repeat(128),
    ...overrides,
  };
}

describe('eventRouting', () => {
  it('routes resolved video events using their unique event ID', () => {
    const event = makeEvent({
      kind: SHORT_VIDEO_KIND,
      tags: [['d', 'clip-42']],
    });

    expect(buildResolvedEventRoute(event)).toBe(buildVideoPath(event.id));
    expect(buildResolvedEventRoute(event, { exactVideo: true })).toBe(buildVideoPath(nip19.noteEncode(event.id)));
    const other = makeEvent({ id: 'a'.repeat(64), pubkey: 'b'.repeat(64), kind: SHORT_VIDEO_KIND, tags: event.tags });
    expect(buildResolvedEventRoute(other)).not.toBe(buildResolvedEventRoute(event));
  });

  it('keeps the author when routing an addressable video', () => {
    // Divine's d tag is the sha256 of the uploaded file, so two accounts that
    // upload the same file share one. The author is what tells them apart.
    const sharedDTag = 'c'.repeat(64);
    const authorA = 'a'.repeat(64);
    const authorB = 'b'.repeat(64);

    expect(buildAddressableRoute(SHORT_VIDEO_KIND, authorA, sharedDTag)).toBe(
      `/video/${SHORT_VIDEO_KIND}:${authorA}:${sharedDTag}`,
    );
    expect(buildAddressableRoute(SHORT_VIDEO_KIND, authorB, sharedDTag)).not.toBe(
      buildAddressableRoute(SHORT_VIDEO_KIND, authorA, sharedDTag),
    );
    expect(buildAddressableRoute(SHORT_VIDEO_KIND, authorA, sharedDTag)).not.toBe(buildVideoPath(sharedDTag));
  });

  it('lowercases the author and escapes the d tag of an addressable video path', () => {
    expect(buildAddressableVideoPath(SHORT_VIDEO_KIND, 'A'.repeat(64), 'folder/clip 1')).toBe(
      `/video/${SHORT_VIDEO_KIND}:${'a'.repeat(64)}:folder%2Fclip%201`,
    );
  });

  it('routes video list events to the public list page', () => {
    const event = makeEvent({
      kind: 30005,
      pubkey: 'a'.repeat(64),
      tags: [['d', 'favorites']],
    });

    expect(buildResolvedEventRoute(event)).toBe(
      buildListPath(event.pubkey, 'favorites'),
    );
  });

  it('routes people list events to the public list page', () => {
    const event = makeEvent({
      kind: 30000,
      pubkey: 'a'.repeat(64),
      tags: [['d', 'friends']],
    });

    expect(buildAddressableRoute(30000, event.pubkey, 'friends')).toBe(
      buildPeopleListPath(event.pubkey, 'friends'),
    );
    expect(buildResolvedEventRoute(event)).toBe(
      buildPeopleListPath(event.pubkey, 'friends'),
    );
  });

  it.each(['block', 'mutelist', ' Block ', 'denylist'])(
    'keeps reserved people list %j on the generic event route',
    (identifier) => {
      const event = makeEvent({
        id: 'b'.repeat(64),
        kind: 30000,
        pubkey: 'a'.repeat(64),
        tags: [['d', identifier]],
      });

      expect(buildAddressableRoute(30000, event.pubkey, identifier)).toBe(
        buildAddressableEventPath(30000, event.pubkey, identifier),
      );
      expect(buildResolvedEventRoute(event)).toBe(buildEventPath(event.id));
    },
  );

  it('keeps people and video list paths distinct under one d tag', () => {
    const pubkey = 'a'.repeat(64);

    expect(buildListPath(pubkey, 'friends')).toBe(`/list/${pubkey}/friends`);
    expect(buildPeopleListPath(pubkey, 'friends')).toBe(`/people-lists/${pubkey}/friends`);
    expect(buildPeopleListPath(pubkey, 'friends')).not.toBe(buildListPath(pubkey, 'friends'));
  });

  it('keeps generic addressable events on the generic event route', () => {
    expect(buildAddressableEventPath(30023, 'b'.repeat(64), 'post-123')).toBe(
      '/event/a/30023/' + 'b'.repeat(64) + '/post-123'
    );
  });

  it('classifies note and list kinds for rendering', () => {
    expect(isNoteEventKind(1)).toBe(true);
    expect(isNoteEventKind(1111)).toBe(true);
    expect(isListEventKind(30001)).toBe(true);
    expect(isListEventKind(22)).toBe(false);
  });
});
