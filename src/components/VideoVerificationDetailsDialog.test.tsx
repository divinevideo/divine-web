import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ParsedVideoData } from '@/types/video';
import { VideoVerificationDetailsDialog } from './VideoVerificationDetailsDialog';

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
