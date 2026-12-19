// ABOUTME: Unit tests for per-account series start-from-episode-1 nudge store and offer logic

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  markSeriesStartNudgeShown,
  shouldOfferStartFromFirstEpisode,
  wasSeriesStartNudgeShown,
} from './seriesStartNudge';

const CREATOR = 'a'.repeat(64);
const COORD = `30005:${CREATOR}:midnight-kitchen`;

function makeSlot(number: number, loaded = true) {
  return {
    number,
    coordinate: `34236:${CREATOR}:ep-${number}`,
    video: loaded
      ? { id: `ev-${number}`, pubkey: CREATOR, kind: 34236, vineId: `ep-${number}` }
      : undefined,
    playerIndex: loaded ? number - 1 : undefined,
  };
}

describe('seriesStartNudge storage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('persists nudged series per account and caps retention at 200 entries', () => {
    expect(wasSeriesStartNudgeShown(COORD, 'viewer-1')).toBe(false);
    markSeriesStartNudgeShown(COORD, 'viewer-1');
    expect(wasSeriesStartNudgeShown(COORD, 'viewer-1')).toBe(true);
    expect(wasSeriesStartNudgeShown(COORD, 'viewer-2')).toBe(false);

    for (let i = 0; i < 205; i += 1) {
      markSeriesStartNudgeShown(`30005:${CREATOR}:series-${i}`, 'viewer-1');
    }
    expect(wasSeriesStartNudgeShown(COORD, 'viewer-1')).toBe(false);
    expect(wasSeriesStartNudgeShown(`30005:${CREATOR}:series-5`, 'viewer-1')).toBe(true);
    expect(wasSeriesStartNudgeShown(`30005:${CREATOR}:series-204`, 'viewer-1')).toBe(true);
  });

  it('keeps case-sensitive series identifiers distinct', () => {
    const upper = `30005:${CREATOR}:Show`;
    const lower = `30005:${CREATOR}:show`;
    markSeriesStartNudgeShown(upper, 'viewer-1');
    expect(wasSeriesStartNudgeShown(upper, 'viewer-1')).toBe(true);
    expect(wasSeriesStartNudgeShown(lower, 'viewer-1')).toBe(false);
  });

  it('survives corrupt or blocked localStorage without throwing', () => {
    localStorage.setItem('divine-series-start-nudge-v1:viewer-1', '{bad');
    expect(wasSeriesStartNudgeShown(COORD, 'viewer-1')).toBe(false);

    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => markSeriesStartNudgeShown(COORD, 'viewer-1')).not.toThrow();
    spy.mockRestore();
  });
});

describe('shouldOfferStartFromFirstEpisode', () => {
  it('offers when landing mid-series with all earlier episodes loaded and unwatched', () => {
    expect(shouldOfferStartFromFirstEpisode({
      slots: [makeSlot(1), makeSlot(2), makeSlot(3)],
      activeEpisodeNumber: 3,
      seenWhenOpened: new Map(),
      alreadyShown: false,
    })).toBe(true);
  });

  it('does not offer on episode 1, when already shown, when an earlier episode was watched, or when an earlier episode is unloaded', () => {
    expect(shouldOfferStartFromFirstEpisode({
      slots: [makeSlot(1), makeSlot(2)],
      activeEpisodeNumber: 1,
      seenWhenOpened: new Map(),
      alreadyShown: false,
    })).toBe(false);

    expect(shouldOfferStartFromFirstEpisode({
      slots: [makeSlot(1), makeSlot(2), makeSlot(3)],
      activeEpisodeNumber: 3,
      seenWhenOpened: new Map(),
      alreadyShown: true,
    })).toBe(false);

    expect(shouldOfferStartFromFirstEpisode({
      slots: [makeSlot(1), makeSlot(2), makeSlot(3)],
      activeEpisodeNumber: 3,
      seenWhenOpened: new Map([[`${CREATOR}:34236:ep-1`, 1_700_000_000_000]]),
      alreadyShown: false,
    })).toBe(false);

    expect(shouldOfferStartFromFirstEpisode({
      slots: [makeSlot(1, false), makeSlot(2), makeSlot(3)],
      activeEpisodeNumber: 3,
      seenWhenOpened: new Map(),
      alreadyShown: false,
    })).toBe(false);
  });
});
