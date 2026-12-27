import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { act } from 'react';
import { nip19 } from 'nostr-tools';

import { PagePerformanceContext } from '@/contexts/PagePerformanceContext';
import { LegacyVineVideoPage } from './LegacyVineVideoPage';

const { mockUseVideoByIdFunnelcake, mockFullscreenState, mockExitFullscreen, mockSetVideosForFullscreen } = vi.hoisted(() => ({
  mockUseVideoByIdFunnelcake: vi.fn(),
  mockFullscreenState: {
    isOpen: false,
    requestId: 0,
    videos: [] as Array<{ id: string }>,
    startIndex: 0,
  },
  mockExitFullscreen: vi.fn(),
  mockSetVideosForFullscreen: vi.fn(),
}));
const EVENT_ID = 'b'.repeat(64);

vi.mock('@unhead/react', () => ({ useSeoMeta: vi.fn(), useHead: vi.fn() }));
vi.mock('@/contexts/FullscreenFeedContext', () => ({
  useFullscreenFeed: () => ({
    state: mockFullscreenState,
    exitFullscreen: mockExitFullscreen,
    setVideosForFullscreen: mockSetVideosForFullscreen,
  }),
}));
vi.mock('@/hooks/useVideoByIdFunnelcake', () => ({
  useVideoByIdFunnelcake: (options: { videoId: string; enabled?: boolean }) =>
    mockUseVideoByIdFunnelcake(options),
}));
vi.mock('@/pages/VideoPage', () => ({
  VideoPage: ({ videoId, archiveEventId, archiveVideo }: {
    videoId?: string;
    archiveEventId?: string;
    archiveVideo?: { ageRestricted?: boolean; inheritedAgeRestriction?: boolean; contentWarnings?: string[] };
  }) => (
    <output
      aria-label="Rendered video"
      data-age-restricted={String(Boolean(archiveVideo?.ageRestricted || archiveVideo?.inheritedAgeRestriction))}
      data-media-auth={String(Boolean(archiveVideo?.ageRestricted))}
      data-warnings={(archiveVideo?.contentWarnings ?? []).join(',')}
    >
      {archiveEventId ?? videoId}
    </output>
  ),
}));

let navigateTo: ReturnType<typeof useNavigate> = () => {};

function CurrentLocation() {
  const { pathname, search, hash } = useLocation();
  navigateTo = useNavigate();
  return <output aria-label="Current URL">{pathname}{search}{hash}</output>;
}

function routeTree(path: string, report: ReturnType<typeof vi.fn>) {
  return (
    <PagePerformanceContext.Provider value={report}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/v/:legacyVineId" element={<><LegacyVineVideoPage /><CurrentLocation /></>} />
          <Route path="/video/:id" element={<div>Unexpected redirect</div>} />
        </Routes>
      </MemoryRouter>
    </PagePerformanceContext.Provider>
  );
}

function renderWithRoute(path: string, report = vi.fn()) {
  return render(routeTree(path, report));
}

function setLookupResult(result: { video: unknown; isLookupPending?: boolean; isDefinitiveNotFound?: boolean }) {
  mockUseVideoByIdFunnelcake.mockReturnValue({
    videos: null, windowOffset: 0, error: null, isLookupPending: false, isDefinitiveNotFound: false, ...result,
  });
}

describe('LegacyVineVideoPage', () => {
  it('renders NotFound and reports an error when the lookup finds no clip', () => {
    setLookupResult({ video: null });
    const report = vi.fn();

    renderWithRoute('/v/legacy12345', report);

    expect(screen.getByText('404')).toBeInTheDocument();
    expect(report).toHaveBeenCalledWith('error');
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('/v/legacy12345');
  });

  it('renders a loading state while the original ID lookup is in flight', () => {
    setLookupResult({ video: null, isLookupPending: true });

    renderWithRoute('/v/legacy12345');

    expect(screen.getByText('Finding this Vine...')).toBeInTheDocument();
    expect(mockUseVideoByIdFunnelcake).toHaveBeenCalledWith({
      videoId: 'legacy12345', enabled: true, distinguishNotFound: true,
    });
  });

  it.each(['', `author=${'c'.repeat(64)}`, 'source=hashtag&hashtag=loops'])(
    'renders the resolved archive event without redirecting with query %s', (query) => {
      setLookupResult({ video: { id: EVENT_ID, pubkey: 'a'.repeat(64) } });
      const path = `/v/legacy12345?${query}&utm_source=archive#details`;

      renderWithRoute(path);

      expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);
      expect(screen.getByLabelText('Current URL')).toHaveTextContent(path);
      expect(screen.queryByText('Unexpected redirect')).not.toBeInTheDocument();
    },
  );

  it('keeps playing the resolved clip when a later archive lookup comes back empty', () => {
    setLookupResult({ video: { id: EVENT_ID, pubkey: 'a'.repeat(64) } });
    const report = vi.fn();
    const view = renderWithRoute('/v/legacy12345', report);
    expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);

    // A background refetch (stale query + reconnect) whose request failed:
    // fetchVideoById turns the failure into a null result.
    setLookupResult({ video: null });
    view.rerender(routeTree('/v/legacy12345', report));

    expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);
    expect(screen.queryByText('404')).not.toBeInTheDocument();
    expect(report).not.toHaveBeenCalledWith('error');
  });

  it('clears the held clip immediately when a later refetch confirms 404/410 removal', () => {
    setLookupResult({ video: { id: EVENT_ID, pubkey: 'a'.repeat(64) } });
    const report = vi.fn();
    const view = renderWithRoute('/v/legacy12345', report);
    expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);

    setLookupResult({ video: null, isDefinitiveNotFound: true });
    view.rerender(routeTree('/v/legacy12345', report));

    expect(screen.getByText('404')).toBeInTheDocument();
    expect(screen.queryByLabelText('Rendered video')).not.toBeInTheDocument();
    expect(report).toHaveBeenCalledWith('error');
  });

  it('refreshes moderation fields when a later lookup returns the same event ID', () => {
    setLookupResult({ video: { id: EVENT_ID, pubkey: 'a'.repeat(64), ageRestricted: false } });
    const view = renderWithRoute('/v/legacy12345');
    expect(screen.getByLabelText('Rendered video')).toHaveAttribute('data-age-restricted', 'false');

    setLookupResult({ video: { id: EVENT_ID, pubkey: 'a'.repeat(64), ageRestricted: true } });
    view.rerender(routeTree('/v/legacy12345', vi.fn()));

    expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);
    expect(screen.getByLabelText('Rendered video')).toHaveAttribute('data-age-restricted', 'true');
  });

  it('closes fullscreen and clears its queue when a held archive clip is definitively removed', () => {
    mockExitFullscreen.mockReset();
    mockSetVideosForFullscreen.mockReset();
    mockFullscreenState.isOpen = true;
    mockFullscreenState.requestId = 7;
    mockFullscreenState.videos = [{ id: EVENT_ID }];
    try {
      setLookupResult({ video: { id: EVENT_ID, pubkey: 'a'.repeat(64) } });
      const view = renderWithRoute('/v/legacy12345');
      expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);

      setLookupResult({ video: null, isDefinitiveNotFound: true });
      view.rerender(routeTree('/v/legacy12345', vi.fn()));

      expect(screen.getByText('404')).toBeInTheDocument();
      expect(mockExitFullscreen).toHaveBeenCalledWith(7);
      expect(mockSetVideosForFullscreen).toHaveBeenCalledWith([], undefined, false);
    } finally {
      mockFullscreenState.isOpen = false;
      mockFullscreenState.requestId = 0;
      mockFullscreenState.videos = [];
    }
  });

  it('keeps the first resolved clip when a later lookup returns another event', () => {
    setLookupResult({ video: { id: EVENT_ID, pubkey: 'a'.repeat(64), kind: 34236, vineId: 'vine-a' } });
    const view = renderWithRoute('/v/legacy12345');

    setLookupResult({ video: { id: 'f'.repeat(64), pubkey: 'a'.repeat(64), kind: 34236, vineId: 'vine-b' } });
    view.rerender(routeTree('/v/legacy12345', vi.fn()));

    expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);
    expect(screen.getByLabelText('Rendered video')).toHaveAttribute('data-age-restricted', 'false');
  });

  it('keeps the original event ID while carrying stricter moderation flags from a same-address replacement', () => {
    setLookupResult({
      video: { id: EVENT_ID, pubkey: 'a'.repeat(64), kind: 34236, vineId: 'legacy12345' },
    });
    const view = renderWithRoute('/v/legacy12345');
    expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);
    expect(screen.getByLabelText('Rendered video')).toHaveAttribute('data-age-restricted', 'false');

    setLookupResult({
      video: {
        id: 'f'.repeat(64),
        pubkey: 'a'.repeat(64),
        kind: 34236,
        vineId: 'legacy12345',
        ageRestricted: true,
        contentWarnings: ['nudity'],
      },
    });
    view.rerender(routeTree('/v/legacy12345', vi.fn()));

    const rendered = screen.getByLabelText('Rendered video');
    expect(rendered).toHaveTextContent(EVENT_ID);
    expect(rendered).toHaveAttribute('data-age-restricted', 'true');
    expect(rendered).toHaveAttribute('data-warnings', 'nudity');
    expect(rendered).toHaveAttribute('data-media-auth', 'false');
  });

  it('keeps a cached clip when the refetch behind it fails', () => {
    setLookupResult({ video: { id: EVENT_ID, pubkey: 'a'.repeat(64) }, isLookupPending: true });
    const view = renderWithRoute('/v/legacy12345');

    setLookupResult({ video: null });
    view.rerender(routeTree('/v/legacy12345', vi.fn()));
    setLookupResult({ video: { id: 'f'.repeat(64), pubkey: 'a'.repeat(64) } });
    view.rerender(routeTree('/v/legacy12345', vi.fn()));

    expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);
  });

  it('shows NotFound when returning to an alias whose lookup settled empty after leaving it', () => {
    setLookupResult({ video: { id: EVENT_ID, pubkey: 'a'.repeat(64) } });
    renderWithRoute('/v/legacyAAAAA');
    expect(screen.getByLabelText('Rendered video')).toHaveTextContent(EVENT_ID);

    setLookupResult({ video: null });
    act(() => navigateTo('/v/legacyBBBBB'));
    expect(screen.getByText('404')).toBeInTheDocument();

    act(() => navigateTo('/v/legacyAAAAA'));
    expect(screen.getByText('404')).toBeInTheDocument();
    expect(screen.queryByLabelText('Rendered video')).not.toBeInTheDocument();
  });

  it.each([
    nip19.naddrEncode({ kind: 34236, pubkey: 'a'.repeat(64), identifier: 'sample-video' }),
    nip19.neventEncode({ id: EVENT_ID, relays: ['wss://relay.example.com'] }),
    nip19.neventEncode({ id: EVENT_ID, kind: 34236 }),
    nip19.neventEncode({ id: EVENT_ID, kind: 21 }),
    nip19.noteEncode(EVENT_ID),
    `34235:${'c'.repeat(64)}:my%20clip`,
    `34236:${'c'.repeat(64)}:my%20clip`,
    `34236:${'c'.repeat(64)}:literal%252Fid`,
    `34236:${'c'.repeat(64)}:folder%2Fclip`,
  ])('renders a direct reference in place without an archive lookup: %s', (reference) => {
    setLookupResult({ video: null });
    const report = vi.fn();
    const path = `/v/${reference}?hashtag=loops#details`;

    renderWithRoute(path, report);

    expect(screen.getByLabelText('Rendered video')).toHaveTextContent(decodeURIComponent(reference));
    expect(screen.getByLabelText('Current URL')).toHaveTextContent(path);
    expect(mockUseVideoByIdFunnelcake).toHaveBeenLastCalledWith({
      videoId: decodeURIComponent(reference), enabled: false, distinguishNotFound: true,
    });
    expect(report).not.toHaveBeenCalledWith('error');
  });

  it.each([
    nip19.naddrEncode({ kind: 30005, pubkey: 'd'.repeat(64), identifier: '.' }),
    `30005:${'d'.repeat(64)}:favourites`,
    nip19.neventEncode({ id: 'e'.repeat(64), kind: 1 }),
    nip19.naddrEncode({ kind: 21, pubkey: 'd'.repeat(64), identifier: 'clip' }),
  ])('keeps the legacy lookup for a non-video reference: %s', (reference) => {
    setLookupResult({ video: null });

    renderWithRoute(`/v/${reference}?utm_source=x#frag`);

    expect(screen.getByText('404')).toBeInTheDocument();
    expect(screen.queryByLabelText('Rendered video')).not.toBeInTheDocument();
    expect(mockUseVideoByIdFunnelcake).toHaveBeenLastCalledWith({
      videoId: reference, enabled: true, distinguishNotFound: true,
    });
  });
});
