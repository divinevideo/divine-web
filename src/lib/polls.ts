// ABOUTME: NIP-88 polls behind a video's poll, quiz and slider stickers: the poll, its votes and a vote
// ABOUTME: Pure functions mirroring divine-mobile's poll_repository, so the web counts as the app does

import type { NostrEvent } from '@nostrify/nostrify';
import type { VideoSticker } from '@/types/video';

/** The kind of a poll event. */
export const POLL_EVENT_KIND = 1068;

/** The kind of a vote on a poll. */
export const POLL_VOTE_KIND = 1018;

/** The fewest answers a poll or a quiz has. */
const MIN_OPTIONS = 2;

/** The top of a slider's scale. */
export const MAX_SLIDER_VALUE = 100;

/** How far apart a slider's steps are. */
const SLIDER_STEP = 10;

/** The only look the app draws a poll, quiz or slider in. */
const POLL_STICKER_STYLE = 'light';

/** What a viewer does with a poll. */
export type PollKind = 'poll' | 'quiz' | 'slider';

/** One answer of a poll: the id a vote names it by and what it says. */
export interface PollOption {
  id: string;
  label: string;
}

/**
 * A NIP-88 poll, published as a `kind:1068` event whose content is the
 * question and whose `option` tags are the answers. A quiz adds Divine's
 * `["answer", "<option id>"]` tag, a slider is eleven steps from 0 to 100 with
 * Divine's `["slider", "<emoji>"]` tag.
 */
export interface Poll {
  id: string;
  authorPubkey: string;
  kind: PollKind;
  question: string;
  options: PollOption[];
  /** The id of a quiz's right answer. */
  answerId?: string;
  /** The emoji a slider is rated with. */
  emoji?: string;
}

/** How many people picked each answer, by its id, and what the viewer picked. */
export interface PollResults {
  counts: Record<string, number>;
  ownVoteId?: string;
}

/** What a poll, quiz or slider sticker shows in the frames. */
export interface PollStickerContent {
  kind: PollKind;
  question: string;
  /** A poll's or a quiz's answers; a slider has none. */
  answers: string[];
  /** A slider's emoji. */
  emoji?: string;
}

function firstTagValue(event: NostrEvent, name: string): string | undefined {
  for (const tag of event.tags) {
    if (tag.length < 2 || tag[0] !== name) continue;
    const value = tag[1].trim();
    if (value.length > 0) return value;
  }
  return undefined;
}

/** Whether `id` is a whole number from 0 to 100, as a slider's step is. */
function isSliderStepId(id: string): boolean {
  if (!/^\d+$/.test(id)) return false;
  const value = Number(id);
  return value >= 0 && value <= MAX_SLIDER_VALUE;
}

/**
 * The poll `event` publishes, or null when it is no poll with a question and
 * at least two answers. A quiz needs its answer among the answers and a slider
 * its emoji and only steps from 0 to 100; otherwise it reads as a plain poll.
 */
export function parsePollEvent(event: NostrEvent): Poll | null {
  const question = event.content.trim();
  if (event.kind !== POLL_EVENT_KIND || question.length === 0) return null;
  const options: PollOption[] = [];
  for (const tag of event.tags) {
    if (tag.length < 3 || tag[0] !== 'option') continue;
    const id = tag[1].trim();
    const label = tag[2].trim();
    if (id.length === 0 || label.length === 0) continue;
    if (options.some((option) => option.id === id)) continue;
    options.push({ id, label });
  }
  if (options.length < MIN_OPTIONS) return null;

  const emoji = firstTagValue(event, 'slider');
  const answerId = firstTagValue(event, 'answer');
  const isSlider = emoji !== undefined && options.every((option) => isSliderStepId(option.id));
  const isQuiz = !isSlider && answerId !== undefined && options.some((option) => option.id === answerId);
  return {
    id: event.id,
    authorPubkey: event.pubkey,
    kind: isSlider ? 'slider' : isQuiz ? 'quiz' : 'poll',
    question,
    options,
    ...(isQuiz ? { answerId } : {}),
    ...(isSlider ? { emoji } : {}),
  };
}

/**
 * What the poll, quiz or slider `sticker` shows: its question over its answers,
 * or over a slider's emoji. Null for any other sticker, one that points to no
 * poll, or one in a look the app does not draw, which the web then leaves as
 * the frames show it.
 */
export function pollStickerContent(
  sticker: Pick<VideoSticker, 'kind' | 'target' | 'style' | 'label'>,
): PollStickerContent | null {
  const { kind } = sticker;
  if (kind !== 'poll' && kind !== 'quiz' && kind !== 'slider') return null;
  if (sticker.target.length === 0 || sticker.style !== POLL_STICKER_STYLE || !sticker.label) {
    return null;
  }
  const lines = sticker.label.split('\n').map((line) => line.trim());
  const [question, ...rest] = lines;
  if (kind === 'slider') {
    return rest.length === 1 ? { kind, question, answers: [], emoji: rest[0] } : null;
  }
  return rest.length >= MIN_OPTIONS ? { kind, question, answers: rest } : null;
}

/**
 * Whether `poll` is the one the sticker shows, so a vote goes to the answer
 * the viewer sees: of its kind, asking the same, with the same answers or emoji.
 */
export function isShownPoll(poll: Poll, content: PollStickerContent): boolean {
  if (poll.kind !== content.kind || poll.question !== content.question) return false;
  if (content.kind === 'slider') return poll.emoji === content.emoji;
  return (
    poll.options.length === content.answers.length &&
    poll.options.every((option, index) => option.label === content.answers[index])
  );
}

/** The tags of a vote for `optionId` on the poll `pollId`, naming `relayUrl` in its `e` tag. */
export function pollVoteTags(pollId: string, optionId: string, relayUrl?: string): string[][] {
  return [
    relayUrl ? ['e', pollId, relayUrl] : ['e', pollId],
    ['response', optionId],
  ];
}

function hasOption(poll: Poll, optionId: string): boolean {
  return poll.options.some((option) => option.id === optionId);
}

/**
 * The answer `vote` picks on `poll`, or undefined when it is no vote on it or
 * names no answer of it. Following NIP-88, only its first `response` counts.
 */
function pickOf(poll: Poll, vote: NostrEvent): string | undefined {
  if (vote.kind !== POLL_VOTE_KIND) return undefined;
  if (!vote.tags.some((tag) => tag.length >= 2 && tag[0] === 'e' && tag[1] === poll.id)) {
    return undefined;
  }
  const response = vote.tags.find((tag) => tag.length >= 2 && tag[0] === 'response');
  return response && hasOption(poll, response[1]) ? response[1] : undefined;
}

/** Orders votes from one pubkey by when they were cast, the event id deciding a tie. */
function compareVotes(a: NostrEvent, b: NostrEvent): number {
  if (a.created_at !== b.created_at) return a.created_at - b.created_at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The votes on `poll` among `votes`, one per pubkey, and `viewerPubkey`'s own:
 * a pubkey's latest vote counts, or for a quiz its earliest, so an answer
 * cannot be changed once given.
 */
export function tallyPollVotes(
  poll: Poll,
  votes: readonly NostrEvent[],
  viewerPubkey?: string,
): PollResults {
  const counted = new Map<string, { vote: NostrEvent; pick: string }>();
  for (const vote of votes) {
    const pick = pickOf(poll, vote);
    if (pick === undefined) continue;
    const previous = counted.get(vote.pubkey);
    if (previous) {
      const order = compareVotes(vote, previous.vote);
      const replaces = poll.kind === 'quiz' ? order < 0 : order > 0;
      if (!replaces) continue;
    }
    counted.set(vote.pubkey, { vote, pick });
  }
  const counts: Record<string, number> = {};
  for (const { pick } of counted.values()) {
    counts[pick] = (counts[pick] ?? 0) + 1;
  }
  const ownVoteId = viewerPubkey ? counted.get(viewerPubkey)?.pick : undefined;
  return ownVoteId === undefined ? { counts } : { counts, ownVoteId };
}

/**
 * What `viewerPubkey` picked before the vote that counts, or undefined when
 * that one is their only vote, picks the same, or `poll` is a quiz.
 */
export function replacedPollPick(
  poll: Poll,
  votes: readonly NostrEvent[],
  viewerPubkey: string,
): string | undefined {
  if (poll.kind === 'quiz') return undefined;
  const own = votes
    .filter((vote) => vote.pubkey === viewerPubkey && pickOf(poll, vote) !== undefined)
    .sort(compareVotes);
  if (own.length < 2) return undefined;
  const latest = pickOf(poll, own[own.length - 1]);
  const before = pickOf(poll, own[own.length - 2]);
  return before === latest ? undefined : before;
}

/**
 * Results from counts made by Funnelcake, `votes` by answer id, which can be
 * some seconds old: a vote of the viewer's it has not counted for any answer
 * yet still counts once, and no longer for the answer it replaced.
 */
export function countedPollResults(
  votes: Record<string, number>,
  ownVoteId?: string,
  replacedVoteId?: string,
): PollResults {
  const counts: Record<string, number> = {};
  for (const [optionId, count] of Object.entries(votes)) {
    if (count > 0) counts[optionId] = count;
  }
  if (ownVoteId !== undefined && counts[ownVoteId] === undefined) {
    counts[ownVoteId] = 1;
    if (replacedVoteId !== undefined) {
      const left = (counts[replacedVoteId] ?? 0) - 1;
      if (left > 0) counts[replacedVoteId] = left;
      else delete counts[replacedVoteId];
    }
  }
  return ownVoteId === undefined ? { counts } : { counts, ownVoteId };
}

/** `results` once the viewer's vote is `optionId` instead of what it was. */
export function withOwnVote(results: PollResults, optionId: string): PollResults {
  const counts = { ...results.counts };
  const previous = results.ownVoteId;
  if (previous !== undefined) {
    const left = (counts[previous] ?? 1) - 1;
    if (left > 0) counts[previous] = left;
    else delete counts[previous];
  }
  counts[optionId] = (counts[optionId] ?? 0) + 1;
  return { counts, ownVoteId: optionId };
}

/** How many people voted. */
export function pollVoteTotal(results: PollResults): number {
  return Object.values(results.counts).reduce((sum, count) => sum + count, 0);
}

/** The share of the votes each answer of `poll` has, from 0 to 1, in order. */
export function pollShares(poll: Poll, results: PollResults): number[] {
  const total = pollVoteTotal(results);
  return poll.options.map((option) => (total === 0 ? 0 : (results.counts[option.id] ?? 0) / total));
}

/** Where `optionId` stands on a slider's scale, or undefined when it names no step of it. */
function sliderValueOf(poll: Poll, optionId: string): number | undefined {
  if (poll.kind !== 'slider' || !hasOption(poll, optionId) || !isSliderStepId(optionId)) {
    return undefined;
  }
  return Number(optionId);
}

/** Where the votes on a slider stand on average, from 0 to 1, or undefined before anyone voted. */
export function sliderAverage(poll: Poll, results: PollResults): number | undefined {
  let sum = 0;
  let total = 0;
  for (const [optionId, count] of Object.entries(results.counts)) {
    const value = sliderValueOf(poll, optionId);
    if (value === undefined) continue;
    sum += value * count;
    total += count;
  }
  return total === 0 ? undefined : sum / total / MAX_SLIDER_VALUE;
}

/** Where the viewer's own vote stands on a slider, from 0 to 1, or undefined before they voted. */
export function ownSliderValue(poll: Poll, results: PollResults): number | undefined {
  if (results.ownVoteId === undefined) return undefined;
  const value = sliderValueOf(poll, results.ownVoteId);
  return value === undefined ? undefined : value / MAX_SLIDER_VALUE;
}

/** The step of a slider's scale nearest `value`, from 0 to 1 along it. */
export function sliderOptionAt(value: number): string {
  const steps = MAX_SLIDER_VALUE / SLIDER_STEP;
  const step = Math.round(Math.min(Math.max(value, 0), 1) * steps);
  return `${step * SLIDER_STEP}`;
}

/** The index among `poll`'s answers of `optionId`, or undefined. */
export function pollOptionIndex(poll: Poll, optionId: string | undefined): number | undefined {
  if (optionId === undefined) return undefined;
  const index = poll.options.findIndex((option) => option.id === optionId);
  return index < 0 ? undefined : index;
}
