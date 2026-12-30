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
  const result = useSixAtSix(date);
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
  return <EditionPlayer key={date} edition={edition} items={items} />;
}

type Ready = Extract<ReturnType<typeof useSixAtSix>, { state: 'ready' }>;

function EditionPlayer({ edition, items }: Pick<Ready, 'edition' | 'items'>) {
  // Follow the clip, not its slot. A refetch can withdraw a clip or promote a
  // backup: the viewer keeps their place, a withdrawn current clip gives way to
  // the one now in its slot, and a finished set stays finished until replay.
  const [position, setPosition] = useState<{ id: string | null; index: number }>(
    () => ({ id: items[0].video.id, index: 0 }),
  );
  const found = position.id === null ? -1 : items.findIndex(item => item.video.id === position.id);
  const index = position.id === null ? items.length
    : found >= 0 ? found : Math.min(position.index, items.length);
  const setIndex = (next: number) => setPosition({ id: items[next]?.video.id ?? null, index: next });
  const [comments, setComments] = useState(false);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const url = 'https://divine.video/six/' + edition.date;
  const current = items[index];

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
            onOpenComments={() => setComments(true)}
            onCloseComments={() => setComments(false)}
            skipStatsFetch
            mode="auto-play"
            isPriority
            loopPlayback={comments}
            onEnded={() => { if (!comments) setIndex(index + 1); }}
          />
          <nav aria-label="Edition playback" className="flex items-center justify-between gap-2">
            <Button variant="outline" disabled={!index} onClick={() => setIndex(index - 1)}>
              <ArrowLeft aria-hidden /> Back
            </Button>
            <Button variant="link" asChild>
              <a href={'https://divine.video' + new URL(getVideoShareUrl(current.video, { eventId: current.video.id })).pathname}>Open clip</a>
            </Button>
            <Button onClick={() => setIndex(index + 1)}>
              {index + 1 === items.length ? 'Finish' : 'Next'} <ArrowRight aria-hidden />
            </Button>
          </nav>
        </>
      ) : (
        <div className="space-y-5 py-14 text-center">
          <h2 role="status" className="font-display text-2xl font-bold">That’s the whole set.</h2>
          <Button variant="sticker" onClick={() => setIndex(0)}>Watch again</Button>
          <Button variant="link" asChild><Link to="/discovery">Explore more</Link></Button>
        </div>
      )}
    </section>
  );
}
