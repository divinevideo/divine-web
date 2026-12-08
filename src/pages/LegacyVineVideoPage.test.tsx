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

function Destination({ label = 'Video destination' }: { label?: string }) {
  const { pathname, search, hash } = useLocation();
  return <output aria-label={label}>{pathname}{search}{hash}</output>;
}

function renderWithRoute(initialPath: string, report = vi.fn()) {
  return render(
    <PagePerformanceContext.Provider value={report}><MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/v/:legacyVineId" element={<LegacyVineVideoPage />} />
        <Route path="/video/:id" element={<Destination />} />
        <Route path="/list/:pubkey/:listId" element={<Destination label="List destination" />} />
        <Route path="/event/:id" element={<Destination label="Event destination" />} />
        <Route path="/event/a/:kind/:pubkey/:dTag" element={<Destination label="Event destination" />} />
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
    [
      'a list naddr',
      nip19.naddrEncode({ kind: 30005, pubkey: 'd'.repeat(64), identifier: 'favourites' }),
      'List destination',
      /^\/list\/d{64}\/favourites\?utm_source=x#frag$/,
    ],
    [
      'a list coordinate',
      `30005:${'d'.repeat(64)}:favourites`,
      'List destination',
      /^\/list\/d{64}\/favourites\?utm_source=x#frag$/,
    ],
    [
      'a post coordinate with trailing whitespace in its d tag',
      `30023:${'d'.repeat(64)}:post%20`,
      'Event destination',
      /^\/event\/a\/30023\/d{64}\/post%20\?utm_source=x#frag$/,
    ],
    [
      'a text-note nevent',
      nip19.neventEncode({ id: 'e'.repeat(64), kind: 1, relays: ['wss://relay.example.com'] }),
      'Event destination',
      /^\/event\/e{64}\?relays=wss%3A%2F%2Frelay\.example\.com&utm_source=x#frag$/,
    ],
    [
      // NIP-71 kind 21 is a regular event, so an naddr for it is no video address.
      'a kind-21 naddr',
      nip19.naddrEncode({ kind: 21, pubkey: 'd'.repeat(64), identifier: 'clip' }),
      'Event destination',
      /^\/event\/a\/21\/d{64}\/clip\?utm_source=x#frag$/,
    ],
  ])('opens %s on its own page, not the video page', async (_form, reference, label, destination) => {
    setLookupResult({ video: null, isLoading: false });
    const report = vi.fn();

    renderWithRoute(`/v/${reference}?utm_source=x#frag`, report);

    expect(await screen.findByLabelText(label)).toHaveTextContent(destination);
    expect(mockUseVideoByIdFunnelcake).toHaveBeenLastCalledWith({
      videoId: decodeURIComponent(reference),
      enabled: false,
    });
    expect(report).not.toHaveBeenCalledWith('error');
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
