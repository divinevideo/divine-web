import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { ParsedVideoData } from '@/types/video';
import { VideoVerificationDetailsDialog } from './VideoVerificationDetailsDialog';

vi.mock('@/hooks/useVideoVerification', () => ({
  useVideoVerification: () => ({
    aiResult: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

describe('VideoVerificationDetailsDialog', () => {
  it('links original Vine archive details to /archive and states 125 million restored Vines', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const video: ParsedVideoData = {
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

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <VideoVerificationDetailsDialog video={video} open onOpenChange={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText(/Divine has restored 125 million of them/i)).toBeVisible();
    expect(
      screen.getByRole('link', { name: /Learn more about the Vine archive preservation/i }),
    ).toHaveAttribute('href', '/archive');
  });
});
