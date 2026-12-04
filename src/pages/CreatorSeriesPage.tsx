// ABOUTME: Public page for every series one creator made, the browser side of /series/:pubkey
// ABOUTME: The mobile app claims the same address, so a shared series link opens the app when installed

import { ArrowLeft, FilmStrip } from '@phosphor-icons/react';
import { Link, useParams } from 'react-router-dom';
import { ProfileListCard } from '@/components/ProfileListCard';
import { SectionHeader } from '@/components/brand/SectionHeader';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useVideoLists } from '@/hooks/useVideoLists';
import { buildProfilePath } from '@/lib/eventRouting';
import { toDiscoverableSeries } from '@/lib/profileLists';
import { decodeCreatorPubkey, selectCreatorSeries } from '@/lib/series';

function SeriesLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="container mx-auto max-w-3xl px-4 py-16 text-center">
      <SectionHeader className="text-2xl">Series did not load.</SectionHeader>
      <p className="mt-3 text-muted-foreground">
        Relay trouble got in the way. Try again?
      </p>
      <Button className="mt-6" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function SeriesGallery({ pubkey }: { pubkey: string }) {
  const query = useVideoLists(pubkey);
  const series = selectCreatorSeries(query.data ?? [], pubkey).map(toDiscoverableSeries);

  if (query.isError && series.length === 0) {
    return <SeriesLoadError onRetry={() => void query.refetch()} />;
  }

  return (
    <div className="container mx-auto max-w-5xl px-4 py-8">
      <Link
        to={buildProfilePath(pubkey)}
        className="mb-5 inline-flex items-center gap-2 text-sm font-semibold text-foreground hover:underline"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to profile
      </Link>
      <div className="mb-7 flex items-center gap-3">
        <FilmStrip className="h-8 w-8 text-primary" aria-hidden="true" />
        <div>
          <SectionHeader className="text-3xl">Series</SectionHeader>
          <p className="text-muted-foreground">Stories told one loop at a time.</p>
        </div>
      </div>
      {query.isPending && series.length === 0 ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-32 rounded-[22px]" />
          ))}
        </div>
      ) : series.length === 0 ? (
        <div className="rounded-2xl border border-dashed p-10 text-center text-muted-foreground">
          No series here yet.
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {series.map((list) => <ProfileListCard key={list.key} list={list} />)}
        </div>
      )}
    </div>
  );
}

export default function CreatorSeriesPage() {
  const { pubkey: identifier } = useParams<{ pubkey: string }>();
  const pubkey = decodeCreatorPubkey(identifier);

  if (!pubkey) {
    return (
      <div className="container mx-auto max-w-3xl px-4 py-16 text-center">
        <SectionHeader className="text-2xl">That series link is not valid.</SectionHeader>
      </div>
    );
  }

  return <SeriesGallery pubkey={pubkey} />;
}
