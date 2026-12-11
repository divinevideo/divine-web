import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const iconModuleLoaded = vi.fn();

vi.mock('@/lib/funnelcakeClient', () => ({
  fetchCategories: vi.fn(async () => [
    { name: 'music', video_count: 42 },
    { name: 'tiny', video_count: 1 },
    { name: 'street-food', video_count: 7 },
  ]),
}));

vi.mock('@/lib/constants/categories', () => {
  iconModuleLoaded();
  return { getCategoryConfig: () => ({ icon: () => null, label: 'x', emoji: 'x' }) };
});

import { useCategories } from './useCategories';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useCategories', () => {
  beforeEach(() => {
    iconModuleLoaded.mockClear();
  });

  it('returns labels and emoji without loading the category icon set', async () => {
    const { result } = renderHook(() => useCategories(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data?.map((c) => [c.name, c.config.label, c.config.emoji])).toEqual([
      ['music', 'Music', '\u{1F3B5}'],
      ['street-food', 'Street Food', '\u{1F3F7}️'],
    ]);
    expect(iconModuleLoaded).not.toHaveBeenCalled();
  });
});
