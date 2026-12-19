// ABOUTME: Checks that videos loaded over the relay path carry their series reference
// ABOUTME: Covers both the direct-event builder and the repost builder in useVideoEvents

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NostrEvent } from '@nostrify/nostrify';
import { REPOST_KIND } from '@/types/video';
import { useVideoEvents } from './useVideoEvents';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: { query } }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: null }) }));
vi.mock('@/hooks/useFollowList', () => ({ useFollowList: () => ({ data: [] }) }));

const CREATOR = 'a'.repeat(64);
const SERIES = `30005:${CREATOR}:midnight-kitchen`;

function Wrapper({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return React.createElement(QueryClientProvider, { client }, children);
}

const episode: NostrEvent = {
  id: 'b'.repeat(64),
  pubkey: CREATOR,
  kind: 34236,
  created_at: 1_700_000_000,
  content: '',
  sig: 'c'.repeat(128),
  tags: [
    ['d', 'ep-1'],
    ['imeta', 'url https://media.divine.video/ep-1.mp4', 'm video/mp4'],
    ['a', SERIES, '', 'series'],
  ],
};

describe('useVideoEvents series reference', () => {
  beforeEach(() => {
    query.mockReset();
  });

  it('keeps the series coordinate on a video event read from relays', async () => {
    query.mockResolvedValue([episode]);
    const { result } = renderHook(() => useVideoEvents({ filter: { kinds: [34236], limit: 5 } }), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.[0]?.seriesCoordinate).toBe(SERIES);
  });

  it('keeps the series coordinate on an episode reached through a repost', async () => {
    const repost: NostrEvent = {
      id: 'd'.repeat(64),
      pubkey: 'e'.repeat(64),
      kind: REPOST_KIND,
      created_at: 1_700_000_100,
      content: '',
      sig: 'f'.repeat(128),
      tags: [['a', `34236:${CREATOR}:ep-1`], ['k', '34236']],
    };
    query.mockImplementation(async (filters: Array<{ '#d'?: string[] }>) => (
      filters[0]?.['#d']?.includes('ep-1') ? [episode] : [repost]
    ));
    const { result } = renderHook(() => useVideoEvents({ filter: { kinds: [REPOST_KIND], limit: 5 } }), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.[0]?.id).toBe(episode.id);
    expect(result.current.data?.[0]?.seriesCoordinate).toBe(SERIES);
  });
});
