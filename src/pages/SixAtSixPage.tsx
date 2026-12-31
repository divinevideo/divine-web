import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, LinkSimple } from '@phosphor-icons/react';

import { VideoCardWithMetrics } from '@/components/VideoCardWithMetrics';
import { Button } from '@/components/ui/button';
import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useSixAtSix } from '@/hooks/useSixAtSix';
import { getVideoShareUrl } from '@/lib/shareUtils';

export default function SixAtSixPage() {
  const { date = '' } = useParams();
  return <EditionView key={date} date={date} />;
}

type Ready = Extract<ReturnType<typeof useSixAtSix>, { state: 'ready' }>;
type PlaybackPosition = { ids: string[]; index: number };

// Refreshes can remove several clips at once, including an entire pair.
// Keep the first surviving clip in the queue, then try newly promoted backups.
// Remember the new queue so later withdrawals cannot revive a finished set.
function nextPosition(
  previous: PlaybackPosition | null,
  ids: string[],
  backups: Ready['edition']['backups'],
): PlaybackPosition {
  if (!previous) return { ids, index: 0 };
  if (ids.length === previous.ids.length && ids.every((id, i) => id === previous.ids[i])) {
    return previous;
  }
  const remaining = previous.ids.slice(previous.index);
  const next = remaining.find(id => ids.includes(id))
    ?? (remaining.length ? ids.find(id => !previous.ids.includes(id)
      && backups.some(backup => backup.id === id)) : undefined);
  return { ids, index: next ? ids.indexOf(next) : ids.length };
}

function EditionView({ date }: { date: string }) {
  const result = useSixAtSix(date);
  const [position, setPosition] = useState<PlaybackPosition | null>(null);
  usePageContentReady(result.state === 'loading' ? null : result.state === 'ready' ? 'ready' : 'empty');

  if (result.state !== 'ready') {
    return (
      <p className="mx-auto max-w-lg p-8 text-center" role="status">
        {result.state === 'upcoming' ? 'This edition opens at 6 pm local time.'
          : result.state === 'loading' ? 'Checking today’s picks…'
          : 'This edition is unavailable.'}
      </p>
    );
  }

  const { edition, items } = result;
  const ids = items.map(item => item.video.id);
  const resolved = nextPosition(position, ids, edition.backups);
  if (resolved !== position) setPosition(resolved);

  return (
    <EditionPlayer
      edition={edition}
      items={items}
      index={resolved.index}
      onIndexChange={index => setPosition({ ids, index })}
    />
  );
}

function EditionPlayer({
  edition,
  items,
  index,
  onIndexChange,
}: Pick<Ready, 'edition' | 'items'> & { index: number; onIndexChange: (index: number) => void }) {
  const [commentsFor, setCommentsFor] = useState<string | null>(null);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const url = 'https://divine.video/six/' + edition.date;
  const current = items[index];
  const comments = !!current && commentsFor === current.video.id;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  }

  return (
    <section className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-6">
      <header className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm text-muted-foreground">Preview · {edition.date}</p>
          <h1 className="font-display text-3xl font-extrabold">{edition.friday ? 'The Friday Six' : 'Six at Six'}</h1>
        </div>
        <Button variant="outline" onClick={copyLink}>
          {copy === 'copied' ? <Check aria-hidden /> : <LinkSimple aria-hidden />}
          {copy === 'copied' ? 'Link copied' : 'Copy edition link'}
        </Button>
      </header>
      {copy === 'failed' && <p role="status" className="break-all">Copy this link manually: {url}</p>}
      {current ? (
        <>
          <div aria-live="polite" className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-brand-green px-3 py-1 font-bold text-brand-dark-green">
              {index + 1} of {items.length}
            </span>
            <span className="break-words">
              {current.pick.kind === 'anniversary' && 'On this day in ' + current.pick.originalDate.slice(0, 4) + ' · '}
              {current.pick.kind === 'then' && 'Then · '}
              {current.pick.kind === 'now' && 'Now · '}
              {current.pick.credit}
            </span>
          </div>
          <VideoCardWithMetrics
            key={current.video.id}
            video={current.video}
            index={index}
            showComments={comments}
            onOpenComments={() => setCommentsFor(current.video.id)}
            onCloseComments={() => setCommentsFor(null)}
            skipStatsFetch
            mode="auto-play"
            isPriority
            loopPlayback={comments}
            onEnded={() => { if (!comments) onIndexChange(index + 1); }}
          />
          <nav aria-label="Edition playback" className="flex items-center justify-between gap-2">
            <Button variant="outline" disabled={!index} onClick={() => onIndexChange(index - 1)}>
              <ArrowLeft aria-hidden /> Back
            </Button>
            <Button variant="link" asChild>
              <a href={'https://divine.video' + new URL(getVideoShareUrl(current.video, { eventId: current.video.id })).pathname}>Open clip</a>
            </Button>
            <Button onClick={() => onIndexChange(index + 1)}>
              {index + 1 === items.length ? 'Finish' : 'Next'} <ArrowRight aria-hidden />
            </Button>
          </nav>
        </>
      ) : (
        <div className="space-y-5 py-14 text-center">
          <h2 role="status" className="font-display text-2xl font-bold">That’s the whole set.</h2>
          <Button variant="sticker" onClick={() => onIndexChange(0)}>Watch again</Button>
          <Button variant="link" asChild><Link to="/discovery">Explore more</Link></Button>
        </div>
      )}
    </section>
  );
}
