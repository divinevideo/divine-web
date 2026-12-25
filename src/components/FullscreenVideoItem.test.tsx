import { markAgeRestricted } from '@/hooks/useAgeRestrictedPreference';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVideoPrefetch } from '@/hooks/useVideoPrefetch';
import { resetVideoPreloader } from '@/lib/videoPreloader';
import type { ParsedVideoData } from '@/types/video';
import { FullscreenVideoItem } from './FullscreenVideoItem';

const playbackMocks = vi.hoisted(() => ({
  setActiveVideo: vi.fn(),
  setUserPaused: vi.fn(),
  setGlobalMuted: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  useCurrentUser: vi.fn(() => ({ user: null as { pubkey: string } | null })),
  useAdultVerification: vi.fn(() => ({ isVerified: false })),
}));

vi.mock('@/hooks/useAdultVerification', () => ({
  useAdultVerification: () => authMocks.useAdultVerification(),
}));

vi.mock('@/components/AgeVerificationOverlay', () => ({
  AgeVerificationOverlay: ({ thumbnailUrl }: { thumbnailUrl?: string }) => <div data-testid="age-verification-overlay" data-src={thumbnailUrl} />,
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => authMocks.useCurrentUser(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/hooks/useVideoPlayback', () => ({
  useVideoPlayback: () => ({
    activeVideoId: 'fs:video-1',
    userPausedVideoId: null,
    setActiveVideo: playbackMocks.setActiveVideo,
    setUserPaused: playbackMocks.setUserPaused,
    globalMuted: true,
    setGlobalMuted: playbackMocks.setGlobalMuted,
  }),
}));

vi.mock('@/hooks/useAuthor', () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock('@/lib/generateProfile', () => ({
  enhanceAuthorData: () => ({ metadata: {} }),
}));
vi.mock('@/hooks/useVideoReactions', () => ({ useVideoReactions: () => ({ data: undefined }) }));
vi.mock('@/hooks/useVideoLists', () => ({ useVideosInLists: () => ({ data: undefined }) }));
vi.mock('@/hooks/useModeration', () => ({ useMuteItem: () => ({ mutateAsync: vi.fn() }) }));
vi.mock('@/hooks/useDeleteVideo', () => ({
  useDeleteVideo: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useIsOwnVideo', () => ({
  useIsOwnVideo: (video?: ParsedVideoData) =>
    authMocks.useCurrentUser().user?.pubkey === video?.pubkey,
}));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useBadges', () => ({ useBadges: () => ({ data: undefined }) }));
vi.mock('@/hooks/useBandwidthTier', () => ({ useBandwidthTier: () => 'high' }));
vi.mock('@/lib/bandwidthTracker', () => ({ getOptimalVideoUrl: (url: string) => url }));
vi.mock('@/hooks/useSubtitles', () => ({ useSubtitles: () => ({ cues: [], hasSubtitles: false }) }));
vi.mock('@/hooks/useValidatedProfileLinkPath', () => ({
  useValidatedProfileLinkPath: () => '/profile/test',
}));

// Forward the ref to the <video> so the component can target its own element,
// exactly as the real VideoPlayer does via setRefs.
vi.mock('@/components/VideoPlayer', () => ({
  VideoPlayer: forwardRef<HTMLVideoElement, {
    videoId: string; videoData: ParsedVideoData; refusedPlaybackUrl?: string; onError?: () => void; onAuthRequired?: (url: string) => void; onRetryVisibleChange?: (visible: boolean) => void;
  }>(({ videoId, videoData, refusedPlaybackUrl, onError, onAuthRequired, onRetryVisibleChange }, ref) => (
    <video ref={ref} onError={onError} onStalled={() => onAuthRequired?.(videoData.videoUrl)}
      onAbort={() => onRetryVisibleChange?.(true)} onPlaying={() => onRetryVisibleChange?.(false)}
      data-auth={String(!!refusedPlaybackUrl)} data-metadata-auth={String(!!videoData.ageRestricted)} data-testid={`vp-${videoId}`} />
  )),
}));

vi.mock('@/components/VideoCommentsModal', () => ({ VideoCommentsModal: () => null }));
vi.mock('@/components/VideoReactionsModal', () => ({ VideoReactionsModal: () => null }));
vi.mock('@/components/NoteContent', () => ({ NoteContent: () => null }));
vi.mock('@/components/AddToListDialog', () => ({ AddToListDialog: () => null }));
vi.mock('@/components/ReportContentDialog', () => ({ ReportContentDialog: () => null }));
vi.mock('@/components/DeleteVideoDialog', () => ({ DeleteVideoDialog: () => null }));
vi.mock('@/components/ViewSourceDialog', () => ({ ViewSourceDialog: () => null }));
vi.mock('@/components/InlineBadges', () => ({ InlineBadges: () => null }));
vi.mock('@/components/VideoVerificationBadgeRow', () => ({ VideoVerificationBadgeRow: () => null }));
vi.mock('@/components/series/SeriesChip', () => ({
  SeriesChip: ({ activeSeriesCoordinate }: { activeSeriesCoordinate?: string }) => (
    <span data-testid="series-chip" data-active-series={activeSeriesCoordinate ?? ''} />
  ),
}));
vi.mock('@/components/SmartLink', () => ({
  SmartLink: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <div />,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/ui/avatar', () => ({
  Avatar: ({ children }: HTMLAttributes<HTMLDivElement>) => <div>{children}</div>,
  AvatarImage: () => <img alt="" />,
  AvatarFallback: ({ children }: HTMLAttributes<HTMLDivElement>) => <div>{children}</div>,
}));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: HTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));

const video = {
  id: 'video-1',
  kind: 34236,
  pubkey: 'f'.repeat(64),
  videoUrl: 'https://example.com/v.mp4',
  hlsUrl: undefined,
  fallbackVideoUrls: [],
  thumbnailUrl: 'https://example.com/t.jpg',
  blurhash: undefined,
  title: 'Test',
  content: '',
  hashtags: [],
  duration: 6,
  createdAt: 1_700_000_000,
  originalVineTimestamp: undefined,
  isVineMigrated: false,
  loopCount: 0,
  vineId: undefined,
  authorName: 'Someone',
  authorAvatar: undefined,
} as unknown as ParsedVideoData;

function renderItem(prefix?: ReactNode, overrides?: Partial<ParsedVideoData>) {
  return render(itemElement(prefix, overrides));
}

function itemElement(prefix?: ReactNode, overrides?: Partial<ParsedVideoData>) {
  return (
    <>
      {prefix}
      <FullscreenVideoItem
        video={{ ...video, ...overrides }}
        isActive
        playbackId="fs:video-1"
        onBack={vi.fn()}
        onLike={vi.fn()}
        onRepost={vi.fn()}
        onShare={vi.fn()}
        onDownload={vi.fn()}
        isLiked={false}
        isReposted={false}
        likeCount={17}
        repostCount={0}
        commentCount={0}
      />
    </>
  );
}

function setPaused(el: HTMLMediaElement, paused: boolean) {
  Object.defineProperty(el, 'paused', { value: paused, configurable: true });
}

beforeEach(() => {
  authMocks.useCurrentUser.mockReturnValue({ user: null });
  authMocks.useAdultVerification.mockReturnValue({ isVerified: false });
});

it('leaves the player retry action reachable until playback resumes', () => {
  const { container } = renderItem();
  const player = screen.getByTestId('vp-video-1');
  const tapLayer = () => container.querySelector('.absolute.inset-0.pointer-events-auto');
  expect(tapLayer()).not.toBeNull();
  fireEvent.abort(player);
  expect(tapLayer()).toBeNull();
  fireEvent.playing(player);
  expect(tapLayer()).not.toBeNull();
});

it('clears a fullscreen playback error when only the manifest changes', () => {
  const view = renderItem();
  fireEvent.error(screen.getByTestId('vp-video-1'));
  expect(screen.queryByTestId('vp-video-1')).toBeNull();
  view.rerender(itemElement(undefined, { hlsUrl: 'https://example.com/fixed.m3u8' }));
  expect(screen.getByTestId('vp-video-1')).toBeInTheDocument();
});

describe('FullscreenVideoItem warming while covered', () => {
  afterEach(() => {
    resetVideoPreloader();
    vi.restoreAllMocks();
  });

  it.each([
    { ageRestricted: true },
    { contentWarnings: ['flashing-lights'] },
  ] satisfies Partial<ParsedVideoData>[])('warms the next public clip while the selected clip is covered (%j)', (overrides) => {
    const next = { ...video, id: 'video-2', videoUrl: 'https://example.com/next.mp4' };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    renderHook(() => useVideoPrefetch(video.id, [video, next], 'fs:video-1'));

    renderItem(undefined, overrides);

    expect(screen.queryByTestId('vp-video-1')).not.toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(next.videoUrl, expect.anything());
  });
});

describe('FullscreenVideoItem series player', () => {
  const SERIES = `30005:${'f'.repeat(64)}:midnight-kitchen`;
  const renderEpisode = (extra: { activeSeriesCoordinate?: string; hasSeriesStrip?: boolean }) => render(
    <FullscreenVideoItem
      video={{ ...video, vineId: 'ep-1', seriesCoordinate: SERIES }}
      isActive
      playbackId="fs:video-1"
      onBack={vi.fn()}
      onLike={vi.fn()}
      onRepost={vi.fn()}
      onShare={vi.fn()}
      onDownload={vi.fn()}
      isLiked={false}
      isReposted={false}
      likeCount={0}
      repostCount={0}
      commentCount={0}
      {...extra}
    />,
  );

  it('shows the series chip and tells it which series is already playing', () => {
    renderEpisode({ activeSeriesCoordinate: SERIES, hasSeriesStrip: true });
    expect(screen.getByTestId('series-chip')).toHaveAttribute('data-active-series', SERIES);
  });

  it('lifts the author info and actions above the episode strip only when the strip is shown', () => {
    const { unmount } = renderEpisode({ hasSeriesStrip: true });
    expect(screen.getByTestId('series-chip').closest('.absolute.bottom-0')?.className)
      .toContain('pb-[calc(112px+env(safe-area-inset-bottom))]');
    unmount();

    renderEpisode({});
    expect(screen.getByTestId('series-chip').closest('.absolute.bottom-0')?.className)
      .toContain('pb-safe-offset-8');
  });
});

describe('FullscreenVideoItem self-moderation affordances', () => {
  it('hides counts and delete for an owned video of another kind', () => {
    authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: video.pubkey } });
    renderItem(undefined, { kind: 34235, vineId: 'clip' });

    expect(screen.queryByText('17')).not.toBeInTheDocument();
    expect(screen.queryByText('fullscreenVideoItem.deleteVideo')).not.toBeInTheDocument();
  });

  it('hides report and mute actions on the viewer\'s own video', () => {
    authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'f'.repeat(64) } });
    renderItem();

    expect(screen.queryByText('fullscreenVideoItem.reportVideo')).not.toBeInTheDocument();
    expect(screen.queryByText('fullscreenVideoItem.reportUser')).not.toBeInTheDocument();
    expect(screen.queryByText('fullscreenVideoItem.muteUser')).not.toBeInTheDocument();
  });

  it('shows report and mute actions on another user\'s video', () => {
    authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    renderItem();

    expect(screen.getByText('fullscreenVideoItem.reportVideo')).toBeInTheDocument();
    expect(screen.getByText('fullscreenVideoItem.reportUser')).toBeInTheDocument();
    expect(screen.getByText('fullscreenVideoItem.muteUser')).toBeInTheDocument();
  });
});

describe('FullscreenVideoItem tap-to-pause', () => {
  beforeEach(() => {
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
    HTMLMediaElement.prototype.pause = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    playbackMocks.setUserPaused.mockReset();
  });

  it('records a user pause in the playback context when a playing video is tapped', () => {
    const { container } = renderItem();
    const itemVideo = container.querySelector<HTMLVideoElement>('[data-testid="vp-video-1"]')!;
    setPaused(itemVideo, false); // playing
    const overlay = container.querySelector('.inset-0.pointer-events-auto');
    if (!overlay) throw new Error('expected the tap overlay to render');

    fireEvent.click(overlay);

    expect(playbackMocks.setUserPaused).toHaveBeenCalledWith('fs:video-1', true);
  });

  it('clears the user pause in the playback context when a paused video is tapped', () => {
    const { container } = renderItem();
    const itemVideo = container.querySelector<HTMLVideoElement>('[data-testid="vp-video-1"]')!;
    setPaused(itemVideo, true); // already paused
    const overlay = container.querySelector('.inset-0.pointer-events-auto');
    if (!overlay) throw new Error('expected the tap overlay to render');

    fireEvent.click(overlay);

    expect(playbackMocks.setUserPaused).toHaveBeenCalledWith('fs:video-1', false);
  });

  it('pauses its own video element, not the first video in the document', () => {
    // The fullscreen feed mounts every item, so multiple <video> elements coexist.
    // A decoy rendered first would win document.querySelector('video').
    const decoy = <video data-testid="decoy" />;
    const { container } = renderItem(decoy);
    const decoyVideo = container.querySelector<HTMLVideoElement>('[data-testid="decoy"]')!;
    const itemVideo = container.querySelector<HTMLVideoElement>('[data-testid="vp-video-1"]')!;
    setPaused(decoyVideo, false);
    setPaused(itemVideo, false);
    const decoyPause = vi.spyOn(decoyVideo, 'pause');
    const itemPause = vi.spyOn(itemVideo, 'pause');

    const overlay = container.querySelector('.inset-0.pointer-events-auto');
    if (!overlay) throw new Error('expected the tap overlay to render');
    fireEvent.click(overlay);

    expect(itemPause).toHaveBeenCalled();
    expect(decoyPause).not.toHaveBeenCalled();
  });
});

describe('FullscreenVideoItem content warnings', () => {
  it('remembers a player refusal across verification only for the same sources', () => {
    const clip = { ...video, hlsUrl: 'https://media.example/protected.m3u8' };
    const view = renderItem(undefined, clip);
    fireEvent.stalled(screen.getByTestId('vp-video-1'));
    try {
      act(() => markAgeRestricted(clip));
      expect(screen.queryByTestId('vp-video-1')).toBeNull();
      authMocks.useAdultVerification.mockReturnValue({ isVerified: true });
      view.rerender(itemElement(undefined, clip));
      expect(screen.getByTestId('vp-video-1')).toHaveAttribute('data-auth', 'true');
      expect(screen.getByTestId('vp-video-1')).toHaveAttribute('data-metadata-auth', 'false');
      view.rerender(itemElement(undefined, { ...clip, hlsUrl: 'https://media.example/public.m3u8' }));
      expect(screen.getByTestId('vp-video-1')).toHaveAttribute('data-auth', 'false');
    } finally {
      localStorage.removeItem('discovered-age-restricted-video-ids');
    }
  });

  it('keeps restricted downloads disabled after the viewer can play the clip', () => {
    authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    authMocks.useAdultVerification.mockReturnValue({ isVerified: true });
    renderItem(undefined, { ageRestricted: true });
    expect(screen.getByRole('button', { name: 'videoCard.ariaDownload' })).toBeDisabled();
  });

  it('blocks downloads when playback discovers an age gate', () => {
    renderItem();
    try {
      act(() => markAgeRestricted(video));
      expect(screen.getByRole('button', { name: 'videoCard.ariaDownload' })).toBeDisabled();
    } finally {
      localStorage.removeItem('discovered-age-restricted-video-ids');
    }
  });

  it('blocks downloads and media backdrops while the viewer gate is up', () => {
    renderItem(undefined, { inheritedAgeRestriction: true, thumbnailUrl: video.videoUrl });
    expect(screen.getByTestId('age-verification-overlay')).not.toHaveAttribute('data-src');
    expect(screen.getByRole('button', { name: 'videoCard.ariaDownload' })).toBeDisabled();
  });

  it('remounts the fullscreen player on a changed manifest', () => {
    const view = renderItem();
    const player = screen.getByTestId('vp-video-1');
    view.rerender(itemElement(undefined, { hlsUrl: 'https://media.example/new.m3u8' }));
    expect(screen.getByTestId('vp-video-1')).not.toBe(player);
  });

  it('covers a revealed fullscreen clip again when its warnings expand', () => {
    authMocks.useAdultVerification.mockReturnValue({ isVerified: true });
    const view = renderItem(undefined, { contentWarnings: ['spoiler'] });
    fireEvent.click(screen.getByText('contentWarningOverlay.viewAnyway'));
    expect(screen.getByTestId('vp-video-1')).toBeInTheDocument();
    view.rerender(itemElement(undefined, { contentWarnings: ['spoiler', 'flashing-lights'] }));
    expect(screen.queryByTestId('vp-video-1')).not.toBeInTheDocument();
    expect(screen.getByText('contentWarningOverlay.labels.flashingLights')).toBeInTheDocument();
  });

  it('keeps a flashing-lights video from loading until the viewer chooses to see it', () => {
    renderItem(undefined, { contentWarnings: ['flashing-lights'] });

    expect(screen.queryByTestId('vp-video-1')).not.toBeInTheDocument();
    expect(screen.getByText('contentWarningOverlay.labels.flashingLights')).toBeInTheDocument();
    expect(screen.getByText('contentWarningOverlay.flashingLightsNotice')).toBeInTheDocument();

    fireEvent.click(screen.getByText('contentWarningOverlay.viewAnyway'));

    expect(screen.getByTestId('vp-video-1')).toBeInTheDocument();
    expect(screen.queryByTestId('content-warning-overlay')).not.toBeInTheDocument();
  });

  it('requests nothing behind the warning when the thumbnail is the video itself', () => {
    renderItem(undefined, { contentWarnings: ['spoiler'], thumbnailUrl: 'https://example.com/v.mp4' });

    expect(screen.getByTestId('content-warning-overlay').querySelector('img')).toBeNull();
  });

  it('asks a viewer who has not confirmed their age before a gambling video', () => {
    renderItem(undefined, { contentWarnings: ['gambling'] });

    expect(screen.getByTestId('age-verification-overlay')).toBeInTheDocument();
    expect(screen.queryByTestId('content-warning-overlay')).not.toBeInTheDocument();
    expect(screen.queryByTestId('vp-video-1')).not.toBeInTheDocument();
  });

  it('shows a confirmed adult the warning on a gambling video instead of the age gate', () => {
    authMocks.useAdultVerification.mockReturnValue({ isVerified: true });
    renderItem(undefined, { contentWarnings: ['gambling'] });

    expect(screen.queryByTestId('age-verification-overlay')).not.toBeInTheDocument();
    expect(screen.getByText('contentWarningOverlay.labels.gambling')).toBeInTheDocument();
  });
});
