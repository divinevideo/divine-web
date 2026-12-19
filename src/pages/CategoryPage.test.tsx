import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { CategoryPage } from './CategoryPage';
import type { SortMode } from '@/types/nostr';

vi.mock('@unhead/react', () => ({ useHead: vi.fn(), useSeoMeta: vi.fn() }));
vi.mock('@/components/SmartLink', () => ({ SmartLink: () => null }));
vi.mock('@/components/VideoFeed', () => ({
  VideoFeed: ({ category, sortMode }: { category: string; sortMode?: SortMode }) => (
    <p>{category} feed order: {sortMode ?? 'default'}</p>
  ),
}));

it.each([
  { link: 'a bare category link', query: '', sortLabel: 'Trending', feedSort: 'default' },
  { link: 'a Classic link', query: '?sort=classic', sortLabel: 'Classic', feedSort: 'classic' },
])('loads the category feed with the expected sort for $link', ({ query, sortLabel, feedSort }) => {
  render(
    <MemoryRouter initialEntries={[`/category/comedy${query}`]}>
      <Routes>
        <Route path="/category/:name" element={<CategoryPage />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(screen.getByRole('combobox')).toHaveTextContent(sortLabel);
  expect(screen.getByText(`comedy feed order: ${feedSort}`)).toBeInTheDocument();
});
