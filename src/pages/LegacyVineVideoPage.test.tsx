import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { nip19 } from 'nostr-tools';

import { buildVideoPath } from '@/lib/eventRouting';
import { PagePerformanceContext } from '@/contexts/PagePerformanceContext';
import { LegacyVineVideoPage } from './LegacyVineVideoPage';

const { mockUseVideoByIdFunnelcake } = vi.hoisted(() => ({
  mockUseVideoByIdFunnelcake: vi.fn(),
}));

vi.mock('@unhead/react', () => ({
  useSeoMeta: vi.fn(),
  useHead: vi.fn(),
}));

vi.mock('@/hooks/useVideoByIdFunnelcake', () => ({
  useVideoByIdFunnelcake: (options: { videoId: string; enabled?: boolean }) =>
    mockUseVideoByIdFunnelcake(options),
}));

function Destination() {
  const { pathname, search, hash } = useLocation();
  return <output aria-label="Video destination">{pathname}{search}{hash}</output>;
}

function renderWithRoute(initialPath: string, report = vi.fn()) {
  return render(
    <PagePerformanceContext.Provider value={report}><MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/v/:legacyVineId" element={<LegacyVineVideoPage />} />
        <Route path="/video/:id" element={<Destination />} />
        <Route path="*" element={<div data-testid="not-routed" />} />
      </Routes>
    </MemoryRouter></PagePerformanceContext.Provider>,
  );
}

function setLookupResult(result: { video: unknown; isLoading: boolean }) {
  mockUseVideoByIdFunnelcake.mockReturnValue({
    videos: null,
    windowOffset: 0,
    error: null,
    ...result,
  });
}

describe('LegacyVineVideoPage', () => {
  it('renders NotFound when the video lookup completes with no result', async () => {
    setLookupResult({ video: null, isLoading: false });

    renderWithRoute('/v/5B1TZKezL6r');

    await waitFor(() => {
      expect(screen.getByText('404')).toBeInTheDocument();
    });
  });

  it('renders a loading state while the lookup is in flight', () => {
    setLookupResult({ video: null, isLoading: true });

    renderWithRoute('/v/5B1TZKezL6r');

    expect(screen.getByText('Finding this Vine...')).toBeInTheDocument();
  });

  it('redirects to the canonical /video/:id when the video is found', async () => {
    setLookupResult({
      video: { id: 'event-abc', pubkey: 'a'.repeat(64) },
      isLoading: false,
    });

    renderWithRoute('/v/5B1TZKezL6r');

    await waitFor(() => {
      expect(screen.getByLabelText('Video destination')).toHaveTextContent('/video/event-abc');
    });
  });

  it('keeps the query and fragment when an archived Vine redirects', async () => {
    setLookupResult({
      video: { id: 'event-abc', pubkey: 'a'.repeat(64) },
      isLoading: false,
    });

    renderWithRoute('/v/5B1TZKezL6r?hashtag=loops#details');

    expect(await screen.findByLabelText('Video destination')).toHaveTextContent(
      /^\/video\/event-abc\?hashtag=loops#details$/,
    );
  });

  it.each([
    ['another author', `author=${'c'.repeat(64)}`],
    ['a feed context', 'source=hashtag&hashtag=loops'],
  ])('keeps the resolved archive event when the incoming query names %s', async (_context, query) => {
    const eventId = 'b'.repeat(64);
    setLookupResult({ video: { id: eventId, pubkey: 'a'.repeat(64) }, isLoading: false });

    renderWithRoute(`/v/5B1TZKezL6r?${query}&utm_source=archive#details`);

    expect(await screen.findByLabelText('Video destination')).toHaveTextContent(
      `/video/${nip19.neventEncode({ id: eventId })}?${query}&utm_source=archive#details`,
    );
  });

  it('opens an addressable video link without making a legacy ID lookup', async () => {
    const reference = nip19.naddrEncode({
      kind: 34236,
      pubkey: 'a'.repeat(64),
      identifier: 'sample-video',
    });
    setLookupResult({ video: null, isLoading: false });
    const report = vi.fn();

    renderWithRoute(`/v/${reference}?hashtag=loops#details`, report);

    expect(await screen.findByLabelText('Video destination')).toHaveTextContent(
      `${buildVideoPath(reference)}?hashtag=loops#details`,
    );
    expect(mockUseVideoByIdFunnelcake).toHaveBeenLastCalledWith({
      videoId: reference,
      enabled: false,
    });
    expect(report).not.toHaveBeenCalledWith('error');
  });

  it.each([
    ['nevent', nip19.neventEncode({ id: 'b'.repeat(64), relays: ['wss://relay.example.com'] })],
    ['video-kind nevent', nip19.neventEncode({ id: 'b'.repeat(64), kind: 34236 })],
    ['kind-21 nevent', nip19.neventEncode({ id: 'b'.repeat(64), kind: 21 })],
    ['note', nip19.noteEncode('b'.repeat(64))],
  ])('opens a video link in %s form without making a legacy ID lookup', async (_form, reference) => {
    setLookupResult({ video: null, isLoading: false });
    const report = vi.fn();

    renderWithRoute(`/v/${reference}?hashtag=loops#details`, report);

    expect(await screen.findByLabelText('Video destination')).toHaveTextContent(
      `/video/${reference}?hashtag=loops#details`,
    );
    expect(mockUseVideoByIdFunnelcake).toHaveBeenLastCalledWith({
      videoId: reference,
      enabled: false,
    });
    expect(report).not.toHaveBeenCalledWith('error');
  });

  it.each([34235, 34236])('opens a kind-%i coordinate link with the colons the app writes', async (kind) => {
    const pubkey = 'c'.repeat(64);
    setLookupResult({ video: null, isLoading: false });

    renderWithRoute(`/v/${kind}:${pubkey}:my%20clip?hashtag=loops#details`);

    expect(await screen.findByLabelText('Video destination')).toHaveTextContent(
      `/video/${kind}:${pubkey}:my%20clip?hashtag=loops#details`,
    );
    expect(mockUseVideoByIdFunnelcake).toHaveBeenLastCalledWith({
      videoId: `${kind}:${pubkey}:my clip`,
      enabled: false,
    });
  });

  it.each(['literal%2Fid', 'folder/clip'])('keeps the exact d tag %s in a forwarded coordinate', async (identifier) => {
    const coordinate = `34236:${'c'.repeat(64)}:${encodeURIComponent(identifier)}`;
    setLookupResult({ video: null, isLoading: false });

    renderWithRoute(`/v/${coordinate}?hashtag=loops#details`);

    expect(await screen.findByLabelText('Video destination')).toHaveTextContent(
      `/video/${coordinate}?hashtag=loops#details`,
    );
    expect(mockUseVideoByIdFunnelcake).toHaveBeenLastCalledWith({
      videoId: `34236:${'c'.repeat(64)}:${identifier}`,
      enabled: false,
    });
  });

  it.each([
    ['a list naddr', nip19.naddrEncode({ kind: 30005, pubkey: 'd'.repeat(64), identifier: '.' })],
    ['a list coordinate', `30005:${'d'.repeat(64)}:favourites`],
    ['a text-note nevent', nip19.neventEncode({ id: 'e'.repeat(64), kind: 1 })],
    ['a kind-21 naddr', nip19.naddrEncode({ kind: 21, pubkey: 'd'.repeat(64), identifier: 'clip' })],
  ])('keeps the legacy lookup for %s', async (_form, reference) => {
    setLookupResult({ video: null, isLoading: false });

    renderWithRoute(`/v/${reference}?utm_source=x#frag`);

    expect(await screen.findByText('404')).toBeInTheDocument();
    expect(screen.queryByLabelText('Video destination')).not.toBeInTheDocument();
    expect(mockUseVideoByIdFunnelcake).toHaveBeenLastCalledWith({
      videoId: reference,
      enabled: true,
    });
  });

  it('passes the legacyVineId into the hook and enables it', () => {
    setLookupResult({ video: null, isLoading: true });

    renderWithRoute('/v/5B1TZKezL6r');

    expect(mockUseVideoByIdFunnelcake).toHaveBeenCalledWith({
      videoId: '5B1TZKezL6r',
      enabled: true,
    });
  });
});


it('reports a completed missing legacy lookup as an error rather than a stalled load', () => {
  setLookupResult({ video: null, isLoading: false });
  const report = vi.fn();
  renderWithRoute('/v/synthetic00', report);
  expect(screen.getByText('404')).toBeInTheDocument();
  expect(report).toHaveBeenCalledWith('error');
});
