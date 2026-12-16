// ABOUTME: A poll, quiz or slider sticker drawn again over the one burned into a playing video
// ABOUTME: Its answers or slider take the viewer's vote, and the votes show once they voted

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, RefObject, SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, X } from '@phosphor-icons/react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { usePollSticker } from '@/hooks/usePollSticker';
import { useToast } from '@/hooks/useToast';
import { hasSeenPollVotesPublicNote, markPollVotesPublicNoteSeen } from '@/lib/pollVoteNote';
import { cn } from '@/lib/utils';
import {
  ownSliderValue,
  pollOptionIndex,
  pollShares,
  pollVoteTotal,
  sliderAverage,
  sliderOptionAt,
  MAX_SLIDER_VALUE,
  type PollStickerContent,
} from '@/lib/polls';
import type { Rect } from '@/lib/videoStickerLayout';
import type { VideoSticker } from '@/types/video';

/**
 * The card's measures, in the units the app lays it out in before it scales
 * it to the sticker's area; see divine-mobile's `poll_sticker_card.dart`.
 */
export const POLL_CARD_CONTENT_WIDTH = 640;
const POLL_CARD_PADDING = 40;
const POLL_CARD_WIDTH = POLL_CARD_CONTENT_WIDTH + 2 * POLL_CARD_PADDING;
const POLL_CARD_RADIUS = 56;
const ROW_HEIGHT = 116;
const THUMB_SIZE = 100;
const BAR_HEIGHT = 28;
const AVERAGE_MARK_SIZE = 44;
/** How far a slider's emoji travels from one end of its bar to the other. */
const SLIDER_TRAVEL = POLL_CARD_CONTENT_WIDTH - THUMB_SIZE;

const INK = '#07241B';
const GREEN = '#27C58B';
const LIGHT_GREEN = '#D0FBCB';
const WRONG = 'rgba(244, 67, 54, 0.35)';
const EMPTY_ANSWER = 'rgba(7, 36, 27, 0.06)';
const EMPTY_BAR = 'rgba(7, 36, 27, 0.08)';

const GROW = 'transition-[width,left] duration-[600ms] ease-out motion-reduce:transition-none';

interface PollStickerCardProps {
  sticker: VideoSticker;
  content: PollStickerContent;
  /** The video's author, who published the poll. */
  videoPubkey: string;
  /** The sticker's area relative to the overlay's clip, before it is turned. */
  box: Rect;
}

/**
 * A solid copy of the card in the frames, filling the sticker's area and
 * turned with it, so it hides the card beneath. Only the answers or a
 * slider's emoji take the pointer; a click anywhere else reaches the player.
 */
export function PollStickerCard({ sticker, content, videoPubkey, box }: PollStickerCardProps) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const { snapshot, viewerPubkey, isAuthor, vote } = usePollSticker({
    pollId: sticker.target,
    authorPubkey: videoPubkey,
    content,
  });
  const [announcement, setAnnouncement] = useState('');
  /** The answer a first vote picked while the viewer reads that votes are public. */
  const [pendingVote, setPendingVote] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const scale = useFittedScale(contentRef, box);

  const poll = snapshot?.poll;
  const results = snapshot?.results;
  const hasVoted = results?.ownVoteId !== undefined;
  const showsResults = !!poll && !!results && (hasVoted || isAuthor);
  const takesVotes = !!poll && !isAuthor && !(poll.kind === 'quiz' && hasVoted);

  const percent = useMemo(
    () => new Intl.NumberFormat(i18n.language, { style: 'percent' }),
    [i18n.language],
  );

  const sendVote = useCallback(async (optionId: string) => {
    const outcome = await vote(optionId);
    if (outcome === 'failed') {
      toast({ description: t('videoStickers.pollVoteFailed') });
      return;
    }
    if (outcome === 'sent' && poll?.kind === 'quiz') {
      setAnnouncement(t(optionId === poll.answerId ? 'videoStickers.quizRightAnswer' : 'videoStickers.quizWrongAnswer'));
    }
  }, [vote, poll, toast, t]);

  const castVote = useCallback((optionId: string) => {
    if (!viewerPubkey) {
      toast({ description: t('videoStickers.pollSignInToVote') });
      return;
    }
    if (results?.ownVoteId === optionId) return;
    // A vote is public and stays on the relays, so the viewer learns that
    // before their first one goes out, not after.
    if (!hasSeenPollVotesPublicNote()) {
      setPendingVote(optionId);
      return;
    }
    void sendVote(optionId);
  }, [viewerPubkey, results, sendVote, toast, t]);

  const confirmPendingVote = useCallback(() => {
    if (pendingVote === null) return;
    markPollVotesPublicNoteSeen();
    setPendingVote(null);
    void sendVote(pendingVote);
  }, [pendingVote, sendVote]);

  const radius = box.width * (POLL_CARD_RADIUS / POLL_CARD_WIDTH);
  return (
    <div
      role="group"
      aria-label={content.question}
      data-video-sticker={sticker.kind}
      className="pointer-events-none absolute"
      style={{
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        transform: sticker.rotationDegrees ? `rotate(${sticker.rotationDegrees}deg)` : undefined,
      }}
    >
      <div className="absolute inset-0 bg-white" style={{ borderRadius: radius }} />
      <div
        ref={contentRef}
        className="absolute left-1/2 top-1/2 flex flex-col font-display font-extrabold"
        style={{
          width: POLL_CARD_WIDTH,
          padding: POLL_CARD_PADDING,
          gap: 16,
          color: INK,
          lineHeight: 1.15,
          transform: `translate(-50%, -50%) scale(${scale})`,
          visibility: scale > 0 ? undefined : 'hidden',
        }}
      >
        <p className="m-0 line-clamp-2 break-words text-center" style={{ fontSize: 54, paddingBottom: 12 }}>
          {content.question}
        </p>
        {content.kind === 'slider' ? (
          <SliderScale
            question={content.question}
            emoji={content.emoji ?? ''}
            ownValue={pendingVote !== null
              ? Number(pendingVote) / MAX_SLIDER_VALUE
              : poll && results ? ownSliderValue(poll, results) : undefined}
            average={showsResults && poll && results ? sliderAverage(poll, results) : undefined}
            rotationDegrees={sticker.rotationDegrees}
            scale={scale}
            onRate={takesVotes ? (value) => castVote(sliderOptionAt(value)) : undefined}
          />
        ) : (
          content.answers.map((answer, index) => {
            const option = poll?.options[index];
            const share = showsResults && poll && results ? pollShares(poll, results)[index] : undefined;
            const ownIndex = poll && results ? pollOptionIndex(poll, results.ownVoteId) : undefined;
            const rightIndex = showsResults && poll ? pollOptionIndex(poll, poll.answerId) : undefined;
            const isOwn = showsResults && ownIndex === index;
            const isRight = rightIndex === index;
            const isWrong = rightIndex !== undefined && isOwn && !isRight;
            const outcome = isRight
              ? t('videoStickers.quizRightAnswer')
              : isWrong ? t('videoStickers.quizWrongAnswer') : undefined;
            const shareText = share === undefined ? undefined : percent.format(share);
            return (
              <Answer
                key={index}
                text={answer}
                share={share}
                shareText={shareText}
                fill={isWrong ? WRONG : isRight || isOwn ? GREEN : LIGHT_GREEN}
                mark={isRight ? 'right' : isWrong ? 'wrong' : undefined}
                label={[answer, shareText, outcome].filter(Boolean).join(', ')}
                isOwn={isOwn}
                onVote={takesVotes && option ? () => castVote(option.id) : undefined}
              />
            );
          })
        )}
      </div>
      {showsResults && isAuthor && results && (
        <div className="absolute left-1/2 top-full mt-2 -translate-x-1/2 whitespace-nowrap rounded-xl bg-black/55 px-2.5 py-1 text-xs font-semibold text-white">
          {t('videoStickers.pollVoteCount', { count: pollVoteTotal(results) })}
        </div>
      )}
      <span className="sr-only" aria-live="polite">{announcement}</span>
      <PublicVoteNote
        open={pendingVote !== null}
        onVote={confirmPendingVote}
        onCancel={() => setPendingVote(null)}
      />
    </div>
  );
}

/**
 * The note renders in a portal, but React still bubbles its events through the
 * card to the player, which plays or pauses on a click, and to the fullscreen
 * feed, which leaves on Escape. They stop here.
 */
function keepFromPlayer(event: SyntheticEvent) {
  event.stopPropagation();
}

interface PublicVoteNoteProps {
  open: boolean;
  onVote: () => void;
  onCancel: () => void;
}

/** Before a first vote: votes are public, so the viewer sends it or leaves it. */
function PublicVoteNote({ open, onVote, onCancel }: PublicVoteNoteProps) {
  const { t } = useTranslation();
  return (
    <div
      className="contents"
      onClick={keepFromPlayer}
      onDoubleClick={keepFromPlayer}
      onTouchStart={keepFromPlayer}
      onTouchMove={keepFromPlayer}
      onTouchEnd={keepFromPlayer}
      onKeyDown={keepFromPlayer}
    >
      <AlertDialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onCancel(); }}>
        <AlertDialogContent className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('videoStickers.pollPublicNoteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('videoStickers.pollPublicNoteBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('videoStickers.pollPublicNoteCancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={onVote}>{t('videoStickers.pollPublicNoteVote')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * The scale that fits the card's content, laid out `POLL_CARD_WIDTH` wide,
 * inside `box` as the app's `FittedBox` does; 0 until it is measured.
 */
function useFittedScale(contentRef: RefObject<HTMLDivElement>, box: Rect): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element) return;
    const measure = () => setHeight(element.offsetHeight);
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [contentRef]);
  if (height <= 0 || box.width <= 0 || box.height <= 0) return 0;
  return Math.min(box.width / POLL_CARD_WIDTH, box.height / height);
}

/** `value` once the card has drawn it as nothing, so a share grows in each time it shows. */
function useGrownIn(value: number | undefined): number | undefined {
  const [shown, setShown] = useState(false);
  const hasValue = value !== undefined;
  useEffect(() => {
    if (!hasValue) {
      setShown(false);
      return;
    }
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [hasValue]);
  if (value === undefined) return undefined;
  return shown ? value : 0;
}

/** Keeps a click on the card's own controls from pausing the video or liking it. */
function stopPlayer(event: MouseEvent) {
  event.stopPropagation();
}

interface AnswerProps {
  text: string;
  share?: number;
  shareText?: string;
  fill: string;
  mark?: 'right' | 'wrong';
  label: string;
  isOwn: boolean;
  onVote?: () => void;
}

/** One answer, a pill, with its share of the votes filled in from the start once they show. */
function Answer({ text, share, shareText, fill, mark, label, isOwn, onVote }: AnswerProps) {
  const grown = useGrownIn(share);
  const pill = (
    <>
      <span className="absolute inset-0" style={{ background: EMPTY_ANSWER }} />
      {grown !== undefined && (
        <span
          className={cn('absolute inset-y-0 left-0', GROW)}
          style={{ width: `${Math.min(Math.max(grown, 0), 1) * 100}%`, background: fill }}
        />
      )}
      <span className="relative flex h-full items-center" style={{ padding: '0 40px', gap: 16 }}>
        <span className="min-w-0 flex-1 truncate text-left" style={{ fontSize: 44 }}>{text}</span>
        {mark && (mark === 'right'
          ? <Check size={48} weight="bold" aria-hidden />
          : <X size={48} weight="bold" aria-hidden />)}
        {shareText && <span className="tabular-nums" style={{ fontSize: 42 }}>{shareText}</span>}
      </span>
    </>
  );
  const style: CSSProperties = { height: ROW_HEIGHT, borderRadius: ROW_HEIGHT / 2 };
  if (!onVote) {
    return (
      <div
        className="relative overflow-hidden"
        style={style}
        role={shareText ? 'img' : undefined}
        aria-label={shareText ? label : undefined}
      >
        {pill}
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={isOwn}
      className={cn(
        'pointer-events-auto relative block w-full cursor-pointer touch-manipulation overflow-hidden border-0 p-0 font-[inherit] text-[inherit]',
        'focus:outline-none focus-visible:ring-[8px] focus-visible:ring-brand-green',
      )}
      style={style}
      onClick={(event) => {
        stopPlayer(event);
        onVote();
      }}
      onDoubleClick={stopPlayer}
    >
      {pill}
    </button>
  );
}

interface SliderScaleProps {
  question: string;
  emoji: string;
  /** Where the viewer's own vote stands, from 0 to 1. */
  ownValue?: number;
  /** Where everyone put it on average, from 0 to 1, once the votes show. */
  average?: number;
  rotationDegrees: number;
  /** How the card's content is scaled to the sticker. */
  scale: number;
  /** Rates at a point from 0 to 1; without, the emoji does not move. */
  onRate?: (value: number) => void;
}

/** How far a key moves a slider's emoji. */
const SLIDER_KEY_STEP = 0.1;

/**
 * A slider's bar with its emoji on it, which the viewer drags along, and once
 * the votes show, where everyone put it on average. Left to right in every
 * language, as it is in the frames.
 */
function SliderScale({ question, emoji, ownValue, average, rotationDegrees, scale, onRate }: SliderScaleProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const grownAverage = useGrownIn(average);
  const value = dragValue ?? ownValue ?? 0;

  /** The point on the bar from 0 to 1 under a pointer, however the card is scaled and turned. */
  const valueAt = (clientX: number, clientY: number): number => {
    const track = trackRef.current;
    if (!track || scale <= 0) return value;
    const rect = track.getBoundingClientRect();
    const angle = (rotationDegrees * Math.PI) / 180;
    const along = (clientX - (rect.left + rect.width / 2)) * Math.cos(angle)
      + (clientY - (rect.top + rect.height / 2)) * Math.sin(angle);
    const x = along / scale + POLL_CARD_CONTENT_WIDTH / 2;
    return Math.min(Math.max((x - THUMB_SIZE / 2) / SLIDER_TRAVEL, 0), 1);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragValue(valueAt(event.clientX, event.clientY));
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dragValue === null) return;
    setDragValue(valueAt(event.clientX, event.clientY));
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (dragValue === null) return;
    const end = valueAt(event.clientX, event.clientY);
    setDragValue(null);
    onRate?.(end);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = (() => {
      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowUp':
          return value + SLIDER_KEY_STEP;
        case 'ArrowLeft':
        case 'ArrowDown':
          return value - SLIDER_KEY_STEP;
        case 'Home':
          return 0;
        case 'End':
          return 1;
        default:
          return null;
      }
    })();
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    onRate?.(Math.min(Math.max(next, 0), 1));
  };

  const thumb = <span style={{ fontSize: 84, lineHeight: 1 }}>{emoji}</span>;
  return (
    <div ref={trackRef} dir="ltr" className="relative" style={{ height: THUMB_SIZE }}>
      <div
        className="absolute overflow-hidden"
        style={{
          left: THUMB_SIZE / 2,
          right: THUMB_SIZE / 2,
          top: (THUMB_SIZE - BAR_HEIGHT) / 2,
          height: BAR_HEIGHT,
          borderRadius: BAR_HEIGHT / 2,
          background: EMPTY_BAR,
        }}
      >
        {grownAverage !== undefined && (
          <span
            className={cn('absolute inset-y-0 left-0', GROW)}
            style={{ width: `${grownAverage * 100}%`, background: GREEN }}
          />
        )}
      </div>
      {grownAverage !== undefined && (
        <span
          className={cn('absolute rounded-full bg-white', GROW)}
          style={{
            left: grownAverage * SLIDER_TRAVEL + (THUMB_SIZE - AVERAGE_MARK_SIZE) / 2,
            top: (THUMB_SIZE - AVERAGE_MARK_SIZE) / 2,
            width: AVERAGE_MARK_SIZE,
            height: AVERAGE_MARK_SIZE,
            border: `8px solid ${GREEN}`,
          }}
        />
      )}
      {onRate ? (
        <div
          role="slider"
          tabIndex={0}
          aria-label={question}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(value * 100)}
          className="pointer-events-auto absolute flex cursor-grab touch-none items-center justify-center rounded-full focus:outline-none focus-visible:ring-[8px] focus-visible:ring-brand-green active:cursor-grabbing"
          style={{ left: value * SLIDER_TRAVEL, top: 0, width: THUMB_SIZE, height: THUMB_SIZE }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setDragValue(null)}
          onClick={stopPlayer}
          onDoubleClick={stopPlayer}
          onKeyDown={onKeyDown}
        >
          {thumb}
        </div>
      ) : (
        <span
          aria-hidden
          className="absolute flex items-center justify-center"
          style={{ left: value * SLIDER_TRAVEL, top: 0, width: THUMB_SIZE, height: THUMB_SIZE }}
        >
          {thumb}
        </span>
      )}
    </div>
  );
}
