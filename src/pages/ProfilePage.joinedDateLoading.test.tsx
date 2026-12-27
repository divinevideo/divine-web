// ABOUTME: Verifies ProfilePage keeps the joined-date skeleton visible while the REST profile is loading

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TestApp } from '@/test/TestApp';

const PUBKEY = 'a'.repeat(64);

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: undefined }),
}));

vi.mock('@/hooks/useFollowRelationship', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useFollowRelationship')>();
  return {
    ...actual,
    useFollowRelationship: () => ({ data: { isFollowing: false, contactListEvent: null }, isLoading: false }),
    useFollowUser: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useUnfollowUser: () => ({ mutateAsync: vi.fn(), isPending: false }),
  };
});

vi.mock('@/hooks/useFollowListSafetyCheck', () => ({
  useFollowListSafetyCheck: () => ({ data: { needsWarning: false } }),
}));

vi.mock('@/hooks/useVideoProvider', () => ({
  useVideoProvider: () => ({
    data: { pages: [], pageParams: [] },
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    fetchedCount: 0,
    dataSource: 'funnelcake' as const,
    apiUrl: 'https://api.divine.video',
  }),
}));

vi.mock('@/hooks/useFunnelcakeProfile', () => ({
  useFunnelcakeProfile: () => ({ data: undefined, isLoading: true }),
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({ data: { metadata: { name: 'classicviner' } }, isLoading: false }),
}));

vi.mock('@/hooks/useClassicVineArchiveStats', () => ({
  useClassicVineArchiveStats: () => ({ data: undefined, isLoading: false }),
}));

vi.mock('@/hooks/useNip05Validation', () => ({
  useNip05Validation: () => ({ isValid: false }),
}));

vi.mock('@/hooks/useResolveSubdomainPubkey', () => ({
  useResolveSubdomainPubkey: () => ({ pubkey: undefined, isLoading: false }),
}));

vi.mock('@/hooks/useNip05Pubkey', () => ({
  useNip05Pubkey: () => ({ data: undefined, isLoading: false }),
}));

vi.mock('@/hooks/useSubdomainUser', () => ({
  getSubdomainUser: () => null,
}));

vi.mock('@/components/PinnedVideosSection', () => ({ PinnedVideosSection: () => null }));
vi.mock('@/components/ProfileListsSection', () => ({ ProfileListsSection: () => null }));
vi.mock('@/components/VideoGrid', () => ({ VideoGrid: () => null }));
vi.mock('@/components/VideoFeed', () => ({ VideoFeed: () => null }));

import { ProfilePage } from './ProfilePage';

describe('ProfilePage joined date loading state', () => {
  it('shows the joined-date skeleton instead of fallback joined copy while Funnelcake profile is loading', () => {
    render(
      <TestApp>
        <ProfilePage pubkeyOverride={PUBKEY} />
      </TestApp>,
    );

    expect(screen.getByTestId('stat-skeleton-joined')).toBeInTheDocument();
    expect(screen.queryByText('profileHeader.recentlyJoined')).not.toBeInTheDocument();
  });
});
