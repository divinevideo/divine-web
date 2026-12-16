import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { FullscreenFeedProvider, useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import { useCompilationFullscreen } from '@/hooks/useCompilationFullscreen';
import type { ParsedVideoData } from '@/types/video';

const videos = [{ id: 'clip' } as ParsedVideoData];

function List({ load }: { load: () => void }) {
  useCompilationFullscreen({ videos, fetchNextPage: load, hasNextPage: true });
  return null;
}

function Profile({ list, load }: { list: boolean; load: () => void }) {
  useCompilationFullscreen({ videos, enabled: !list });
  const { hasMore, onLoadMore } = useFullscreenFeed();
  return (
    <>
      {list && <List load={load} />}
      <button disabled={!hasMore} onClick={onLoadMore}>Load more</button>
    </>
  );
}

it('keeps the cached list loader when the parent grid is disabled in the same render', () => {
  const load = vi.fn();
  const profile = (list: boolean) => (
    <MemoryRouter>
      <FullscreenFeedProvider>
        <Profile list={list} load={load} />
      </FullscreenFeedProvider>
    </MemoryRouter>
  );
  const { rerender } = render(profile(false));
  rerender(profile(true));
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(load).toHaveBeenCalledTimes(1);
});
