// ABOUTME: Tests the poll, quiz and slider card drawn over a video: who can vote, the note that
// ABOUTME: votes are public before the first one, what a vote says back, and the results

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18n } from '@/lib/i18n';
import { markPollVotesPublicNoteSeen } from '@/lib/pollVoteNote';
import type { Poll, PollResults, PollStickerContent } from '@/lib/polls';
import type { VideoSticker } from '@/types/video';
import { PollStickerCard } from './PollStickerCard';

const pollMocks = vi.hoisted(() => ({
  state: {} as {
    snapshot: { poll: Poll; results: PollResults } | null;
    viewerPubkey?: string;
    isAuthor: boolean;
  },
  vote: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/hooks/usePollSticker', () => ({
  usePollSticker: () => ({ ...pollMocks.state, isLoading: false, isSending: false, vote: pollMocks.vote }),
}));
vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: pollMocks.toast }),
}));

const AUTHOR = 'a'.repeat(64);
const VIEWER = 'b'.repeat(64);
const POLL_ID = 'd'.repeat(64);

const sticker: VideoSticker = {
  kind: 'poll',
  target: POLL_ID,
  centerX: 0.5,
  centerY: 0.5,
  width: 0.6,
  height: 0.2,
  rotationDegrees: 0,
  audience: 'everyone',
  style: 'light',
  label: 'Pick one\nCats\nDogs',
};

const content: PollStickerContent = { kind: 'poll', question: 'Pick one', answers: ['Cats', 'Dogs'] };

const poll: Poll = {
  id: POLL_ID,
  authorPubkey: AUTHOR,
  kind: 'poll',
  question: 'Pick one',
  options: [{ id: '0', label: 'Cats' }, { id: '1', label: 'Dogs' }],
};

function renderCard(props: { sticker?: VideoSticker; content?: PollStickerContent } = {}) {
  return render(
    <PollStickerCard
      sticker={props.sticker ?? sticker}
      content={props.content ?? content}
      videoPubkey={AUTHOR}
      box={{ left: 10, top: 20, width: 360, height: 120 }}
    />,
  );
}

describe('PollStickerCard', () => {
  let offsetHeight: PropertyDescriptor | undefined;

  beforeAll(() => {
    // jsdom lays nothing out; the card stays hidden until its content has a height.
    offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 400 });
  });

  afterAll(() => {
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeight);
  });

  beforeEach(async () => {
    await initializeI18n({ force: true, languages: ['en-US'] });
    pollMocks.vote.mockReset();
    pollMocks.toast.mockReset();
    pollMocks.state = { snapshot: { poll, results: { counts: { 0: 1, 1: 3 } } }, viewerPubkey: VIEWER, isAuthor: false };
    localStorage.clear();
    // Most tests vote as a viewer who already read the note; its own group clears it.
    markPollVotesPublicNoteSeen();
  });

  describe('the note that votes are public', () => {
    beforeEach(() => {
      localStorage.clear();
      pollMocks.vote.mockResolvedValue('sent');
    });

    it('asks before the first vote and sends nothing until the viewer votes', () => {
      renderCard();

      fireEvent.click(screen.getByRole('button', { name: 'Dogs' }));

      const note = screen.getByRole('alertdialog', { name: 'Votes are public' });
      expect(note.textContent).toContain('Anyone can see what you pick.');
      expect(pollMocks.vote).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Vote' }));

      expect(pollMocks.vote).toHaveBeenCalledWith('1');
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('shows only once: the next vote goes out without it', () => {
      renderCard();
      fireEvent.click(screen.getByRole('button', { name: 'Dogs' }));
      fireEvent.click(screen.getByRole('button', { name: 'Vote' }));

      fireEvent.click(screen.getByRole('button', { name: 'Cats' }));

      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(pollMocks.vote).toHaveBeenLastCalledWith('0');
    });

    it('shows again in a browser that has forgotten it', () => {
      renderCard();
      fireEvent.click(screen.getByRole('button', { name: 'Dogs' }));
      fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
      localStorage.clear();

      fireEvent.click(screen.getByRole('button', { name: 'Cats' }));

      expect(screen.getByRole('alertdialog')).toBeTruthy();
      expect(pollMocks.vote).toHaveBeenCalledTimes(1);
    });

    it('sends nothing when the viewer cancels, and asks again next time', () => {
      renderCard();
      fireEvent.click(screen.getByRole('button', { name: 'Dogs' }));

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', { name: 'Dogs' }));

      expect(pollMocks.vote).not.toHaveBeenCalled();
      expect(screen.getByRole('alertdialog')).toBeTruthy();
    });

    it('keeps a click in the note from reaching the player', () => {
      const onParentClick = vi.fn();
      render(
        <div onClick={onParentClick}>
          <PollStickerCard sticker={sticker} content={content} videoPubkey={AUTHOR} box={{ left: 0, top: 0, width: 360, height: 120 }} />
        </div>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Dogs' }));

      fireEvent.click(screen.getByRole('button', { name: 'Vote' }));

      expect(pollMocks.vote).toHaveBeenCalledWith('1');
      expect(onParentClick).not.toHaveBeenCalled();
    });
  });

  describe('voting', () => {
    it('fills the sticker\'s area with a card holding each answer, without the votes', () => {
      renderCard();

      const card = screen.getByRole('group', { name: 'Pick one' });
      expect(card.style.left).toBe('10px');
      expect(card.style.width).toBe('360px');
      expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label')))
        .toEqual(['Cats', 'Dogs']);
      expect(screen.queryByText('75%')).toBeNull();
    });

    it('asks a signed-out viewer to sign in instead of voting', () => {
      pollMocks.state.viewerPubkey = undefined;
      renderCard();

      fireEvent.click(screen.getByRole('button', { name: 'Cats' }));

      expect(pollMocks.vote).not.toHaveBeenCalled();
      expect(pollMocks.toast).toHaveBeenCalledWith({ description: 'Sign in to vote.' });
    });

    it('votes for the answer clicked', () => {
      pollMocks.vote.mockResolvedValue('sent');
      renderCard();

      fireEvent.click(screen.getByRole('button', { name: 'Dogs' }));

      expect(pollMocks.vote).toHaveBeenCalledWith('1');
      expect(pollMocks.toast).not.toHaveBeenCalled();
    });

    it('keeps a click on an answer from reaching the player', () => {
      pollMocks.vote.mockResolvedValue('sent');
      const onParentClick = vi.fn();
      render(
        <div onClick={onParentClick}>
          <PollStickerCard sticker={sticker} content={content} videoPubkey={AUTHOR} box={{ left: 0, top: 0, width: 360, height: 120 }} />
        </div>,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Cats' }));

      expect(onParentClick).not.toHaveBeenCalled();
    });

    it('says when a vote did not go through', async () => {
      pollMocks.vote.mockResolvedValue('failed');
      renderCard();

      fireEvent.click(screen.getByRole('button', { name: 'Cats' }));

      await vi.waitFor(() => expect(pollMocks.toast)
        .toHaveBeenCalledWith({ description: 'Your vote didn\'t go through. Try again.' }));
    });
  });

  describe('results', () => {
    it('shows the votes once the viewer voted, and lets them change their pick', () => {
      pollMocks.state.snapshot = { poll, results: { counts: { 0: 1, 1: 3 }, ownVoteId: '1' } };
      renderCard();

      const dogs = screen.getByRole('button', { name: 'Dogs, 75%' });
      expect(dogs.getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('button', { name: 'Cats, 25%' }).getAttribute('aria-pressed')).toBe('false');
    });

    it('marks a quiz\'s right answer and the viewer\'s wrong one, and takes no second answer', () => {
      pollMocks.state.snapshot = {
        poll: { ...poll, kind: 'quiz', answerId: '1' },
        results: { counts: { 0: 1, 1: 1 }, ownVoteId: '0' },
      };
      renderCard({ sticker: { ...sticker, kind: 'quiz' }, content: { ...content, kind: 'quiz' } });

      expect(screen.queryAllByRole('button')).toHaveLength(0);
      expect(screen.getByRole('img', { name: 'Cats, 50%, Wrong answer' })).toBeTruthy();
      expect(screen.getByRole('img', { name: 'Dogs, 50%, Right answer' })).toBeTruthy();
    });

    it('announces whether a quiz answer was right', async () => {
      pollMocks.state.snapshot = { poll: { ...poll, kind: 'quiz', answerId: '1' }, results: { counts: {} } };
      pollMocks.vote.mockResolvedValue('sent');
      const { container } = renderCard({ sticker: { ...sticker, kind: 'quiz' }, content: { ...content, kind: 'quiz' } });

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Dogs' }));
      });

      expect(container.querySelector('[aria-live]')?.textContent).toBe('Right answer');
    });

    it('shows the author the votes and their count, with nothing to vote on', () => {
      pollMocks.state = { ...pollMocks.state, viewerPubkey: AUTHOR, isAuthor: true };
      renderCard();

      expect(screen.queryAllByRole('button')).toHaveLength(0);
      expect(screen.getByRole('img', { name: 'Dogs, 75%' })).toBeTruthy();
      expect(screen.getByText('4 votes')).toBeTruthy();
    });
  });

  describe('slider', () => {
    const sliderPoll: Poll = {
      ...poll,
      kind: 'slider',
      question: 'How hot?',
      emoji: '🔥',
      options: Array.from({ length: 11 }, (_, step) => ({ id: `${step * 10}`, label: `${step * 10}` })),
    };
    const sliderSticker: VideoSticker = { ...sticker, kind: 'slider', label: 'How hot?\n🔥' };
    const sliderContent: PollStickerContent = { kind: 'slider', question: 'How hot?', answers: [], emoji: '🔥' };

    it('rates from the keyboard at the nearest step', () => {
      pollMocks.state.snapshot = { poll: sliderPoll, results: { counts: {} } };
      pollMocks.vote.mockResolvedValue('sent');
      renderCard({ sticker: sliderSticker, content: sliderContent });

      const slider = screen.getByRole('slider', { name: 'How hot?' });
      fireEvent.keyDown(slider, { key: 'End' });
      fireEvent.keyDown(slider, { key: 'ArrowRight' });

      expect(pollMocks.vote).toHaveBeenNthCalledWith(1, '100');
      expect(pollMocks.vote).toHaveBeenNthCalledWith(2, '10');
    });

    it('stands at the viewer\'s own rating', () => {
      pollMocks.state.snapshot = { poll: sliderPoll, results: { counts: { 70: 1 }, ownVoteId: '70' } };
      renderCard({ sticker: sliderSticker, content: sliderContent });

      expect(screen.getByRole('slider').getAttribute('aria-valuenow')).toBe('70');
    });
  });
});
