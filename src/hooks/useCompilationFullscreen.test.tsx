import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { useCompilationFullscreen } from '@/hooks/useCompilationFullscreen';
import type { ParsedVideoData } from '@/types/video';

const fullscreen = vi.hoisted(() => ({
  setVideosForFullscreen: vi.fn(),
  updateVideos: vi.fn(),
  enterFullscreen: vi.fn(),
}));
vi.mock('@/contexts/FullscreenFeedContext', () => ({ useFullscreenFeed: () => fullscreen }));

it('finds the requested clip past a page that adds no visible videos', () => {
  const fetchNextPage = vi.fn();
  const first = { id: 'first' } as ParsedVideoData;
  const target = { id: 'target' } as ParsedVideoData;
  const { rerender } = renderHook(useCompilationFullscreen, {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={['/profile/alice/play#2']}>{children}</MemoryRouter>
    ),
    initialProps: { videos: [first], hasNextPage: true, fetchNextPage, pageProgress: 1 },
  });

  expect(fetchNextPage).toHaveBeenCalledTimes(1);
  rerender({ videos: [first], hasNextPage: true, fetchNextPage, pageProgress: 2 });
  expect(fetchNextPage).toHaveBeenCalledTimes(2);
  expect(fullscreen.enterFullscreen).not.toHaveBeenCalled();

  rerender({ videos: [first, target], hasNextPage: false, fetchNextPage, pageProgress: 3 });
  expect(fullscreen.enterFullscreen).toHaveBeenCalledWith([first, target], 1, undefined);
});

it.each([['original', 1], ['other', 0]] as const)('opens the checked slot without changing other anchors (%s)', (anchor, start) => {
  const videos = [{ id: 'other' }, { id: 'latest' }] as ParsedVideoData[];
  renderHook(() => useCompilationFullscreen({
    videos, replacement: { original: 'original', current: 'latest' },
  }), {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={['/video/original?play=compilation&event=' + anchor]}>{children}</MemoryRouter>
    ),
  });
  expect(fullscreen.enterFullscreen).toHaveBeenLastCalledWith(videos, start, undefined);
});
