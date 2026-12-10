// ABOUTME: Verifies ProfilePage follow error logging avoids console.error noise for expected guard errors

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TestApp } from '@/test/TestApp';
import { ContactListUnavailableError, FollowRaceError } from '@/hooks/useFollowRelationship';

const PUBKEY = 'a'.repeat(64);
const CURRENT_USER_PUBKEY = 'b'.repeat(64);

const mocks = vi.hoisted(() => ({
  followUser: vi.fn(),
  unfollowUser: vi.fn(),
  toast: vi.fn(),
  debugLog: vi.fn(),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: CURRENT_USER_PUBKEY } }),
}));

vi.mock('@/hooks/useFollowRelationship', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useFollowRelationship')>();
  return {
    ...actual,
    useFollowRelationship: () => ({ data: { isFollowing: false, contactListEvent: null }, isLoading: false }),
    useFollowUser: () => ({ mutateAsync: mocks.followUser, isPending: false }),
    useUnfollowUser: () => ({ mutateAsync: mocks.unfollowUser, isPending: false }),
  };
});

vi.mock('@/hooks/useFollowListSafetyCheck', () => ({
  useFollowListSafetyCheck: () => ({ data: { needsWarning: false } }),
}));

vi.mock('@/hooks/useToast', () => ({
  toast: mocks.toast,
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@/lib/debug', () => ({
  debugLog: mocks.debugLog,
  debugWarn: vi.fn(),
  debugError: vi.fn(),
  verboseLog: vi.fn(),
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
  useFunnelcakeProfile: () => ({ data: { video_count: 0, name: 'tester' }, isLoading: false }),
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({ data: { metadata: { name: 'tester' } }, isLoading: false }),
}));

vi.mock('@/hooks/useProfileJoinedDate', () => ({
  useProfileJoinedDate: () => ({ data: null, isLoading: false }),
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

vi.mock('@/components/ProfileHeader', () => ({
  ProfileHeader: ({ onFollowToggle }: { onFollowToggle: (shouldFollow: boolean) => void }) => (
    <button onClick={() => onFollowToggle(true)}>follow-action</button>
  ),
}));

vi.mock('@/components/PinnedVideosSection', () => ({ PinnedVideosSection: () => null }));
vi.mock('@/components/ProfileListsSection', () => ({ ProfileListsSection: () => null }));
vi.mock('@/components/VideoGrid', () => ({ VideoGrid: () => null }));
vi.mock('@/components/VideoFeed', () => ({ VideoFeed: () => null }));

import { ProfilePage } from './ProfilePage';

describe('ProfilePage follow error logging', () => {
  beforeEach(() => {
    mocks.followUser.mockReset();
    mocks.unfollowUser.mockReset();
    mocks.toast.mockReset();
    mocks.debugLog.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs FollowRaceError via debugLog without console.error or toast', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const raceError = new FollowRaceError();
    mocks.followUser.mockRejectedValueOnce(raceError);

    render(
      <TestApp>
        <ProfilePage pubkeyOverride={PUBKEY} />
      </TestApp>,
    );

    fireEvent.click(screen.getByText('follow-action'));

    await waitFor(() => expect(mocks.followUser).toHaveBeenCalledTimes(1));
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.debugLog).toHaveBeenCalledWith(
      '[ProfilePage] Handled follow status guard error:',
      raceError,
    );
  });

  it('logs ContactListUnavailableError via debugLog without console.error while still showing toast', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unavailableError = new ContactListUnavailableError();
    mocks.followUser.mockRejectedValueOnce(unavailableError);

    render(
      <TestApp>
        <ProfilePage pubkeyOverride={PUBKEY} />
      </TestApp>,
    );

    fireEvent.click(screen.getByText('follow-action'));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(mocks.debugLog).toHaveBeenCalledWith(
      '[ProfilePage] Handled follow status guard error:',
      unavailableError,
    );
  });

  it('logs unexpected follow errors via console.error and shows toast', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unexpectedError = new Error('Relay publish rejected');
    mocks.followUser.mockRejectedValueOnce(unexpectedError);

    render(
      <TestApp>
        <ProfilePage pubkeyOverride={PUBKEY} />
      </TestApp>,
    );

    fireEvent.click(screen.getByText('follow-action'));

    await waitFor(() => expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Failed to update follow status:',
      unexpectedError,
    ));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  });
});
