// ABOUTME: Checks that the open fullscreen's series context follows the page feeding it videos
// ABOUTME: A page without a series must clear the series strip left by the series page

import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';

import { FullscreenFeedProvider, useFullscreenFeed, type FullscreenSeriesContext } from '@/contexts/FullscreenFeedContext';
import { useCompilationFullscreen } from '@/hooks/useCompilationFullscreen';
import type { VideoList } from '@/lib/parseVideoListFromEvent';
import type { ParsedVideoData } from '@/types/video';

const episodes = [{ id: 'episode-1' } as ParsedVideoData];
const profileVideos = [{ id: 'profile-1' } as ParsedVideoData];
const seriesContext: FullscreenSeriesContext = {
  series: { id: 'show', name: 'Show' } as VideoList,
  seriesCoordinate: `30005:${'a'.repeat(64)}:show`,
};

let enter: ((videos: ParsedVideoData[], start: number, series?: FullscreenSeriesContext) => void) | undefined;

function Probe() {
  const { state, enterFullscreen } = useFullscreenFeed();
  enter = enterFullscreen;
  return (
    <output>
      {state.videos.map((video) => video.id).join(',')}|{state.seriesContext?.seriesCoordinate ?? 'no series'}
    </output>
  );
}

function SeriesPage() {
  useCompilationFullscreen({ videos: episodes, seriesContext });
  return null;
}

function ProfilePage() {
  useCompilationFullscreen({ videos: profileVideos });
  return null;
}

it('drops the series strip when a page without a series takes over the open fullscreen', () => {
  const app = (page: 'series' | 'profile') => (
    <MemoryRouter>
      <FullscreenFeedProvider>
        <Probe />
        {page === 'series' ? <SeriesPage /> : <ProfilePage />}
      </FullscreenFeedProvider>
    </MemoryRouter>
  );
  const { rerender } = render(app('series'));
  act(() => enter?.([...episodes], 0, seriesContext));
  expect(screen.getByRole('status')).toHaveTextContent(`episode-1|${seriesContext.seriesCoordinate}`);

  rerender(app('profile'));

  expect(screen.getByRole('status')).toHaveTextContent('profile-1|no series');
});
