import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { transformFunnelcakeVideo } from '@/lib/funnelcakeTransform';
import type { FunnelcakeProofSummary, FunnelcakeVideoRaw } from '@/types/funnelcake';
import type { ParsedVideoData } from '@/types/video';
import { useProofModeEnrichment } from './useProofModeEnrichment';

const mockQuery = vi.hoisted(() => vi.fn());

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({ nostr: { query: mockQuery } }),
}));

const PUBKEY = 'b'.repeat(64);

function rowId(index: number): string {
  return index.toString(16).padStart(64, '0');
}

/** A list row as the API sends it without event tags. */
function listVideo(index: number, overrides: Partial<FunnelcakeVideoRaw> = {}): ParsedVideoData {
  const video = transformFunnelcakeVideo({
    id: rowId(index),
    pubkey: PUBKEY,
    created_at: 1_700_000_000,
    kind: 34236,
    d_tag: `video-${index}`,
    video_url: `https://media.divine.video/${rowId(index)}.mp4`,
    ...overrides,
  });
  if (!video) throw new Error('expected the row to transform');
  return video;
}

function relayEvent(id: string) {
  return {
    id,
    pubkey: PUBKEY,
    created_at: 1_700_000_000,
    kind: 34236,
    tags: [['d', 'video'], ['verification', 'verified_mobile'], ['device_attestation', 'attest-token']],
    content: '',
    sig: '',
  };
}

function answer(status: string, extra: Partial<FunnelcakeProofSummary> = {}): FunnelcakeProofSummary {
  return { status, version: 1, checks: {}, ...extra };
}

function renderEnrichment(videos: ParsedVideoData[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(({ videos }) => useProofModeEnrichment(videos), { initialProps: { videos }, wrapper });
}

describe('useProofModeEnrichment', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockImplementation(async ([filter]: [{ ids: string[] }]) => filter.ids.map(relayEvent));
  });

  it.each([
    ['no answer', undefined],
    ['present', answer('present')],
    ['unknown', answer('unknown')],
  ])('adds the proof from the tags for %s', async (_name, proof) => {
    const { result } = renderEnrichment([listVideo(1, { proof })]);

    await waitFor(() => expect(result.current[0].proofMode?.level).toBe('verified_mobile'));
  });

  it.each([
    ['invalid', answer('invalid')],
    ['an unknown status', answer('unverified')],
    ['a failed check', answer('present', { checks: { device_attestation_valid: false } })],
  ])('leaves a video rejected by the backend alone (%s)', async (_name, proof) => {
    // The second video has no answer, so the relay is asked and does reply.
    const { result } = renderEnrichment([listVideo(1, { proof }), listVideo(2)]);

    await waitFor(() => expect(result.current[1].proofMode?.level).toBe('verified_mobile'));
    expect(result.current[0].proofMode).toBeUndefined();
    expect(result.current[0].proofVerdict).toBe('rejected');
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).toEqual([expect.objectContaining({ ids: [rowId(2)] })]);
  });

  it('asks the relay for nothing when every video was rejected', () => {
    renderEnrichment([listVideo(1, { proof: answer('invalid') })]);

    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('keeps the level of a verified proof', () => {
    const { result } = renderEnrichment([
      listVideo(1, { proof: answer('verified', { level: 'verified_web' }) }),
    ]);

    expect(result.current[0].proofMode?.level).toBe('verified_web');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('drops the tags again once a refreshed row says the proof was rejected', async () => {
    const { result, rerender } = renderEnrichment([listVideo(1)]);
    await waitFor(() => expect(result.current[0].proofMode?.level).toBe('verified_mobile'));

    rerender({ videos: [listVideo(1, { proof: answer('invalid') })] });

    expect(result.current[0].proofMode).toBeUndefined();
    expect(result.current[0].proofVerdict).toBe('rejected');
  });

  it('does not ask for the tags of an archived Vine', () => {
    renderEnrichment([listVideo(1, { platform: 'vine' })]);

    expect(mockQuery).not.toHaveBeenCalled();
  });
});
