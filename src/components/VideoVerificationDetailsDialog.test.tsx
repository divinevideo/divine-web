import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchVideoById } from '@/lib/funnelcakeClient';
import type { FunnelcakeProofSummary, FunnelcakeVideoRaw } from '@/types/funnelcake';
import type { ParsedVideoData } from '@/types/video';
import { VideoVerificationDetailsDialog } from './VideoVerificationDetailsDialog';

vi.mock('@/lib/funnelcakeClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/funnelcakeClient')>()),
  fetchVideoById: vi.fn(),
}));

vi.mock('@/hooks/useVideoVerification', () => ({
  useVideoVerification: () => ({
    aiResult: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

function makeClassicVideo(): ParsedVideoData {
  return {
    id: 'a'.repeat(64),
    pubkey: 'b'.repeat(64),
    kind: 34236,
    createdAt: 1_450_000_000,
    content: 'Classic clip',
    videoUrl: 'https://media.divine.video/classic.mp4',
    hashtags: [],
    reposts: [],
    vineId: 'classic-vine-1',
    isVineMigrated: true,
    loopCount: 42_000,
  };
}

describe('VideoVerificationDetailsDialog', () => {
  afterEach(() => {
    delete window.__DIVINE_USER__;
  });

  it('links original Vine archive details to /archive and states 125 million restored Vines', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <VideoVerificationDetailsDialog video={makeClassicVideo()} open onOpenChange={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText(/Divine has since restored 125 million original Vines/i)).toBeVisible();
    expect(screen.queryByText(/recovered from the Internet Archive/i)).not.toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toMatch(/ArchiveTeam|Internet Archive/i);
    expect(
      screen.getByRole('link', { name: /Learn more about the Vine archive preservation/i }),
    ).toHaveAttribute('href', '/archive');
  });

  it('links original Vine archive details to the apex /archive URL on creator subdomains', () => {
    window.__DIVINE_USER__ = {
      subdomain: 'alice',
      pubkey: 'b'.repeat(64),
      npub: 'npub1alice',
      username: 'alice',
      displayName: 'Alice',
      picture: null,
      banner: null,
      about: null,
      nip05: 'alice@divine.video',
      followersCount: 0,
      followingCount: 0,
      videoCount: 1,
      apexDomain: 'divine.video',
    };

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <VideoVerificationDetailsDialog video={makeClassicVideo()} open onOpenChange={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      screen.getByRole('link', { name: /Learn more about the Vine archive preservation/i }),
    ).toHaveAttribute('href', 'https://divine.video/archive');
  });
});

describe('VideoVerificationDetailsDialog proof', () => {
  const noProofText = 'No verification data available for this video.';
  const goldText = /^Gold:/;

  beforeEach(() => {
    vi.mocked(fetchVideoById).mockReset();
  });

  function makeVideo(overrides: Partial<ParsedVideoData> = {}): ParsedVideoData {
    return { ...makeClassicVideo(), isVineMigrated: false, content: 'Clip', ...overrides };
  }

  function mockDetailRow(proof?: FunnelcakeProofSummary) {
    vi.mocked(fetchVideoById).mockResolvedValue({
      id: 'a'.repeat(64),
      pubkey: 'b'.repeat(64),
      created_at: 1_700_000_000,
      kind: 34236,
      video_url: 'https://media.divine.video/clip.mp4',
      tags: [['d', 'clip'], ['verification', 'verified_mobile'], ['device_attestation', 'attest-token']],
      proof,
    } as FunnelcakeVideoRaw);
  }

  function renderDialog(video: ParsedVideoData) {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <VideoVerificationDetailsDialog video={video} open onOpenChange={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('does not look for tags once the backend rejected the proof', () => {
    mockDetailRow();
    renderDialog(makeVideo({ proofVerdict: 'rejected' }));

    expect(screen.getByText(noProofText)).toBeVisible();
    expect(fetchVideoById).not.toHaveBeenCalled();
  });

  it('follows a rejection that only the single-video answer carries', async () => {
    mockDetailRow({ status: 'invalid', version: 1, checks: {} });
    renderDialog(makeVideo());

    expect(await screen.findByText(noProofText)).toBeVisible();
    expect(screen.queryByText(goldText)).not.toBeInTheDocument();
    expect(screen.getByText('Device attestation')).toHaveClass('text-muted-foreground');
  });

  it('takes the level from a verified single-video answer', async () => {
    mockDetailRow({ status: 'verified', level: 'verified_web', version: 1, checks: {} });
    renderDialog(makeVideo());

    expect(await screen.findByText(/^Silver: Cryptographic signatures/)).toBeVisible();
  });

  it.each([
    ['no answer', undefined],
    ['present', { status: 'present', version: 1, checks: {} }],
  ])('reads the tags for %s', async (_name, proof) => {
    mockDetailRow(proof);
    renderDialog(makeVideo());

    expect(await screen.findByText(goldText)).toBeVisible();
    expect(screen.getByText('Device attestation')).toHaveClass('text-foreground');
  });
});
