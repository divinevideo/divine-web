import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { hexToBytes } from '@noble/hashes/utils.js';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { API_CONFIG } from '@/config/api';
import { parseNutzapInfo } from '@/lib/cashu/nip61';
import { resetFunnelcakeCircuit } from '@/lib/funnelcakeHealth';
import {
  MINT_1,
  NOSTR_PRIVKEY,
  NOSTR_PUBKEY,
  V6_PROOF_TAG,
  V9_NUTZAP,
  V9_NUTZAP_INFO,
  V9_VIDEO_D_TAG,
  V9_VIDEO_ID,
  WALLET_XONLY_ODD,
} from '@/lib/cashu/testVectors';
import { useVideoZaps } from './useVideoZaps';

const mocks = vi.hoisted(() => ({
  fetchVideoZaps: vi.fn(),
  fetchEventById: vi.fn(),
  fetchVerifiedNutzapInfo: vi.fn(),
  resolveZapReceiptAuthorizer: vi.fn(),
  nostrQuery: vi.fn(async (_filters?: Array<{ ids?: string[] }>, _options?: unknown): Promise<unknown[]> => []),
  nostrRelay: undefined as undefined | ((url: string) => {
    req(filters: unknown, options?: { signal?: AbortSignal }): AsyncIterable<unknown>;
  }),
  walletMints: [] as string[],
  defaultMints: [] as string[],
  authorMetadata: {} as { lud16?: string; lud06?: string },
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: mocks.nostrRelay
      ? { query: mocks.nostrQuery, relay: mocks.nostrRelay }
      : { query: mocks.nostrQuery },
  }),
}));

vi.mock('@/config/wallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/wallet')>()),
  getDefaultCashuMints: () => mocks.defaultMints,
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({ data: { metadata: mocks.authorMetadata }, isLoading: false }),
}));

vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: () => ({
    snapshot: {
      status: 'ready',
      mints: mocks.walletMints,
      balances: {},
      total: 0,
      pendingTotal: 0,
      deposits: [],
      undeliveredNutzaps: 0,
    },
  }),
}));

vi.mock('@/lib/funnelcakeClient', () => ({
  fetchVideoZaps: mocks.fetchVideoZaps,
  fetchEventById: mocks.fetchEventById,
}));

vi.mock('@/lib/zaps/nutzapInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/zaps/nutzapInfo')>()),
  fetchVerifiedNutzapInfo: mocks.fetchVerifiedNutzapInfo,
}));

vi.mock('@/lib/zaps/zapRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/zaps/zapRequest')>()),
  resolveZapReceiptAuthorizer: mocks.resolveZapReceiptAuthorizer,
}));

const TARGET = {
  pubkey: NOSTR_PUBKEY,
  event: { id: V9_VIDEO_ID, kind: 34236, dTag: V9_VIDEO_D_TAG },
};

function createWrapper(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function makeSignedNutzap(secretNonce: string, amount: number, createdAt: number, eTag = V9_VIDEO_ID) {
  const sk = generateSecretKey();
  const baseProof = JSON.parse(V6_PROOF_TAG) as Record<string, unknown>;
  return finalizeEvent({
    kind: 9321,
    created_at: createdAt,
    content: 'Great loop',
    tags: [
      ['proof', JSON.stringify({
        ...baseProof,
        amount,
        secret: JSON.stringify(['P2PK', { nonce: secretNonce, data: `02${WALLET_XONLY_ODD}` }]),
      })],
      ['unit', 'sat'],
      ['u', MINT_1],
      ['e', eTag],
      ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
      ['p', NOSTR_PUBKEY],
    ],
  }, sk);
}

beforeEach(() => {
  vi.resetAllMocks();
  resetFunnelcakeCircuit(API_CONFIG.funnelcake.baseUrl);
  mocks.walletMints = [MINT_1];
  mocks.defaultMints = [];
  mocks.authorMetadata = {};
  mocks.nostrQuery.mockResolvedValue([]);
  mocks.nostrRelay = undefined;
  mocks.fetchEventById.mockResolvedValue(null);
  mocks.fetchVerifiedNutzapInfo.mockResolvedValue(parseNutzapInfo(V9_NUTZAP_INFO));
  mocks.resolveZapReceiptAuthorizer.mockResolvedValue(null);
});

describe('useVideoZaps', () => {
  it('fetches from Funnelcake REST first, verifies 9321 nutzaps, and paginates with cursor', async () => {
    const page2Nutzap = makeSignedNutzap('page2-nonce', 10, V9_NUTZAP.created_at - 10);
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'cursor-2', has_more: true },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [page2Nutzap],
        pagination: { next_cursor: null, has_more: false },
      });

    const verifyDleq = vi.fn(async () => true);
    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.cashuTotalSats).toBe(8);
    expect(result.current.hasMore).toBe(true);
    expect(mocks.nostrQuery).not.toHaveBeenCalled();

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.count).toBe(2));
    expect(result.current.cashuTotalSats).toBe(18);
    expect(result.current.hasMore).toBe(false);
    expect(mocks.fetchVideoZaps).toHaveBeenLastCalledWith(
      API_CONFIG.funnelcake.baseUrl,
      V9_VIDEO_ID,
      expect.objectContaining({ cursor: 'cursor-2' }),
    );
  });

  it('keeps page 1 entries and exposes retryable load-more error when page 2 fails', async () => {
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'cursor-2', has_more: true },
      })
      .mockRejectedValueOnce(new Error('503 Service Unavailable'));

    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq: vi.fn(async () => true) }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    act(() => result.current.loadMore());

    await waitFor(() => expect(result.current.isLoadMoreError).toBe(true));
    expect(result.current.count).toBe(1);
    expect(result.current.hasMore).toBe(true);
  });

  it('respects authoritative REST not_found without falling back to relay WebSocket', async () => {
    mocks.fetchVideoZaps.mockResolvedValue({ status: 'not_found' });
    mocks.nostrQuery.mockResolvedValue([V9_NUTZAP]);

    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq: vi.fn(async () => true) }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.entries).toEqual([]);
    expect(result.current.hasMore).toBe(false);
    expect(mocks.nostrQuery).not.toHaveBeenCalled();
  });

  it('clears previously loaded rows and stops pagination on an authoritative cursor denial', async () => {
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'cursor-2', has_more: true },
      })
      .mockResolvedValueOnce({ status: 'not_found' });

    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq: vi.fn(async () => true) }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    act(() => result.current.loadMore());

    await waitFor(() => expect(result.current.count).toBe(0));
    expect(result.current.hasMore).toBe(false);
  });

  it('falls back to EOSE-complete WebSocket when REST is unavailable on initial load', async () => {
    mocks.fetchVideoZaps.mockResolvedValue({ status: 'unavailable' });
    mocks.nostrRelay = () => ({
      async *req() {
        yield ['EVENT', 'sub-1', V9_NUTZAP];
        yield ['EOSE', 'sub-1'];
      },
    });

    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq: vi.fn(async () => true) }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.cashuTotalSats).toBe(8);
    expect(result.current.hasMore).toBe(false);
  });

  it('preserves loaded REST pages across a transient refresh outage', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'cursor-2', has_more: true },
      })
      .mockRejectedValueOnce(new Error('503 temporary outage'));

    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq: vi.fn(async () => true) }),
      { wrapper: createWrapper(client) },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['video-zaps-raw'] });
    });

    await waitFor(() => expect(mocks.fetchVideoZaps).toHaveBeenCalledTimes(2));
    expect(result.current.count).toBe(1);
    expect(result.current.hasMore).toBe(true);
    expect(mocks.nostrQuery).not.toHaveBeenCalled();
  });

  it('confirms historical video revisions via relay lookup with /api/event/{id} fallback', async () => {
    const priorVideo = finalizeEvent({
      kind: 34236,
      created_at: V9_NUTZAP.created_at - 100,
      content: 'Earlier edit',
      tags: [['d', V9_VIDEO_D_TAG]],
    }, hexToBytes(NOSTR_PRIVKEY));

    const historicalZap = makeSignedNutzap('hist-nonce', 15, V9_NUTZAP.created_at - 50, priorVideo.id);
    // Strip the `a` tag so the receipt relies on historical `e`-tag confirmation.
    const eOnlyZap = finalizeEvent({
      kind: 9321,
      created_at: historicalZap.created_at,
      content: '',
      tags: historicalZap.tags.filter((t) => t[0] !== 'a'),
    }, generateSecretKey());

    mocks.fetchVideoZaps.mockResolvedValue({
      status: 'ok',
      data: [eOnlyZap],
      pagination: { next_cursor: null, has_more: false },
    });
    mocks.nostrQuery.mockResolvedValue([priorVideo]);

    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq: vi.fn(async () => true) }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.cashuTotalSats).toBe(15);
  });

  it('confirms a historical revision through REST when the relay lookup runs out of time', async () => {
    const priorVideo = finalizeEvent({
      kind: 34236,
      created_at: V9_NUTZAP.created_at - 100,
      content: 'Earlier edit',
      tags: [['d', V9_VIDEO_D_TAG]],
    }, hexToBytes(NOSTR_PRIVKEY));
    const historicalZap = makeSignedNutzap('stalled-relay-nonce', 15, V9_NUTZAP.created_at - 50, priorVideo.id);
    const eOnlyZap = finalizeEvent({
      kind: 9321,
      created_at: historicalZap.created_at,
      content: '',
      tags: historicalZap.tags.filter((t) => t[0] !== 'a'),
    }, generateSecretKey());
    mocks.fetchVideoZaps.mockResolvedValue({
      status: 'ok',
      data: [eOnlyZap],
      pagination: { next_cursor: null, has_more: false },
    });

    // Revision lookups use a 5-second deadline. Hand those out as signals the
    // test controls, so the relay's deadline can pass without waiting for it.
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const lookupDeadlines: AbortController[] = [];
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      if (ms !== 5000) return realTimeout(ms);
      const deadline = new AbortController();
      lookupDeadlines.push(deadline);
      return deadline.signal;
    });
    try {
      mocks.nostrQuery.mockImplementation(async (filters) => {
        if (!filters?.[0]?.ids) return [];
        // The relay never answers, and its deadline passes.
        const timedOut = new DOMException('The operation timed out.', 'TimeoutError');
        lookupDeadlines.at(-1)!.abort(timedOut);
        throw timedOut;
      });
      // Like fetch, the REST lookup refuses to start with a signal that has already ended.
      mocks.fetchEventById.mockImplementation(async (_url: string, _id: string, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        return priorVideo;
      });

      const { result } = renderHook(
        () => useVideoZaps(TARGET, { verifyDleq: vi.fn(async () => true) }),
        { wrapper: createWrapper() },
      );

      await waitFor(() => expect(result.current.count).toBe(1));
      expect(result.current.cashuTotalSats).toBe(15);
      expect(mocks.fetchEventById).toHaveBeenCalledWith(expect.any(String), priorVideo.id, expect.anything());
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('skips fetching recipient 10019 when video has no 9321 nutzaps', async () => {
    mocks.fetchVideoZaps.mockResolvedValue({
      status: 'ok',
      data: [],
      pagination: { next_cursor: null, has_more: false },
    });

    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq: vi.fn(async () => true) }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(mocks.fetchVerifiedNutzapInfo).not.toHaveBeenCalled();
  });

  it('does not leak verified rows from video A when switching to video B', async () => {
    const videoBId = 'ee'.repeat(32);
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: null, has_more: false },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [],
        pagination: { next_cursor: null, has_more: false },
      });

    const { result, rerender } = renderHook(
      ({ target }) => useVideoZaps(target, { verifyDleq: vi.fn(async () => true) }),
      { wrapper: createWrapper(), initialProps: { target: TARGET } },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    rerender({ target: { pubkey: NOSTR_PUBKEY, event: { id: videoBId, kind: 34236, dTag: 'loop-b' } } });

    await waitFor(() => expect(result.current.count).toBe(0));
    expect(result.current.entries).toEqual([]);
  });

  it('does not show video A\'s rows on video B while B\'s own zaps are still being verified', async () => {
    const videoB = { id: 'ee'.repeat(32), kind: 34236, dTag: 'loop-b' };
    const zapForA = makeSignedNutzap('video-a-nonce', 21, V9_NUTZAP.created_at);
    const zapForBTemplate = makeSignedNutzap('video-b-nonce', 5, V9_NUTZAP.created_at, videoB.id);
    const zapForB = finalizeEvent({
      kind: 9321,
      created_at: zapForBTemplate.created_at,
      content: '',
      tags: zapForBTemplate.tags.map((tag) => (
        tag[0] === 'a' ? ['a', `34236:${NOSTR_PUBKEY}:${videoB.dTag}`] : tag
      )),
    }, generateSecretKey());
    mocks.fetchVideoZaps.mockImplementation(async (_url: string, videoId: string) => ({
      status: 'ok',
      data: videoId === videoB.id ? [zapForB] : [zapForA],
      pagination: { next_cursor: null, has_more: false },
    }));
    // Video A verifies at once; video B's mint check never finishes.
    const verifyDleq = vi.fn()
      .mockResolvedValueOnce(true)
      .mockImplementation(() => new Promise<boolean>(() => {}));

    const { result, rerender } = renderHook(
      ({ target }) => useVideoZaps(target, { verifyDleq }),
      { wrapper: createWrapper(), initialProps: { target: TARGET } },
    );
    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.entries[0].id).toBe(zapForA.id);

    rerender({ target: { pubkey: NOSTR_PUBKEY, event: videoB } });
    await waitFor(() => expect(verifyDleq).toHaveBeenCalledTimes(2));

    expect(result.current.entries.map((entry) => entry.id)).not.toContain(zapForA.id);
    expect(result.current.count).toBe(0);
    expect(result.current.cashuTotalSats).toBe(0);
  });
});
