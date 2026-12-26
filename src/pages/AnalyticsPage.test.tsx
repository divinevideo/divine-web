import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AnalyticsPage from './AnalyticsPage';
import { buildAnalyticsData } from '@/lib/analyticsTransform';
import type { CreatorAnalyticsData } from '@/types/creatorAnalytics';
import type { FunnelcakeCreatorAnalyticsResponse } from '@/types/funnelcake';

const { mockUseCurrentUser, mockAnalyticsData } = vi.hoisted(() => ({
  mockUseCurrentUser: vi.fn((): { user?: { pubkey: string }; isAuthPending: boolean } => ({
    user: undefined,
    isAuthPending: true,
  })),
  mockAnalyticsData: { current: undefined as CreatorAnalyticsData | undefined },
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => mockUseCurrentUser(),
}));

vi.mock('@/hooks/useCreatorAnalytics', () => ({
  useCreatorAnalytics: () => ({
    data: mockAnalyticsData.current,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('@unhead/react', () => ({
  useSeoMeta: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

describe('AnalyticsPage', () => {
  beforeEach(() => {
    mockAnalyticsData.current = undefined;
    mockUseCurrentUser.mockReset();
    mockUseCurrentUser.mockReturnValue({
      user: undefined,
      isAuthPending: true,
    });
  });

  it('waits for a saved session to restore instead of redirecting home', () => {
    render(
      <MemoryRouter initialEntries={['/analytics']}>
        <Routes>
          <Route path="/" element={<div data-testid="home-page" />} />
          <Route path="/analytics" element={<AnalyticsPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('analytics-auth-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('home-page')).not.toBeInTheDocument();
  });

  it('shows unknown follower and per-post engagement counts as unavailable rather than zero', () => {
    mockUseCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) }, isAuthPending: false });
    const analytics: FunnelcakeCreatorAnalyticsResponse = {
      total_views: 900,
      total_loops: 0,
      total_watch_time: 0,
      unique_viewers: 0,
      period: '30d',
      pubkey: 'a'.repeat(64),
      window: '30d',
      summary: {
        video_count: 1,
        views: 900,
        unique_viewers: 0,
        reactions: 42,
        comments: 7,
        reposts: 3,
        has_view_data: true,
      },
      timeseries: { daily_views: [], daily_interactions: [], daily_follows: [] },
      top_posts: [{ id: 'only-post', views: 95 }],
    };
    // Neither the profile nor the top-post metadata could be fetched
    mockAnalyticsData.current = buildAnalyticsData(analytics, [], null);

    render(
      <MemoryRouter initialEntries={['/analytics']}>
        <Routes>
          <Route path="/analytics" element={<AnalyticsPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText('42')).toBeInTheDocument();
    const followersCard = screen.getByText('analyticsPage.followers').parentElement!;
    expect(followersCard).toHaveTextContent('--');
    const row = screen.getByRole('link', { name: /Untitled/ });
    expect(row).toHaveTextContent('95');
    expect(row).not.toHaveTextContent('0');
  });
});
