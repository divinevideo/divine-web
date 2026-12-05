// ABOUTME: Tests reading a NIP-88 poll behind a video sticker and counting its votes the way the app does
// ABOUTME: Covers polls, quizzes and sliders, a viewer's changed vote, and Funnelcake's lagging count

import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import {
  countedPollResults,
  isShownPoll,
  ownSliderValue,
  parsePollEvent,
  pollShares,
  pollStickerContent,
  pollVoteTags,
  replacedPollPick,
  sliderAverage,
  sliderOptionAt,
  tallyPollVotes,
  withOwnVote,
  type Poll,
} from './polls';

const AUTHOR = 'a'.repeat(64);
const VIEWER = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const POLL_ID = 'd'.repeat(64);

function pollEvent(tags: string[][], content = 'Pick one'): NostrEvent {
  return { id: POLL_ID, pubkey: AUTHOR, kind: 1068, created_at: 100, content, tags, sig: 'f'.repeat(128) };
}

let voteCount = 0;
function vote(pubkey: string, response: string, createdAt: number, pollId = POLL_ID): NostrEvent {
  voteCount += 1;
  return {
    id: voteCount.toString(16).padStart(64, '0'),
    pubkey,
    kind: 1018,
    created_at: createdAt,
    content: '',
    tags: [['e', pollId], ['response', response]],
    sig: 'f'.repeat(128),
  };
}

const choicePoll: Poll = {
  id: POLL_ID,
  authorPubkey: AUTHOR,
  kind: 'poll',
  question: 'Pick one',
  options: [{ id: '0', label: 'Cats' }, { id: '1', label: 'Dogs' }],
};

const quiz: Poll = { ...choicePoll, kind: 'quiz', answerId: '1' };

const slider: Poll = {
  ...choicePoll,
  kind: 'slider',
  emoji: '🔥',
  options: Array.from({ length: 11 }, (_, step) => ({ id: `${step * 10}`, label: `${step * 10}` })),
};

describe('parsePollEvent', () => {
  it('reads a poll with its answers in order', () => {
    expect(parsePollEvent(pollEvent([
      ['option', '0', 'Cats'],
      ['option', '1', ' Dogs '],
      ['polltype', 'singlechoice'],
    ]))).toEqual(choicePoll);
  });

  it('reads a quiz by its answer tag naming one of its answers', () => {
    const poll = parsePollEvent(pollEvent([['option', '0', 'Cats'], ['option', '1', 'Dogs'], ['answer', '1']]));

    expect(poll?.kind).toBe('quiz');
    expect(poll?.answerId).toBe('1');
  });

  it('reads an answer tag naming no answer as a plain poll', () => {
    const poll = parsePollEvent(pollEvent([['option', '0', 'Cats'], ['option', '1', 'Dogs'], ['answer', '7']]));

    expect(poll?.kind).toBe('poll');
    expect(poll?.answerId).toBeUndefined();
  });

  it('reads a slider by its emoji and its steps from 0 to 100', () => {
    const tags = [...slider.options.map(({ id, label }) => ['option', id, label]), ['slider', '🔥']];

    expect(parsePollEvent(pollEvent(tags))).toEqual(slider);
  });

  it('drops an event with no question, fewer than two answers, or another kind', () => {
    expect(parsePollEvent(pollEvent([['option', '0', 'A'], ['option', '1', 'B']], '  '))).toBeNull();
    expect(parsePollEvent(pollEvent([['option', '0', 'A'], ['option', '0', 'Again']]))).toBeNull();
    expect(parsePollEvent({ ...pollEvent([['option', '0', 'A'], ['option', '1', 'B']]), kind: 1 })).toBeNull();
  });
});

describe('pollStickerContent', () => {
  const sticker = { kind: 'poll' as const, target: POLL_ID, style: 'light', label: 'Pick one\nCats\nDogs' };

  it('reads a poll sticker as its question over its answers', () => {
    expect(pollStickerContent(sticker)).toEqual({ kind: 'poll', question: 'Pick one', answers: ['Cats', 'Dogs'] });
  });

  it('reads a slider sticker as its question over its emoji', () => {
    expect(pollStickerContent({ ...sticker, kind: 'slider', label: 'How hot?\n🔥' }))
      .toEqual({ kind: 'slider', question: 'How hot?', answers: [], emoji: '🔥' });
  });

  it('draws nothing for a sticker without a poll or the light look the app draws', () => {
    expect(pollStickerContent({ ...sticker, target: '' })).toBeNull();
    expect(pollStickerContent({ ...sticker, style: undefined })).toBeNull();
    expect(pollStickerContent({ ...sticker, kind: 'question', label: 'Ask me' })).toBeNull();
  });
});

describe('isShownPoll', () => {
  it('matches a poll asking and offering what the sticker shows', () => {
    expect(isShownPoll(choicePoll, { kind: 'poll', question: 'Pick one', answers: ['Cats', 'Dogs'] })).toBe(true);
  });

  it('refuses a poll of another kind, question, answers or emoji', () => {
    expect(isShownPoll(choicePoll, { kind: 'quiz', question: 'Pick one', answers: ['Cats', 'Dogs'] })).toBe(false);
    expect(isShownPoll(choicePoll, { kind: 'poll', question: 'Other', answers: ['Cats', 'Dogs'] })).toBe(false);
    expect(isShownPoll(choicePoll, { kind: 'poll', question: 'Pick one', answers: ['Dogs', 'Cats'] })).toBe(false);
    expect(isShownPoll(slider, { kind: 'slider', question: 'Pick one', answers: [], emoji: '💧' })).toBe(false);
  });
});

describe('tallyPollVotes', () => {
  it('counts each pubkey once, by its latest vote, and tells the viewer theirs', () => {
    const results = tallyPollVotes(choicePoll, [
      vote(VIEWER, '0', 10),
      vote(VIEWER, '1', 20),
      vote(OTHER, '1', 15),
    ], VIEWER);

    expect(results).toEqual({ counts: { 1: 2 }, ownVoteId: '1' });
  });

  it('counts a quiz by each pubkey\'s first answer', () => {
    const results = tallyPollVotes(quiz, [vote(VIEWER, '1', 20), vote(VIEWER, '0', 10)], VIEWER);

    expect(results).toEqual({ counts: { 0: 1 }, ownVoteId: '0' });
  });

  it('ignores votes on another poll or for no answer of this one', () => {
    const results = tallyPollVotes(choicePoll, [
      vote(VIEWER, '9', 10),
      vote(OTHER, '0', 10, 'e'.repeat(64)),
    ], VIEWER);

    expect(results).toEqual({ counts: {} });
  });
});

describe('countedPollResults', () => {
  it('takes Funnelcake\'s count as it is when it has the viewer\'s vote', () => {
    expect(countedPollResults({ 0: 3, 1: 1 }, '0')).toEqual({ counts: { 0: 3, 1: 1 }, ownVoteId: '0' });
  });

  it('adds a vote of the viewer\'s it has not counted yet, moving it from the one it replaced', () => {
    expect(countedPollResults({ 0: 1, 1: 0 }, '1', '0')).toEqual({ counts: { 1: 1 }, ownVoteId: '1' });
  });

  it('finds the answer a changed vote replaced, but never a quiz\'s', () => {
    const votes = [vote(VIEWER, '0', 10), vote(VIEWER, '1', 20)];

    expect(replacedPollPick(choicePoll, votes, VIEWER)).toBe('0');
    expect(replacedPollPick(quiz, votes, VIEWER)).toBeUndefined();
  });
});

describe('results', () => {
  it('moves the viewer\'s vote to another answer', () => {
    expect(withOwnVote({ counts: { 0: 2, 1: 1 }, ownVoteId: '0' }, '1'))
      .toEqual({ counts: { 0: 1, 1: 2 }, ownVoteId: '1' });
  });

  it('shares the votes among the answers in order', () => {
    expect(pollShares(choicePoll, { counts: { 0: 1, 1: 3 } })).toEqual([0.25, 0.75]);
    expect(pollShares(choicePoll, { counts: {} })).toEqual([0, 0]);
  });

  it('places a slider\'s average and the viewer\'s own rating between 0 and 1', () => {
    const results = { counts: { 20: 1, 80: 1 }, ownVoteId: '80' };

    expect(sliderAverage(slider, results)).toBe(0.5);
    expect(ownSliderValue(slider, results)).toBe(0.8);
    expect(sliderAverage(slider, { counts: {} })).toBeUndefined();
  });

  it('rates a slider at the nearest step', () => {
    expect(sliderOptionAt(0.44)).toBe('40');
    expect(sliderOptionAt(0.46)).toBe('50');
    expect(sliderOptionAt(1.4)).toBe('100');
  });

  it('names the relay in a vote\'s e tag', () => {
    expect(pollVoteTags(POLL_ID, '1', 'wss://relay.divine.video'))
      .toEqual([['e', POLL_ID, 'wss://relay.divine.video'], ['response', '1']]);
  });
});
