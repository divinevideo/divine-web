import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { HashtagPage } from '@/pages/HashtagPage';
import type { SortMode } from '@/types/nostr';

vi.mock('@unhead/react', () => ({ useHead: vi.fn(), useSeoMeta: vi.fn() }));
vi.mock('@/components/VideoFeed', () => ({
  VideoFeed: ({ sortMode }: { sortMode?: SortMode }) => <p>Feed order: {sortMode ?? 'recent'}</p>,
}));

it.each(['top', 'recent'])('reopens a compilation with the %s feed order from the shared URL', sort => {
  render(
    <MemoryRouter initialEntries={[`/hashtag/cats/play?sort=${sort}#2`]}>
      <Routes>
        <Route path="/hashtag/:tag/play" element={<HashtagPage />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(screen.getByText(`Feed order: ${sort}`)).toBeInTheDocument();
});
