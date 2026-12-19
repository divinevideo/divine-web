// ABOUTME: Unit tests for safe kind 30000 d=notify series subscription parsing and tag building

import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import {
  buildNotifyListTags,
  NOTIFY_LIST_DTAG,
  NOTIFY_LIST_KIND,
  parseNotifyListSeries,
  selectLatestNotifyEvent,
} from './seriesNotifyList';

const OWNER = 'a'.repeat(64);
const CREATOR_A = 'b'.repeat(64);
const CREATOR_B = 'c'.repeat(64);
const SERIES_A = `30005:${CREATOR_A}:midnight-kitchen`;
const SERIES_B = `30005:${CREATOR_B}:daily-loops`;

function makeNotifyEvent(tags: string[][], overrides: Partial<NostrEvent> = {}): NostrEvent {
  return {
    id: '1'.repeat(64),
    pubkey: OWNER,
    kind: NOTIFY_LIST_KIND,
    created_at: 100,
    content: '',
    sig: '2'.repeat(128),
    tags,
    ...overrides,
  };
}

describe('seriesNotifyList', () => {
  it('selects the newest d=notify event owned by the viewer', () => {
    const older = makeNotifyEvent([['d', NOTIFY_LIST_DTAG]], { id: '1'.repeat(64), created_at: 100 });
    const newer = makeNotifyEvent([['d', NOTIFY_LIST_DTAG], ['a', SERIES_A]], { id: '2'.repeat(64), created_at: 200 });
    const otherList = makeNotifyEvent([['d', 'friends']], { id: '3'.repeat(64), created_at: 300 });
    const otherOwner = makeNotifyEvent([['d', NOTIFY_LIST_DTAG]], { id: '4'.repeat(64), pubkey: CREATOR_A, created_at: 400 });

    const latest = selectLatestNotifyEvent([older, otherList, otherOwner, newer], OWNER);
    expect(latest?.id).toBe(newer.id);
    expect(parseNotifyListSeries(latest)).toEqual(new Set([SERIES_A]));
  });

  it('uses the first d-tag as the list address', () => {
    const notify = makeNotifyEvent([['d', NOTIFY_LIST_DTAG], ['a', SERIES_A]]);
    const otherList = makeNotifyEvent([['d', 'friends'], ['d', NOTIFY_LIST_DTAG], ['p', CREATOR_B]], {
      id: '3'.repeat(64), created_at: 200,
    });
    expect(selectLatestNotifyEvent([otherList, notify], OWNER)).toEqual(notify);
  });

  it('preserves p tags, other series a tags, and unknown tags when subscribing and unsubscribing', () => {
    const existing = makeNotifyEvent([
      ['d', NOTIFY_LIST_DTAG],
      ['p', CREATOR_A],
      ['a', SERIES_B],
      ['custom', 'keep-me'],
    ]);

    const subscribed = buildNotifyListTags(existing, SERIES_A, true);
    expect(subscribed).toEqual([
      ['d', NOTIFY_LIST_DTAG],
      ['p', CREATOR_A],
      ['a', SERIES_B],
      ['custom', 'keep-me'],
      ['a', SERIES_A],
    ]);

    // Subscribing again does not duplicate the a tag.
    expect(buildNotifyListTags(makeNotifyEvent(subscribed), SERIES_A, true)).toEqual(subscribed);

    // Unsubscribing removes only the target series a tag.
    expect(buildNotifyListTags(makeNotifyEvent(subscribed), SERIES_A, false)).toEqual([
      ['d', NOTIFY_LIST_DTAG],
      ['p', CREATOR_A],
      ['a', SERIES_B],
      ['custom', 'keep-me'],
    ]);
  });

  it('creates a minimal valid d=notify tag list with title when the viewer had no prior notify event', () => {
    expect(buildNotifyListTags(null, SERIES_A, true)).toEqual([
      ['d', NOTIFY_LIST_DTAG],
      ['title', 'Notify'],
      ['a', SERIES_A],
    ]);
  });

  it('preserves case-sensitive d-tags while normalizing pubkey casing', () => {
    const mixedCoord = `30005:${CREATOR_A.toUpperCase()}:Midnight-Kitchen`;
    const expectedCoord = `30005:${CREATOR_A}:Midnight-Kitchen`;
    const subscribed = buildNotifyListTags(null, mixedCoord, true);
    expect(subscribed).toEqual([
      ['d', NOTIFY_LIST_DTAG],
      ['title', 'Notify'],
      ['a', expectedCoord],
    ]);
    expect(parseNotifyListSeries(makeNotifyEvent(subscribed))).toEqual(new Set([expectedCoord]));

    const unsubscribed = buildNotifyListTags(makeNotifyEvent(subscribed), mixedCoord, false);
    expect(unsubscribed).toEqual([
      ['d', NOTIFY_LIST_DTAG],
      ['title', 'Notify'],
    ]);
  });
});
