import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SixAtSixPage from '@/pages/SixAtSixPage';

const controls = vi.hoisted(() => ({
  blocked: new Set<string>(), ready: true, video: vi.fn(), manifest: vi.fn(), copy: vi.fn(),
}));
vi.mock('@/components/VideoCardWithMetrics', () => ({
  VideoCardWithMetrics: ({ onEnded }: { onEnded: () => void }) => <button onClick={onEnded}>End clip</button>,
}));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({}) }));
vi.mock('@/hooks/useFeedBlocklist', () => ({ useFeedBlocklistState: () => controls }));
vi.mock('@/hooks/useModeration', () => ({ useContentModeration: () => ({ checkContent: () => ({ shouldFilter: false }) }) }));
vi.mock('@/lib/funnelcakeClient', () => ({ fetchVideoById: controls.video }));

const date = '2026-12-30';
const start = new Date(2026, 11, 30, 18).getTime();
const id = (i: number) => String(i).padStart(64, '0');
const pick = (i: number) => ({ id: id(i), kind: 'original', credit: 'Artist ' + i });
const edition = { date, expiresAt: new Date(start + 3600_000).toISOString(), picks: [pick(1), pick(2)], backups: [pick(3)] };
const row = (event: string) => ({
  id: event, pubkey: event, created_at: 12345, kind: 34236, sha256: event, d_tag: 'clip',
  video_url: 'https://media.divine.video/' + event, tags: [['d', 'clip']],
});

// A clip moderated or deleted after approval stops resolving on the next check.
async function withdraw(...ids: number[]) {
  controls.video.mockImplementation((_, event) =>
    Promise.resolve(ids.some(i => event === id(i)) ? null : row(event)));
  const calls = controls.manifest.mock.calls.length;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await vi.waitFor(() => expect(controls.manifest.mock.calls.length).toBeGreaterThan(calls));
  // Let the refetched clips resolve and render.
  await act(() => new Promise(resolve => setTimeout(resolve, 20)));
}

function preview() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/six/' + date + '?viewer=private#clip']}>
        <Routes><Route path="/six/:date" element={<SixAtSixPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Six at Six preview', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    vi.stubGlobal('fetch', controls.manifest.mockImplementation(() => Promise.resolve(Response.json(edition))));
    vi.stubGlobal('navigator', { clipboard: { writeText: controls.copy } });
    controls.video.mockImplementation((_, event) => Promise.resolve(row(event)));
    controls.blocked.clear();
    controls.ready = true;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('plays once through the available set, supports replay and shares only its date', async () => {
    preview();
    expect(await screen.findByText('Artist 1')).toBeInTheDocument();
    expect(controls.manifest).toHaveBeenCalledWith('/six-preview/' + date + '.json', expect.anything());
    expect(controls.video).toHaveBeenCalledWith(expect.anything(), id(1), undefined, expect.anything(),
      expect.objectContaining({ verifyArchiveMedia: 'reviewed-only' }));
    expect(screen.getByRole('link', { name: 'Open clip' }).getAttribute('href')).toMatch(/^https:\/\/divine.video\/video\/nevent/);
    fireEvent.click(screen.getByText('Copy edition link'));
    expect(await screen.findByText('Link copied')).toBeInTheDocument();
    expect(controls.copy).toHaveBeenCalledWith('https://divine.video/six/' + date);
    fireEvent.click(screen.getByText('End clip'));
    expect(screen.getByText('Artist 2')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Back'));
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Finish'));
    expect(screen.queryByText('End clip')).toBeNull();
    fireEvent.click(screen.getByText('Watch again'));
    expect(screen.getByText('Artist 1')).toBeInTheDocument();
  });

  it('prevents blocked and age-restricted clips from displacing an approved backup', async () => {
    controls.blocked.add(id(1));
    controls.video.mockImplementation((_, event) => Promise.resolve({ ...row(event), age_restricted: event === id(2) }));
    preview();
    expect(await screen.findByText('Artist 3')).toBeInTheDocument();
    expect(screen.getByText('1 of 1')).toBeInTheDocument();
  });

  it('waits for release and checks expiry again when the tab regains focus', async () => {
    vi.setSystemTime(start - 5);
    preview();
    expect(screen.getByText(/opens at 6 pm/)).toBeInTheDocument();
    expect(controls.manifest).not.toHaveBeenCalled();
    vi.setSystemTime(start);
    expect(await screen.findByText('Artist 1')).toBeInTheDocument();
    vi.setSystemTime(start + 3600_001);
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByText('This edition is unavailable.')).toBeInTheDocument();
  });

  it('does not fetch content before the blocklist resolves', () => {
    controls.ready = false;
    preview();
    expect(controls.manifest).not.toHaveBeenCalled();
  });

  it('omits missing events, substituted IDs and media with a mismatched hash', async () => {
    controls.video.mockResolvedValueOnce(null).mockResolvedValueOnce(row(id(5)))
      .mockResolvedValueOnce({ ...row(id(3)), sha256: id(4) });
    preview();
    expect(await screen.findByText('This edition is unavailable.')).toBeInTheDocument();
  });

  it('keeps a finished set finished when a clip is withdrawn', async () => {
    preview();
    expect(await screen.findByText('Artist 1')).toBeInTheDocument();
    fireEvent.click(screen.getByText('End clip'));
    fireEvent.click(screen.getByText('End clip'));
    await withdraw(1);
    expect(screen.getByText('That’s the whole set.')).toBeInTheDocument();
    expect(screen.queryByText('End clip')).toBeNull();
  });

  it('moves to the replacement when the current clip is withdrawn', async () => {
    preview();
    expect(await screen.findByText('Artist 1')).toBeInTheDocument();
    fireEvent.click(screen.getByText('End clip'));
    await withdraw(2);
    expect(await screen.findByText('Artist 3')).toBeInTheDocument();
    expect(screen.getByText('2 of 2')).toBeInTheDocument();
  });

  it('stays on the current clip when an earlier one is withdrawn', async () => {
    preview();
    expect(await screen.findByText('Artist 1')).toBeInTheDocument();
    fireEvent.click(screen.getByText('End clip'));
    await withdraw(1);
    expect(screen.getByText('Artist 2')).toBeInTheDocument();
    expect(screen.getByText('1 of 2')).toBeInTheDocument();
  });

  it('continues from the previous queue across successive withdrawals', async () => {
    controls.manifest.mockImplementation(() => Promise.resolve(Response.json({
      ...edition, picks: [1, 2, 3, 4].map(pick), backups: [],
    })));
    preview();
    fireEvent.click(await screen.findByText('End clip'));
    await withdraw(1);
    expect(await screen.findByText('1 of 3')).toBeInTheDocument();
    await withdraw(1, 2);
    expect(await screen.findByText('1 of 2')).toBeInTheDocument();
    expect(screen.getByText('Artist 3')).toBeInTheDocument();
  });

  it('advances past both halves when a pair loses its classic', async () => {
    controls.manifest.mockImplementation(() => Promise.resolve(Response.json({
      ...edition,
      picks: [{ ...pick(1), kind: 'then' }, { ...pick(2), kind: 'now' }, pick(3)],
      backups: [],
    })));
    controls.video.mockImplementation((_, event) =>
      Promise.resolve({ ...row(event), classic: event === id(1) }));
    preview();
    fireEvent.click(await screen.findByText('End clip'));
    expect(screen.getByText('Now · Artist 2')).toBeInTheDocument();
    await withdraw(1);
    expect(await screen.findByText('Artist 3')).toBeInTheDocument();
  });

  it('stays finished when a withdrawn final clip becomes available again', async () => {
    preview();
    fireEvent.click(await screen.findByText('End clip'));
    await withdraw(2, 3);
    expect(await screen.findByText('That’s the whole set.')).toBeInTheDocument();
    await withdraw();
    expect(screen.queryByText('End clip')).toBeNull();
    fireEvent.click(screen.getByText('Watch again'));
    expect(screen.getByText('Artist 1')).toBeInTheDocument();
  });
});
