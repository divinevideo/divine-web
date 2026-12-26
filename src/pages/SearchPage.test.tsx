import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  ButtonHTMLAttributes,
  ContextType,
  HTMLAttributes,
  ImgHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
} from 'react';
import { nip19 } from 'nostr-tools';
import { initializeI18n } from '@/lib/i18n';
import { trackSearch } from '@/lib/analytics';
import { useSeoMeta } from '@unhead/react';
import { SYNTHETIC_NSEC } from '@/test/secretKeyFixture';
import { PagePerformanceContext } from '@/contexts/PagePerformanceContext';
import SearchPage from './SearchPage';

const {
  mockNavigate,
  mockFetchEventById,
  mockFetchVideoById,
  mockNostrQuery,
  mockUseInfiniteSearchVideos,
  mockUseSearchUsers,
  mockUseSearchHashtags,
  mockUseNip05Validation,
  mockEnterFullscreen,
  mockSetVideosForFullscreen,
  mockUpdateVideos,
  mockInfiniteScroll,
} = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockFetchEventById: vi.fn(),
  mockFetchVideoById: vi.fn(),
  mockNostrQuery: vi.fn(),
  mockUseInfiniteSearchVideos: vi.fn(),
  mockUseSearchUsers: vi.fn(),
  mockUseSearchHashtags: vi.fn(),
  mockUseNip05Validation: vi.fn(),
  mockEnterFullscreen: vi.fn(),
  mockSetVideosForFullscreen: vi.fn(),
  mockUpdateVideos: vi.fn(),
  mockInfiniteScroll: vi.fn(),
}));

vi.mock('@unhead/react', () => ({
  useSeoMeta: vi.fn(),
}));

vi.mock('@/lib/analytics', () => ({
  trackSearch: vi.fn(),
}));

vi.mock('@/components/ui/input', () => ({
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
}));

vi.mock('@/components/ui/tabs', () => ({
  Tabs: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TabsList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TabsTrigger: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
  TabsContent: ({ children, value }: { children: ReactNode; value: string }) => <div data-testid={`tab-${value}`}>{children}</div>,
}));

vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/components/ui/card', () => ({
  Card: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  CardContent: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  CardHeader: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  CardDescription: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  CardTitle: ({ children, ...props }: HTMLAttributes<HTMLHeadingElement>) => <h3 {...props}>{children}</h3>,
}));

vi.mock('@/components/ui/skeleton', () => ({
  Skeleton: (props: HTMLAttributes<HTMLDivElement>) => <div {...props} />,
}));

vi.mock('@/components/ui/badge', () => ({
  Badge: ({ children, ...props }: HTMLAttributes<HTMLSpanElement>) => <span {...props}>{children}</span>,
}));

vi.mock('@/components/ui/avatar', () => ({
  Avatar: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  AvatarImage: (props: ImgHTMLAttributes<HTMLImageElement>) => <img {...props} />,
  AvatarFallback: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
}));

// Bare VideoCard mock: search results MUST NOT render this directly because
// it has no metrics wrapper, which means viewCount/loopCount can never display.
// The presence of `bare-video-card-*` in a test render is a regression.
vi.mock('@/components/VideoCard', () => ({
  VideoCard: ({ video }: { video: { id: string } }) => (
    <div data-testid={`bare-video-card-${video.id}`}>bare {video.id}</div>
  ),
}));

vi.mock('@/components/VideoCardWithMetrics', () => ({
  VideoCardWithMetrics: ({
    video,
    navigationContext,
    index,
    navigationIndex,
  }: {
    video: { id: string };
    navigationContext?: { source: string; query?: string; sortMode?: string };
    index?: number;
    navigationIndex?: number;
  }) => {
    const href = navigationContext
      ? `/video/${video.id}?source=${navigationContext.source}&q=${navigationContext.query}&sort=${navigationContext.sortMode}&index=${navigationIndex ?? index}`
      : `/video/${video.id}`;

    return (
      <button data-testid={`video-card-${video.id}`} data-position={index} onClick={() => mockNavigate(href)}>
        open {video.id}
      </button>
    );
  },
}));

vi.mock('react-infinite-scroll-component', () => ({
  default: ({ children, dataLength }: { children: ReactNode; dataLength: number }) => {
    mockInfiniteScroll({ dataLength });
    return <div>{children}</div>;
  },
}));

vi.mock('@/hooks/useSubdomainNavigate', () => ({
  useSubdomainNavigate: () => mockNavigate,
}));

vi.mock('@/contexts/FullscreenFeedContext', () => ({
  useFullscreenFeed: () => ({
    setVideosForFullscreen: mockSetVideosForFullscreen,
    enterFullscreen: mockEnterFullscreen,
    updateVideos: mockUpdateVideos,
  }),
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockNostrQuery,
    },
  }),
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      relayUrl: 'wss://relay.divine.video',
      relayUrls: ['wss://relay.divine.video'],
    },
  }),
}));

const ageRestrictedOverride = vi.hoisted(() => ({
  hide: null as ((video: { id: string }) => boolean) | null,
}));

// Passes through to the real hook unless a test sets which videos it hides.
vi.mock('@/hooks/useAgeRestrictedPreference', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useAgeRestrictedPreference')>();
  return {
    ...actual,
    useAgeRestrictedPreference: () => {
      const preference = actual.useAgeRestrictedPreference();
      const hide = ageRestrictedOverride.hide;
      return hide ? { ...preference, shouldHideVideo: hide } : preference;
    },
  };
});

vi.mock('@/hooks/useInfiniteSearchVideos', () => ({
  useInfiniteSearchVideos: mockUseInfiniteSearchVideos,
}));

vi.mock('@/hooks/useSearchUsers', () => ({
  useSearchUsers: mockUseSearchUsers,
}));

vi.mock('@/hooks/useNip05Validation', () => ({
  useNip05Validation: mockUseNip05Validation,
}));

vi.mock('@/hooks/useSearchHashtags', () => ({
  useSearchHashtags: mockUseSearchHashtags,
}));

vi.mock('@/lib/funnelcakeClient', () => ({
  fetchVideoById: mockFetchVideoById,
}));

vi.mock('@/lib/eventLookup', () => ({
  fetchEventById: mockFetchEventById,
}));

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderPage(initialEntries: string[] = ['/search'], reportReady: ContextType<typeof PagePerformanceContext> = null) {
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        {reportReady ? (
          <PagePerformanceContext.Provider value={reportReady}>
            <SearchPage />
          </PagePerformanceContext.Provider>
        ) : <SearchPage />}
        <LocationDisplay />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderPageInBrowser(path: string) {
  window.history.pushState(null, '', path);
  const queryClient = createTestQueryClient();
  return render(
    renderPageWithBrowserRouter(queryClient)
  );
}

function renderPageWithBrowserRouter(queryClient = createTestQueryClient()) {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <SearchPage />
        <LocationDisplay />
      </BrowserRouter>
    </QueryClientProvider>
  );
}

function LocationDisplay() {
  const location = useLocation();
  return (
    <div data-testid="location-display">
      {location.pathname}
      {location.search}
    </div>
  );
}

describe('SearchPage', () => {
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
    vi.clearAllMocks();
    ageRestrictedOverride.hide = null;
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 0,
    });
    mockUseSearchUsers.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
    });
    mockUseSearchHashtags.mockImplementation(({ query }: { query: string }) => ({
      data: query ? [] : [],
      isLoading: false,
      error: null,
    }));
    // Default: NIP-05 not yet validated, so cards show the legacy @username.
    mockUseNip05Validation.mockReturnValue({
      isValid: false,
      isLoading: false,
      isInvalid: true,
      state: 'invalid',
      nip05: undefined,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    window.history.pushState(null, '', '/');
  });

  it('reports an empty video search when only another filter has results', () => {
    mockUseSearchHashtags.mockReturnValue({
      data: [{ hashtag: 'synthetic', video_count: 1 }],
      isLoading: false,
      error: null,
    });
    const reportReady = vi.fn();

    renderPage(['/search?q=synthetic&filter=videos'], reportReady);

    expect(screen.getByText('Nada. Try something different?')).toBeInTheDocument();
    expect(reportReady).toHaveBeenCalledExactlyOnceWith('empty');
  });

  describe('with input that looks like a secret key', () => {
    const WARNING = /looks like a secret key/i;

    function expectNoKeyOutsideTheInput() {
      expect(document.body.textContent?.toLowerCase()).not.toContain('nsec1');
      expect(screen.getByTestId('location-display').textContent?.toLowerCase()).not.toContain('nsec1');
      expect(JSON.stringify(vi.mocked(useSeoMeta).mock.calls).toLowerCase()).not.toContain('nsec1');
    }

    it('warns without echoing the key, and searches, looks up, tracks and navigates nothing', async () => {
      vi.useFakeTimers();
      mockUseInfiniteSearchVideos.mockReturnValue({
        data: { pages: [{ videos: [{ id: 'video-1', pubkey: 'a'.repeat(64) }] }] },
        fetchNextPage: vi.fn(),
        hasNextPage: false,
        isLoading: false,
        error: null,
        fetchedCount: 1,
      });

      renderPage();
      const input = screen.getByRole('textbox');

      fireEvent.paste(input, {
        clipboardData: {
          getData: () => SYNTHETIC_NSEC,
        },
      });
      fireEvent.change(input, { target: { value: SYNTHETIC_NSEC } });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200);
      });

      expect(screen.getByRole('alert').textContent).toMatch(WARNING);
      expect(screen.queryByTestId('video-card-video-1')).not.toBeInTheDocument();
      expect(screen.queryByText('Play all')).not.toBeInTheDocument();
      expect(mockFetchVideoById).not.toHaveBeenCalled();
      expect(mockFetchEventById).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(trackSearch).not.toHaveBeenCalled();
      expect(screen.getByTestId('location-display').textContent).toBe('/search');
      expectNoKeyOutsideTheInput();
    });

    it('warns for a key typed among other words', async () => {
      vi.useFakeTimers();

      renderPage();
      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: `is this ${SYNTHETIC_NSEC.toUpperCase()} safe` },
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200);
      });

      expect(screen.getByRole('alert').textContent).toMatch(WARNING);
      expect(trackSearch).not.toHaveBeenCalled();
      expect(screen.getByTestId('location-display').textContent).toBe('/search');
      expectNoKeyOutsideTheInput();
    });

    it.each([
      `https://vine.co/v/${SYNTHETIC_NSEC}`,
      `34236:${'a'.repeat(64)}:${SYNTHETIC_NSEC}`,
    ])('applies the warning before direct navigation for input %s', async (value) => {
      vi.useFakeTimers();
      renderPage();
      const input = screen.getByRole('textbox');

      fireEvent.paste(input, { clipboardData: { getData: () => value } });
      expect(mockNavigate).not.toHaveBeenCalled();
      fireEvent.change(input, { target: { value } });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200);
      });

      expect(screen.getByRole('alert').textContent).toMatch(WARNING);
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(mockFetchVideoById).not.toHaveBeenCalled();
      expect(mockFetchEventById).not.toHaveBeenCalled();
      expect(trackSearch).not.toHaveBeenCalled();
      expectNoKeyOutsideTheInput();
    });

    it('takes the key back out of the address without adding a history entry', async () => {
      vi.useFakeTimers();
      const pushStateSpy = vi.spyOn(window.history, 'pushState');

      try {
        renderPageInBrowser(`/search?q=${SYNTHETIC_NSEC}&sort=top`);
        pushStateSpy.mockClear();

        // Removed at once, without waiting out the usual typing debounce
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });

        expect(screen.getByRole('alert').textContent).toMatch(WARNING);
        expect(window.location.search).toBe('?sort=top');
        expect(pushStateSpy).not.toHaveBeenCalled();
        expect(trackSearch).not.toHaveBeenCalled();
        expectNoKeyOutsideTheInput();
      } finally {
        pushStateSpy.mockRestore();
      }
    });

    it('shows no next-page button for earlier results under the warning', () => {
      // The video query is debounced, so earlier results with hidden
      // age-restricted videos are still loaded when the key is entered.
      ageRestrictedOverride.hide = video => video.id === 'hidden-video';
      mockUseInfiniteSearchVideos.mockReturnValue({
        data: {
          pages: [{
            videos: [
              { id: 'shown-video', pubkey: 'a'.repeat(64) },
              { id: 'hidden-video', pubkey: 'b'.repeat(64) },
            ],
          }],
        },
        fetchNextPage: vi.fn(),
        hasNextPage: true,
        isLoading: false,
        error: null,
        fetchedCount: 2,
      });

      renderPage([`/search?q=${SYNTHETIC_NSEC}&filter=videos`]);

      expect(screen.getByRole('alert').textContent).toMatch(WARNING);
      expect(screen.queryByRole('button', { name: 'Go to next page' })).toBeNull();
    });

    it('takes a key in a repeated q back out of the address at once', async () => {
      vi.useFakeTimers();

      renderPageInBrowser(`/search?q=cats&q=${SYNTHETIC_NSEC}&sort=top`);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });

      expect(screen.getByRole('alert').textContent).toMatch(WARNING);
      expect(window.location.search).toBe('?sort=top');
      expect(trackSearch).not.toHaveBeenCalled();
    });

    it('searches normally again once the key is gone', async () => {
      vi.useFakeTimers();

      renderPage();
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: SYNTHETIC_NSEC } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      fireEvent.change(input, { target: { value: 'cats' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200);
      });

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByTestId('location-display').textContent).toBe('/search?q=cats');
      expect(trackSearch).toHaveBeenCalledWith('cats', 'all', 0);
    });
  });

  it('clears the blur suggestion timeout on unmount', async () => {
    vi.useFakeTimers();

    const { unmount } = renderPage();
    const input = screen.getByRole('textbox');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    fireEvent.focus(input);
    fireEvent.blur(input);

    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('navigates directly when the query is an npub', () => {
    const npub = nip19.npubEncode('f'.repeat(64));

    renderPage();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: npub } });

    expect(mockNavigate).toHaveBeenCalledWith(`/profile/${npub}`);
    expect(mockFetchVideoById).not.toHaveBeenCalled();
  });

  it('navigates immediately when a Vine clip URL is pasted', () => {
    renderPage();
    const input = screen.getByRole('textbox');

    fireEvent.paste(input, {
      clipboardData: {
        getData: () => 'https://vine.co/v/hBFP5LFKUOU',
      },
    });

    expect(mockNavigate).toHaveBeenCalledWith('/video/hBFP5LFKUOU');
    expect(mockFetchVideoById).not.toHaveBeenCalled();
  });

  it('navigates immediately when a Vine user URL is pasted', () => {
    renderPage();
    const input = screen.getByRole('textbox');

    fireEvent.paste(input, {
      clipboardData: {
        getData: () => 'https://vine.co/u/1080167736266633216',
      },
    });

    expect(mockNavigate).toHaveBeenCalledWith('/u/1080167736266633216');
    expect(mockFetchVideoById).not.toHaveBeenCalled();
  });

  it('looks up pasted short d tags and navigates to the matching video', async () => {
    mockFetchVideoById.mockResolvedValue({
      id: 'e'.repeat(64),
      d_tag: 'clip-7',
    });

    renderPage();
    const input = screen.getByRole('textbox');

    fireEvent.paste(input, {
      clipboardData: {
        getData: () => 'clip-7',
      },
    });
    fireEvent.change(input, { target: { value: 'clip-7' } });

    await waitFor(() => {
      expect(mockFetchVideoById).toHaveBeenCalledWith(
        'https://api.divine.video',
        'clip-7',
        undefined,
        expect.any(AbortSignal),
      );
    });

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/video/clip-7');
    });
  });

  it('resolves bare pasted Vine clip IDs through the opaque video lookup flow', async () => {
    vi.useFakeTimers();
    mockFetchVideoById.mockResolvedValue({
      id: 'e'.repeat(64),
      d_tag: 'hBFP5LFKUOU',
    });

    renderPage();
    const input = screen.getByRole('textbox');

    fireEvent.paste(input, {
      clipboardData: {
        getData: () => 'hBFP5LFKUOU',
      },
    });
    fireEvent.change(input, { target: { value: 'hBFP5LFKUOU' } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
    });

    expect(mockFetchVideoById).toHaveBeenCalledWith(
      'https://api.divine.video',
      'hBFP5LFKUOU',
      undefined,
      expect.any(AbortSignal),
    );
    expect(mockNavigate).toHaveBeenCalledWith('/video/hBFP5LFKUOU');
  });

  it.each([1, 34236])('resolves an exact raw event ID of kind %i', async kind => {
    vi.useFakeTimers();

    const eventId = 'e'.repeat(64);
    mockFetchEventById.mockResolvedValue({
      id: eventId,
      pubkey: 'f'.repeat(64),
      created_at: 1_700_000_000,
      kind,
      tags: [],
      content: 'hello',
      sig: '0'.repeat(128),
    });

    renderPage();
    await act(async () => {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: eventId } });
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(mockFetchEventById).toHaveBeenCalledWith(
      { query: mockNostrQuery },
      eventId,
      expect.any(AbortSignal),
      { relayUrls: ['wss://relay.divine.video'] },
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockNavigate).toHaveBeenCalledWith(kind === 34236 ? `/video/${nip19.noteEncode(eventId)}` : `/event/${eventId}`);
  });

  it('opens video results with bounded search context', async () => {
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: {
        pages: [{
          videos: [
            { id: 'video-1', pubkey: 'a'.repeat(64) },
            { id: 'video-2', pubkey: 'b'.repeat(64) },
          ],
        }],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 2,
    });

    renderPage(['/search?q=twerking&filter=videos&sort=top']);

    fireEvent.click(screen.getAllByTestId('video-card-video-2')[0]!);

    expect(mockNavigate).toHaveBeenCalledWith('/video/video-2?source=search&q=twerking&sort=top&index=1');
  });

  it('hides restricted search results without changing original navigation indices', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify(['discovered']));
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [
        { id: 'restricted', pubkey: 'a'.repeat(64), ageRestricted: true },
        { id: 'discovered', pubkey: 'b'.repeat(64) },
        { id: 'public', pubkey: 'c'.repeat(64) },
      ] }] },
      fetchNextPage: vi.fn(), hasNextPage: false, isLoading: false, error: null, fetchedCount: 3,
    });

    renderPage(['/search?q=loops&filter=videos&sort=top']);

    expect(screen.queryByTestId('video-card-restricted')).not.toBeInTheDocument();
    expect(screen.queryByTestId('video-card-discovered')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('video-card-public')[0]).toHaveAttribute('data-position', '0');
    fireEvent.click(screen.getAllByTestId('video-card-public')[0]!);
    expect(mockNavigate).toHaveBeenCalledWith('/video/public?source=search&q=loops&sort=top&index=2');
  });

  it('reports raw query result count independently of browser hiding', async () => {
    vi.useFakeTimers();
    localStorage.setItem('hide-age-restricted-videos', 'true');
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [
        { id: 'restricted', pubkey: 'a'.repeat(64), ageRestricted: true },
        { id: 'public', pubkey: 'b'.repeat(64) },
      ] }] },
      fetchNextPage: vi.fn(), hasNextPage: false, isLoading: false, error: null, fetchedCount: 2,
    });
    renderPage(['/search?q=loops&filter=videos']);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(trackSearch).toHaveBeenLastCalledWith('loops', 'videos', 2);
  });

  it('offers to restore search results when every loaded video is hidden', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    const fetchNextPage = vi.fn();
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [{ id: 'restricted', pubkey: 'a'.repeat(64), ageRestricted: true }] }] },
      fetchNextPage, hasNextPage: true, isLoading: false, error: null, fetchedCount: 1,
    });
    renderPage(['/search?q=loops&filter=videos']);

    fireEvent.click(screen.getAllByRole('button', { name: /go to next page/i })[0]!);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole('button', { name: /show age-restricted videos/i })[0]!);

    expect(screen.getAllByTestId('video-card-restricted').length).toBeGreaterThan(0);
  });

  it('can page a short partially hidden result set without requiring a scroll event', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    const fetchNextPage = vi.fn();
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [{ id: 'hidden', ageRestricted: true }, { id: 'public', pubkey: 'a'.repeat(64) }] }] },
      fetchNextPage, hasNextPage: true, isLoading: false, isFetchingNextPage: false, error: null, fetchedCount: 2,
    });
    renderPage(['/search?q=loops&filter=videos']);
    fireEvent.click(screen.getAllByRole('button', { name: /go to next page/i })[0]);
    expect(fetchNextPage).toHaveBeenCalledOnce();
  });

  it('does not add recovery paging on the default unfiltered search path', () => {
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [{ id: 'public', pubkey: 'a'.repeat(64) }] }] },
      fetchNextPage: vi.fn(), hasNextPage: true, isLoading: false, error: null, fetchedCount: 1,
    });
    renderPage(['/search?q=loops&filter=videos']);
    expect(screen.queryByRole('button', { name: /go to next page/i })).not.toBeInTheDocument();
  });

  it('does not page unseen extra rows once the All tab already shows six videos', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: Array.from({ length: 9 }, (_, index) => ({
        id: `result-${index}`, pubkey: 'a'.repeat(64), ageRestricted: index === 0,
      })) }] },
      fetchNextPage: vi.fn(), hasNextPage: true, isLoading: false, error: null, fetchedCount: 9,
    });
    renderPage(['/search?q=loops']);
    expect(screen.queryByRole('button', { name: /go to next page/i })).not.toBeInTheDocument();
  });

  it('explains fully hidden videos inside the All tab even when users also match', () => {
    localStorage.setItem('hide-age-restricted-videos', 'true');
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [{ id: 'hidden', ageRestricted: true }] }] },
      fetchNextPage: vi.fn(), hasNextPage: true, isLoading: false, error: null, fetchedCount: 1,
    });
    mockUseSearchUsers.mockReturnValue({ data: [{ pubkey: 'a'.repeat(64), name: 'Example' }], isLoading: false, error: null });
    renderPage(['/search?q=loops']);
    expect(within(screen.getByTestId('tab-all')).getByRole('button', { name: /show age-restricted videos/i })).toBeInTheDocument();
  });

  it('renders a play-all button for video search results and navigates with source context', async () => {
    const user = userEvent.setup();
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: {
        pages: [{
          videos: [{
            id: 'video-1',
            pubkey: 'a'.repeat(64),
            videoUrl: 'https://example.com/video-1.mp4',
          }],
        }],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 1,
    });

    renderPage(['/search?q=twerking&filter=videos']);

    const button = await screen.findByRole('button', { name: /play all/i });
    await user.click(button);

    expect(mockNavigate).toHaveBeenCalledWith('/search/play?q=twerking&filter=videos#1');
  });

  it('uses the live search state for returnTo even before the debounced url sync runs', async () => {
    const user = userEvent.setup();
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: {
        pages: [{
          videos: [{
            id: 'video-1',
            pubkey: 'a'.repeat(64),
            videoUrl: 'https://example.com/video-1.mp4',
          }],
        }],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 1,
    });

    renderPage(['/search?q=vine&filter=videos']);

    await user.clear(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), 'twerking');
    await user.click(await screen.findByRole('button', { name: /play all/i }));

    expect(mockNavigate).toHaveBeenCalledWith('/search/play?q=twerking&filter=videos#1');
  });

  it('auto-opens the existing fullscreen feed when compilation mode is present in the search url', () => {
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: {
        pages: [{
          videos: [{
            id: 'video-1',
            pubkey: 'a'.repeat(64),
            videoUrl: 'https://example.com/video-1.mp4',
          }],
        }],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 1,
    });

    renderPage(['/search?q=twerking&filter=videos&play=compilation&start=0']);

    expect(mockEnterFullscreen).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'video-1' })],
      0,
      undefined, // no series context: search results are not a series
    );
  });

  it('preserves compilation params during the debounced search url sync', async () => {
    vi.useFakeTimers();
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: {
        pages: [{
          videos: [{
            id: 'video-1',
            pubkey: 'a'.repeat(64),
            videoUrl: 'https://example.com/video-1.mp4',
          }],
        }],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 1,
    });

    renderPage(['/search?q=twerking&filter=videos&play=compilation&video=video-1']);

    await act(async () => {
      vi.advanceTimersByTime(600);
    });

    expect(screen.getByTestId('location-display').textContent).toBe(
      '/search?q=twerking&filter=videos&play=compilation&video=video-1'
    );
  });

  it('does not rewrite the same search url when only result counts change', async () => {
    vi.useFakeTimers();
    const originalReplaceState = window.history.replaceState;
    const replaceStateSpy = vi.fn(originalReplaceState.bind(window.history));
    window.history.replaceState = replaceStateSpy;

    try {
      mockUseInfiniteSearchVideos.mockReturnValue({
        data: { pages: [{ videos: [{ id: 'video-1', pubkey: 'a'.repeat(64) }] }] },
        fetchNextPage: vi.fn(),
        hasNextPage: false,
        isLoading: false,
        error: null,
        fetchedCount: 1,
      });

      const { rerender } = renderPageInBrowser('/search?q=twerking&filter=videos');
      replaceStateSpy.mockClear();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });

      expect(replaceStateSpy).not.toHaveBeenCalled();

      mockUseInfiniteSearchVideos.mockReturnValue({
        data: {
          pages: [
            { videos: [{ id: 'video-1', pubkey: 'a'.repeat(64) }] },
            { videos: [{ id: 'video-2', pubkey: 'b'.repeat(64) }] },
          ],
        },
        fetchNextPage: vi.fn(),
        hasNextPage: false,
        isLoading: false,
        error: null,
        fetchedCount: 2,
      });

      rerender(
        renderPageWithBrowserRouter()
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });

      expect(replaceStateSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('location-display').textContent).toBe('/search?q=twerking&filter=videos');
    } finally {
      window.history.replaceState = originalReplaceState;
    }
  });

  it('tracks a slow search once after results settle', async () => {
    vi.useFakeTimers();
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: true,
      error: null,
      fetchedCount: 0,
    });

    const { rerender } = renderPage(['/search?q=twerking&filter=videos']);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(trackSearch).not.toHaveBeenCalled();

    mockUseInfiniteSearchVideos.mockReturnValue({
      data: {
        pages: [
          { videos: [{ id: 'video-1', pubkey: 'a'.repeat(64) }] },
          { videos: [{ id: 'video-2', pubkey: 'b'.repeat(64) }] },
        ],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 2,
    });

    rerender(
      <QueryClientProvider client={createTestQueryClient()}>
        <MemoryRouter initialEntries={['/search?q=twerking&filter=videos']}>
          <SearchPage />
          <LocationDisplay />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(trackSearch).toHaveBeenCalledTimes(1);
    expect(trackSearch).toHaveBeenLastCalledWith('twerking', 'videos', 2);
  });

  it('does not retrack a settled search when result counts change', async () => {
    vi.useFakeTimers();
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [{ id: 'video-1', pubkey: 'a'.repeat(64) }] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 1,
    });

    const { rerender } = renderPage(['/search?q=twerking&filter=videos']);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(trackSearch).toHaveBeenCalledTimes(1);
    expect(trackSearch).toHaveBeenLastCalledWith('twerking', 'videos', 1);

    mockUseInfiniteSearchVideos.mockReturnValue({
      data: {
        pages: [
          { videos: [{ id: 'video-1', pubkey: 'a'.repeat(64) }] },
          { videos: [{ id: 'video-2', pubkey: 'b'.repeat(64) }] },
        ],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 2,
    });

    rerender(
      <QueryClientProvider client={createTestQueryClient()}>
        <MemoryRouter initialEntries={['/search?q=twerking&filter=videos']}>
          <SearchPage />
          <LocationDisplay />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(trackSearch).toHaveBeenCalledTimes(1);
  });

  // Regression: bare VideoCard hides view counts because it has no metrics
  // wrapper. Search results MUST go through VideoCardWithMetrics so loop /
  // view counts render alongside other feeds.
  it('renders the All-tab video grid via VideoCardWithMetrics, not bare VideoCard', () => {
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [{ id: 'video-1', pubkey: 'a'.repeat(64) }] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 1,
    });

    renderPage(['/search?q=dance']);

    expect(screen.getAllByTestId('video-card-video-1').length).toBeGreaterThan(0);
    expect(screen.queryAllByTestId('bare-video-card-video-1')).toHaveLength(0);
  });

  it('renders the videos-only tab grid via VideoCardWithMetrics, not bare VideoCard', () => {
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [{ id: 'video-2', pubkey: 'b'.repeat(64) }] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 1,
    });

    renderPage(['/search?q=dance&filter=videos']);

    expect(screen.getAllByTestId('video-card-video-2').length).toBeGreaterThan(0);
    expect(screen.queryAllByTestId('bare-video-card-video-2')).toHaveLength(0);
  });

  it('renders hashtag results as structured search result cards', () => {
    mockUseSearchHashtags.mockImplementation(({ query }: { query: string }) => ({
      data: query
        ? [
            {
              hashtag: 'twerking',
              video_count: 255,
              thumbnail: 'https://media.divine.video/twerking.jpg',
            },
            {
              hashtag: 'twerkingvine',
              video_count: 4,
              thumbnail: 'https://media.divine.video/twerkingvine.jpg',
            },
          ]
        : [],
      isLoading: false,
      error: null,
    }));

    renderPage(['/search?q=twerking&filter=hashtags']);

    expect(screen.getByText('2 matches for "twerking"')).toBeInTheDocument();
    expect(screen.getAllByRole('button', {
      name: 'Search hashtag #twerking, 255 videos',
    }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', {
      name: 'Search hashtag #twerkingvine, 4 videos',
    }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('img', {
      name: 'Preview for #twerking',
    })[0]).toHaveAttribute('src', 'https://media.divine.video/twerking.jpg');
    expect(screen.getAllByRole('img', {
      name: 'Preview for #twerkingvine',
    })[0]).toHaveAttribute('src', 'https://media.divine.video/twerkingvine.jpg');
  });

  it('opens the hashtag video feed when a hashtag result is clicked', async () => {
    const user = userEvent.setup();
    mockUseSearchHashtags.mockImplementation(({ query }: { query: string }) => ({
      data: query
        ? [{ hashtag: 'twerking', video_count: 255 }]
        : [],
      isLoading: false,
      error: null,
    }));

    renderPage(['/search?q=twerking&filter=hashtags']);

    await user.click(screen.getAllByRole('button', {
      name: 'Search hashtag #twerking, 255 videos',
    })[0]);

    expect(mockNavigate).toHaveBeenCalledWith('/hashtag/twerking');
  });

  it('hides a hashtag thumbnail when the media URL fails to load', async () => {
    mockUseSearchHashtags.mockImplementation(({ query }: { query: string }) => ({
      data: query
        ? [{
            hashtag: 'twerking',
            video_count: 255,
            thumbnail: 'https://media.divine.video/missing.jpg',
          }]
        : [],
      isLoading: false,
      error: null,
    }));

    renderPage(['/search?q=twerking&filter=hashtags']);

    const thumbnails = screen.getAllByRole('img', {
      name: 'Preview for #twerking',
    });
    thumbnails.forEach(thumbnail => fireEvent.error(thumbnail));

    await waitFor(() => {
      expect(screen.queryAllByRole('img', {
        name: 'Preview for #twerking',
      })).toHaveLength(0);
    });
  });

  it('defaults to hot sort when no sort param is in the URL and passes it to useInfiniteSearchVideos', () => {
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 0,
    });

    renderPage(['/search?q=dogs']);

    const lastCall = mockUseInfiniteSearchVideos.mock.calls.at(-1)?.[0];
    expect(lastCall?.sortMode).toBe('hot');

    const hotPill = screen.getByTestId('search-sort-hot');
    expect(hotPill).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('search-sort-relevance')).toHaveAttribute('aria-checked', 'false');
  });

  it('keys video infinite scroll from fetched count instead of deduped rendered count', () => {
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: {
        pages: [{
          videos: [
            { id: 'video-1', pubkey: 'a'.repeat(64), videoUrl: 'https://example.com/video-1.mp4' },
            { id: 'video-1', pubkey: 'a'.repeat(64), videoUrl: 'https://example.com/video-1-copy.mp4' },
          ],
        }],
      },
      fetchNextPage: vi.fn(),
      hasNextPage: true,
      isLoading: false,
      error: null,
      fetchedCount: 2,
    });

    renderPage(['/search?q=dogs&filter=videos']);

    expect(screen.getAllByTestId('video-card-video-1')).toHaveLength(2);
    expect(mockInfiniteScroll).toHaveBeenCalledWith({ dataLength: 2 });
  });

  it('honors the sort URL param on initial load', () => {
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 0,
    });

    renderPage(['/search?q=dogs&sort=top']);

    const lastCall = mockUseInfiniteSearchVideos.mock.calls.at(-1)?.[0];
    expect(lastCall?.sortMode).toBe('top');
    expect(screen.getByTestId('search-sort-top')).toHaveAttribute('aria-checked', 'true');
  });

  it('canonicalizes an invalid sort URL param back to hot', async () => {
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 0,
    });

    renderPage(['/search?q=dogs&sort=garbage']);

    const lastCall = mockUseInfiniteSearchVideos.mock.calls.at(-1)?.[0];
    expect(lastCall?.sortMode).toBe('hot');
    expect(screen.getByTestId('search-sort-hot')).toHaveAttribute('aria-checked', 'true');

    await waitFor(() => {
      expect(screen.getByTestId('location-display').textContent).not.toContain('sort=');
    });
  });

  it('supports roving keyboard navigation for sort radios', async () => {
    const user = userEvent.setup();
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 0,
    });

    renderPage(['/search?q=dogs']);

    const relevancePill = screen.getByTestId('search-sort-relevance');
    const hotPill = screen.getByTestId('search-sort-hot');
    const topPill = screen.getByTestId('search-sort-top');
    const controversialPill = screen.getByTestId('search-sort-controversial');

    expect(hotPill).toHaveAttribute('tabIndex', '0');
    expect(relevancePill).toHaveAttribute('tabIndex', '-1');

    hotPill.focus();
    await user.keyboard('{ArrowRight}');

    expect(topPill).toHaveFocus();
    expect(topPill).toHaveAttribute('aria-checked', 'true');
    expect(hotPill).toHaveAttribute('tabIndex', '-1');
    expect(topPill).toHaveAttribute('tabIndex', '0');

    await user.keyboard('{Home}');

    expect(relevancePill).toHaveFocus();
    expect(relevancePill).toHaveAttribute('aria-checked', 'true');

    await user.keyboard('{End}');

    expect(controversialPill).toHaveFocus();
    expect(controversialPill).toHaveAttribute('aria-checked', 'true');
  });

  it('writes sort to URL when user picks a non-default mode and omits it when hot is chosen', async () => {
    const user = userEvent.setup();
    mockUseInfiniteSearchVideos.mockReturnValue({
      data: { pages: [{ videos: [] }] },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isLoading: false,
      error: null,
      fetchedCount: 0,
    });

    renderPage(['/search?q=dogs']);

    await user.click(screen.getByTestId('search-sort-top'));

    await waitFor(() => {
      expect(screen.getByTestId('location-display').textContent).toContain('sort=top');
    });

    await user.click(screen.getByTestId('search-sort-hot'));

    await waitFor(() => {
      expect(screen.getByTestId('location-display').textContent).not.toContain('sort=');
    });
  });

  it('shows the divine NIP-05 as the secondary identifier on user cards, not the legacy Vine username', () => {
    mockUseNip05Validation.mockReturnValue({
      isValid: true, isLoading: false, isInvalid: false, state: 'valid', nip05: '_@jacky.divine.video',
    });
    mockUseSearchUsers.mockReturnValue({
      data: [
        {
          pubkey: '1'.repeat(64),
          metadata: {
            display_name: 'Jacky!',
            name: 'Minimal Mouse 1',
            nip05: '_@jacky.divine.video',
            about: 'Neo-Bwa Kale',
          },
        },
      ],
      isLoading: false,
      error: null,
    });

    renderPage(['/search?q=jacky&filter=users']);

    expect(screen.getAllByText('@jacky.divine.video').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('@Minimal Mouse 1')).toHaveLength(0);
  });

  it('shows the third-party NIP-05 in friendly form on user cards', () => {
    mockUseNip05Validation.mockReturnValue({
      isValid: true, isLoading: false, isInvalid: false, state: 'valid', nip05: 'alice@primal.net',
    });
    mockUseSearchUsers.mockReturnValue({
      data: [
        {
          pubkey: '2'.repeat(64),
          metadata: {
            display_name: 'Alice',
            name: 'alice_vine',
            nip05: 'alice@primal.net',
          },
        },
      ],
      isLoading: false,
      error: null,
    });

    renderPage(['/search?q=alice&filter=users']);

    expect(screen.getAllByText('@alice.primal.net').length).toBeGreaterThan(0);
  });

  it('falls back to the legacy Vine username when no NIP-05 is set', () => {
    mockUseSearchUsers.mockReturnValue({
      data: [
        {
          pubkey: '3'.repeat(64),
          metadata: {
            display_name: 'bob_legacy',
            name: 'bob_legacy',
          },
        },
      ],
      isLoading: false,
      error: null,
    });

    renderPage(['/search?q=bob&filter=users']);

    expect(screen.getAllByText('@bob_legacy').length).toBeGreaterThan(0);
  });

  it('uses the friendly-path profile link for users with a NIP-05', () => {
    mockUseNip05Validation.mockReturnValue({
      isValid: true,
      isLoading: false,
      isInvalid: false,
      state: 'valid',
      nip05: '_@sam.dvine.video',
    });
    mockUseSearchUsers.mockReturnValue({
      data: [
        {
          pubkey: '4'.repeat(64),
          metadata: {
            display_name: 'Sam',
            nip05: '_@sam.dvine.video',
          },
        },
      ],
      isLoading: false,
      error: null,
    });

    renderPage(['/search?q=sam&filter=users']);

    fireEvent.click(screen.getAllByRole('button', { name: /view profile of sam/i })[0]!);
    expect(mockNavigate).toHaveBeenCalledWith('/u/sam.dvine.video');
  });

  it('uses the npub profile link for users with an unvalidated NIP-05', () => {
    const pubkey = '5'.repeat(64);
    mockUseNip05Validation.mockReturnValue({
      isValid: false,
      isLoading: false,
      isInvalid: true,
      state: 'invalid',
      nip05: 'sam@spoofed.example',
    });
    mockUseSearchUsers.mockReturnValue({
      data: [
        {
          pubkey,
          metadata: {
            display_name: 'Sam',
            nip05: 'sam@spoofed.example',
          },
        },
      ],
      isLoading: false,
      error: null,
    });

    renderPage(['/search?q=sam&filter=users']);

    fireEvent.click(screen.getAllByRole('button', { name: /view profile of sam/i })[0]!);
    expect(mockNavigate).toHaveBeenCalledWith(`/${nip19.npubEncode(pubkey)}`);
  });
});
