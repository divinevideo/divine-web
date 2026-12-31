import { markAgeRestricted } from '@/hooks/useAgeRestrictedPreference';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  ImgHTMLAttributes,
  ReactNode,
} from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nip19 } from 'nostr-tools';
import type { ParsedVideoData } from '@/types/video';
import { markHlsUnavailable } from '@/lib/divineMediaUrls';
import { BUNNY_PLAYBACK_HOST, selectBunnyPlaybackPaths } from '@/lib/bunnyPlayback';
import { initializeI18n } from '@/lib/i18n';
import { VideoCard } from './VideoCard';

const playbackMocks = vi.hoisted(() => ({
  activeVideoId: null as string | null,
  globalMuted: true,
  setActiveVideo: vi.fn(),
  setGlobalMuted: vi.fn(),
  navigate: vi.fn(),
  toast: vi.fn(),
  share: vi.fn(),
  muteAsync: vi.fn(),
  deleteVideo: vi.fn(),
  pinVideo: vi.fn(),
  unpinVideo: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  openLoginDialog: vi.fn(),
  confirmAdult: vi.fn(),
  useCurrentUser: vi.fn(),
  useAdultVerification: vi.fn(),
}));

const authorMocks = vi.hoisted(() => ({
  metadata: {
    name: 'Video Author',
    picture: 'https://example.com/avatar.jpg',
  } as Record<string, unknown>,
  reposterMetadata: undefined as Record<string, unknown> | undefined,
  useNip05Validation: vi.fn(),
}));

vi.mock('@/hooks/useAccountEnforcement', () => ({
  useAccountEnforcement: () => ({ state: 'clear', failed: false, confirm: vi.fn(async () => 'clear') }),
}));

vi.mock('@/components/ui/card', () => ({
  Card: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  CardContent: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({
    children,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));

vi.mock('@/components/ui/avatar', () => ({
  Avatar: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  AvatarImage: (props: ImgHTMLAttributes<HTMLImageElement>) => <img {...props} />,
  AvatarFallback: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
}));

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <div onClick={onClick}>{children}</div>
  ),
  DropdownMenuSeparator: () => <div />,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock('@/components/VideoPlayer', () => ({
  VideoPlayer: ({
    videoId,
    hlsUrl,
    onError,
    onPlaybackStarted,
    maxPlaybackDuration,
  }: {
    videoId: string;
    hlsUrl?: string;
    onError?: () => void;
    onPlaybackStarted?: () => void;
    maxPlaybackDuration?: number;
  }) => (
    <div
      data-testid={`video-player-${videoId}`}
      data-hls-url={hlsUrl ?? ''}
      data-max-playback={String(maxPlaybackDuration ?? 'default')}
    >
      Video Player
      <button
        aria-label={`fail-video-${videoId}`}
        onClick={onError}
        type="button"
      >
        Fail video
      </button>
      <button
        aria-label={`start-playback-${videoId}`}
        onClick={onPlaybackStarted}
        type="button"
      >
        Start playback
      </button>
    </div>
  ),
}));

vi.mock('@/components/ThumbnailPlayer', () => ({
  ThumbnailPlayer: ({
    onClick,
    onPlayButtonClick,
    linkTo,
  }: {
    onClick?: () => void;
    onPlayButtonClick?: () => void;
    linkTo?: string;
  }) => (
    <div data-testid="thumbnail-player">
      {linkTo && (
        <a href={linkTo} data-testid="thumbnail-link">
          Open video
        </a>
      )}
      <button onClick={onClick} type="button">
        Thumbnail
      </button>
      <button aria-label="Play video" onClick={onPlayButtonClick} type="button">
        Play
      </button>
    </div>
  ),
}));

const dialogMocks = vi.hoisted(() => {
  const failingChunks = new Set<string>();
  return {
    failingChunks,
    /** Throw what React.lazy throws when a deploy has replaced the chunk's hashed file. */
    throwIfChunkFails(name: string) {
      if (failingChunks.has(name)) {
        throw new TypeError(`Failed to fetch dynamically imported module: https://divine.video/assets/${name}-abc123.js`);
      }
    },
    reloadAfterModuleLoadFailure: vi.fn(),
    prefetchWhenIdle: vi.fn(),
  };
});

vi.mock('@/lib/prefetchWhenIdle', () => ({
  prefetchWhenIdle: dialogMocks.prefetchWhenIdle,
}));

vi.mock('@/lib/moduleLoadRecovery', () => ({
  reloadAfterModuleLoadFailure: dialogMocks.reloadAfterModuleLoadFailure,
}));

const zapFlowMocks = vi.hoisted(() => ({
  /** How many times the zap flow (invoice fetching and decoding) has been evaluated. */
  zapRequestLoads: 0,
}));

vi.mock('@/lib/zaps/zapRequest', async (importOriginal) => {
  zapFlowMocks.zapRequestLoads += 1;
  return importOriginal();
});

// Read before any test renders: importing a card must not evaluate the zap flow.
const zapFlowLoadedWithCard = zapFlowMocks.zapRequestLoads > 0;

vi.mock('@/components/VideoCommentsModal', () => ({
  VideoCommentsModal: ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) => {
    dialogMocks.throwIfChunkFails('VideoCommentsModal');
    return (
      <div data-testid="comments-modal" data-open={String(open)}>
        <button type="button" onClick={() => onOpenChange(false)}>Close comments</button>
      </div>
    );
  },
}));

vi.mock('@/components/VideoReactionsModal', () => ({
  VideoReactionsModal: ({ open, onOpenChange, type }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    type: string;
  }) => {
    dialogMocks.throwIfChunkFails('VideoReactionsModal');
    return (
      <div data-testid="reactions-modal" data-open={String(open)} data-type={type}>
        <button type="button" onClick={() => onOpenChange(false)}>Close reactions</button>
      </div>
    );
  },
}));

vi.mock('@/components/NoteContent', () => ({
  NoteContent: ({ event }: { event: { content: string } }) => (
    <div>{event.content}</div>
  ),
}));

vi.mock('@/components/InlineNostrText', () => ({
  InlineNostrText: ({ text }: { text: string }) => <>{text}</>,
}));

vi.mock('@/components/AddToListDialog', () => ({
  AddToListDialog: () => {
    dialogMocks.throwIfChunkFails('AddToListDialog');
    return <div data-testid="add-to-list-dialog" />;
  },
}));

vi.mock('@/components/ReportContentDialog', () => ({
  ReportContentDialog: ({ contentType }: { contentType: string }) => {
    dialogMocks.throwIfChunkFails('ReportContentDialog');
    return <div data-testid={`report-content-dialog-${contentType}`} />;
  },
}));

vi.mock('@/components/DeleteVideoDialog', () => ({
  DeleteVideoDialog: () => {
    dialogMocks.throwIfChunkFails('DeleteVideoDialog');
    return <div data-testid="delete-video-dialog" />;
  },
}));

vi.mock('@/components/ViewSourceDialog', () => ({
  ViewSourceDialog: () => {
    dialogMocks.throwIfChunkFails('ViewSourceDialog');
    return <div data-testid="view-source-dialog" />;
  },
}));

vi.mock('@/components/series/SeriesChip', () => ({
  SeriesChip: ({ activeSeriesCoordinate }: { activeSeriesCoordinate?: string }) => (
    <span data-testid="series-chip" data-active-series={activeSeriesCoordinate ?? ''} />
  ),
}));

vi.mock('@/components/VideoVerificationBadgeRow', () => ({
  VideoVerificationBadgeRow: () => <div>Badges</div>,
}));

vi.mock('@/components/SmartLink', () => ({
  SmartLink: ({
    children,
    ownerPubkey: _ownerPubkey,
    to,
    ...props
  }: HTMLAttributes<HTMLAnchorElement> & { ownerPubkey?: string; to: string }) => (
    <a href={to} {...props}>{children}</a>
  ),
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: (pubkey: string) => ({
    data: {
      metadata: authorMocks.reposterMetadata && pubkey === 'b'.repeat(64)
        ? authorMocks.reposterMetadata
        : authorMocks.metadata,
    },
    isLoading: false,
  }),
}));

vi.mock('@/hooks/useNip05Validation', () => ({
  useNip05Validation: authorMocks.useNip05Validation,
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => false,
}));

vi.mock('@/hooks/useModeration', () => ({
  useMuteItem: () => ({
    mutateAsync: playbackMocks.muteAsync,
  }),
}));

vi.mock('@/hooks/useDeleteVideo', () => ({
  useDeleteVideo: () => ({
    mutate: playbackMocks.deleteVideo,
    isPending: false,
  }),
}));

vi.mock('@/hooks/useIsOwnVideo', () => ({
  useIsOwnVideo: (video?: ParsedVideoData) =>
    authMocks.useCurrentUser()?.user?.pubkey === video?.pubkey,
}));

vi.mock('@/hooks/usePinnedVideos', () => ({
  useIsVideoPinned: () => false,
  usePinVideo: () => ({
    mutateAsync: playbackMocks.pinVideo,
  }),
  useUnpinVideo: () => ({
    mutateAsync: playbackMocks.unpinVideo,
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => authMocks.useCurrentUser(),
}));

vi.mock('@/hooks/useAdultVerification', () => ({
  useAdultVerification: () => authMocks.useAdultVerification(),
}));

vi.mock('@/hooks/useProtectedMinorStatus', () => ({
  useProtectedMinorStatus: () => ({ isKnown: true, state: 'not_protected' }),
}));

vi.mock('@/hooks/useVideoPlayback', () => ({
  useVideoPlayback: () => ({
    activeVideoId: playbackMocks.activeVideoId,
    setActiveVideo: playbackMocks.setActiveVideo,
    registerVideo: vi.fn(),
    unregisterVideo: vi.fn(),
    updateVideoVisibility: vi.fn(),
    globalMuted: playbackMocks.globalMuted,
    setGlobalMuted: playbackMocks.setGlobalMuted,
  }),
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useVideosInLists: () => ({
    data: [],
  }),
}));

vi.mock('@/hooks/useVideoReactions', () => ({
  useVideoReactions: () => ({
    data: null,
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({
    toast: playbackMocks.toast,
  }),
}));

vi.mock('@/hooks/useShare', () => ({
  useShare: () => ({
    share: playbackMocks.share,
  }),
}));

vi.mock('@/hooks/useDirectMessages', () => ({
  useDmCapability: () => ({
    canUseDirectMessages: false,
  }),
}));

vi.mock('@/hooks/useSubdomainNavigate', () => ({
  useSubdomainNavigate: () => playbackMocks.navigate,
}));

vi.mock('@/hooks/useSubtitles', () => ({
  useSubtitles: () => ({
    cues: [],
    hasSubtitles: false,
  }),
}));

vi.mock('@/contexts/LoginDialogContext', () => ({
  useLoginDialog: () => ({
    openLoginDialog: authMocks.openLoginDialog,
  }),
}));

vi.mock('@/lib/generateProfile', () => ({
  enhanceAuthorData: (
    data: { metadata?: Record<string, unknown> } | undefined,
    pubkey: string
  ) => ({
    metadata: data?.metadata ?? { name: pubkey },
  }),
}));

vi.mock('@/lib/genUserName', () => ({
  genUserName: () => 'Generated User',
}));

vi.mock('@/lib/utils', () => ({
  cn: (...classes: Array<string | false | null | undefined>) =>
    classes.filter(Boolean).join(' '),
}));

vi.mock('@/lib/formatUtils', () => ({
  formatClassicVineViewBreakdown: (_totalViews: number, originalLoops: number) =>
    originalLoops > 0 ? `${originalLoops} Classic Loops` : null,
  formatLoopCount: (count: number) => `${count} Loops`,
  formatViewCount: (count: number) => `${count} views`,
  formatCount: (count: number) => String(count),
}));

vi.mock('@/lib/imageUtils', () => ({
  getSafeProfileImage: (url?: string) => url ?? '',
}));

vi.mock('@/lib/shareUtils', () => ({
  getVideoShareData: () => ({}),
}));

vi.mock('@/lib/bandwidthTracker', () => ({
  getOptimalVideoUrl: (url: string) => url,
}));

vi.mock('@/lib/debug', () => ({
  debugLog: vi.fn(),
}));

function makeVideo(overrides: Partial<ParsedVideoData> = {}): ParsedVideoData {
  return {
    id: 'video-1',
    pubkey: 'f'.repeat(64),
    kind: 34236,
    createdAt: 1700000000,
    content: 'Test video',
    title: 'Test video',
    videoUrl: 'https://media.divine.video/video-1',
    thumbnailUrl: 'https://media.divine.video/video-1.jpg',
    hashtags: [],
    vineId: 'vine-id-1',
    reposts: [],
    isVineMigrated: false,
    ageRestricted: false,
    ...overrides,
  };
}

const baseVideo = {
  id: 'video-1',
  kind: 34236,
  pubkey: 'f'.repeat(64),
  authorName: 'Video Author',
  authorAvatar: 'https://example.com/avatar.jpg',
  videoUrl: 'https://example.com/video.mp4',
  thumbnailUrl: 'https://example.com/thumb.jpg',
  duration: 6,
  createdAt: 1_700_000_000,
  hashtags: [],
  reposts: [],
  content: '',
  title: 'Test Video',
  likeCount: 0,
  repostCount: 0,
  commentCount: 0,
  divineViewCount: 0,
  loopCount: 0,
  isVineMigrated: false,
  originalVineTimestamp: undefined,
  dimensions: '1080x1920',
  fallbackVideoUrls: [],
  hlsUrl: undefined,
  vineId: 'vine-id-1',
} as unknown as ParsedVideoData;

describe('VideoCard', () => {
  beforeEach(async () => {
    const storage = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      } satisfies Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'>,
    });
    await initializeI18n({ force: true, languages: ['en-US'] });
    playbackMocks.activeVideoId = null;
    playbackMocks.globalMuted = true;
    playbackMocks.setActiveVideo.mockClear();
    playbackMocks.setGlobalMuted.mockClear();
    playbackMocks.navigate.mockClear();
    playbackMocks.toast.mockClear();
    playbackMocks.share.mockClear();
    authMocks.openLoginDialog.mockClear();
    authMocks.confirmAdult.mockClear();
    authMocks.useCurrentUser.mockReturnValue({ user: null });
    authMocks.useAdultVerification.mockReturnValue({
      isVerified: false,
      confirmAdult: authMocks.confirmAdult,
      revokeVerification: vi.fn(),
      getAuthHeader: vi.fn(),
      isLoading: false,
      hasSigner: false,
    });
    authorMocks.metadata = {
      name: 'Video Author',
      picture: 'https://example.com/avatar.jpg',
    };
    authorMocks.reposterMetadata = undefined;
    authorMocks.useNip05Validation.mockReturnValue({
      isValid: false,
      isLoading: false,
      isInvalid: true,
      state: 'invalid',
      nip05: undefined,
    });
  });

  it('keeps the series player link available when viewing a standalone episode opened from its list', () => {
    const creator = 'f'.repeat(64);
    const episode = { ...baseVideo, seriesCoordinate: `30005:${creator}:midnight-kitchen` } as ParsedVideoData;

    const { unmount } = render(<VideoCard video={episode} />);
    expect(screen.getByTestId('series-chip')).toHaveAttribute('data-active-series', '');
    unmount();

    render(<VideoCard
      video={episode}
      navigationContext={{ source: 'video-list', pubkey: creator, listId: 'midnight-kitchen' }}
    />);
    expect(screen.getByTestId('series-chip')).toHaveAttribute(
      'data-active-series',
      '',
    );
  });

  it('shows no series chip on a video that belongs to no series', () => {
    render(<VideoCard video={baseVideo} />);
    expect(screen.queryByTestId('series-chip')).not.toBeInTheDocument();
  });

  it('renders the thumbnail as a real link to the video page in thumbnail mode', () => {
    render(<VideoCard video={baseVideo} mode="thumbnail" />);

    const link = screen.getByTestId('thumbnail-link');
    expect(link).toHaveAttribute('href', `/video/${baseVideo.id}`);
    expect(playbackMocks.navigate).not.toHaveBeenCalled();
  });

  it('labels the sound button Unmute in text while a video is muted', () => {
    render(<VideoCard video={baseVideo} />);

    expect(screen.getByRole('button', { name: 'Unmute' })).toHaveTextContent('Unmute');
  });

  it("toggles sound in both directions without its clicks or taps reaching the card's ancestors", () => {
    // Nothing inside the card listens above the sound button, so only an
    // ancestor can tell whether a click or tap escaped it.
    const ancestorClick = vi.fn();
    const ancestorTouch = vi.fn();
    const inAncestor = () => (
      <div onClick={ancestorClick} onTouchStart={ancestorTouch} onTouchEnd={ancestorTouch}>
        <VideoCard video={baseVideo} onEnterFullscreen={vi.fn()} />
      </div>
    );
    const press = (button: HTMLElement) => {
      fireEvent.touchStart(button);
      fireEvent.touchEnd(button);
      fireEvent.click(button);
    };
    const { rerender } = render(inAncestor());

    press(screen.getByRole('button', { name: 'Unmute' }));
    expect(playbackMocks.setGlobalMuted).toHaveBeenLastCalledWith(false);

    playbackMocks.globalMuted = false;
    rerender(inAncestor());
    const mute = screen.getByRole('button', { name: 'Mute' });
    expect(mute.textContent).toBe('');
    expect(screen.queryByText('Unmute')).not.toBeInTheDocument();
    press(mute);
    expect(playbackMocks.setGlobalMuted).toHaveBeenLastCalledWith(true);
    expect(ancestorClick).not.toHaveBeenCalled();
    expect(ancestorTouch).not.toHaveBeenCalled();

    playbackMocks.globalMuted = true;
    rerender(inAncestor());
    expect(screen.getByRole('button', { name: 'Unmute' })).toHaveTextContent('Unmute');
  });

  it('hides the sound control when playback fails', () => {
    render(<VideoCard video={baseVideo} />);

    fireEvent.click(screen.getByRole('button', { name: `fail-video-${baseVideo.id}` }));
    expect(screen.queryByRole('button', { name: 'Unmute' })).not.toBeInTheDocument();
  });

  it('links the author through a friendly profile path when NIP-05 is valid', () => {
    authorMocks.metadata = {
      name: 'Video Author',
      picture: 'https://example.com/avatar.jpg',
      nip05: '_@author.divine.video',
    };
    authorMocks.useNip05Validation.mockReturnValue({
      isValid: true,
      isLoading: false,
      isInvalid: false,
      state: 'valid',
      nip05: '_@author.divine.video',
    });

    render(<VideoCard video={baseVideo} mode="thumbnail" />);

    expect(screen.getByRole('link', { name: 'Video Author' })).toHaveAttribute('href', '/u/author');
  });

  it('links the author through npub when NIP-05 is invalid', () => {
    authorMocks.metadata = {
      name: 'Video Author',
      picture: 'https://example.com/avatar.jpg',
      nip05: 'author@spoofed.example',
    };

    render(<VideoCard video={baseVideo} mode="thumbnail" />);

    expect(screen.getByRole('link', { name: 'Video Author' })).toHaveAttribute(
      'href',
      `/${nip19.npubEncode(baseVideo.pubkey)}`,
    );
  });

  it('shows the reposter display_name when their name is empty', () => {
    authorMocks.reposterMetadata = {
      name: '',
      display_name: 'Visible Reposter',
      picture: 'https://example.com/reposter.jpg',
    };

    render(
      <VideoCard
        video={{
          ...baseVideo,
          reposts: [{
            eventId: 'repost-event-1',
            reposterPubkey: 'b'.repeat(64),
            repostedAt: 1_700_000_001,
          }],
        }}
        mode="thumbnail"
      />,
    );

    expect(screen.getByText(/Visible Reposter/)).toBeInTheDocument();
  });

  it('builds the thumbnail link from the navigation context when provided', () => {
    render(
      <VideoCard
        video={baseVideo}
        mode="thumbnail"
        navigationContext={{ source: 'search', query: 'cats' }}
        videoIndex={2}
      />
    );

    const href = screen.getByTestId('thumbnail-link').getAttribute('href') ?? '';
    expect(href).toContain(`/video/${baseVideo.id}`);
    expect(href).toContain('source=search');
    expect(href).toContain('q=cats');
    expect(href).toContain('index=2');
  });

  it('does not render a thumbnail link in auto-play mode', () => {
    render(<VideoCard video={makeVideo({ id: 'video-1' })} mode="auto-play" />);

    expect(screen.queryByTestId('thumbnail-link')).not.toBeInTheDocument();
  });

  it('uses a distinct raw navigation index without changing the visible position', () => {
    render(<VideoCard video={baseVideo} mode="thumbnail"
      navigationContext={{ source: 'search', query: 'cats' }} videoIndex={0} navigationIndex={12} />);
    expect(screen.getByTestId('thumbnail-link').getAttribute('href')).toContain('index=12');
  });

  it('passes a raised playback limit through to the player', () => {
    const { rerender } = render(<VideoCard video={baseVideo} />);
    expect(screen.getByTestId(`video-player-${baseVideo.id}`)).toHaveAttribute('data-max-playback', 'default');

    rerender(<VideoCard video={baseVideo} maxPlaybackDuration={89} />);
    expect(screen.getByTestId(`video-player-${baseVideo.id}`)).toHaveAttribute('data-max-playback', '89');
  });

  it('marks a thumbnail-mode video active when inline playback starts', () => {
    render(<VideoCard video={baseVideo} mode="thumbnail" />);

    fireEvent.click(screen.getByLabelText('Play video'));

    expect(playbackMocks.setActiveVideo).toHaveBeenCalledWith(baseVideo.id);
    expect(screen.getByTestId(`video-player-${baseVideo.id}`)).toBeTruthy();
  });

  it('keeps the thumbnail visible until inline playback actually starts', () => {
    render(<VideoCard video={baseVideo} mode="thumbnail" />);

    fireEvent.click(screen.getByLabelText('Play video'));

    expect(screen.getByTestId(`video-player-${baseVideo.id}`)).toBeTruthy();
    expect(screen.getByTestId('thumbnail-player')).toBeTruthy();

    fireEvent.click(screen.getByLabelText(`start-playback-${baseVideo.id}`));

    expect(screen.queryByTestId('thumbnail-player')).toBeNull();
  });

  it('stops inline thumbnail playback when another video becomes active', () => {
    const { rerender } = render(<VideoCard video={baseVideo} mode="thumbnail" />);

    fireEvent.click(screen.getByLabelText('Play video'));
    expect(screen.getByTestId(`video-player-${baseVideo.id}`)).toBeTruthy();

    playbackMocks.activeVideoId = 'video-2';
    rerender(<VideoCard video={baseVideo} mode="thumbnail" />);

    expect(screen.queryByTestId(`video-player-${baseVideo.id}`)).toBeNull();
    expect(screen.getByTestId('thumbnail-player')).toBeTruthy();
  });

  it('shows a logged-out gated card instead of mounting thumbnail media', () => {
    render(
      <VideoCard
        video={makeVideo({
          ageRestricted: true,
          title: 'Constructive criticism',
        })}
        mode="thumbnail"
      />
    );

    expect(screen.getByText('Log in to view')).toBeInTheDocument();
    expect(screen.queryByTestId('thumbnail-player')).not.toBeInTheDocument();
    expect(screen.queryByTestId(/video-player-/)).not.toBeInTheDocument();
  });

  it('keeps the sound controls off an auto-play card that shows the age gate', () => {
    render(<VideoCard video={makeVideo({ ageRestricted: true })} />);

    expect(screen.getByText('Log in to view')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unmute' })).not.toBeInTheDocument();
  });

  it('starts fitting the Unmute label to its player once the age gate lifts', () => {
    const video = makeVideo({ ageRestricted: true });
    const observers = vi.mocked(ResizeObserver);
    const { rerender } = render(<VideoCard video={video} />);
    const before = observers.mock.results.length;

    authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    authMocks.useAdultVerification.mockReturnValue({
      isVerified: true,
      confirmAdult: authMocks.confirmAdult,
      revokeVerification: vi.fn(),
      getAuthHeader: vi.fn(),
      isLoading: false,
      hasSigner: true,
    });
    rerender(<VideoCard video={video} />);

    // The sound group mounts only now, so the fit check has to run again and
    // watch the player it sits in.
    const player = screen.getByRole('button', { name: 'Unmute' }).parentElement?.parentElement;
    const watched = observers.mock.results.slice(before).flatMap(
      ({ value }) => (value as { observe: ReturnType<typeof vi.fn> }).observe.mock.calls.map(([target]) => target)
    );
    expect(player).toBeTruthy();
    expect(watched).toContain(player);
  });

  it('lets a viewer hide age-restricted cards from feeds', () => {
    render(<VideoCard video={makeVideo({ ageRestricted: true })} mode="thumbnail" />);

    fireEvent.click(screen.getByRole('button', { name: /don't show me these videos/i }));

    expect(localStorage.getItem('hide-age-restricted-videos')).toBe('true');
  });

  it('shows an age-verification prompt for logged-in viewers who are not verified', () => {
    authMocks.useCurrentUser.mockReturnValue({
      user: { pubkey: 'a'.repeat(64) },
    });

    render(
      <VideoCard
        video={makeVideo({
          ageRestricted: true,
        })}
        mode="thumbnail"
      />
    );

    expect(screen.getByText('Verify age to view')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Verify age to view' }));
    expect(authMocks.confirmAdult).toHaveBeenCalledTimes(1);
  });

  it('shows refusal feedback when the card cannot confirm adulthood', () => {
    authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    authMocks.confirmAdult.mockReturnValueOnce(false);
    render(<VideoCard video={makeVideo({ ageRestricted: true })} mode="thumbnail" />);
    fireEvent.click(screen.getByRole('button', { name: /verify age to view/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't confirm/i);
  });

  it('disables protected-minor cards and shows a noninterrupting account notice', () => {
    authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    authMocks.useAdultVerification.mockReturnValue({ isVerified: false, isProtectedMinor: true, confirmAdult: authMocks.confirmAdult });
    render(<VideoCard video={makeVideo({ ageRestricted: true })} mode="thumbnail" />);
    expect(screen.getByRole('button', { name: /verify age to view/i })).toBeDisabled();
    expect(screen.getByText(/aren't available/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /verify age to view/i }));
    expect(authMocks.confirmAdult).not.toHaveBeenCalled();
  });

  it('offers a working restore action on a direct card when hiding is already enabled', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    render(<VideoCard video={makeVideo({ ageRestricted: true })} mode="thumbnail" />);
    fireEvent.click(screen.getByRole('button', { name: /show age-restricted videos/i }));
    expect(localStorage.getItem('hide-age-restricted-videos')).toBe('false');
  });

  it('still renders the thumbnail player for unrestricted videos', () => {
    render(
      <VideoCard
        video={makeVideo({
          ageRestricted: false,
        })}
        mode="thumbnail"
      />
    );

    expect(screen.getByTestId('thumbnail-player')).toBeInTheDocument();
    expect(screen.queryByText('Log in to view')).not.toBeInTheDocument();
  });

  it('keeps restricted downloads disabled after the viewer can play the clip', () => {
    authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
    authMocks.useAdultVerification.mockReturnValue({ isVerified: true });
    render(<VideoCard video={makeVideo({ ageRestricted: true })} />);
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
  });

  it.each(['<html>Missing</html>', '#EXTM3U'])('rejects an ambiguous HTTP 200 download containing %s', async body => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, {
      headers: { 'Content-Type': 'application/octet-stream' },
    }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = vi.fn(() => 'blob:download');
      static revokeObjectURL = vi.fn();
    });
    try {
      render(<VideoCard video={baseVideo} />);
      fireEvent.click(screen.getByRole('button', { name: 'Download' }));
      await waitFor(() => expect(playbackMocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' })));
      expect(click).not.toHaveBeenCalled();
    } finally {
      click.mockRestore();
      request.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('never uses session cookies to authorize a same-origin download', async () => {
    const videoUrl = new URL('/clip.mp4', location.origin).href;
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) =>
      options?.credentials === 'omit' ? new Response(null, { status: 401 })
        : new Response('private', { headers: { 'Content-Type': 'video/mp4' } }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = vi.fn(() => 'blob:download');
      static revokeObjectURL = vi.fn();
    });
    try {
      render(<VideoCard video={{ ...baseVideo, videoUrl }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Download' }));
      await waitFor(() => expect(playbackMocks.toast).toHaveBeenCalled());
      expect(request).toHaveBeenCalledWith(videoUrl, expect.objectContaining({ credentials: 'omit' }));
      expect(click).not.toHaveBeenCalled();
    } finally {
      click.mockRestore();
      request.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.each([403, 500, 200])('saves only successful GIF downloads and keeps the file type (%i)', async status => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('data', {
      status, headers: { 'Content-Type': status === 200 ? 'image/gif' : 'text/html' },
    }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = vi.fn(() => 'blob:download');
      static revokeObjectURL = vi.fn();
    });
    try {
      render(<VideoCard video={{ ...baseVideo, videoUrl: 'https://media.example/clip.gif?v=2' }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Download' }));
      await waitFor(() => expect(playbackMocks.toast).toHaveBeenCalled());
      if (status === 200) {
        expect(click.mock.instances[0]).toHaveProperty('download', 'Test Video.gif');
      } else {
        expect(click).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
        expect(playbackMocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
      }
    } finally {
      click.mockRestore();
      request.mockRestore();
      open.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('blocks downloads when playback discovers an age gate', () => {
    render(<VideoCard video={baseVideo} />);
    try {
      act(() => markAgeRestricted(baseVideo));
      expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    } finally {
      localStorage.removeItem('discovered-age-restricted-video-ids');
    }
  });

  it('holds downloads until the warning is revealed', () => {
    render(<VideoCard video={makeVideo({ contentWarnings: ['spoiler'] })} />);
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'View anyway' }));
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled();
  });

  it('clears a playback error when only the fallback changes', () => {
    const clip = { ...baseVideo, videoUrl: 'https://media.example/broken.mp4' };
    const view = render(<VideoCard video={clip} />);
    fireEvent.click(screen.getByLabelText('fail-video-' + clip.id));
    expect(screen.queryByTestId('video-player-' + clip.id)).toBeNull();
    view.rerender(<VideoCard video={{ ...clip, fallbackVideoUrls: ['https://media.example/new.mp4'] }} />);
    expect(screen.getByTestId('video-player-' + clip.id)).toBeInTheDocument();
  });

  it('remounts the player when only its fallback changes', () => {
    const view = render(<VideoCard video={baseVideo} />);
    const player = screen.getByTestId(`video-player-${baseVideo.id}`);
    view.rerender(<VideoCard video={{ ...baseVideo, fallbackVideoUrls: ['https://media.example/new.mp4'] }} />);
    expect(screen.getByTestId(`video-player-${baseVideo.id}`)).not.toBe(player);
  });

  it('covers a revealed card again when its warnings expand', () => {
    const video = makeVideo({ contentWarnings: ['spoiler'] });
    const view = render(<VideoCard video={video} mode="thumbnail" />);
    fireEvent.click(screen.getByRole('button', { name: 'View anyway' }));
    expect(screen.getByTestId('thumbnail-player')).toBeInTheDocument();
    view.rerender(<VideoCard video={{ ...video, contentWarnings: ['spoiler', 'flashing-lights'] }} mode="thumbnail" />);
    expect(screen.queryByTestId('thumbnail-player')).not.toBeInTheDocument();
    expect(screen.getByText('Flashing lights')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View anyway' }));
    view.rerender(<VideoCard video={{ ...video, contentWarnings: ['flashing-lights', 'spoiler'] }} mode="thumbnail" />);
    expect(screen.getByTestId('thumbnail-player')).toBeInTheDocument();
  });

  it('covers a flashing-lights card until the viewer chooses to view it', () => {
    render(<VideoCard video={makeVideo({ contentWarnings: ['flashing-lights'] })} mode="thumbnail" />);

    expect(screen.getByText('Flashing lights')).toBeInTheDocument();
    expect(screen.queryByTestId('thumbnail-player')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'View anyway' }));

    expect(screen.getByTestId('thumbnail-player')).toBeInTheDocument();
  });

  it('keeps the sound controls off an auto-play card behind a content warning', () => {
    render(<VideoCard video={makeVideo({ contentWarnings: ['spoiler'] })} />);

    expect(screen.getByRole('button', { name: 'View anyway' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unmute' })).not.toBeInTheDocument();
  });

  it('keeps the fullscreen button off an auto-play card until its content warning is revealed', () => {
    render(<VideoCard video={makeVideo({ contentWarnings: ['spoiler'] })} onEnterFullscreen={vi.fn()} />);

    expect(screen.queryByRole('button', { name: 'Enter fullscreen' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'View anyway' }));

    expect(screen.getByRole('button', { name: 'Enter fullscreen' })).toBeInTheDocument();
  });

  it('keeps the fullscreen button off an auto-play card behind the age gate', () => {
    render(<VideoCard video={makeVideo({ ageRestricted: true })} onEnterFullscreen={vi.fn()} />);

    expect(screen.getByText('Log in to view')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enter fullscreen' })).not.toBeInTheDocument();
  });

  it('requests nothing behind a card’s content warning when its thumbnail is the video itself', () => {
    render(<VideoCard
      video={makeVideo({ contentWarnings: ['spoiler'], thumbnailUrl: 'https://media.divine.video/video-1' })}
      mode="thumbnail"
    />);

    expect(screen.getByTestId('content-warning-overlay').querySelector('img')).toBeNull();
  });

  it('age-gates a card its creator labeled gambling', () => {
    render(<VideoCard video={makeVideo({ contentWarnings: ['gambling'] })} mode="thumbnail" />);

    expect(screen.getByText('Log in to view')).toBeInTheDocument();
    expect(screen.queryByTestId('thumbnail-player')).not.toBeInTheDocument();
  });

  it('lets the title break mid-word so a long unbroken run wraps instead of overflowing', () => {
    // break-words keeps the title inside its box; the feed grid's grid-cols-1 is what
    // keeps the card from widening. tests/visual/video-card-layout.spec.ts measures both.
    const unbrokenTitle = `singing #showoffnostr:npub1${'x'.repeat(58)}`;
    render(<VideoCard video={makeVideo({ title: unbrokenTitle, content: '' })} mode="thumbnail" />);

    expect(screen.getByRole('heading', { level: 3 })).toHaveClass('break-words');
  });

  it('wraps the action row so a narrow card does not clip More options', () => {
    // The card clips its own overflow, so on a phone a row that cannot wrap
    // hides its last buttons. tests/visual/video-card-layout.spec.ts measures it.
    render(<VideoCard video={makeVideo()} mode="thumbnail" />);

    const actions = screen.getByTestId('video-card-actions');
    expect(actions).toHaveClass('flex-wrap');
    expect(within(actions).getByRole('button', { name: 'More options' })).toBeInTheDocument();
  });

  it('allows sharing but hides Divine-only interactions on a referenced external video kind', () => {
    const video = makeVideo({ kind: 34235 });
    render(<VideoCard video={video} />);

    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
    for (const action of ['Like', 'Repost', 'Comment', 'Lists']) {
      expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument();
    }
  });

  it('passes a primary HLS stream to the player even when the video has no duration', () => {
    const video = makeVideo({ kind: 21, videoUrl: 'https://media.example/clip.m3u8?token=fixture', duration: undefined });
    render(<VideoCard video={video} />);

    expect(screen.getByTestId(`video-player-${video.id}`)).toHaveAttribute('data-hls-url', video.videoUrl);
  });

  it('falls back to HLS when the MP4 fails, unless that stream is known to be missing', async () => {
    const videoUrl = `https://media.divine.video/${'5e'.repeat(32)}`;
    const hlsUrl = `${videoUrl}/hls/master.m3u8`;
    const video = makeVideo({ videoUrl, hlsUrl, duration: 6 });
    const fail = () => fireEvent.click(screen.getByRole('button', { name: `fail-video-${video.id}` }));

    const first = render(<VideoCard video={video} />);
    fail();
    expect(screen.getByTestId(`video-player-${video.id}`)).toHaveAttribute('data-hls-url', hlsUrl);
    first.unmount();

    markHlsUnavailable(hlsUrl);
    vi.stubEnv('VITE_BUNNY_PLAYBACK_CANARY_ENABLED', 'true');
    try {
      await selectBunnyPlaybackPaths('5e'.repeat(32), {
        fetchFn: vi.fn().mockResolvedValue(new Response(JSON.stringify({ version: 1, host: BUNNY_PLAYBACK_HOST, paths: [] }))),
      });
      render(<VideoCard video={video} />);
      fail();
      expect(screen.queryByTestId(`video-player-${video.id}`)).not.toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('skips a cached canonical HLS refusal immediately when Bunny canary selection is disabled', () => {
    const hash = '5f'.repeat(32);
    const videoUrl = `https://media.divine.video/${hash}`;
    const hlsUrl = `${videoUrl}/hls/master.m3u8`;
    markHlsUnavailable(hlsUrl);
    const video = makeVideo({ videoUrl, hlsUrl, duration: 6 });
    render(<VideoCard video={video} />);
    fireEvent.click(screen.getByRole('button', { name: `fail-video-${video.id}` }));
    expect(screen.queryByTestId(`video-player-${video.id}`)).not.toBeInTheDocument();
  });

  it.each([['approved', 'ae'], ['unknown', 'bf']])('allows an HLS fallback when the Bunny selection is %s despite a cached canonical refusal', async (selection, hashByte) => {
    vi.stubEnv('VITE_BUNNY_PLAYBACK_CANARY_ENABLED', 'true');
    try {
      const hash = hashByte.repeat(32);
      const videoUrl = `https://media.divine.video/${hash}`;
      const hlsUrl = `${videoUrl}/hls/master.m3u8`;
      markHlsUnavailable(hlsUrl);
      if (selection === 'approved') {
        await selectBunnyPlaybackPaths(hash, {
          fetchFn: vi.fn().mockResolvedValue(new Response(JSON.stringify({ version: 1, host: BUNNY_PLAYBACK_HOST, paths: [`/${hash}/hls/master.m3u8`] }))),
        });
      }
      const video = makeVideo({ videoUrl, hlsUrl, duration: 6 });
      render(<VideoCard video={video} />);
      fireEvent.click(screen.getByRole('button', { name: `fail-video-${video.id}` }));
      expect(screen.getByTestId(`video-player-${video.id}`)).toHaveAttribute('data-hls-url', hlsUrl);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('renders the native playback total instead of raw loop count', () => {
    render(
      <VideoCard
        video={makeVideo({
          loopCount: 10,
          isVineMigrated: false,
        })}
        viewCount={31}
      />
    );

    expect(screen.getByText('31 Loops')).toBeInTheDocument();
    expect(screen.queryByText('10 Classic Loops')).not.toBeInTheDocument();
  });

  it('uses native loop labeling for non-migrated videos with old publish timestamps', () => {
    render(
      <VideoCard
        video={makeVideo({
          loopCount: 10,
          isVineMigrated: false,
          originalVineTimestamp: 1_400_000_000,
        })}
        viewCount={31}
      />
    );

    expect(screen.getByText('31 Loops')).toBeInTheDocument();
    expect(screen.queryByText('10 Classic Loops')).not.toBeInTheDocument();
  });

  it('keeps migrated Vine cards on the archived loop count', () => {
    render(
      <VideoCard
        video={makeVideo({
          loopCount: 10,
          isVineMigrated: true,
          originalVineTimestamp: 1_400_000_000,
        })}
        viewCount={31}
      />
    );

    expect(screen.getByText('10 Classic Loops')).toBeInTheDocument();
    expect(screen.queryByText('31 Loops')).not.toBeInTheDocument();
  });

  it('lets failed playback be retried without remounting the card', () => {
    const video = makeVideo({
      hlsUrl: `${baseVideo.videoUrl}/hls/master.m3u8`,
    });
    render(<VideoCard video={video} />);

    fireEvent.click(screen.getByLabelText(`fail-video-${video.id}`));
    expect(screen.getByTestId(`video-player-${video.id}`)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(`fail-video-${video.id}`));
    expect(screen.getByText('Failed to load video')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    expect(screen.getByTestId(`video-player-${video.id}`)).toBeInTheDocument();
    expect(screen.queryByText('Failed to load video')).not.toBeInTheDocument();
  });

  it('shows error directly without speculative HLS retry when no HLS stream was advertised', () => {
    const video = makeVideo();
    render(<VideoCard video={video} />);

    fireEvent.click(screen.getByLabelText(`fail-video-${video.id}`));
    expect(screen.getByText('Failed to load video')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(screen.getByTestId(`video-player-${video.id}`)).toBeInTheDocument();
  });

  describe('self-moderation affordances', () => {
    it('hides report and mute actions on the viewer\'s own video', () => {
      authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'f'.repeat(64) } });
      render(<VideoCard video={baseVideo} />);

      expect(screen.queryByText('Report video')).not.toBeInTheDocument();
      expect(screen.queryByText('Report user')).not.toBeInTheDocument();
      expect(screen.queryByText(/^Mute /)).not.toBeInTheDocument();
    });

    it('shows report and mute actions on another user\'s video', () => {
      authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
      render(<VideoCard video={baseVideo} />);

      expect(screen.getByText('Report video')).toBeInTheDocument();
      expect(screen.getByText('Report user')).toBeInTheDocument();
      expect(screen.getByText(/^Mute /)).toBeInTheDocument();
    });
  });

  describe('lazy dialogs', () => {
    beforeEach(() => {
      dialogMocks.failingChunks.clear();
      dialogMocks.reloadAfterModuleLoadFailure.mockClear();
    });

    it('keeps the card up when a dialog chunk fails to load, and still tries the reload recovery', async () => {
      dialogMocks.failingChunks.add('VideoCommentsModal');
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const onCloseComments = vi.fn();
        const { rerender } = render(
          <VideoCard video={baseVideo} likeCount={3} showComments onCloseComments={onCloseComments} />,
        );

        await waitFor(() => expect(dialogMocks.reloadAfterModuleLoadFailure).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('button', { name: 'Reload page' })).toBeVisible();
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        expect(onCloseComments).toHaveBeenCalledTimes(1);
        rerender(<VideoCard video={baseVideo} likeCount={3} />);
        expect(screen.getByRole('button', { name: 'View who liked this video' })).toBeInTheDocument();
        expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
      } finally {
        consoleError.mockRestore();
      }
    });

    it('keeps the card and its other dialogs working when one dialog chunk fails to load', async () => {
      authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });
      dialogMocks.failingChunks.add('ReportContentDialog');
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        render(<VideoCard video={baseVideo} likeCount={3} />);

        fireEvent.click(screen.getByText('Report video'));
        await waitFor(() => expect(dialogMocks.reloadAfterModuleLoadFailure).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('button', { name: 'Reload page' })).toBeVisible();
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

        fireEvent.click(screen.getByRole('button', { name: 'View who liked this video' }));
        expect(await screen.findByTestId('reactions-modal')).toHaveAttribute('data-open', 'true');
        expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
      } finally {
        consoleError.mockRestore();
      }
    });

    // Every lazy dialog site needs its own boundary; one row per site not covered above.
    it.each([
      { chunk: 'AddToListDialog', viewer: 'a', open: () => screen.getByRole('button', { name: 'Lists' }) },
      { chunk: 'ReportContentDialog', viewer: 'a', open: () => screen.getByText('Report user') },
      { chunk: 'DeleteVideoDialog', viewer: 'f', open: () => screen.getByText('Delete video') },
      { chunk: 'ViewSourceDialog', viewer: 'a', open: () => screen.getByText('View source') },
      { chunk: 'VideoReactionsModal', viewer: 'a', open: () => screen.getByRole('button', { name: 'View who liked this video' }) },
    ])('keeps the card up when the $chunk chunk fails to load', async ({ chunk, viewer, open }) => {
      authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: viewer.repeat(64) } });
      dialogMocks.failingChunks.add(chunk);
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        render(<VideoCard video={baseVideo} likeCount={3} />);

        fireEvent.click(open());
        await waitFor(() => expect(dialogMocks.reloadAfterModuleLoadFailure).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('button', { name: 'Reload page' })).toBeVisible();
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        expect(screen.getByRole('button', { name: 'View who liked this video' })).toBeInTheDocument();
        expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
      } finally {
        consoleError.mockRestore();
      }
    });

    it('does not mount any lazy dialogs on initial render and loads add-to-list when opened', async () => {
      render(<VideoCard video={baseVideo} likeCount={5} />);

      expect(screen.queryByTestId('comments-modal')).not.toBeInTheDocument();
      expect(screen.queryByTestId('reactions-modal')).not.toBeInTheDocument();
      expect(screen.queryByTestId('add-to-list-dialog')).not.toBeInTheDocument();
      expect(screen.queryByTestId('report-content-dialog-video')).not.toBeInTheDocument();
      expect(screen.queryByTestId('delete-video-dialog')).not.toBeInTheDocument();
      expect(screen.queryByTestId('view-source-dialog')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Lists' }));
      expect(await screen.findByTestId('add-to-list-dialog')).toBeInTheDocument();
    });

    it('keeps the zap flow out of the code a card loads with', () => {
      expect(zapFlowLoadedWithCard).toBe(false);
    });

    it('keeps ZapButton reachable even when the loaded profile shows no Lightning address', () => {
      vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
      vi.stubEnv('VITE_CASHU_NUTZAPS_ENABLED', 'true');
      authMocks.useCurrentUser.mockReturnValue({ user: { pubkey: 'a'.repeat(64) } });

      try {
        // The feed's profile is not authoritative, so the Zap entry point stays
        // reachable for live routing checks and history.
        const { rerender } = render(<VideoCard video={baseVideo} />);
        expect(screen.getByTestId('zap-button')).toBeInTheDocument();

        // Remains reachable when nutzap send is disabled so verified history stays viewable.
        vi.stubEnv('VITE_CASHU_NUTZAPS_ENABLED', 'false');
        rerender(<VideoCard video={baseVideo} />);
        expect(screen.getByTestId('zap-button')).toBeInTheDocument();

        // Still hidden completely when the wallet feature flag is off.
        vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'false');
        rerender(<VideoCard video={baseVideo} />);
        expect(screen.queryByTestId('zap-button')).not.toBeInTheDocument();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('asks for every dialog chunk to be fetched once the page is idle', async () => {
      render(<VideoCard video={baseVideo} />);

      expect(dialogMocks.prefetchWhenIdle).toHaveBeenCalled();
      const [loaders] = dialogMocks.prefetchWhenIdle.mock.calls[0] as [Array<() => Promise<object>>];
      const exported = (await Promise.all(loaders.map((load) => load()))).flatMap((mod) => Object.keys(mod));
      expect(exported).toEqual(expect.arrayContaining([
        'VideoCommentsModal',
        'VideoReactionsModal',
        'AddToListDialog',
        'ReportContentDialog',
        'DeleteVideoDialog',
        'ViewSourceDialog',
      ]));
    });

    it('mounts the comments modal only once comments open, after its chunk loads', async () => {
      const { rerender } = render(<VideoCard video={baseVideo} />);
      expect(screen.queryByTestId('comments-modal')).not.toBeInTheDocument();

      rerender(<VideoCard video={baseVideo} showComments />);

      expect(await screen.findByTestId('comments-modal')).toHaveAttribute('data-open', 'true');
    });

    it('asks the parent to close comments when the modal closes', async () => {
      const onCloseComments = vi.fn();
      render(<VideoCard video={baseVideo} showComments onCloseComments={onCloseComments} />);

      fireEvent.click(await screen.findByRole('button', { name: 'Close comments' }));

      expect(onCloseComments).toHaveBeenCalledTimes(1);
    });

    it('opens the likes and reposts lists from their counts', async () => {
      render(<VideoCard video={baseVideo} likeCount={3} repostCount={2} />);
      expect(screen.queryByTestId('reactions-modal')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'View who liked this video' }));
      const modal = await screen.findByTestId('reactions-modal');
      expect(modal).toHaveAttribute('data-open', 'true');
      expect(modal).toHaveAttribute('data-type', 'likes');

      fireEvent.click(screen.getByRole('button', { name: 'Close reactions' }));
      fireEvent.click(screen.getByRole('button', { name: 'View who reposted this video' }));
      expect(await screen.findByTestId('reactions-modal')).toHaveAttribute('data-type', 'reposts');
    });

    // Radix plays a dialog's exit animation only while the Dialog stays mounted with
    // open={false}; unmounting on close would make it vanish in a single frame.
    it('keeps the reactions list mounted and closed after it closes, so it can animate out', async () => {
      render(<VideoCard video={baseVideo} repostCount={2} />);
      fireEvent.click(screen.getByRole('button', { name: 'View who reposted this video' }));

      fireEvent.click(await screen.findByRole('button', { name: 'Close reactions' }));

      const modal = screen.getByTestId('reactions-modal');
      expect(modal).toHaveAttribute('data-open', 'false');
      expect(modal).toHaveAttribute('data-type', 'reposts');
    });

    it('keeps the comments modal mounted and closed after comments close, so it can animate out', async () => {
      const { rerender } = render(<VideoCard video={baseVideo} showComments />);
      await screen.findByTestId('comments-modal');

      rerender(<VideoCard video={baseVideo} showComments={false} />);

      expect(screen.getByTestId('comments-modal')).toHaveAttribute('data-open', 'false');
    });
  });
});
