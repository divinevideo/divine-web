// End-to-end check that an author-named video link (an naddr1 or a raw
// kind:pubkey:d coordinate) opens that author's video and no one else's.
// The data hooks are real; only the Funnelcake client and the relay are faked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { createHead, UnheadProvider } from '@unhead/react/client';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { nip19 } from 'nostr-tools';
import { VideoPage } from './VideoPage';
import { LegacyVineVideoPage } from './LegacyVineVideoPage';
import { NIP19Page } from './NIP19Page';
import { FullscreenFeedProvider, useFullscreenFeed } from '@/contexts/FullscreenFeedContext';
import { ArchiveLookupRejectedError, checkArchiveMedia } from '@/lib/archiveMedia';
import { initializeI18n } from '@/lib/i18n';
import { requiresAgeVerification } from '@/lib/contentWarnings';
import { buildVideoNavigationUrl } from '@/hooks/useVideoNavigation';
import { buildCompilationPlaybackUrl } from '@/lib/compilationPlayback';
import { getVideoShareUrl } from '@/lib/shareUtils';
import type { ParsedVideoData } from '@/types/video';

const { AUTHOR, SQUATTER, SHARED_D_TAG, relayEvents, mockFetchVideoById, mockFetchUserVideos, mockSearchVideos, mockQuery, mockNavigate } = vi.hoisted(() => ({
  AUTHOR: 'a'.repeat(64),
  SQUATTER: 'b'.repeat(64),
  // Divine's d tag is the sha256 of the uploaded file, so two accounts that
  // upload the same file share one, and anyone can publish under any d tag.
  SHARED_D_TAG: 'c'.repeat(64),
  relayEvents: [] as NostrEvent[],
  mockFetchVideoById: vi.fn(),
  mockFetchUserVideos: vi.fn(),
  mockSearchVideos: vi.fn(),
  mockQuery: vi.fn(),
  mockNavigate: vi.fn(),
}));

function videoEvent(pubkey: string, id: string): NostrEvent {
  return {
    id,
    pubkey,
    created_at: 1_700_000_000,
    kind: 34236,
    tags: [
      ['d', SHARED_D_TAG],
      ['title', `video by ${pubkey.slice(0, 1)}`],
      ['imeta', `url https://media.example/${id}.mp4`, 'm video/mp4'],
    ],
    content: '',
    sig: '0'.repeat(128),
  };
}

function matchesFilter(event: NostrEvent, filter: NostrFilter): boolean {
  if (filter.ids && !filter.ids.includes(event.id)) return false;
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  const dTags = filter['#d'];
  if (dTags && !event.tags.some(tag => tag[0] === 'd' && dTags.includes(tag[1]))) return false;
  return true;
}

const mockClassics = vi.hoisted(() => vi.fn());
vi.mock('@/data/iconicClassics', () => ({ getPreburnedIconicClassics: mockClassics }));
const mockTrending = vi.hoisted(() => vi.fn());
const mockRecommendations = vi.hoisted(() => vi.fn());
const viewer = vi.hoisted(() => ({ user: undefined as { pubkey: string } | undefined }));
const mockReq = vi.hoisted(() => vi.fn());
const disabledPresetUrls = vi.hoisted(() => [] as string[]);
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: { query: mockQuery, req: mockReq } }) }));
vi.mock('@/lib/funnelcakeClient', () => ({
  fetchVideoById: mockFetchVideoById,
  fetchRecommendations: mockRecommendations,
  fetchVideosV2: mockTrending,
  fetchVideos: async () => ({ videos: [], has_more: false }),
  // The author's newest videos do not include this one, so after REST
  // answers with another account's video only the relay can find it.
  fetchUserVideos: mockFetchUserVideos,
  searchVideos: mockSearchVideos,
}));
vi.mock('@/hooks/useAppContext', () => ({ useAppContext: () => ({ config: { relayUrl: 'wss://relay.divine.video', disabledPresetUrls } }) }));
vi.mock('@/hooks/useFeaturedTab', () => ({ useFeaturedTab: () => ({ tab: null, isResolved: true }) }));
vi.mock('@/hooks/useFeaturedTabVideos', () => ({
  useFeaturedTabVideos: () => ({
    data: undefined, error: null, fetchNextPage: vi.fn(), hasNextPage: false, isFetchingNextPage: false, isLoading: false,
  }),
}));
vi.mock('@/hooks/useFeedBlocklist', () => ({ useFeedBlocklist: () => new Set<string>() }));
vi.mock('@/hooks/useFollowList', () => ({ useFollowList: () => ({ data: [] }) }));
vi.mock('@/hooks/usePeopleLists', () => ({ usePeopleList: () => ({ data: null, isLoading: false }) }));
const peopleList = vi.hoisted(() => ({ data: null as null | { pages: { videos: ParsedVideoData[] }[] }, isLoading: false }));
vi.mock('@/hooks/usePeopleListVideos', () => ({ usePeopleListVideos: () => peopleList }));
const reportFallback = vi.hoisted(() => vi.fn());
vi.mock('@/lib/funnelcakeFallbackReporting', () => ({ reportFunnelcakeFallback: reportFallback }));
vi.mock('@/hooks/useSubdomainNavigate', () => ({ useSubdomainNavigate: () => mockNavigate }));
vi.mock('@/hooks/useAuthor', () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock('@/hooks/useBatchedVideoInteractions', () => ({ useBatchedVideoInteractions: () => ({ interactions: new Map() }) }));
vi.mock('@/hooks/useNostrPublish', () => ({ useNostrPublish: () => ({ mutateAsync: vi.fn() }) }));
vi.mock('@/hooks/usePublishVideo', () => ({ useRepostVideo: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => viewer }));
vi.mock('@/hooks/useVideoSocialMetrics', () => ({
  useVideoSocialMetrics: () => ({ data: null }),
  useVideoUserInteractions: () => ({ data: undefined }),
}));
vi.mock('@/hooks/useOptimisticLike', () => ({ useOptimisticLike: () => ({ toggleLike: vi.fn() }) }));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/LoginDialogContext', () => ({ useLoginDialog: () => ({ openLoginDialog: vi.fn() }) }));
vi.mock('react-infinite-scroll-component', () => ({
  default: ({ children, next, hasMore }: { children: React.ReactNode; next: () => Promise<void>; hasMore: boolean }) => (
    <div>
      {children}
      {hasMore && <button type="button" onClick={() => void next()}>Load more clips</button>}
    </div>
  ),
}));
vi.mock('@/components/MoreFromCreator', () => ({ MoreFromCreator: ({ creatorName }: { creatorName: string }) => <p>More from {creatorName}</p> }));
vi.mock('@/components/VideoCard', () => ({
  VideoCard: ({ video, shareUrl }: { video: ParsedVideoData; shareUrl?: string }) => (
    <div data-testid="video-card" data-index={video.navigationIndex} data-src={video.videoUrl} data-mirrors={video.fallbackVideoUrls?.join(',')} data-counts={[video.likeCount, video.commentCount, video.repostCount].join(',')} data-cc={video.textTrackContent} data-track={video.textTrackRef} data-pubkey={video.pubkey} data-share-url={shareUrl}
      data-age-restricted={String(requiresAgeVerification(video))} data-media-auth={String(Boolean(video.ageRestricted))} data-warnings={video.contentWarnings?.join(',')}
      data-effective-share-url={shareUrl ?? getVideoShareUrl(video)}>{video.id}</div>
  ),
}));

// The strict archive lookup sets its own retry rule; retryDelay 0 keeps those retries instant.
function renderAt(path: string, client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })) {
  render(
    <UnheadProvider head={createHead()}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/video/:id" element={<VideoPage />} />
            <Route path="/v/:legacyVineId" element={<><LegacyVineVideoPage /><CurrentLocation /></>} />
            <Route path="/:nip19" element={<NIP19Page />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </UnheadProvider>,
  );
  return client;
}

const authorNaddr = () => nip19.naddrEncode({ kind: 34236, pubkey: AUTHOR, identifier: SHARED_D_TAG });

function CurrentLocation() {
  const location = useLocation();
  return <output aria-label="Current URL">{location.pathname}{location.search}{location.hash}</output>;
}

describe('VideoPage author-named video links', () => {
  let client: QueryClient | undefined;

  beforeEach(async () => {
    document.head.innerHTML = '';
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const id = String(input).match(/\/api\/event\/([a-f0-9]{64})$/)?.[1];
      return id ? Response.json(videoEvent(AUTHOR, id)) : new Response(null, { status: 404 });
    }));
    await initializeI18n({ force: true, languages: ['en-US'] });
    Element.prototype.scrollIntoView = vi.fn();
    viewer.user = undefined;
    mockClassics.mockReset().mockReturnValue([]);
    mockTrending.mockReset().mockResolvedValue({ videos: [], has_more: false });
    mockRecommendations.mockReset();
    peopleList.data = null;
    relayEvents.length = 0;
    reportFallback.mockClear();
    mockFetchVideoById.mockReset();
    mockFetchUserVideos.mockReset().mockResolvedValue({ videos: [] });
    mockSearchVideos.mockReset().mockResolvedValue({ videos: [] });
    disabledPresetUrls.length = 0;
    mockReq.mockReset().mockReturnValue([['EOSE', 'sub']]);
    mockQuery.mockReset();
    mockNavigate.mockReset();
    mockQuery.mockImplementation(async (filters: NostrFilter[]) =>
      relayEvents.filter(event => filters.some(filter => matchesFilter(event, filter))));
    // The single-video REST lookup matches a d tag across every account and
    // answers with someone else's video.
    mockFetchVideoById.mockResolvedValue({
      id: 'squatter-event', pubkey: SQUATTER, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/squatter-event.mp4',
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    client?.clear();
  });

  it('remembers a restricted revision in a missed feed without playing it for the old ID', async () => {
    const oldId = 'd'.repeat(64);
    const current = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    mockSearchVideos.mockResolvedValue({ videos: [{ ...current, age_restricted: true }] });
    mockFetchVideoById.mockResolvedValue(null);
    client = renderAt(`/video/${oldId}?source=search&q=clip`);
    expect(await screen.findByText('Video not found')).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).toBeNull();
    cleanup();
    client.removeQueries({ queryKey: ['funnelcake-video', oldId] });
    mockFetchVideoById.mockResolvedValue(current);
    renderAt(`/video/${oldId}`, client);
    expect(await screen.findByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
  });

  it.each(['same', 'url', 'hls'])('retains media authentication only for identical playback sources (%s)', async mode => {
    const video = {
      id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/protected.mp4', hls_url: 'https://media.example/same.m3u8',
    };
    mockFetchVideoById.mockResolvedValueOnce({ ...video, age_restricted: true })
      .mockResolvedValueOnce({
        ...video,
        ...(mode === 'url' && { video_url: 'https://media.example/other.mp4' }),
        ...(mode === 'hls' && { hls_url: 'https://media.example/other.m3u8' }),
      });
    client = renderAt('/video/' + video.id);
    expect(await screen.findByTestId('video-card')).toHaveAttribute('data-media-auth', 'true');
    cleanup();
    renderAt('/video/' + nip19.noteEncode(video.id), client);
    const card = await screen.findByTestId('video-card');
    expect(card).toHaveAttribute('data-age-restricted', 'true');
    expect(card).toHaveAttribute('data-media-auth', String(mode === 'same'));
  });

  it.each(['address', 'exact'])('carries the gate to a shared %s link in the same session', async type => {
    const oldId = 'd'.repeat(64);
    const current = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    mockSearchVideos.mockResolvedValue({ videos: [{ ...current, age_restricted: true }] });
    mockFetchVideoById.mockResolvedValue(current);
    client = renderAt(`/video/${oldId}?source=search&q=clip`);
    const card = await screen.findByTestId('video-card');
    expect(card).toHaveAttribute('data-age-restricted', 'true');
    const shared = new URL(card.getAttribute('data-effective-share-url')!);
    cleanup();
    renderAt(type === 'address' ? shared.pathname : `/video/${nip19.noteEncode(current.id)}`, client);
    expect(await screen.findByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
    expect(screen.getByTestId('video-card')).toHaveTextContent(current.id);
  });

  it.each([AUTHOR, SQUATTER])('uses only same-address flags when an exact event falls back to a relay (%s)', async pubkey => {
    const event = videoEvent(AUTHOR, 'd'.repeat(64));
    relayEvents.push(event);
    mockFetchVideoById.mockResolvedValue({
      id: 'e'.repeat(64), pubkey, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4', age_restricted: true,
    });
    client = renderAt(`/video/${nip19.noteEncode(event.id)}`);
    const card = await screen.findByText(event.id);
    expect(card).toHaveAttribute('data-age-restricted', String(pubkey === AUTHOR));
    expect(card).toHaveAttribute('data-media-auth', 'false');
  });

  it('re-shares a long admitted relay hint so the exact event opens in a fresh session', async () => {
    const event = videoEvent(AUTHOR, 'd'.repeat(64));
    const relay = 'wss://relay.example/' + 'a'.repeat(260);
    mockFetchVideoById.mockResolvedValue(null);
    mockQuery.mockImplementation(async (filters: NostrFilter[], options?: { relays?: string[] }) =>
      options?.relays?.includes(relay) && filters.some(filter => matchesFilter(event, filter)) ? [event] : []);
    client = renderAt(`/video/${nip19.noteEncode(event.id)}?relays=${encodeURIComponent(relay)}`);
    const card = await screen.findByText(event.id);
    const shared = new URL(card.getAttribute('data-share-url')!);
    cleanup();
    client.clear();
    client = renderAt(shared.pathname + shared.search);
    expect(await screen.findByText(event.id)).toBeInTheDocument();
  });

  it.each([true, false])('keeps feed restrictions after search when the old event is present (%s)', async old => {
    const current = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    mockFetchVideoById.mockResolvedValue(current);
    const oldId = 'd'.repeat(64);
    client = renderAt(`/video/${oldId}`);
    expect(await screen.findByTestId('video-card')).toHaveTextContent(current.id);
    cleanup();
    mockSearchVideos.mockResolvedValue({ videos: [{ ...current, id: old ? oldId : current.id, age_restricted: true }] });
    renderAt(`/video/${oldId}?source=search&q=clip`, client);
    await waitFor(() => expect(screen.getByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true'));
    cleanup();
    renderAt(`/video/${'d'.repeat(64)}`, client);
    expect(await screen.findByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
  });

  it.each(['feed', 'relay'])('remembers restrictions when the %s supplied the first match', async source => {
    const oldId = 'd'.repeat(64);
    const current = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    if (source === 'feed') {
      mockSearchVideos.mockResolvedValue({ videos: [{ ...current, id: oldId, age_restricted: true }] });
      mockFetchVideoById.mockResolvedValue(null);
      client = renderAt(`/video/${oldId}?source=search&q=clip`);
      expect(await screen.findByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
      cleanup();
      client.removeQueries({ queryKey: ['funnelcake-video', oldId] });
      mockFetchVideoById.mockResolvedValue(current);
      renderAt(`/video/${oldId}`, client);
    } else {
      const event = videoEvent(AUTHOR, oldId);
      event.tags.push(['l', 'violence', 'content-warning']);
      relayEvents.push(event);
      mockFetchVideoById.mockResolvedValueOnce(null).mockResolvedValue(current);
      client = renderAt(`/video/${oldId}`);
      expect(await screen.findByTestId('video-card')).toHaveAttribute('data-warnings', 'violence');
      await client.invalidateQueries({ queryKey: ['funnelcake-video', oldId] });
    }
    await waitFor(() => expect(screen.getByTestId('video-card')).toHaveTextContent(current.id));
    if (source === 'feed') expect(screen.getByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
    else expect(screen.getByTestId('video-card')).toHaveAttribute('data-warnings', 'violence');
    expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
  });

  it.each([true, false])('retains an age restriction on refresh with intermediate miss %s', async missed => {
    const oldId = 'd'.repeat(64);
    const current = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    mockFetchVideoById.mockResolvedValueOnce({ ...current, id: oldId, age_restricted: true })
      .mockResolvedValue(current);
    client = renderAt(`/video/${oldId}`);
    expect(await screen.findByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
    if (missed) {
      mockFetchVideoById.mockResolvedValueOnce(null);
      await client.invalidateQueries({ queryKey: ['funnelcake-video', oldId] });
    }
    await client.invalidateQueries({ queryKey: ['funnelcake-video', oldId] });
    await waitFor(() => expect(screen.getByTestId('video-card')).toHaveTextContent(current.id));
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-media-auth', 'false');
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
  });

  it('keeps revision restrictions on the relay fallback and a later exact REST copy', async () => {
    const oldId = 'd'.repeat(64);
    const current = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    mockFetchVideoById.mockResolvedValueOnce({ ...current, age_restricted: true })
      .mockResolvedValueOnce(null).mockResolvedValue({ ...current, id: oldId });
    relayEvents.push(videoEvent(AUTHOR, oldId));
    client = renderAt(`/video/${oldId}`);
    expect(await screen.findByTestId('video-card')).toHaveTextContent(current.id);
    await client.invalidateQueries({ queryKey: ['funnelcake-video', oldId] });
    await waitFor(() => expect(screen.getByTestId('video-card')).toHaveTextContent(oldId));
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
    await client.invalidateQueries({ queryKey: ['funnelcake-video', oldId] });
    await waitFor(() => expect(screen.getByTestId('video-card')).toHaveAttribute('data-src', current.video_url));
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
  });

  it.each(['empty', 'archive', 'prose link', 'hash link', 'poster', 'image field', 'root event'])('uses the exact relay result for %s', async mode => {
    const oldId = 'd'.repeat(64);
    relayEvents.push(videoEvent(AUTHOR, oldId));
    mockFetchVideoById.mockResolvedValue({
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: mode === 'empty' ? '' : 'https://media.example/current.mp4',
      ...(mode === 'prose link' && { video_url: 'https://example.org/about', content: 'See https://example.org/about' }),
      ...(mode === 'hash link' && { video_url: 'https://example.org/post/' + 'e'.repeat(64), tags: [['d', SHARED_D_TAG]] }),
      ...(mode === 'poster' && { video_url: 'https://media.divine.video/' + 'e'.repeat(64) + '.jpg', tags: [['d', SHARED_D_TAG]] }),
      ...(mode === 'image field' && { tags: [['imeta', 'image', 'https://media.example/current.mp4']] }),
      ...(mode === 'archive' && { platform: 'vine', classic: true }),
    });
    const ref = nip19.neventEncode({ id: oldId, kind: 34236 });
    client = renderAt(mode === 'root event' ? `/${ref}` : `/video/${oldId}`);
    expect(await screen.findByTestId('video-card')).toHaveTextContent(oldId);
    expect(mockQuery).toHaveBeenCalled();
  });

  it('uses warnings from a cached people list without exposing the list as the replacement queue', async () => {
    const oldId = 'd'.repeat(64);
    const id = 'e'.repeat(64);
    peopleList.data = { pages: [{ videos: [{
      id: 'f'.repeat(64), kind: 34236, pubkey: AUTHOR, vineId: SHARED_D_TAG,
      videoUrl: 'https://media.example/previous.mp4', contentWarnings: ['flashing-lights'],
    } as ParsedVideoData] }] };
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    });
    client = renderAt('/video/' + oldId + '?source=people-list&listId=clips&pubkey=' + AUTHOR);
    expect(await screen.findByText(id)).toHaveAttribute('data-warnings', 'flashing-lights');
    expect(screen.getAllByTestId('video-card')).toHaveLength(1);
  });

  it('applies the feed mute list in Play all before advancing to the next clip', async () => {
    viewer.user = { pubkey: '1'.repeat(64) };
    const first = {
      id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/first.mp4',
    };
    const muted = { ...first, id: 'e'.repeat(64), d_tag: 'muted', content: 'A spoiler here' };
    const next = { ...first, id: 'f'.repeat(64), d_tag: 'next' };
    mockFetchVideoById.mockResolvedValue(first);
    mockSearchVideos.mockResolvedValue({ videos: [first, muted, next] });
    client = new QueryClient();
    client.setQueryData(['mute-list', viewer.user.pubkey], [{ type: 'word', value: 'spoiler' }]);
    renderAt('/video/' + first.id + '?source=hashtag&hashtag=clip&play=compilation&event=' + first.id, client);
    await screen.findByText(next.id);
    expect(screen.queryByText(muted.id)).toBeNull();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('/video/' + next.id)));
  });

  it('pages past the first Trending relay window without replacing the checked clip', async () => {
    const rows = Array.from({ length: 21 }, (_, index) => ({
      id: (index + 1).toString(16).padStart(64, '0'), pubkey: AUTHOR, kind: 34236,
      created_at: 1_700_000_000, d_tag: 'clip-' + index, video_url: 'https://media.example/' + index + '.mp4',
    }));
    const checked = { ...rows[0], video_url: 'https://media.example/checked.mp4' };
    mockFetchVideoById.mockResolvedValue(checked);
    mockTrending.mockImplementation(async (_url, { before, sort }) => {
      if (sort !== 'loops') return { videos: [] };
      if (!before) return { videos: rows.slice(0, 12), next_cursor: 'next-page', has_more: true };
      return { videos: before === 'next-page' ? rows.slice(12) : [], has_more: false };
    });
    function Queue() {
      const { state, onLoadMore, hasMore } = useFullscreenFeed();
      return <button disabled={!hasMore} onClick={onLoadMore}
        data-selected={state.videos[state.startIndex]?.videoUrl} data-last={state.videos.at(-1)?.id}>Continue</button>;
    }
    client = new QueryClient();
    render(
      <UnheadProvider head={createHead()}>
        <QueryClientProvider client={client}>
          <FullscreenFeedProvider>
            <Queue />
            <MemoryRouter initialEntries={['/video/' + checked.id + '?source=trending&sort=top&play=compilation&event=' + checked.id]}>
              <Routes><Route path="/video/:id" element={<VideoPage />} /></Routes>
            </MemoryRouter>
          </FullscreenFeedProvider>
        </QueryClientProvider>
      </UnheadProvider>,
    );
    const queue = screen.getByRole('button', { name: 'Continue' });
    await waitFor(() => expect(queue).toHaveAttribute('data-selected', checked.video_url));
    expect(queue).toBeEnabled();
    fireEvent.click(queue);
    await waitFor(() => expect(queue).toHaveAttribute('data-last', rows[20].id));
    expect(queue).toHaveAttribute('data-selected', checked.video_url);
    expect(queue).toBeDisabled();
    expect(reportFallback).not.toHaveBeenCalled();
  });

  it.each(['hot', 'top'])('keeps the selected Trending sort in the checked queue (%s)', async sort => {
    const first = videoEvent(AUTHOR, 'd'.repeat(64));
    const hot = videoEvent(SQUATTER, 'e'.repeat(64));
    const top = videoEvent(SQUATTER, 'f'.repeat(64));
    mockQuery.mockImplementation(async ([filter]) => [first, filter.search === 'sort:top' ? top : hot]);
    mockFetchVideoById.mockResolvedValue({
      id: first.id, pubkey: AUTHOR, kind: 34236, created_at: first.created_at,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/checked.mp4',
    });
    client = renderAt('/video/' + first.id + '?source=trending&sort=' + sort + '&play=compilation&event=' + first.id);
    expect(await screen.findByText(first.id)).toHaveAttribute('data-src', 'https://media.example/checked.mp4');
    await screen.findByText(sort === 'top' ? top.id : hot.id);
    expect(screen.queryByText(sort === 'top' ? hot.id : top.id)).toBeNull();
    expect(reportFallback).not.toHaveBeenCalled();
  });

  it('reports a genuine direct miss when the relay supplies the selected clip', async () => {
    const first = videoEvent(AUTHOR, 'd'.repeat(64));
    relayEvents.push(first, videoEvent(SQUATTER, 'e'.repeat(64)));
    mockFetchVideoById.mockResolvedValue(null);
    client = renderAt('/video/' + first.id + '?source=trending&play=compilation&event=' + first.id);
    await screen.findByText(first.id);
    await waitFor(() => expect(reportFallback).toHaveBeenCalledTimes(1));
    expect(reportFallback).toHaveBeenCalledWith(expect.objectContaining({
      source: 'VideoPage', reason: 'REST returned no matching video',
    }));
  });

  it.each(['removed', 'corrected', 'revision'])('honours an earlier direct check for a Play all neighbour (%s)', async mode => {
    const first = {
      id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/stale.mp4',
    };
    const next = { ...first, id: 'e'.repeat(64), d_tag: 'next', video_url: 'https://media.example/next.mp4' };
    const checked = {
      ...first, id: mode === 'revision' ? 'f'.repeat(64) : first.id, video_url: 'https://media.example/checked.mp4',
      tags: [['imeta', 'url https://media.example/checked.mp4', 'm video/mp4']],
    };
    if (mode === 'removed') mockFetchVideoById.mockRejectedValueOnce(Object.assign(new Error('Gone'), { videoGone: true }));
    else mockFetchVideoById.mockResolvedValueOnce(checked);
    mockFetchVideoById.mockResolvedValue(next);
    const last = { ...next, id: 'a'.repeat(64), d_tag: 'last' };
    mockSearchVideos.mockResolvedValue({ videos: [first, next, last] });
    const path = '/video/' + first.id + '?source=search&q=clip';
    client = renderAt(path);
    if (mode === 'removed') await screen.findByText('Video not found');
    else expect(await screen.findByText(checked.id)).toHaveAttribute('data-src', checked.video_url);
    cleanup();
    renderAt(path + '&play=compilation&event=' + next.id, client);
    expect(await screen.findByText(next.id)).toHaveAttribute('data-src', next.video_url);
    await screen.findByText(last.id);
    if (mode !== 'removed') expect(await screen.findByText(checked.id)).toHaveAttribute('data-src', checked.video_url);
    if (mode !== 'corrected') expect(screen.queryByText(first.id)).toBeNull();
    expect(mockFetchVideoById).toHaveBeenCalledTimes(2);
  });

  it.each(['hashtag', 'profile'])('preserves the source sort and successor in Play all (%s)', async source => {
    const first = {
      id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/first.mp4',
    };
    const native = { ...first, id: 'e'.repeat(64), d_tag: 'native' };
    const next = { ...first, id: 'f'.repeat(64), d_tag: 'archive' };
    mockFetchVideoById.mockResolvedValue(first);
    const results = (options: { sort?: string; classic?: boolean; platform?: string }) => ({
      videos: [first, options.sort === 'loops' && options.classic && options.platform === 'vine' ? next : native],
    });
    mockSearchVideos.mockImplementation((_url, options) => results(options));
    mockFetchUserVideos.mockImplementation((_url, _author, options) => ({
      videos: [first, options.sort === 'loops' ? next : native],
    }));
    const params = source === 'hashtag' ? 'hashtag&hashtag=clip' : 'profile&pubkey=' + AUTHOR;
    const path = '/video/' + first.id + '?source=' + params + '&play=compilation&event=' + first.id;
    client = renderAt(source === 'hashtag' ? path + '&sort=top' : path);
    await screen.findByText(native.id);
    cleanup();
    renderAt(path + (source === 'hashtag' ? '&sort=classic' : '&sort=top'), client);
    await screen.findByText(next.id);
    expect(screen.queryByText(native.id)).toBeNull();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('/video/' + next.id)));
  });

  it.each(['cold', 'warm', 'relay'])('holds an exact Play all anchor to the event despite a tag collision (%s)', async state => {
    const id = 'd'.repeat(64);
    const unrelated = {
      id: 'e'.repeat(64), pubkey: SQUATTER, kind: 34236, created_at: 1_700_000_000,
      d_tag: id, video_url: 'https://media.example/unrelated.mp4',
    };
    mockFetchVideoById.mockResolvedValue(unrelated);
    if (state === 'warm') {
      mockSearchVideos.mockResolvedValue({ videos: [unrelated] });
      client = renderAt('/video/' + id + '?source=search&q=clip');
      expect(await screen.findByText(unrelated.id)).toBeInTheDocument();
      cleanup();
    }
    if (state === 'relay') relayEvents.push(videoEvent(AUTHOR, id));
    client = renderAt('/video/' + '1'.repeat(64) + '?source=search&q=clip&play=compilation&event=' + id, client);
    if (state === 'relay') expect(await screen.findByText(id)).toHaveAttribute('data-pubkey', AUTHOR);
    else await screen.findByText('Video not found');
    expect(screen.queryByText(unrelated.id)).toBeNull();
  });

  it('keeps an exact direct clip ahead of a tag-only search match from another author', async () => {
    const id = 'd'.repeat(64);
    const exact = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/direct.mp4',
    };
    const unrelated = { ...exact, id: 'e'.repeat(64), pubkey: SQUATTER, d_tag: id };
    mockFetchVideoById.mockResolvedValue(exact);
    mockSearchVideos.mockResolvedValue({ videos: [unrelated, { ...exact, id: 'f'.repeat(64), d_tag: 'next' }] });
    client = renderAt('/video/' + id + '?source=search&q=clip');
    expect(await screen.findByText(id)).toHaveAttribute('data-pubkey', AUTHOR);
    expect(screen.queryByText(unrelated.id)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play all' }));
    expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('event=' + id));
  });

  it.each(['direct', 'revision removed'])('retains a tagless age warning between removal and restoration (%s)', async mode => {
    const id = 'd'.repeat(64);
    const row = { id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000 };
    mockFetchVideoById.mockRejectedValueOnce(Object.assign(new Error('Gone'), { videoGone: true }))
      .mockResolvedValueOnce({ ...row, d_tag: '', tags: [], video_url: '', age_restricted: true })
      .mockResolvedValue({ ...row, d_tag: SHARED_D_TAG, video_url: 'https://media.example/restored.mp4' });
    if (mode === 'revision removed') {
      mockFetchVideoById.mockResolvedValueOnce({
        ...row, id: 'e'.repeat(64), d_tag: SHARED_D_TAG, video_url: 'https://media.example/revision.mp4',
        tags: [['imeta', 'url https://media.example/revision.mp4', 'm video/mp4']],
      });
      vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 410 }));
    }
    client = renderAt('/video/' + id);
    await screen.findByText('Video not found');
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    expect(screen.queryByTestId('video-card')).toBeNull();
    if (mode === 'revision removed') {
      await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
      expect(screen.queryByTestId('video-card')).toBeNull();
    }
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    expect(await screen.findByText(id)).toHaveAttribute('data-age-restricted', 'true');
    expect(screen.getByText(id)).toHaveAttribute('data-media-auth', 'false');
  });

  it('keeps an unrelated matching tag in its own slot after an exact clip', async () => {
    const id = 'd'.repeat(64);
    const row = { id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/checked.mp4' };
    const next = { ...row, pubkey: SQUATTER, id: 'e'.repeat(64), d_tag: id };
    mockSearchVideos.mockResolvedValue({ videos: [row, next, { ...row, id: 'f'.repeat(64), d_tag: 'last' }] });
    mockFetchVideoById.mockResolvedValue(row);
    client = renderAt('/video/' + id + '?source=search&q=clip');
    await screen.findByText(id);
    expect(await screen.findByText(next.id)).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('/video/' + next.id)));
  });

  it('plays a standalone hash URL on a mirror and keeps the event caption reference', async () => {
    const id = 'd'.repeat(64);
    const url = 'https://mirror.example/' + 'a'.repeat(64);
    const ref = '39307:' + AUTHOR + ':subtitles:clip';
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG, video_url: url,
      tags: [['d', SHARED_D_TAG], ['url', url], ['text-track', ref, 'en']],
    });
    client = renderAt('/video/' + id);
    expect(await screen.findByText(id)).toHaveAttribute('data-src', url);
    expect(screen.getByText(id)).toHaveAttribute('data-track', ref);
  });

  it.each(['search', 'relay'])('keeps an age gate on the first tagless exact lookup with a %s copy', async source => {
    const id = 'd'.repeat(64);
    const exact = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG,
      video_url: 'https://media.example/playable.mp4', thumbnail: 'https://media.example/poster.jpg',
    };
    if (source === 'search') mockSearchVideos.mockResolvedValue({ videos: [exact] });
    else relayEvents.push(videoEvent(AUTHOR, id));
    mockFetchVideoById.mockResolvedValue({ ...exact, d_tag: '', tags: [], video_url: '', age_restricted: true });
    client = renderAt('/video/' + id + (source === 'search' ? '?source=search&q=clip' : ''));
    const card = await screen.findByText(id);
    expect(card).toHaveAttribute('data-age-restricted', 'true');
    expect(card).toHaveAttribute('data-media-auth', 'false');
    await waitFor(() => expect(document.querySelector('meta[property="og:image"]')).toHaveAttribute('content', '/og.avif'));
  });

  it.each(['exact', 'verified revision'])('rejects a direct tag collision after a checked %s', async mode => {
    const id = 'd'.repeat(64);
    const row = {
      id: mode === 'exact' ? id : 'f'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/checked.mp4',
      tags: [['d', SHARED_D_TAG], ['imeta', 'url https://media.example/checked.mp4', 'm video/mp4']],
    };
    mockFetchVideoById.mockResolvedValueOnce(row).mockResolvedValue({
      ...row, id: 'e'.repeat(64), pubkey: SQUATTER, d_tag: id, video_url: 'https://media.example/unrelated.mp4',
      tags: [['d', id], ['imeta', 'url https://media.example/unrelated.mp4', 'm video/mp4']],
    });
    client = renderAt('/video/' + id);
    await screen.findByText(row.id);
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockFetchVideoById).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-src', row.video_url);
    expect(screen.getByTestId('video-card')).toHaveAttribute('data-pubkey', AUTHOR);
  });

  it('rejects a profile tag collision after a checked clip briefly goes missing', async () => {
    const id = 'd'.repeat(64);
    const exact = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG,
      video_url: 'https://media.example/checked.mp4',
    };
    mockFetchVideoById.mockResolvedValueOnce(exact).mockResolvedValueOnce(null)
      .mockImplementation(async (_url, _id, _author, _signal, options) => {
        options?.onProfileFallback?.();
        return { ...exact, id: 'e'.repeat(64), d_tag: id, video_url: 'https://media.example/unrelated.mp4' };
      });
    client = renderAt('/video/' + id + '?source=profile&pubkey=' + AUTHOR);
    await screen.findByText(id);
    for (let i = 0; i < 2; i++) {
      await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    }
    expect(await screen.findByText(id)).toHaveAttribute('data-src', exact.video_url);
  });

  it.each([0, 2])('keeps checked media through %i misses before a profile fallback', async misses => {
    const id = 'd'.repeat(64);
    const exact = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/direct.mp4',
    };
    mockFetchVideoById.mockResolvedValueOnce(exact);
    for (let i = 0; i < misses; i++) mockFetchVideoById.mockResolvedValueOnce(null);
    if (misses) mockFetchVideoById.mockResolvedValueOnce({ ...exact, video_url: '', age_restricted: true });
    mockFetchVideoById.mockImplementation(async (_url, _id, _author, _signal, options) => {
      options?.onProfileFallback?.();
      return { ...exact, age_restricted: true, video_url: 'https://media.example/stale.mp4' };
    });
    client = renderAt('/video/' + id + '?source=profile&pubkey=' + AUTHOR);
    await screen.findByText(id);
    for (let i = 0; i < misses; i++) {
      await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    }
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    if (misses) {
      expect(await screen.findByText(id)).toHaveAttribute('data-age-restricted', 'true');
      expect(screen.getByText(id)).toHaveAttribute('data-src', exact.video_url);
      await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    }
    await waitFor(() => expect(screen.getByText(id)).toHaveAttribute('data-age-restricted', 'true'));
    expect(screen.getByText(id)).toHaveAttribute('data-src', exact.video_url);
  });

  it.each([0, 1])('refreshes profile-only media through %i misses without losing its warnings', async misses => {
    const id = 'd'.repeat(64);
    let calls = 0;
    mockFetchVideoById.mockImplementation(async (_url, _id, _profile, _signal, options) => {
      calls++;
      if (misses && calls === 2) return null;
      options.onProfileFallback();
      return {
        id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG,
        video_url: calls === 1 ? 'https://media.example/broken.mp4' : 'https://media.example/fixed.mp4',
        age_restricted: calls === 1,
      };
    });
    client = renderAt('/video/' + id + '?source=profile&pubkey=' + AUTHOR);
    await screen.findByText(id);
    for (let i = 0; i <= misses; i++) {
      await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    }
    const card = await screen.findByText(id);
    await waitFor(() => expect(card).toHaveAttribute('data-src', 'https://media.example/fixed.mp4'));
    expect(card).toHaveAttribute('data-age-restricted', 'true');
  });

  it('keeps the exact profile fallback outside the navigation window before any removal', async () => {
    const id = 'd'.repeat(64);
    mockFetchVideoById.mockImplementation(async (_url, _id, profile, _signal, options) => {
      if (profile !== AUTHOR) return null;
      options.onProfileFallback();
      return {
        id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
        d_tag: SHARED_D_TAG, video_url: 'https://media.example/profile.mp4',
        content: 'Share https://media.example/profile.mp4',
      };
    });
    client = renderAt('/video/' + id + '?source=profile&pubkey=' + AUTHOR);
    expect(await screen.findByText(id)).toBeInTheDocument();
  });

  it('checks the original after the viewer re-enables the video relay', async () => {
    const old = videoEvent(AUTHOR, 'd'.repeat(64));
    const id = 'e'.repeat(64);
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    });
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 404 }));
    mockReq.mockReturnValue([['EVENT', 'sub', old]]);
    disabledPresetUrls.push('wss://relay.divine.video');
    client = renderAt('/video/' + old.id);
    await screen.findByText('Video not found');
    expect(mockReq).not.toHaveBeenCalled();
    cleanup();
    disabledPresetUrls.length = 0;
    renderAt('/video/' + old.id, client);
    expect(await screen.findByText(id)).toBeInTheDocument();
    expect(mockReq).toHaveBeenCalledOnce();
  });

  it('inherits an adult gate discovered on the original without enabling auth on the revision', async () => {
    const id = 'e'.repeat(64);
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    });
    const key = 'discovered-age-restricted-video-ids';
    localStorage.setItem(key, JSON.stringify([AUTHOR + ':34236:' + SHARED_D_TAG]));
    try {
      client = renderAt('/video/' + 'd'.repeat(64));
      const card = await screen.findByText(id);
      expect(card).toHaveAttribute('data-age-restricted', 'true');
      expect(card).toHaveAttribute('data-media-auth', 'false');
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('allows an exact relay match when the profile list returns 410', async () => {
    const old = videoEvent(AUTHOR, 'd'.repeat(64));
    relayEvents.push(old);
    mockFetchVideoById.mockRejectedValue(Object.assign(new Error('Profile unavailable'), { statusCode: 410 }));
    client = renderAt('/video/' + old.id + '?source=profile&pubkey=' + AUTHOR);
    expect(await screen.findByText(old.id)).toBeInTheDocument();
  });

  it('retains both neighbours of a verified replacement at its original search position', async () => {
    const ids = ['1', 'd', '3', 'e'].map(c => c.repeat(64));
    const makeRow = (id: string, dTag: string) => ({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: dTag,
      video_url: 'https://media.example/' + id + '.mp4',
      tags: [['imeta', 'url https://media.example/' + id + '.mp4', 'm video/mp4']],
    });
    mockSearchVideos.mockResolvedValue({ videos: [
      makeRow(ids[0], 'first'), makeRow(ids[1], SHARED_D_TAG), makeRow(ids[2], 'last'),
      { ...makeRow('4'.repeat(64), ids[1]), pubkey: SQUATTER },
    ] });
    mockFetchVideoById.mockResolvedValue(makeRow(ids[3], SHARED_D_TAG));
    client = renderAt('/video/' + ids[1] + '?source=search&q=clip&index=1');
    expect(await screen.findByText(ids[3])).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(4));
    expect(screen.queryByText(ids[1])).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play all' }));
    expect(mockNavigate).toHaveBeenCalledWith('/video/' + ids[1] + '?source=search&q=clip&index=1&play=compilation&event=' + ids[1]);
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('/video/' + ids[0]));
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('/video/' + ids[2])));
  });

  it.each(['original', 'current', 'missing', 'exact missing', 'shared neighbour'])('opens and releases the checked fullscreen slot when the source row is %s', async slot => {
    const id = 'd'.repeat(64);
    const shared = slot === 'shared neighbour';
    const anchor = shared ? 'b'.repeat(64) : id;
    const neighbour = 'a'.repeat(64);
    if (shared) relayEvents.push(videoEvent(AUTHOR, anchor), videoEvent(SQUATTER, neighbour));
    const route = shared ? '?source=trending' : '?source=search&q=clip';
    const current = {
      id: shared ? anchor : slot === 'exact missing' ? id : 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    mockSearchVideos.mockResolvedValue({ videos: slot.endsWith('missing') ? [] : [
      { ...current, id: slot === 'original' ? id : current.id },
    ] });
    mockFetchVideoById.mockImplementation(async (_url, target) => shared && target === id
      ? { ...current, id, d_tag: 'first' } : current);
    function Queue() {
      const { state, requestFullscreen } = useFullscreenFeed();
      return <button onClick={requestFullscreen} data-queue={state.videos.map(row => row.id).join(',')}>
        {state.isOpen ? state.videos[state.startIndex]?.id : 'Closed'}
      </button>;
    }
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <UnheadProvider head={createHead()}>
        <QueryClientProvider client={client}>
          <FullscreenFeedProvider>
            <Queue />
            <MemoryRouter initialEntries={['/video/' + id + route + '&play=compilation&event=' + anchor]}>
              <Routes><Route path="/video/:id" element={<VideoPage />} /></Routes>
            </MemoryRouter>
          </FullscreenFeedProvider>
        </QueryClientProvider>
      </UnheadProvider>,
    );
    await screen.findAllByTestId('video-card');
    const active = await screen.findByRole('button', { name: current.id });
    if (shared) await waitFor(() => expect(active.getAttribute('data-queue')).toContain(neighbour));
    mockFetchVideoById.mockRejectedValue(Object.assign(new Error('Gone'), { statusCode: 410, videoGone: true }));
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', anchor] }); });
    await screen.findByText('Video not found');
    const closed = await screen.findByRole('button', { name: 'Closed' });
    fireEvent.click(closed);
    expect(closed).toHaveTextContent('Closed');
  });

  it('plays a verified replacement after a removal even when search still has the old media', async () => {
    const id = 'd'.repeat(64);
    const video = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/old.mp4', age_restricted: true,
    };
    mockSearchVideos.mockResolvedValue({ videos: [video] });
    mockFetchVideoById.mockRejectedValueOnce(Object.assign(new Error('Gone'), { statusCode: 410, videoGone: true }));
    client = renderAt('/video/' + id + '?source=search&q=clip');
    await screen.findByText('Video not found');
    await waitFor(() => expect(client?.isFetching()).toBe(0));
    mockFetchVideoById.mockResolvedValue({
      ...video, id: 'e'.repeat(64), video_url: 'https://media.example/new.mp4', age_restricted: false,
      tags: [['imeta', 'url https://media.example/new.mp4', 'm video/mp4']],
    });
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    const card = await screen.findByTestId('video-card');
    expect(card).toHaveAttribute('data-src', 'https://media.example/new.mp4');
    expect(card).toHaveAttribute('data-age-restricted', 'true');
    expect(card).toHaveAttribute('data-media-auth', 'false');
  });

  it.each([true, false])('plays the checked exact event in fullscreen (direct media %s)', async hasMedia => {
    const id = 'd'.repeat(64);
    const row = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/search.mp4',
    };
    const path = '/video/' + id + '?source=search&q=clip';
    const restored = 'https://media.example/restored.mp4';
    const expected = hasMedia ? restored : row.video_url;
    mockSearchVideos.mockResolvedValue({ videos: [
      { ...row, age_restricted: hasMedia, embedded_likes: 10, embedded_comments: 6, embedded_reposts: 3, text_track_content: 'WEBVTT', text_track_ref: 'track' }, { ...row, id: 'e'.repeat(64), d_tag: 'next' },
    ] });
    mockFetchVideoById.mockResolvedValue({ ...row, video_url: hasMedia ? restored : '', age_restricted: !hasMedia });
    client = renderAt(path);
    const card = await screen.findByText(id);
    await waitFor(() => expect(card).toHaveAttribute('data-src', expected));
    expect(card).toHaveAttribute('data-age-restricted', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Play all' }));
    expect(card).toHaveAttribute('data-cc', 'WEBVTT');
    expect(card).toHaveAttribute('data-counts', '10,6,3');
    expect(card).toHaveAttribute('data-track', 'track');
    const target = path + '&play=compilation&event=' + id;
    expect(mockNavigate).toHaveBeenCalledWith(target);
    cleanup();
    function Queue() {
      const { state } = useFullscreenFeed();
      const first = state.isOpen && state.videos[0];
      return first ? <output data-testid="active-clip" data-cc={first.textTrackContent} data-src={first.videoUrl}>{String(requiresAgeVerification(first))}</output> : null;
    }
    render(
      <UnheadProvider head={createHead()}>
        <QueryClientProvider client={client}>
          <FullscreenFeedProvider>
            <Queue />
            <MemoryRouter initialEntries={[target]}>
              <Routes><Route path="/video/:id" element={<VideoPage />} /></Routes>
            </MemoryRouter>
          </FullscreenFeedProvider>
        </QueryClientProvider>
      </UnheadProvider>,
    );
    const playing = await screen.findByTestId('active-clip');
    expect(playing).toHaveAttribute('data-src', expected);
    expect(playing).toHaveTextContent('true');
    expect(playing).toHaveAttribute('data-cc', 'WEBVTT');
  });

  it('checks a cached search hit before playback and recovers after a recorded removal', async () => {
    const id = 'd'.repeat(64);
    const video = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/profile.mp4',
    };
    const path = '/video/' + id + '?source=search&q=clip';
    mockFetchVideoById.mockResolvedValue(video);
    mockSearchVideos.mockResolvedValue({ videos: [video] });
    client = renderAt(path);
    await screen.findByText(id);
    await waitFor(() => expect(client?.isFetching()).toBe(0));
    cleanup();
    client.removeQueries({ queryKey: ['funnelcake-video', id] });
    let reject!: (reason: Error) => void;
    mockFetchVideoById.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    renderAt(path, client);
    expect(screen.queryByTestId('video-card')).toBeNull();
    await act(async () => { reject(Object.assign(new Error('Gone'), { statusCode: 410, videoGone: true })); });
    await screen.findByText('Video not found');
    expect(screen.queryByTestId('video-card')).toBeNull();
    mockFetchVideoById.mockResolvedValueOnce({
      ...video, video_url: 'https://example.org/about', content: 'https://example.org/about',
      tags: [['d', SHARED_D_TAG]], age_restricted: true,
    });
    cleanup();
    renderAt(path, client);
    await waitFor(() => expect(client?.isFetching()).toBe(0));
    expect(screen.getByText('Video not found')).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).toBeNull();
    mockFetchVideoById.mockResolvedValue({ ...video, video_url: 'https://media.example/restored.mp4' });
    cleanup();
    renderAt(path, client);
    const restored = await screen.findByText(id);
    expect(restored).toHaveAttribute('data-src', 'https://media.example/restored.mp4');
    expect(restored).toHaveAttribute('data-age-restricted', 'true');
    expect(restored).toHaveAttribute('data-media-auth', 'false');
    mockFetchVideoById.mockResolvedValue({ ...video, video_url: '' });
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    expect(screen.getByText(id)).toHaveAttribute('data-src', 'https://media.example/restored.mp4');
  });

  it.each([['stream', 'video/mp4'], ['clip.ogv', 'video/ogg'], ['legacy.m3u8', 'audio/mpegurl'], ['stream.m3u8', 'audio/x-mpegurl']])('plays an exact event with a declared %s URL', async (path, mime) => {
    const id = 'd'.repeat(64);
    const url = 'https://media.example/' + path;
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG, video_url: url,
      tags: [['d', SHARED_D_TAG], ['url', url], ['m', mime]],
    });
    client = renderAt('/video/' + id);
    expect(await screen.findByText(id)).toHaveAttribute('data-src', url);
  });

  it('keeps a pending regular-event gate on the route and its preview', async () => {
    const id = 'd'.repeat(64);
    const key = 'discovered-age-restricted-video-ids';
    localStorage.setItem(key, JSON.stringify([AUTHOR + ':22:' + SHARED_D_TAG]));
    try {
      mockFetchVideoById.mockResolvedValue({
        id, pubkey: AUTHOR, kind: 22, created_at: 1_700_000_000, d_tag: SHARED_D_TAG,
        video_url: 'https://media.example/movie.mp4', thumbnail: 'https://media.example/poster.jpg',
      });
      client = renderAt('/video/' + id);
      expect(await screen.findByText(id)).toHaveAttribute('data-age-restricted', 'true');
      await waitFor(() => expect(document.querySelector('meta[property="og:image"]')).toHaveAttribute('content', '/og.avif'));
    } finally {
      localStorage.removeItem(key);
    }
  });

  it.each(['url', 'imeta'])('accepts a MIME-less %s media source on an exact event', async form => {
    const id = 'd'.repeat(64);
    const url = 'https://media.example/video/stream';
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG, video_url: url,
      tags: [['d', SHARED_D_TAG], form === 'url' ? ['url', url] : ['imeta', 'url ' + url]],
    });
    client = renderAt('/video/' + id);
    expect(await screen.findByText(id)).toHaveAttribute('data-src', url);
  });

  it.each(['url', 'imeta'])('plays an explicit MP4 with a generic binary MIME in %s', async form => {
    const id = 'd'.repeat(64);
    const url = 'https://media.example/clip.mp4';
    const mime = 'application/octet-stream; charset=binary';
    const tags = form === 'url' ? [['url', url], ['m', mime]] : [['imeta', 'url ' + url, 'm ' + mime]];
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG, video_url: url,
      tags: [['d', SHARED_D_TAG], ...tags],
    });
    client = renderAt('/video/' + id);
    expect(await screen.findByText(id)).toHaveAttribute('data-src', url);
  });

  it('plays an exact event with a declared extensionless HLS source and no relay copy', async () => {
    const id = 'd'.repeat(64);
    const url = 'https://media.example/stream';
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG, video_url: url, hls_url: url,
      tags: [['d', SHARED_D_TAG], ['imeta', 'url ' + url, 'hls ' + url]],
    });
    client = renderAt('/video/' + id);
    expect(await screen.findByText(id)).toHaveAttribute('data-src', url);
  });

  it.each(['reference', 'gif', 'divine path'])('checks bare d tag responses before restoring an explicit %s', async form => {
    const id = 'd'.repeat(64);
    const row = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: id, video_url: '',
    };
    mockFetchVideoById.mockRejectedValueOnce(Object.assign(new Error('Gone'), { videoGone: true }));
    client = renderAt('/video/' + id);
    await screen.findByText('Video not found');
    mockFetchVideoById.mockResolvedValueOnce(row);
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    expect(screen.queryByTestId('video-card')).toBeNull();
    const url = form === 'gif' ? 'https://media.example/image.gif?version=2'
      : form === 'divine path' ? 'https://media.divine.video/abc123/file.mp4' : 'https://media.example/restored.mp4';
    const tag = form === 'reference' ? ['r', url] : ['imeta', 'url ' + url, form === 'gif' ? 'm image/gif' : 'm video/mp4'];
    mockFetchVideoById.mockResolvedValue({ ...row, id, video_url: url, tags: [['d', id], tag] });
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    expect(await screen.findByText(id)).toHaveAttribute('data-src', url);
  });

  it('requires a verified revision to restore a removed event through a bare tag match', async () => {
    const id = 'd'.repeat(64);
    const url = 'https://media.example/video.mp4';
    const row = {
      id: 'e'.repeat(64), pubkey: SQUATTER, kind: 34236, created_at: 1_700_000_000, d_tag: id,
      tags: [['d', id], ['imeta', 'url ' + url, 'm video/mp4']], video_url: url,
    };
    mockFetchVideoById.mockRejectedValueOnce(Object.assign(new Error('Gone'), { videoGone: true }))
      .mockResolvedValueOnce(row).mockResolvedValue({ ...row, pubkey: AUTHOR });
    client = renderAt('/video/' + id);
    await screen.findByText('Video not found');
    const original = videoEvent(AUTHOR, id);
    original.tags = [['d', id], ['content-warning', 'violence']];
    vi.mocked(fetch).mockImplementation(async () => Response.json(original));
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.queryByTestId('video-card')).toBeNull();
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    const restored = await screen.findByText(row.id);
    expect(restored).toHaveAttribute('data-pubkey', AUTHOR);
    expect(restored).toHaveAttribute('data-warnings', 'violence');
  });

  it('keeps a 410 through a direct miss even if a stale profile row could match', async () => {
    const id = 'd'.repeat(64);
    mockFetchVideoById.mockRejectedValueOnce(Object.assign(new Error('Gone'), { statusCode: 410, videoGone: true }));
    client = renderAt('/video/' + id + '?source=profile&pubkey=' + AUTHOR);
    expect(await screen.findByText('Video not found')).toBeInTheDocument();
    mockFetchVideoById.mockImplementation(async (_url, _id, profile) => profile ? {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/stale.mp4',
    } : null);
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    await waitFor(() => expect(client?.isFetching()).toBe(0));
    expect(mockFetchVideoById.mock.calls.at(-1)?.[2]).toBeUndefined();
    expect(screen.queryByTestId('video-card')).toBeNull();
    expect(screen.getByText('Video not found')).toBeInTheDocument();
  });

  it('retains original warnings from a wrapped event response', async () => {
    const old = videoEvent(AUTHOR, 'd'.repeat(64));
    old.tags.push(['content-warning', 'violence']);
    const id = 'e'.repeat(64);
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ event: old }));
    client = renderAt('/video/' + old.id);
    expect(await screen.findByText(id)).toHaveAttribute('data-warnings', 'violence');
    expect(mockReq).not.toHaveBeenCalled();
  });

  it('keeps a removed bare link closed when a stale exact relay copy exists', async () => {
    const old = videoEvent(AUTHOR, 'd'.repeat(64));
    relayEvents.push(old);
    mockFetchVideoById.mockImplementation(async (_url, _id, _author, _signal, options) => {
      if (options?.throwOnGone) throw Object.assign(new Error('Gone'), { statusCode: 410, videoGone: true });
      return null;
    });
    client = renderAt('/video/' + old.id);
    expect(await screen.findByText('Video not found')).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).toBeNull();
    expect(mockQuery).not.toHaveBeenCalled();
    mockFetchVideoById.mockResolvedValue(null);
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', old.id] }); });
    await waitFor(() => expect(client?.isFetching()).toBe(0));
    expect(mockQuery).not.toHaveBeenCalled();
    expect(screen.queryByTestId('video-card')).toBeNull();
  });

  it.each([false, true])('hands the relay queue back to trending (unverified candidate %s)', async partial => {
    const first = videoEvent(AUTHOR, 'd'.repeat(64));
    const second = videoEvent(SQUATTER, 'e'.repeat(64));
    relayEvents.push(first, second);
    mockFetchVideoById.mockResolvedValue(partial ? {
      id: 'f'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: '',
    } : null);
    client = renderAt('/video/' + first.id + '?source=trending');
    fireEvent.click(await screen.findByRole('button', { name: 'Play all' }));
    expect(mockNavigate).toHaveBeenCalledWith('/trending/play#' + first.id);
  });

  it('withholds a cached trending replacement until the original warning check finishes', async () => {
    const old = videoEvent(AUTHOR, 'd'.repeat(64));
    old.tags.push(['content-warning', 'flashing-lights']);
    const id = 'e'.repeat(64);
    relayEvents.push(videoEvent(AUTHOR, id));
    mockFetchVideoById.mockResolvedValueOnce(null);
    client = renderAt('/video/' + id + '?source=trending');
    await screen.findByText(id);
    await waitFor(() => expect(client?.isFetching()).toBe(0));
    cleanup();
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    });
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      renderAt('/video/' + old.id + '?source=trending', client);
      // Pass the page's 500ms delay for rendering non-primary cards.
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      expect(finish).toBeTypeOf('function');
      expect(screen.queryByTestId('video-card')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    finish(Response.json(old));
    expect(await screen.findByText(id)).toHaveAttribute('data-warnings', 'flashing-lights');
  });

  it('keeps cached people-list neighbours when REST resolves the requested bare event ID', async () => {
    const ids = ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)];
    const listVideos = ids.map((id, i) => ({
      id, pubkey: AUTHOR, kind: 34236, createdAt: 1_700_000_000 + i, content: '',
      videoUrl: `https://media.example/${i}.mp4`, hashtags: [], vineId: `d-${i}`, isVineMigrated: false, reposts: [],
    }));
    peopleList.data = { pages: [{ videos: listVideos }] };
    mockFetchVideoById.mockResolvedValue({
      id: ids[1], pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_001,
      d_tag: 'd-1', video_url: 'https://media.example/1.mp4',
      tags: [['imeta', 'url https://media.example/1.mp4', 'm video/mp4']],
    });
    client = renderAt(`/video/${ids[1]}?source=people-list&pubkey=${AUTHOR}&listId=clips&index=1`);
    expect(await screen.findByText(ids[1])).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(3));
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining(`/video/${ids[2]}`)));
  });

  it('keeps an already-verified replacement on screen when a later recheck fails temporarily', async () => {
    const old = videoEvent(AUTHOR, 'd'.repeat(64));
    old.tags.push(['content-warning', 'violence']);
    const current = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    mockFetchVideoById.mockResolvedValue(current);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(old));
    client = renderAt(`/video/${old.id}`);
    expect(await screen.findByText(current.id)).toHaveAttribute('data-warnings', 'violence');
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    await client.invalidateQueries({ queryKey: ['funnelcake-video', old.id] });
    await waitFor(() => expect(client?.isFetching()).toBe(0));
    expect(screen.getByText(current.id)).toHaveAttribute('data-warnings', 'violence');
  });

  it('verifies a superseded event from the first exact relay result when the API has only the latest revision', async () => {
    const old = videoEvent(AUTHOR, 'd'.repeat(64));
    old.tags.push(['content-warning', 'violence']);
    const id = 'e'.repeat(64);
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    });
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
    mockReq.mockImplementation(async function* () {
      yield ['EVENT', 'sub', videoEvent(AUTHOR, 'f'.repeat(64))];
      yield ['EVENT', 'sub', old];
      throw new Error('Must not wait for other relay results');
    });
    client = renderAt('/video/' + old.id);
    const card = await screen.findByText(id);
    expect(card).toHaveAttribute('data-warnings', 'violence');
    expect(mockReq).toHaveBeenCalledWith([expect.objectContaining({ ids: [old.id] })],
      expect.objectContaining({ relays: ['wss://relay.divine.video'] }));
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it.each(['disabled', 'gone', 'other author', 'closed'])('withholds the revision when the relay cannot confirm the original (%s)', async mode => {
    const old = videoEvent(mode === 'other author' ? SQUATTER : AUTHOR, 'd'.repeat(64));
    mockFetchVideoById.mockResolvedValue({
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    });
    if (mode === 'gone') relayEvents.push(old);
    if (mode === 'disabled') disabledPresetUrls.push('wss://relay.divine.video/');
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: mode === 'gone' ? 410 : 404 }));
    mockReq.mockReturnValue(mode === 'closed' ? [['CLOSED', 'sub']] : [['EVENT', 'sub', old]]);
    client = renderAt('/video/' + old.id);
    await screen.findByText(mode === 'closed' ? /try again/i : 'Video not found');
    expect(screen.queryByTestId('video-card')).toBeNull();
    expect(mockReq).toHaveBeenCalledTimes(mode === 'disabled' || mode === 'gone' ? 0 : 1);
  });

  it.each(['cold', 'search', 'people-list'])('keeps the current gate on the exact relay clip after failed verification (%s)', async mode => {
    const old = videoEvent(AUTHOR, 'd'.repeat(64));
    mockFetchVideoById.mockResolvedValue({
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4', age_restricted: true,
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4'], ['content-warning', 'violence']],
    });
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: mode === 'cold' ? 503 : 404 }));
    mockQuery.mockImplementation(async (filters: NostrFilter[]) =>
      filters.some(filter => filter.ids?.includes(old.id)) ? [old] : []);
    const query = mode === 'people-list' ? '?source=people-list&listId=clips&pubkey=' + AUTHOR
      : mode === 'search' ? '?source=search&q=clip' : '';
    client = renderAt('/video/' + old.id + query);
    const card = await screen.findByText(old.id);
    expect(card).toHaveAttribute('data-age-restricted', 'true');
    expect(card).toHaveAttribute('data-media-auth', 'false');
    expect(card).toHaveAttribute('data-warnings', 'violence');
  });

  it('offers a fresh lookup when the first bare ID request fails and the relay misses', async () => {
    const id = 'd'.repeat(64);
    mockFetchVideoById.mockImplementationOnce(async (_url, _id, _author, _signal, options) => {
      if (options?.throwOnError) throw new Error('Service unavailable');
      return null;
    }).mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
    });
    client = renderAt('/video/' + id, new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 0 } } }));
    const retry = await screen.findByRole('button', { name: /try again/i });
    expect(mockFetchVideoById).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    expect(await screen.findByTestId('video-card')).toHaveTextContent(id);
  });

  it.each(['retained', 'unavailable', 'wrong id', 'conflict'])('verifies a gated replacement against exact event REST (%s)', async mode => {
    const oldId = 'd'.repeat(64);
    const current = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4', age_restricted: true,
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    mockFetchVideoById.mockResolvedValue(current);
    const old = videoEvent(mode === 'conflict' ? SQUATTER : AUTHOR, mode === 'wrong id' ? current.id : oldId);
    old.tags.push(['content-warning', 'flashing-lights']);
    vi.mocked(fetch).mockResolvedValueOnce(mode === 'unavailable' ? new Response(null, { status: 503 }) : Response.json(old));
    client = renderAt(`/video/${oldId}`);
    if (mode === 'unavailable') {
      const retry = await screen.findByRole('button', { name: /try again/i });
      expect(screen.queryByTestId('video-card')).toBeNull();
      vi.mocked(fetch).mockResolvedValueOnce(Response.json(old));
      fireEvent.click(retry);
    } else if (mode !== 'retained') {
      expect(await screen.findByText('Video not found')).toBeInTheDocument();
      return;
    }
    const card = await screen.findByText(current.id);
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/event/' + oldId), expect.anything());
    expect(card).toHaveAttribute('data-warnings', 'flashing-lights');
    expect(card).toHaveAttribute('data-age-restricted', 'true');
    if (mode === 'retained') expect(mockQuery).not.toHaveBeenCalled();
  });

  it('keeps separate regular events with the same d tag independent', async () => {
    const first = { id: '1'.repeat(64), pubkey: AUTHOR, kind: 22, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4' };
    const second = { ...first, id: '2'.repeat(64) };
    mockFetchVideoById.mockResolvedValueOnce({ ...first, age_restricted: true }).mockResolvedValue(second);
    client = renderAt(`/video/${nip19.noteEncode(first.id)}`);
    expect(await screen.findByText(first.id)).toHaveAttribute('data-age-restricted', 'true');
    cleanup();
    renderAt(`/video/${nip19.noteEncode(second.id)}`, client);
    expect(await screen.findByText(second.id)).toHaveAttribute('data-age-restricted', 'false');
  });

  it.each(['retained', 'conflict', 'missing', 'failure'])('checks the old event before opening an ungated replacement (%s)', async state => {
    const oldId = 'd'.repeat(64);
    const current = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']],
    };
    mockFetchVideoById.mockResolvedValue(current);
    const old = videoEvent(state === 'conflict' ? SQUATTER : AUTHOR, oldId);
    old.tags.push(['content-warning', 'violence']);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
    if (state === 'retained' || state === 'conflict') relayEvents.push(old);
    if (state === 'failure') mockQuery.mockRejectedValue(new Error('relay unavailable'));
    client = renderAt(`/video/${oldId}`);
    if (state === 'failure' || state === 'missing') {
      expect(await screen.findByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).toBeNull();
      return;
    }
    const card = await screen.findByTestId('video-card');
    expect(card).toHaveTextContent(oldId);
    expect(card).toHaveAttribute('data-warnings', 'violence');
    expect(mockQuery).toHaveBeenCalledWith([expect.objectContaining({ ids: [oldId] })], expect.anything());
  });

  it('reopens the search window around the shared event without moving the original index', async () => {
    const id = 'd'.repeat(64);
    const row = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/active.mp4',
    };
    mockSearchVideos.mockResolvedValue({ videos: [row] });
    mockFetchVideoById.mockResolvedValue(row);
    client = renderAt('/video/' + 'b'.repeat(64) + '?source=search&q=clip&index=0&play=compilation&event=' + id + '&eventIndex=22');
    await screen.findByText(id);
    expect(mockSearchVideos).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ offset: 14 }));
  });

  it('keeps only the checked event mirrors on a restored relay row', async () => {
    const id = 'd'.repeat(64);
    const old = videoEvent(AUTHOR, id);
    old.tags.push(['imeta', 'url https://media.example/stale.mp4', 'm video/mp4']);
    relayEvents.push(old, videoEvent(SQUATTER, 'f'.repeat(64)));
    const event = videoEvent(AUTHOR, id);
    event.tags.push(['imeta', 'url https://media.example/mirror.mp4', 'm video/mp4']);
    const { fetchVideoById } = await vi.importActual<typeof import('@/lib/funnelcakeClient')>('@/lib/funnelcakeClient');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ event, stats: {} }));
    mockFetchVideoById.mockResolvedValue(await fetchVideoById('https://api.divine.video', id));
    client = renderAt('/video/' + id + '?source=featured&featuredTabId=ft_removed&index=1');
    const card = await screen.findByText(id);
    expect(card).toHaveAttribute('data-src', 'https://media.example/' + id + '.mp4');
    expect(card).toHaveAttribute('data-mirrors', 'https://media.example/mirror.mp4');
  });

  it.each(['miss', 'profile'])('drops cached edge media on the first direct %s fallback', async fallback => {
    const id = 'd'.repeat(64);
    const row = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/stale.mp4',
    };
    window.__DIVINE_FEED_TYPE__ = 'single';
    window.__DIVINE_FEED__ = { videos: [row] } as never;
    const profile = fallback === 'profile';
    relayEvents.push(videoEvent(AUTHOR, id));
    mockFetchVideoById.mockImplementation(async (_url, _id, _author, _signal, options) => {
      if (!profile) return null;
      options.onProfileFallback();
      return { ...row, video_url: 'https://media.example/profile.mp4' };
    });
    client = renderAt('/video/' + id + (profile ? '?source=profile&pubkey=' + AUTHOR : ''));
    const expected = profile ? 'profile' : id;
    await waitFor(() => expect(screen.getByTestId('video-card')).toHaveAttribute('data-src', 'https://media.example/' + expected + '.mp4'));
    expect(window.__DIVINE_FEED__).toBeUndefined();
  });

  it.each(['popular', 'category'])('does not attach an unrelated relay queue to a shared %s clip', async source => {
    const id = 'd'.repeat(64);
    const unrelated = 'f'.repeat(64);
    relayEvents.push(videoEvent(AUTHOR, id), videoEvent(SQUATTER, unrelated));
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/checked.mp4',
    });
    client = renderAt('/video/' + id + '?source=' + source + '&play=compilation&event=' + id);
    expect(await screen.findByText(id)).toHaveAttribute('data-src', 'https://media.example/checked.mp4');
    await waitFor(() => expect(client?.isFetching()).toBe(0));
    expect(mockQuery).not.toHaveBeenCalled();
    expect(screen.queryByText(unrelated)).toBeNull();
  });

  it('restores the Classics queue on a cold compilation without unrelated relay uploads', async () => {
    const id = 'd'.repeat(64);
    const successor = 'e'.repeat(64);
    const unrelated = 'f'.repeat(64);
    relayEvents.push(videoEvent(SQUATTER, unrelated));
    const row = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, classic: true, platform: 'vine',
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/stale.mp4',
    };
    mockClassics.mockReturnValue([
      row, { ...row, id: successor, d_tag: 'next', video_url: 'https://media.example/next.mp4' },
    ]);
    mockFetchVideoById.mockResolvedValue({ ...row, video_url: 'https://media.example/checked.mp4' });
    client = renderAt('/video/' + id + '?source=classics&play=compilation&event=' + id);
    expect(await screen.findByText(id)).toHaveAttribute('data-src', 'https://media.example/checked.mp4');
    expect(await screen.findByText(successor)).toHaveAttribute('data-index', '1');
    expect(screen.queryByText(unrelated)).toBeNull();
  });

  it('keeps the For You successor and the checked media when opening Play all', async () => {
    const id = 'd'.repeat(64);
    const recommended = 'e'.repeat(64);
    const trending = 'f'.repeat(64);
    viewer.user = { pubkey: '1'.repeat(64) };
    relayEvents.push(videoEvent(AUTHOR, id), videoEvent(SQUATTER, trending));
    const row = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/stale.mp4',
    };
    mockRecommendations.mockResolvedValue({ videos: [
      row, { ...row, id: recommended, pubkey: SQUATTER, video_url: 'https://media.example/next.mp4' },
    ], has_more: false });
    mockFetchVideoById.mockResolvedValue({ ...row, video_url: 'https://media.example/checked.mp4' });
    client = renderAt('/video/' + id + '?source=foryou&play=compilation&event=' + id);
    expect(await screen.findByText(id)).toHaveAttribute('data-src', 'https://media.example/checked.mp4');
    await screen.findByText(recommended);
    expect(screen.queryByText(trending)).toBeNull();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('/video/' + recommended)));
  });

  it.each(['foryou', 'trending', 'discovery'] as const)('restores both neighbours of a third-page %s share after a duplicate row', async source => {
    viewer.user = { pubkey: '1'.repeat(64) };
    const rows = Array.from({ length: 5 }, (_, n) => ({
      id: String(n + 1).repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: 'clip-' + n, video_url: 'https://media.example/' + n + '.mp4',
    }));
    const [first, second, before, selected, after] = rows;
    const feed = source === 'foryou' ? mockRecommendations : mockTrending;
    feed.mockImplementation(async (_url, options) => {
      const cursor = options.cursor ?? options.before;
      if (!cursor) return { videos: [first], has_more: true, next_cursor: 'two' };
      if (cursor === 'two') return { videos: [second], has_more: true, next_cursor: 'three' };
      return { videos: [before, before, selected, after], has_more: false };
    });
    mockFetchVideoById.mockResolvedValue(selected);
    const path = '/video/' + first.id + '?source=' + source + '&index=0';
    client = renderAt(source === 'foryou'
      ? buildVideoNavigationUrl(selected.id, { source }, 26)
      : path + '&play=compilation&event=' + selected.id + '&eventIndex=26');
    await waitFor(() => expect(screen.getByText(selected.id)).toHaveAttribute('data-index', '26'));
    const card = screen.getByText(selected.id);
    const share = buildCompilationPlaybackUrl(path, {
      videoId: selected.id, exactEventId: true, navigationIndex: Number(card.dataset.index),
    });
    cleanup();
    client.clear();
    client = renderAt(share);
    await screen.findByText(after.id);
    expect(screen.getByText(before.id)).toHaveAttribute('data-index', '24');
    expect(screen.getByText(after.id)).toHaveAttribute('data-index', '27');
  });

  it('corrects the Play all anchor when a source position changed after sharing', async () => {
    const id = 'd'.repeat(64);
    const row = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG,
      video_url: 'https://media.example/active.mp4',
    };
    mockSearchVideos.mockResolvedValue({ videos: [
      { ...row, id: 'a'.repeat(64), d_tag: 'first' }, row,
    ] });
    mockFetchVideoById.mockResolvedValue(row);
    const path = '/video/' + id + '?source=search&q=clip&index=0';
    client = renderAt(path);
    await screen.findByText(id);
    fireEvent.click(screen.getByRole('button', { name: 'Play all' }));
    expect(mockNavigate).toHaveBeenCalledWith(path + '&play=compilation&event=' + id + '&eventIndex=1');
  });

  it('keeps a corrected search clip across a direct miss until an explicit removal', async () => {
    const id = 'd'.repeat(64);
    const row = {
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/stale.mp4',
    };
    mockSearchVideos.mockResolvedValue({ videos: [row] });
    const fixed = 'https://media.example/fixed.mp4';
    mockFetchVideoById.mockResolvedValueOnce({ ...row, video_url: fixed }).mockResolvedValueOnce(null)
      .mockRejectedValue(Object.assign(new Error('Gone'), { statusCode: 410, videoGone: true }));
    client = renderAt('/video/' + id + '?source=search&q=clip');
    expect(await screen.findByText(id)).toHaveAttribute('data-src', fixed);
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    expect(mockFetchVideoById).toHaveBeenCalledTimes(2);
    // Let React Query notify observers of the miss before inspecting the card.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.getByText(id)).toHaveAttribute('data-src', fixed);
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', id] }); });
    await screen.findByText('Video not found');
  });

  it('replaces stale media on the relay fallback of a removed featured tab', async () => {
    const id = 'd'.repeat(64);
    const old = videoEvent(AUTHOR, id);
    old.tags.push(['content-warning', 'violence']);
    relayEvents.push(old, videoEvent(SQUATTER, 'f'.repeat(64)));
    mockFetchVideoById.mockResolvedValue({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/restored.mp4',
    });
    client = renderAt('/video/' + id + '?source=featured&featuredTabId=ft_removed&index=1');
    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(2));
    const card = screen.getByText(id);
    expect(card).toHaveAttribute('data-src', 'https://media.example/restored.mp4');
    expect(card).toHaveAttribute('data-warnings', 'violence');
  });

  it.each(['same event', 'new revision', 'original'])('keeps checked media and adds warnings on an incomplete %s', async mode => {
    const original = 'd'.repeat(64);
    const row = {
      id: 'e'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/restored.mp4',
      tags: [['imeta', 'url https://media.example/restored.mp4', 'm video/mp4']],
    };
    mockFetchVideoById.mockResolvedValue(row);
    client = renderAt('/video/' + original);
    await screen.findByText(row.id);
    const nextId = mode === 'original' ? original : mode === 'same event' ? row.id : 'f'.repeat(64);
    const tags = mode === 'new revision' ? [['d', SHARED_D_TAG]] : [];
    const { fetchVideoById } = await vi.importActual<typeof import('@/lib/funnelcakeClient')>('@/lib/funnelcakeClient');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      event: { id: nextId, pubkey: AUTHOR, kind: row.kind, created_at: row.created_at, content: '', tags },
      stats: {}, age_restricted: true,
    }));
    const partial = await fetchVideoById('https://api.divine.video', original);
    expect(partial).toMatchObject({ id: nextId, d_tag: mode === 'new revision' ? SHARED_D_TAG : '', video_url: '' });
    mockFetchVideoById.mockResolvedValue(partial);
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', original] }); });
    await waitFor(() => expect(screen.getByText(row.id)).toHaveAttribute('data-age-restricted', 'true'));
    expect(screen.getByText(row.id)).toHaveAttribute('data-src', row.video_url);
    mockFetchVideoById.mockResolvedValue({ ...row, id: nextId });
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', original] }); });
    expect(await screen.findByText(nextId)).toHaveAttribute('data-age-restricted', 'true');
    mockFetchVideoById.mockRejectedValue(Object.assign(new Error('Gone'), { statusCode: 410, videoGone: true }));
    await act(async () => { await client?.invalidateQueries({ queryKey: ['funnelcake-video', original] }); });
    await screen.findByText('Video not found');
  });

  it('opens the resolved revision even when a removed featured tab has unrelated fallback rows', async () => {
    const oldId = 'd'.repeat(64);
    const newId = 'e'.repeat(64);
    mockFetchVideoById.mockResolvedValue({
      id: newId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']], age_restricted: true,
    });
    relayEvents.push(videoEvent(SQUATTER, 'f'.repeat(64)));
    const path = `/video/${oldId}?source=featured&featuredTabId=ft_removed&index=1`;
    client = renderAt(path);
    await screen.findByTestId('video-card');
    await waitFor(() => expect(client?.isFetching()).toBe(0));
    cleanup();
    renderAt(path, client);
    expect(screen.getByTestId('video-card')).toHaveTextContent(newId);
  });

  it('plays the current addressable clip returned for a superseded bare event ID without a relay lookup', async () => {
    const oldId = 'd'.repeat(64);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(videoEvent(AUTHOR, oldId)));
    const newId = 'e'.repeat(64);
    mockFetchVideoById.mockResolvedValue({
      id: newId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
      tags: [['imeta', 'url https://media.example/current.mp4', 'm video/mp4']], age_restricted: true,
    });
    client = renderAt(`/video/${oldId}`);
    const card = await screen.findByTestId('video-card');
    expect(card).toHaveTextContent(newId);
    expect(card).toHaveAttribute('data-age-restricted', 'true');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it.each([
    [nip19.noteEncode('d'.repeat(64)), 34236],
    [nip19.neventEncode({ id: 'd'.repeat(64) }), 34236],
    ['d'.repeat(64) + '?author=' + SQUATTER, 34236],
    ['d'.repeat(64), 22],
    ['different-tag', 34236],
  ] as const)('does not substitute a revision for %s (kind %s)', async (route, kind) => {
    mockFetchVideoById.mockResolvedValue({
      id: 'e'.repeat(64), pubkey: AUTHOR, kind, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/current.mp4',
    });
    client = renderAt(`/video/${route}`);
    await waitFor(() => expect(mockQuery).toHaveBeenCalled());
    expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
  });

  it('keeps the resolved archive event when search contains a clip with a matching d tag', async () => {
    const archiveEventId = 'd'.repeat(64);
    const archiveVideo = {
      id: archiveEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: 'restored-d-tag', video_url: 'https://media.example/classic.mp4',
      classic: true, platform: 'vine',
    };
    mockFetchVideoById.mockImplementation(async (_url: string, id: string) =>
      id === 'legacy12345' || id === archiveEventId ? archiveVideo : null);
    mockSearchVideos.mockResolvedValue({
      videos: [{
        id: 'e'.repeat(64), pubkey: SQUATTER, kind: 34236, created_at: 1_700_000_000,
        d_tag: archiveEventId, video_url: 'https://media.example/search-result.mp4',
      }],
    });

    const path = `/v/legacy12345?source=search&q=loops&author=${SQUATTER}#comments`;
    client = renderAt(path);

    const card = await screen.findByTestId('video-card');
    expect(card).toHaveTextContent(archiveEventId);
    expect(card).toHaveAttribute('data-pubkey', AUTHOR);
    expect(screen.getByLabelText('Current URL')).toHaveTextContent(path);
    const shareUrl = new URL(card.getAttribute('data-effective-share-url')!);
    expect(nip19.decode(shareUrl.pathname.slice('/video/'.length)))
      .toMatchObject({ type: 'nevent', data: { id: archiveEventId } });
    expect(mockSearchVideos).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ query: 'loops' }));
    expect(mockFetchVideoById).toHaveBeenCalledWith(
      expect.any(String), 'legacy12345', undefined, expect.any(AbortSignal), { throwOnError: true },
    );
    expect(mockFetchVideoById).toHaveBeenCalledWith(
      expect.any(String), archiveEventId, undefined, expect.any(AbortSignal), { throwOnError: true, verifyArchiveMedia: true },
    );
  });

  it('shares a plain archive link by its stable video address', async () => {
    mockFetchVideoById.mockResolvedValue({
      id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
      classic: true, platform: 'vine',
    });

    client = renderAt('/v/legacy12345?utm_source=archive#comments');

    const card = await screen.findByTestId('video-card');
    expect(card).toHaveTextContent('d'.repeat(64));
    const shareUrl = new URL(card.getAttribute('data-effective-share-url')!);
    expect(nip19.decode(shareUrl.pathname.slice('/video/'.length)))
      .toMatchObject({ type: 'naddr', data: { kind: 34236, pubkey: AUTHOR, identifier: SHARED_D_TAG } });
  });

  it.each([
    ['/v/legacy12345', 'https://media.example/classic.jpg', 'https://divine.video/v/legacy12345', null],
    ['/v/%6Cegacy12345/?utm_source=archive#comments', 'https://media.example/classic.jpg', 'https://divine.video/v/%6Cegacy12345', null],
    ['/v/literal%252Fid', 'https://media.example/classic.jpg', 'https://divine.video/v/literal%252Fid', null, 'literal%2Fid'],
    // The router matches /V/ too, but the edges only serve video pages at /v/.
    ['/V/legacy12345', 'https://media.example/classic.jpg', 'https://divine.video/v/legacy12345', null],
    [`/video/${SHARED_D_TAG}`, 'https://media.example/classic.jpg', null, 'https://divine.video/v/legacy12345'],
    [`/video/${SHARED_D_TAG}`, 'https://media.example/classic.jpg', null, 'https://divine.video/v/literal%252Fid', 'literal%2Fid'],
    // A direct reference at /v/ resolves like /video/, so it keeps that metadata.
    [`/v/${authorNaddr()}`, 'https://media.example/classic.jpg', null, 'https://divine.video/v/legacy12345'],
  ])('applies the route metadata at %s after loading the clip', async (path, previewImage, canonicalUrl, alternateUrl, originId = 'legacy12345') => {
    mockFetchVideoById.mockResolvedValue({
      id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
      thumbnail: 'https://media.example/classic.jpg', title: 'Restored classic',
      classic: true, platform: 'vine',
      tags: [['d', SHARED_D_TAG], ['origin', 'vine', originId]],
    });

    client = renderAt(path);

    expect(await screen.findByTestId('video-card')).toHaveTextContent('d'.repeat(64));
    await waitFor(() => expect(document.querySelector('meta[property="og:title"]')).toHaveAttribute('content', 'Restored classic'));
    expect(document.querySelector('meta[property="og:image"]')).toHaveAttribute('content', previewImage);
    expect(document.querySelector('meta[name="twitter:image"]')).toHaveAttribute('content', previewImage);
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null).toBe(canonicalUrl);
    expect(document.querySelector('link[rel="alternate"]')?.getAttribute('href') ?? null).toBe(alternateUrl);
    if (canonicalUrl) {
      expect(document.querySelector('meta[property="og:url"]')).toHaveAttribute('content', canonicalUrl);
    }
  });

  it('replaces a stale cached archive result with the fresh lookup on a return visit', async () => {
    const archiveVideo = (id: string) => ({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG,
      video_url: 'https://media.example/classic.mp4', classic: true, platform: 'vine',
    });
    mockFetchVideoById.mockResolvedValue(archiveVideo('d'.repeat(64)));
    client = renderAt('/v/legacy12345');
    expect(await screen.findByTestId('video-card')).toHaveTextContent('d'.repeat(64));

    cleanup();
    await client.invalidateQueries({ refetchType: 'none' });
    mockFetchVideoById.mockResolvedValue(archiveVideo('e'.repeat(64)));
    renderAt('/v/legacy12345', client);

    await waitFor(() => expect(screen.getByTestId('video-card')).toHaveTextContent('e'.repeat(64)));
  });

  it('replaces a stale cached archive result when a lookup paused offline resumes', async () => {
    const archiveVideo = (id: string) => ({
      id, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000, d_tag: SHARED_D_TAG,
      video_url: 'https://media.example/classic.mp4', classic: true, platform: 'vine',
    });
    mockFetchVideoById.mockResolvedValue(archiveVideo('d'.repeat(64)));
    client = renderAt('/v/legacy12345');
    expect(await screen.findByTestId('video-card')).toHaveTextContent('d'.repeat(64));

    cleanup();
    await client.invalidateQueries({ refetchType: 'none' });
    mockFetchVideoById.mockResolvedValue(archiveVideo('e'.repeat(64)));
    onlineManager.setOnline(false);
    try {
      renderAt('/v/legacy12345', client);
      expect(await screen.findByTestId('video-card')).toHaveTextContent('d'.repeat(64));
    } finally {
      onlineManager.setOnline(true);
    }

    await waitFor(() => expect(screen.getByTestId('video-card')).toHaveTextContent('e'.repeat(64)));
  });

  it('retries the original ID after a transient failure without losing the URL', async () => {
    const clip = {
      id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
    };
    // The outage outlasts the automatic retries, so the viewer retries by hand.
    let available = false;
    mockFetchVideoById.mockImplementation(async () => {
      if (!available) throw new Error('Temporary outage');
      return clip;
    });
    const path = '/v/legacy12345?utm_source=archive#comments';
    client = renderAt(path);
    const retry = await screen.findByRole('button', { name: /try again/i });
    available = true;
    fireEvent.click(retry);
    expect(await screen.findByTestId('video-card')).toHaveTextContent(clip.id);
    expect(screen.getByLabelText('Current URL')).toHaveTextContent(path);
  });

  it('plays the verified media even when the matching search row has a different URL', async () => {
    const clip = {
      id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/verified.mp4',
      thumbnail: 'https://media.example/verified.jpg',
    };
    const stale = { ...clip, video_url: 'https://media.example/stale.mp4', thumbnail: 'https://media.example/stale.jpg' };
    mockFetchVideoById.mockResolvedValueOnce(stale).mockResolvedValue(clip);
    mockSearchVideos.mockResolvedValue({ videos: [stale] });
    client = renderAt('/v/legacy12345?source=search&q=classic');
    expect(await screen.findByTestId('video-card')).toHaveAttribute('data-src', clip.video_url);
    await waitFor(() => expect(document.querySelector('meta[property="og:image"]')).toHaveAttribute('content', clip.thumbnail));
  });

  it.each([
    'missing hash', 'different revision', 'bad request', 'contradictory unscanned answer',
    'malformed quarantined flag', 'unrecognized scanned action', 'unusable payload',
    'invalid detail response',
  ])(
    'does not repeat an archive lookup or offer retry for %s', async reason => {
      const clip = {
        id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
        d_tag: SHARED_D_TAG, video_url: 'https://media.example/clip.mp4',
      };
      mockFetchVideoById.mockResolvedValueOnce(clip).mockImplementation(async () => {
        if (reason === 'missing hash') return checkArchiveMedia(undefined, vi.fn());
        if (
          reason === 'contradictory unscanned answer'
          || reason === 'malformed quarantined flag'
          || reason === 'unrecognized scanned action'
        ) {
          const sha256 = 'f'.repeat(64);
          const unscanned = { sha256, status: 'unknown', moderated: false, blocked: false, age_restricted: false };
          return checkArchiveMedia(sha256, async () => Response.json(reason === 'unrecognized scanned action'
            ? { ...unscanned, moderated: true, status: 'other', action: 'OTHER', quarantined: false, needs_review: false }
            : reason === 'malformed quarantined flag'
              ? { ...unscanned, quarantined: 'false' }
              : { ...unscanned, age_restricted: true }));
        }
        if (reason === 'bad request') throw Object.assign(new Error('Bad request'), { statusCode: 400 });
        if (reason === 'unusable payload') return { ...clip, d_tag: undefined, tags: [], kind: undefined };
        if (reason === 'invalid detail response') throw new ArchiveLookupRejectedError('Invalid video lookup response');
        return { ...clip, id: 'e'.repeat(64) };
      });
      client = renderAt('/v/legacy12345', new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load video');
      expect(mockFetchVideoById).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
      expect(screen.queryByTestId('video-card')).toBeNull();
    },
  );

  it('stops after three background retries of a persistent outage before offering a manual retry', async () => {
    mockFetchVideoById.mockRejectedValue(new Error('Funnelcake temporarily unavailable (503)'));
    client = renderAt('/v/legacy12345');
    expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(mockFetchVideoById).toHaveBeenCalledTimes(4);
  });

  it.each(['Funnelcake temporarily unavailable (503)', 'Failed to fetch'])(
    'recovers from one transient failure (%s) without showing an error', async message => {
      const clip = {
        id: 'd'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
        d_tag: SHARED_D_TAG, video_url: 'https://media.example/clip.mp4',
      };
      mockFetchVideoById.mockRejectedValueOnce(new Error(message)).mockResolvedValue(clip);
      client = renderAt('/v/legacy12345', new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } }));
      expect(await screen.findByTestId('video-card')).toHaveTextContent('d'.repeat(64));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(mockFetchVideoById.mock.calls.length).toBeGreaterThanOrEqual(2);
    },
  );

  it('covers an unverified archive clip until retry succeeds and keeps it through a failed refresh', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const clip = {
      id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
      thumbnail: 'https://media.example/classic.jpg', classic: true, platform: 'vine',
    };
    let available = false;
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy12345' || available) return clip;
      throw new Error('Funnelcake temporarily unavailable (503)');
    });
    mockSearchVideos.mockResolvedValue({ videos: [clip] });
    client = renderAt('/v/legacy12345?source=search&q=classic', new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } }));

    const retry = await screen.findByRole('button', { name: /try again/i });
    expect(screen.queryByTestId('video-card')).toBeNull();
    expect(document.querySelector('meta[property="og:image"]')).toHaveAttribute('content', '/og.avif');
    available = true;
    fireEvent.click(retry);
    expect(await screen.findByTestId('video-card')).toHaveTextContent(resolvedEventId);

    available = false;
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });
    expect(screen.getByTestId('video-card')).toHaveTextContent(resolvedEventId);
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });

  it('clears playback and closes fullscreen when the pinned event lookup returns definitive removal while alias stays cached', async () => {
    const resolvedEventId = 'd'.repeat(64);
    let eventRemoved = false;
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-removed-event') {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
          classic: true, platform: 'vine',
        };
      }
      if (eventRemoved) return null;
      return {
        id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
        d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
        classic: true, platform: 'vine',
      };
    });

    function FullscreenHarness() {
      const { state, enterFullscreen } = useFullscreenFeed();
      return (
        <>
          <output aria-label="Fullscreen open">{String(state.isOpen)}</output>
          <button
            type="button"
            onClick={() => enterFullscreen([{
              id: resolvedEventId,
              pubkey: AUTHOR,
              kind: 34236,
              createdAt: 1_700_000_000,
              content: '',
              videoUrl: 'https://media.example/classic.mp4',
              hashtags: [],
              reposts: [],
              isVineMigrated: true,
              vineId: SHARED_D_TAG,
            }], 0)}
          >
            Open pinned fullscreen
          </button>
        </>
      );
    }

    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <UnheadProvider head={createHead()}>
        <QueryClientProvider client={client}>
          <FullscreenFeedProvider>
            <FullscreenHarness />
            <MemoryRouter initialEntries={['/v/legacy-removed-event']}>
              <Routes>
                <Route path="/v/:legacyVineId" element={<><LegacyVineVideoPage /><CurrentLocation /></>} />
              </Routes>
            </MemoryRouter>
          </FullscreenFeedProvider>
        </QueryClientProvider>
      </UnheadProvider>,
    );

    expect(await screen.findByTestId('video-card')).toHaveTextContent(resolvedEventId);
    fireEvent.click(screen.getByRole('button', { name: 'Open pinned fullscreen' }));
    expect(screen.getByLabelText('Fullscreen open')).toHaveTextContent('true');

    // Exact-event revalidation resolves to null (definitive 404/410 with throwOnError).
    eventRemoved = true;
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });

    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Fullscreen open')).toHaveTextContent('false');
    });
  });

  it('keeps the pinned archive clip and fullscreen open while reconciling restrictions when Funnelcake returns a newer same-address revision', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const newerRevisionId = '8'.repeat(64);
    let returnNewerRevision = false;
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-newer-revision' || !returnNewerRevision) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/older.mp4',
          thumbnail: 'https://media.example/secret.jpg',
          classic: true, platform: 'vine',
        };
      }
      return {
        id: newerRevisionId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_050,
        d_tag: SHARED_D_TAG, video_url: 'https://media.example/newer.mp4',
        thumbnail: 'https://media.example/secret.jpg',
        age_restricted: true, classic: true, platform: 'vine',
      };
    });

    function FullscreenHarness() {
      const { state, enterFullscreen } = useFullscreenFeed();
      return (
        <>
          <output aria-label="Fullscreen open">{String(state.isOpen)}</output>
          <button
            type="button"
            onClick={() => enterFullscreen([{
              id: resolvedEventId,
              pubkey: AUTHOR,
              kind: 34236,
              createdAt: 1_700_000_000,
              content: '',
              videoUrl: 'https://media.example/older.mp4',
              hashtags: [],
              reposts: [],
              isVineMigrated: true,
              vineId: SHARED_D_TAG,
            }], 0)}
          >
            Open pinned fullscreen
          </button>
        </>
      );
    }

    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <UnheadProvider head={createHead()}>
        <QueryClientProvider client={client}>
          <FullscreenFeedProvider>
            <FullscreenHarness />
            <MemoryRouter initialEntries={['/v/legacy-newer-revision']}>
              <Routes>
                <Route path="/v/:legacyVineId" element={<><LegacyVineVideoPage /><CurrentLocation /></>} />
              </Routes>
            </MemoryRouter>
          </FullscreenFeedProvider>
        </QueryClientProvider>
      </UnheadProvider>,
    );

    expect(await screen.findByTestId('video-card')).toHaveTextContent(resolvedEventId);
    fireEvent.click(screen.getByRole('button', { name: 'Open pinned fullscreen' }));
    expect(screen.getByLabelText('Fullscreen open')).toHaveTextContent('true');

    // Funnelcake answers `/api/videos/{olderId}` with HTTP 200 carrying the newer
    // revision at the same Nostr address and an age restriction.
    returnNewerRevision = true;
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });

    await waitFor(() => {
      const card = screen.getByTestId('video-card');
      expect(card).toHaveTextContent(resolvedEventId);
      expect(card).toHaveAttribute('data-age-restricted', 'true');
      expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
      expect(screen.getByLabelText('Fullscreen open')).toHaveTextContent('true');
    });
    expect(screen.queryByText('Video not found')).not.toBeInTheDocument();
  });

  it('preserves the pinned event’s verified age restriction when a later refresh returns an unflagged different revision', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const unflaggedNewerRevisionId = '7'.repeat(64);
    let returnUnflaggedOtherRevision = false;
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-keep-verified-flag') {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/older.mp4',
          thumbnail: 'https://media.example/secret.jpg',
          classic: true, platform: 'vine',
        };
      }
      if (!returnUnflaggedOtherRevision) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/older.mp4',
          thumbnail: 'https://media.example/secret.jpg',
          age_restricted: true, classic: true, platform: 'vine',
        };
      }
      return {
        id: unflaggedNewerRevisionId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_050,
        d_tag: SHARED_D_TAG, video_url: 'https://media.example/newer.mp4',
        thumbnail: 'https://media.example/secret.jpg',
        classic: true, platform: 'vine',
      };
    });

    client = renderAt('/v/legacy-keep-verified-flag');

    await waitFor(() => {
      const card = screen.getByTestId('video-card');
      expect(card).toHaveTextContent(resolvedEventId);
      expect(card).toHaveAttribute('data-age-restricted', 'true');
      expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
    });

    // Background refresh returns an unflagged different revision: pinned event keeps its verified restriction.
    returnUnflaggedOtherRevision = true;
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });

    await waitFor(() => {
      const card = screen.getByTestId('video-card');
      expect(card).toHaveTextContent(resolvedEventId);
      expect(card).toHaveAttribute('data-age-restricted', 'true');
      expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
    });
  });

  it('keeps Play all on the archive page when archive moderation is stricter than the matching search feed row', async () => {
    const resolvedEventId = 'd'.repeat(64);
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-stricter-playall' || lookupId === resolvedEventId) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'stricter-playall-d', video_url: 'https://media.example/restricted.mp4',
          age_restricted: true, classic: true, platform: 'vine',
        };
      }
      return null;
    });
    mockSearchVideos.mockResolvedValue({
      videos: [
        {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'stricter-playall-d', video_url: 'https://media.example/restricted.mp4',
        },
        {
          id: 'f'.repeat(64), pubkey: 'b'.repeat(64), kind: 34236, created_at: 1_700_000_005,
          d_tag: 'other-clip', video_url: 'https://media.example/other.mp4',
        },
      ],
    });

    client = renderAt('/v/legacy-stricter-playall?source=search&q=classic');

    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards).toHaveLength(2);
      expect(cards[0]).toHaveAttribute('data-age-restricted', 'true');
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Play all' }));
    expect(mockNavigate).toHaveBeenCalledWith(
      `/v/legacy-stricter-playall?source=search&q=classic&play=compilation&event=${resolvedEventId}`,
    );
  });

  it('keeps a confirmed pinned-event removal in effect through a transient refetch failure and newer revision until positively revalidated', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const newerRevisionId = '7'.repeat(64);
    let eventLookupMode: 'remove' | 'error' | 'other' | 'restore' = 'remove';
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-latched-removal') {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
          classic: true, platform: 'vine',
        };
      }
      if (eventLookupMode === 'remove') return null;
      if (eventLookupMode === 'error') throw new Error('Transient 503 during revalidation');
      if (eventLookupMode === 'other') {
        return {
          id: newerRevisionId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_050,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/newer.mp4',
          classic: true, platform: 'vine',
        };
      }
      return {
        id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
        d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
        classic: true, platform: 'vine',
      };
    });

    client = renderAt('/v/legacy-latched-removal');

    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    });

    // A later transient failure while revalidating must NOT resurrect the removed clip.
    eventLookupMode = 'error';
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });
    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    });

    // A newer revision at the same address (different event ID) arriving after
    // removal must ALSO keep the removal in force until the exact event is found.
    eventLookupMode = 'other';
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });
    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    });

    // Positive revalidation of the exact event restores playback.
    eventLookupMode = 'restore';
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });
    await waitFor(() => {
      expect(screen.getByTestId('video-card')).toHaveTextContent(resolvedEventId);
    });
  });

  it('keeps a confirmed removal in force across remounts with a stale cached miss during refetch and 503', async () => {
    const resolvedEventId = 'd'.repeat(64);
    let eventLookupMode: 'remove' | 'pending' | 'error' | 'restore' = 'remove';
    let resolvePending!: (value: unknown) => void;
    let rejectPending!: (reason?: unknown) => void;
    mockFetchVideoById.mockImplementation((_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-revisit-removal') {
        return Promise.resolve({
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
          classic: true, platform: 'vine',
        });
      }
      if (eventLookupMode === 'remove') return Promise.resolve(null);
      if (eventLookupMode === 'pending') {
        return new Promise((resolve, reject) => {
          resolvePending = resolve;
          rejectPending = reject;
        });
      }
      if (eventLookupMode === 'error') return Promise.reject(new Error('Transient 503 on revisit'));
      return Promise.resolve({
        id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
        d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
        classic: true, platform: 'vine',
      });
    });

    client = renderAt('/v/legacy-revisit-removal');
    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    });

    // Unmount and mark the cached null stale without erasing it, then remount
    // while the revalidation fetch is pending and later fails with HTTP 503.
    cleanup();
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId], refetchType: 'none' });
    eventLookupMode = 'pending';
    renderAt('/v/legacy-revisit-removal', client);

    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    });

    rejectPending(new Error('Transient 503 on revisit'));
    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    });

    // Positive revalidation on a subsequent refetch restores playback.
    eventLookupMode = 'restore';
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });
    await waitFor(() => {
      expect(screen.getByTestId('video-card')).toHaveTextContent(resolvedEventId);
    });
    void resolvePending;
  });

  it('does not reuse a cached ordinary-route null lookup as a confirmed removal on /v/', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const neventRef = nip19.neventEncode({ id: resolvedEventId });
    mockFetchVideoById.mockImplementation(async (
      _apiUrl: string,
      lookupId: string,
      _pubkey?: string,
      _signal?: AbortSignal,
      options?: { throwOnError?: boolean },
    ) => {
      if (lookupId === 'legacy-shared-cache') {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
          classic: true, platform: 'vine',
        };
      }
      if (lookupId === resolvedEventId) {
        // Ordinary route collapses transient 503 to null; strict route throws.
        if (options?.throwOnError) {
          throw new Error('Transient 503');
        }
        return null;
      }
      return null;
    });

    // Visit ordinary /video/<nevent> first so React Query caches `null` on the ordinary key.
    client = renderAt(`/video/${neventRef}`);
    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
    });

    // Now open /v/ resolving to the same event ID on the SAME QueryClient.
    cleanup();
    renderAt('/v/legacy-shared-cache', client);

    expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).toBeNull();
    expect(screen.queryByText('Video not found')).not.toBeInTheDocument();
  });

  it('keeps profile-feed rows out of exact-event removal and revalidation decisions on /v/?source=profile', async () => {
    const resolvedEventId = 'd'.repeat(64);
    let eventLookupMode: 'remove' | 'error' = 'remove';
    mockFetchVideoById.mockImplementation(async (
      _apiUrl: string,
      lookupId: string,
      pubkey?: string,
    ) => {
      if (lookupId === 'legacy-profile-removed') {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'profile-removed-d', video_url: 'https://media.example/classic.mp4',
          classic: true, platform: 'vine',
        };
      }
      if (lookupId === resolvedEventId) {
        // Strict lookup must NOT pass pubkey to fetchVideoById (which would fall back to profile feed).
        expect(pubkey).toBeUndefined();
        if (eventLookupMode === 'remove') return null;
        throw new Error('Transient 503');
      }
      return null;
    });
    mockFetchUserVideos.mockResolvedValue({
      videos: [{
        id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
        d_tag: 'profile-removed-d', video_url: 'https://media.example/classic.mp4',
      }],
      has_more: false,
    });

    client = renderAt(`/v/legacy-profile-removed?source=profile&pubkey=${AUTHOR}`);

    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    });

    // A later transient 503 must NOT clear the confirmed removal via the profile feed row.
    eventLookupMode = 'error';
    await client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });
    await waitFor(() => {
      expect(screen.getByText('Video not found')).toBeInTheDocument();
      expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    });
  });

  it('keeps exact-event age restriction when an unflagged matching search result arrives later', async () => {
    const resolvedEventId = 'd'.repeat(64);
    let resolveSearch!: (value: unknown) => void;
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-exact-first') {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'exact-first-d', video_url: 'https://media.example/clip.mp4',
          thumbnail: 'https://media.example/secret.jpg',
          classic: true, platform: 'vine',
        };
      }
      if (lookupId === resolvedEventId) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'exact-first-d', video_url: 'https://media.example/clip.mp4',
          thumbnail: 'https://media.example/secret.jpg',
          age_restricted: true, classic: true, platform: 'vine',
        };
      }
      return null;
    });
    mockSearchVideos.mockImplementation(() => new Promise((resolve) => {
      resolveSearch = resolve;
    }));

    client = renderAt('/v/legacy-exact-first?source=search&q=classic');

    await waitFor(() => {
      expect(screen.getByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
      expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
    });

    // Late search feed arrives without age_restricted on the matching event.
    resolveSearch({
      videos: [
        {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'exact-first-d', video_url: 'https://media.example/clip.mp4',
          thumbnail: 'https://media.example/secret.jpg',
        },
        {
          id: 'f'.repeat(64), pubkey: 'b'.repeat(64), kind: 34236, created_at: 1_700_000_005,
          d_tag: 'other-clip', video_url: 'https://media.example/other.mp4',
        },
      ],
    });

    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards).toHaveLength(2);
      expect(cards[0]).toHaveAttribute('data-age-restricted', 'true');
      expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Play all' }));
    expect(mockNavigate).toHaveBeenCalledWith(
      `/v/legacy-exact-first?source=search&q=classic&play=compilation&event=${resolvedEventId}`,
    );
  });

  it('keeps archive media covered until the initial exact-event check resolves, then preserves verified state during background refetches', async () => {
    const resolvedEventId = 'd'.repeat(64);
    let resolveExact!: (value: unknown) => void;
    let exactCallCount = 0;
    mockFetchVideoById.mockImplementation((_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-feed-first') {
        return Promise.resolve({
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'feed-first-d', video_url: 'https://media.example/clip.mp4',
          thumbnail: 'https://media.example/secret.jpg',
          classic: true, platform: 'vine',
        });
      }
      if (lookupId === resolvedEventId) {
        exactCallCount += 1;
        return new Promise((resolve) => {
          resolveExact = resolve;
        });
      }
      return Promise.resolve(null);
    });
    mockSearchVideos.mockResolvedValue({
      videos: [
        {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'feed-first-d', video_url: 'https://media.example/clip.mp4',
          thumbnail: 'https://media.example/secret.jpg',
        },
        {
          id: 'f'.repeat(64), pubkey: 'b'.repeat(64), kind: 34236, created_at: 1_700_000_005,
          d_tag: 'other-clip', video_url: 'https://media.example/other.mp4',
        },
      ],
    });

    client = renderAt('/v/legacy-feed-first?source=search&q=classic');

    // Wait for search feed to resolve while the initial exact-event moderation check is still pending.
    await waitFor(() => {
      expect(mockSearchVideos).toHaveBeenCalled();
      expect(exactCallCount).toBe(1);
    });
    expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');

    // Initial exact-event lookup resolves with age_restricted: true.
    resolveExact({
      id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: 'feed-first-d', video_url: 'https://media.example/clip.mp4',
      thumbnail: 'https://media.example/secret.jpg',
      age_restricted: true, classic: true, platform: 'vine',
    });

    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards).toHaveLength(2);
      expect(cards[0]).toHaveAttribute('data-age-restricted', 'true');
      expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Play all' }));
    expect(mockNavigate).toHaveBeenCalledWith(
      `/v/legacy-feed-first?source=search&q=classic&play=compilation&event=${resolvedEventId}`,
    );

    // Background refetch preserves the last verified state on screen while pending.
    void client.invalidateQueries({ queryKey: ['funnelcake-video', resolvedEventId] });
    await waitFor(() => {
      expect(exactCallCount).toBe(2);
    });
    expect(screen.getAllByTestId('video-card')[0]).toHaveAttribute('data-age-restricted', 'true');
    expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
  });

  it('keeps the resolved archive clip and source search queue when both archive lookups succeed via REST', async () => {
    const resolvedEventId = 'd'.repeat(64);
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy12345' || lookupId === resolvedEventId) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4',
          classic: true, platform: 'vine',
        };
      }
      return null;
    });
    mockSearchVideos.mockResolvedValue({
      videos: [{
        id: 'f'.repeat(64), pubkey: 'b'.repeat(64), kind: 34236, created_at: 1_700_000_005,
        d_tag: 'unrelated-clip', video_url: 'https://media.example/unrelated.mp4',
      }],
    });

    client = renderAt('/v/legacy12345?source=search&q=classic');

    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards).toHaveLength(2);
      expect(cards[0]).toHaveTextContent(resolvedEventId);
      expect(cards[1]).toHaveTextContent('f'.repeat(64));
    });

    // Play all keeps the pinned archive clip on the current page's queue instead of
    // navigating to /search/play where that clip does not exist.
    fireEvent.click(await screen.findByRole('button', { name: 'Play all' }));
    expect(mockNavigate).toHaveBeenCalledWith(
      `/v/legacy12345?source=search&q=classic&play=compilation&event=${resolvedEventId}`,
    );
  });

  it('suppresses client og:image and twitter:image meta tags on /v/ for age-restricted archive clips', async () => {
    const resolvedEventId = 'd'.repeat(64);
    mockFetchVideoById.mockResolvedValue({
      id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/restricted.mp4',
      thumbnail: 'https://media.example/restricted-thumb.jpg',
      age_restricted: true, classic: true, platform: 'vine',
    });

    client = renderAt('/v/legacy-restricted');

    expect(await screen.findByTestId('video-card')).toHaveTextContent(resolvedEventId);
    await waitFor(() => {
      const ogImage = document.head.querySelector('meta[property="og:image"]');
      const twitterImage = document.head.querySelector('meta[name="twitter:image"]');
      expect(ogImage?.getAttribute('content')).toBe('/og.avif');
      expect(twitterImage?.getAttribute('content')).toBe('/og.avif');
    });
  });

  it('keeps the relay copy covered when the first exact lookup fails', async () => {
    const resolvedEventId = 'd'.repeat(64);
    relayEvents.push({
      id: resolvedEventId,
      pubkey: AUTHOR,
      created_at: 1_700_000_000,
      kind: 34236,
      tags: [
        ['d', SHARED_D_TAG],
        ['title', 'Relay copy without moderation flags'],
        ['imeta', `url https://media.example/restricted.mp4`, 'm video/mp4', 'image https://media.example/restricted-thumb.jpg'],
      ],
      content: '',
      sig: '0'.repeat(128),
    });
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-restricted-ws') {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: SHARED_D_TAG, video_url: 'https://media.example/restricted.mp4',
          thumbnail: 'https://media.example/restricted-thumb.jpg',
          age_restricted: true, classic: true, platform: 'vine',
        };
      }
      throw new Error('Funnelcake temporarily unavailable');
    });

    client = renderAt('/v/legacy-restricted-ws');

    expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).toBeNull();
    expect(document.querySelector('meta[property="og:image"]')).toHaveAttribute('content', '/og.avif');
  });

  it('keeps a pinned archive clip stably at index 0 and deduplicates it when a later page returns the same address', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const otherClip1 = 'e'.repeat(64);
    const otherClip2 = 'f'.repeat(64);
    const replacementEventId = '9'.repeat(64);
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-pinned' || lookupId === resolvedEventId) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'pinned-clip-d', video_url: 'https://media.example/pinned.mp4',
          classic: true, platform: 'vine',
        };
      }
      return null;
    });
    mockFetchUserVideos.mockImplementation(async (_apiUrl: string, _pubkey: string, opts?: { offset?: number; before?: number }) => {
      if (!opts?.offset && !opts?.before) {
        return {
          videos: [{
            id: otherClip1, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_010,
            d_tag: 'other-clip-1', video_url: 'https://media.example/other1.mp4',
          }],
          next_cursor: '1700000010',
          has_more: true,
        };
      }
      return {
        videos: [
          {
            id: replacementEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
            d_tag: 'pinned-clip-d', video_url: 'https://media.example/pinned.mp4',
          },
          {
            id: otherClip2, pubkey: AUTHOR, kind: 34236, created_at: 1_699_999_990,
            d_tag: 'other-clip-2', video_url: 'https://media.example/other2.mp4',
          },
        ],
        has_more: false,
      };
    });

    client = renderAt(`/v/legacy-pinned?source=profile&pubkey=${AUTHOR}`);

    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards.map(c => c.textContent)).toEqual([resolvedEventId, otherClip1]);
    });

    // Load page 2, which returns a replacement event for the same addressable
    // video (`pinned-clip-d`) plus `otherClip2`. The pinned archive clip must
    // stay stably at index 0 and never be duplicated later in the queue.
    fireEvent.click(screen.getByRole('button', { name: 'Load more clips' }));
    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards.map(c => c.textContent)).toEqual([resolvedEventId, otherClip1, otherClip2]);
    });

    // Advance via keyboard ArrowDown — index 0 stays pinned, navigating cleanly to otherClip1.
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining(`/video/${otherClip1}`));
  });

  it('pins the exact archive event at index 0 and deduplicates when page 1 contains a newer replacement at the same address', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const replacementEventId = '7'.repeat(64);
    const otherClip = 'e'.repeat(64);
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-exact-vs-replacement' || lookupId === resolvedEventId) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'shared-address-d', video_url: 'https://media.example/exact.mp4',
          classic: true, platform: 'vine',
        };
      }
      return null;
    });
    mockSearchVideos.mockResolvedValue({
      videos: [
        {
          id: replacementEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_050,
          d_tag: 'shared-address-d', video_url: 'https://media.example/replacement.mp4',
        },
        {
          id: otherClip, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_010,
          d_tag: 'other-clip-d', video_url: 'https://media.example/other.mp4',
        },
      ],
    });

    client = renderAt('/v/legacy-exact-vs-replacement?source=search&q=classic');

    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards.map(c => c.textContent)).toEqual([resolvedEventId, otherClip]);
    });
  });

  it('suppresses og:image and twitter:image when the source feed flags a same-address replacement age-restricted', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const replacementEventId = '7'.repeat(64);
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-feed-flagged' || lookupId === resolvedEventId) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'feed-flagged-d', video_url: 'https://media.example/older.mp4',
          thumbnail: 'https://media.example/older-secret.jpg',
          classic: true, platform: 'vine',
        };
      }
      return null;
    });
    mockSearchVideos.mockResolvedValue({
      videos: [{
        id: replacementEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_050,
        d_tag: 'feed-flagged-d', video_url: 'https://media.example/newer.mp4',
        thumbnail: 'https://media.example/newer-secret.jpg',
        age_restricted: true,
      }],
    });

    client = renderAt('/v/legacy-feed-flagged?source=search&q=classic');

    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards).toHaveLength(1);
      expect(cards[0]).toHaveTextContent(resolvedEventId);
      expect(cards[0]).toHaveAttribute('data-age-restricted', 'true');
      expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
      expect(document.head.querySelector('meta[name="twitter:image"]')?.getAttribute('content')).toBe('/og.avif');
    });
  });

  it('merges age-restriction from a stricter duplicate row arriving on a later feed page onto card and metadata', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const replacementEventId = '7'.repeat(64);
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-later-page-flag' || lookupId === resolvedEventId) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'later-flag-d', video_url: 'https://media.example/older.mp4',
          thumbnail: 'https://media.example/older-secret.jpg',
          classic: true, platform: 'vine',
        };
      }
      return null;
    });
    mockFetchUserVideos.mockImplementation(async (_apiUrl: string, _pubkey: string, opts?: { offset?: number }) => {
      if (!opts?.offset) {
        return {
          videos: [{
            id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
            d_tag: 'later-flag-d', video_url: 'https://media.example/older.mp4',
            thumbnail: 'https://media.example/older-secret.jpg',
          }],
          next_cursor: '1',
          has_more: true,
        };
      }
      return {
        videos: [{
          id: replacementEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_050,
          d_tag: 'later-flag-d', video_url: 'https://media.example/newer.mp4',
          thumbnail: 'https://media.example/newer-secret.jpg',
          age_restricted: true,
        }],
        has_more: false,
      };
    });

    client = renderAt(`/v/legacy-later-page-flag?source=profile&pubkey=${AUTHOR}`);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Load more clips' })).toBeInTheDocument();
      expect(screen.getByTestId('video-card')).toHaveAttribute('data-age-restricted', 'false');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Load more clips' }));
    await waitFor(() => {
      expect(screen.getByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
      expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
    });
  });

  it('merges age-restriction when an unflagged row precedes a stricter duplicate in the same feed response', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const replacementEventId = '8'.repeat(64);
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-same-page-flag' || lookupId === resolvedEventId) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'same-page-flag-d', video_url: 'https://media.example/older.mp4',
          thumbnail: 'https://media.example/secret.jpg',
          classic: true, platform: 'vine',
        };
      }
      return null;
    });
    mockFetchUserVideos.mockResolvedValue({
      videos: [
        {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'same-page-flag-d', video_url: 'https://media.example/older.mp4',
          thumbnail: 'https://media.example/secret.jpg',
        },
        {
          id: replacementEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_050,
          d_tag: 'same-page-flag-d', video_url: 'https://media.example/newer.mp4',
          thumbnail: 'https://media.example/secret.jpg',
          age_restricted: true,
        },
      ],
      has_more: false,
    });

    client = renderAt(`/v/legacy-same-page-flag?source=profile&pubkey=${AUTHOR}`);

    await waitFor(() => {
      expect(screen.getByTestId('video-card')).toHaveAttribute('data-age-restricted', 'true');
      expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('/og.avif');
    });
  });

  it('applies updated age-restriction from the event-ID lookup onto the pinned archive card in the queue', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const otherClip = 'e'.repeat(64);
    mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
      if (lookupId === 'legacy-newly-restricted') {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'newly-restricted-d', video_url: 'https://media.example/clip.mp4',
          classic: true, platform: 'vine',
        };
      }
      if (lookupId === resolvedEventId) {
        return {
          id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
          d_tag: 'newly-restricted-d', video_url: 'https://media.example/clip.mp4',
          age_restricted: true, classic: true, platform: 'vine',
        };
      }
      return null;
    });
    mockFetchUserVideos.mockResolvedValue({
      videos: [{
        id: otherClip, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_010,
        d_tag: 'other-clip', video_url: 'https://media.example/other.mp4',
      }],
    });

    client = renderAt(`/v/legacy-newly-restricted?source=profile&pubkey=${AUTHOR}`);

    await waitFor(() => {
      const cards = screen.getAllByTestId('video-card');
      expect(cards).toHaveLength(2);
      expect(cards[0]).toHaveTextContent(resolvedEventId);
      expect(cards[0]).toHaveAttribute('data-age-restricted', 'true');
    });
  });

  it('keeps paging past a page that only repeats the pinned archive clip when pressing Next', async () => {
    const resolvedEventId = 'd'.repeat(64);
    const otherClip2 = 'f'.repeat(64);
    localStorage.setItem('hide-age-restricted-videos', 'true');
    try {
      mockFetchVideoById.mockImplementation(async (_apiUrl: string, lookupId: string) => {
        if (lookupId === 'legacy-dup-page' || lookupId === resolvedEventId) {
          return {
            id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
            d_tag: 'dup-page-d', video_url: 'https://media.example/pinned.mp4',
            classic: true, platform: 'vine',
          };
        }
        return null;
      });
      mockFetchUserVideos.mockImplementation(async (_apiUrl: string, _pubkey: string, opts?: { offset?: number }) => {
        if (!opts?.offset) {
          // Page 1 has only a non-matching clip hidden by age-restriction preferences,
          // so the archive clip is pinned at index 0 with no next loaded visible clip.
          return {
            videos: [{
              id: '8'.repeat(64), pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_020,
              d_tag: 'hidden-other-clip', video_url: 'https://media.example/hidden.mp4',
              age_restricted: true,
            }],
            next_cursor: '1',
            has_more: true,
          };
        }
        if (opts.offset === 1) {
          return {
            videos: [{
              id: resolvedEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_010,
              d_tag: 'dup-page-d', video_url: 'https://media.example/pinned.mp4',
            }],
            next_cursor: '2',
            has_more: true,
          };
        }
        return {
          videos: [{
            id: otherClip2, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
            d_tag: 'other-clip-2', video_url: 'https://media.example/other2.mp4',
          }],
          has_more: false,
        };
      });

      client = renderAt(`/v/legacy-dup-page?source=profile&pubkey=${AUTHOR}`);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Load more clips' })).toBeInTheDocument();
        const cards = screen.getAllByTestId('video-card');
        expect(cards.map(c => c.textContent)).toEqual([resolvedEventId]);
      });

      // Pressing ArrowDown must skip page 2 (only a duplicate of the pinned clip)
      // and fetch page 3 to reach `otherClip2`.
      fireEvent.keyDown(document.body, { key: 'ArrowDown' });
      await waitFor(() => {
        expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining(`/video/${otherClip2}`));
      });
    } finally {
      localStorage.removeItem('hide-age-restricted-videos');
    }
  });

  it('waits for an uncached archive lookup to resume before deciding whether the clip exists', async () => {
    const archiveEventId = 'd'.repeat(64);
    mockFetchVideoById.mockResolvedValue({
      id: archiveEventId, pubkey: AUTHOR, kind: 34236, created_at: 1_700_000_000,
      d_tag: SHARED_D_TAG, video_url: 'https://media.example/classic.mp4', classic: true, platform: 'vine',
    });
    onlineManager.setOnline(false);
    try {
      client = renderAt('/v/legacy12345');
      expect(screen.getByText('Finding this Vine...')).toBeInTheDocument();
      expect(screen.queryByText('404')).not.toBeInTheDocument();
      expect(mockFetchVideoById).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }

    expect(await screen.findByTestId('video-card')).toHaveTextContent(archiveEventId);
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('/v/legacy12345');
  });

  it('keeps a missing classic clip on its original URL', async () => {
    mockFetchVideoById.mockResolvedValue(null);

    client = renderAt('/v/missing1234');

    expect(await screen.findByText('404')).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('/v/missing1234');
  });

  it("opens the named author's video from an naddr1 link when REST answers with another account's", async () => {
    relayEvents.push(videoEvent(SQUATTER, 'squatter-event'), videoEvent(AUTHOR, 'author-event'));

    client = renderAt(`/${authorNaddr()}`);

    const card = await screen.findByTestId('video-card');
    expect(card).toHaveAttribute('data-pubkey', AUTHOR);
    expect(card).toHaveTextContent('author-event');
    expect(screen.queryByText('squatter-event')).not.toBeInTheDocument();
    // Exactly the author-held lookup: no popularity `search` riding along,
    // which the relay would treat as a ranked query.
    expect(mockQuery).toHaveBeenCalledWith(
      [{ kinds: [34236], authors: [AUTHOR], '#d': [SHARED_D_TAG], limit: 1 }],
      expect.anything(),
    );
  });

  it("shows not found instead of another account's video when the author has none", async () => {
    relayEvents.push(videoEvent(SQUATTER, 'squatter-event'));

    client = renderAt(`/video/34236:${AUTHOR}:${SHARED_D_TAG}`);

    expect(await screen.findByText('Video not found')).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
  });

  it.each(['naddr', 'nevent'])('opens and re-shares a /video %s reference using its admitted relay', async (type) => {
    const event = videoEvent(AUTHOR, 'd'.repeat(64));
    const relay = 'wss://video-relay.example';
    const relays = [relay, 'ws://ignored.example'];
    const reference = type === 'naddr'
      ? nip19.naddrEncode({ kind: event.kind, pubkey: AUTHOR, identifier: SHARED_D_TAG, relays })
      : nip19.neventEncode({ id: event.id, relays });
    mockQuery.mockImplementation(async (filters: NostrFilter[], options?: { relays?: string[] }) =>
      options?.relays?.includes(relay) && filters.some(filter => matchesFilter(event, filter)) ? [event] : []);

    client = renderAt(`/video/${reference}`);

    const card = await screen.findByText(event.id);
    expect(mockQuery.mock.calls[0]?.[1].relays).not.toContain('ws://ignored.example');
    expect(card).toHaveAttribute('data-share-url');
    const url = new URL(card.getAttribute('data-share-url')!);
    expect(nip19.decode(url.pathname.slice('/video/'.length))).toMatchObject({
      type,
      data: {
        relays: [relay],
        ...(type === 'nevent' ? { id: event.id } : { kind: event.kind, pubkey: AUTHOR, identifier: SHARED_D_TAG }),
      },
    });
  });

  it('opens the exact event even when it is missing from the navigation feed', async () => {
    const event = { ...videoEvent(AUTHOR, 'e'.repeat(64)), kind: 22 };
    const reference = nip19.neventEncode({ id: event.id });
    mockQuery.mockImplementation(async (filters: NostrFilter[]) =>
      filters.some(filter => filter.ids?.includes(event.id) && matchesFilter(event, filter)) ? [event] : []);

    client = renderAt(`/video/${reference}?source=trending`);

    expect(await screen.findByText(event.id)).toBeInTheDocument();
  });

  it('shows not found for a non-video address even when its encoding is another video’s d tag', async () => {
    const reference = nip19.naddrEncode({ kind: 30023, pubkey: AUTHOR, identifier: 'article' });
    mockFetchVideoById.mockResolvedValue({
      id: 'different-video', pubkey: SQUATTER, kind: 34236, created_at: 1_700_000_000,
      d_tag: reference, video_url: 'https://media.example/different.mp4',
    });

    client = renderAt(`/video/${reference}`);

    expect(await screen.findByText('Video not found')).toBeInTheDocument();
    expect(mockFetchVideoById).not.toHaveBeenCalled();
  });

  it("shows not found for an naddr1 with an empty identifier, never a video whose d tag is the literal segment", async () => {
    relayEvents.push(videoEvent(SQUATTER, 'squatter-event'));

    client = renderAt(`/${nip19.naddrEncode({ kind: 34236, pubkey: AUTHOR, identifier: '' })}`);

    expect(await screen.findByText('Video not found')).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).not.toBeInTheDocument();
    expect(mockFetchVideoById).not.toHaveBeenCalledWith(
      expect.any(String), `34236:${AUTHOR}:`, expect.anything(), expect.anything(),
    );
  });

  it('keeps resolving a bare d-tag link, which names no author, as before', async () => {
    client = renderAt(`/video/${SHARED_D_TAG}`);

    await waitFor(() => expect(screen.getByTestId('video-card')).toHaveAttribute('data-pubkey', SQUATTER));
    expect(mockFetchVideoById).toHaveBeenCalledWith(expect.any(String), SHARED_D_TAG, undefined, expect.any(AbortSignal), { throwOnError: true, throwOnGone: true });
  });
});
