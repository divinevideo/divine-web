import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { hexToBytes } from '@noble/hashes/utils.js';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { parseNutzapInfo } from '@/lib/cashu/nip61';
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
  isFunnelcakeAvailable: vi.fn(() => true),
  fetchVerifiedNutzapInfo: vi.fn(),
  resolveZapProviderInfo: vi.fn(),
  nostrQuery: vi.fn(async (): Promise<unknown[]> => []),
  walletMints: [] as string[],
  defaultMints: [] as string[],
  authorMetadata: {} as { lud16?: string; lud06?: string },
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({ nostr: { query: mocks.nostrQuery } }),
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

vi.mock('@/lib/funnelcakeHealth', () => ({
  isFunnelcakeAvailable: mocks.isFunnelcakeAvailable,
}));

vi.mock('@/lib/zaps/nutzapInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/zaps/nutzapInfo')>()),
  fetchVerifiedNutzapInfo: mocks.fetchVerifiedNutzapInfo,
}));

vi.mock('@/lib/zaps/zapRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/zaps/zapRequest')>()),
  resolveZapProviderInfo: mocks.resolveZapProviderInfo,
}));

const TARGET = {
  pubkey: NOSTR_PUBKEY,
  event: { id: V9_VIDEO_ID, kind: 34236, dTag: V9_VIDEO_D_TAG },
};

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isFunnelcakeAvailable.mockReturnValue(true);
  mocks.walletMints = [MINT_1];
  mocks.defaultMints = [];
  mocks.authorMetadata = {};
  mocks.nostrQuery.mockResolvedValue([]);
  mocks.fetchEventById.mockResolvedValue(null);
  mocks.fetchVerifiedNutzapInfo.mockResolvedValue(parseNutzapInfo(V9_NUTZAP_INFO));
  mocks.resolveZapProviderInfo.mockResolvedValue(null);
});

describe('useVideoZaps', () => {
  it('fetches from Funnelcake REST first, verifies 9321 nutzaps, and paginates with cursor', async () => {
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [],
        pagination: { next_cursor: null, has_more: false },
      });
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.count).toBe(1));

    expect(result.current.totalSats).toBe(8);
    expect(result.current.hasMore).toBe(true);
    expect(mocks.nostrQuery).not.toHaveBeenCalled();

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.hasMore).toBe(false));

    expect(mocks.fetchVideoZaps).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      V9_VIDEO_ID,
      expect.objectContaining({ cursor: 'z:page2' }),
    );
  });

  it('keeps page 1 entries and exposes retryable load-more error when page 2 fails', async () => {
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockResolvedValueOnce({ status: 'unavailable' })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [],
        pagination: { next_cursor: null, has_more: false },
      });
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.count).toBe(1));

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.isLoadMoreError).toBe(true));

    expect(result.current.count).toBe(1);
    expect(result.current.hasMore).toBe(true);

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    expect(result.current.isLoadMoreError).toBe(false);
  });

  it('resolves and cryptographically confirms superseded historical video revisions for e-only receipts', async () => {
    const oldRevision = finalizeEvent({
      kind: 34236,
      created_at: 1765490000,
      content: 'Earlier edit',
      tags: [['d', V9_VIDEO_D_TAG]],
    }, hexToBytes(NOSTR_PRIVKEY));

    const senderSk = generateSecretKey();
    const eOnlyHistoricalNutzap = finalizeEvent({
      kind: 9321,
      created_at: 1765495000,
      content: 'Old revision zap',
      tags: [
        ['proof', V6_PROOF_TAG],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', oldRevision.id],
        ['p', NOSTR_PUBKEY],
      ],
    }, senderSk);

    mocks.fetchVideoZaps.mockResolvedValueOnce({
      status: 'ok',
      data: [eOnlyHistoricalNutzap],
      pagination: { next_cursor: null, has_more: false },
    });
    mocks.fetchEventById.mockResolvedValueOnce(oldRevision);
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(mocks.fetchEventById).toHaveBeenCalledWith(expect.any(String), oldRevision.id, expect.any(AbortSignal));
    expect(result.current.totalSats).toBe(8);
  });

  it('does not leak verified rows from video A when switching to video B', async () => {
    const wrapper = createWrapper();
    mocks.fetchVideoZaps.mockResolvedValueOnce({
      status: 'ok',
      data: [V9_NUTZAP],
      pagination: { next_cursor: null, has_more: false },
    });
    const verifyDleq = vi.fn(async () => true);

    const { result, rerender } = renderHook(
      ({ target, enabled }: { target: typeof TARGET; enabled: boolean }) => useVideoZaps(target, { enabled, verifyDleq }),
      { initialProps: { target: TARGET, enabled: true }, wrapper },
    );

    await waitFor(() => expect(result.current.count).toBe(1));

    const videoB = { pubkey: NOSTR_PUBKEY, event: { id: 'ee'.repeat(32), kind: 34236, dTag: 'other-video' } };
    rerender({ target: videoB, enabled: false });

    expect(result.current.entries).toEqual([]);
    expect(result.current.count).toBe(0);
  });

  it('respects authoritative REST not_found without falling back to plain relay WebSocket', async () => {
    mocks.fetchVideoZaps.mockResolvedValueOnce({ status: 'not_found' });
    mocks.nostrQuery.mockResolvedValueOnce([V9_NUTZAP]);
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(mocks.nostrQuery).not.toHaveBeenCalled();
    expect(result.current.count).toBe(0);
  });

  it('falls back to WebSocket when REST returns unavailable (route absent pre-rollout)', async () => {
    mocks.fetchVideoZaps.mockResolvedValueOnce({ status: 'unavailable' });
    mocks.nostrQuery.mockResolvedValueOnce([V9_NUTZAP]);
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.count).toBe(1));

    expect(mocks.nostrQuery).toHaveBeenCalledTimes(1);
    expect(result.current.totalSats).toBe(8);
    expect(result.current.hasMore).toBe(false);
  });

  it('preserves mint URLs containing commas in the structured allowlist', async () => {
    const commaMint = 'https://mint.example.com/v1,sat';
    mocks.walletMints = [commaMint];
    const senderSk = generateSecretKey();
    const commaNutzap = finalizeEvent({
      kind: 9321,
      created_at: 1765500150,
      content: 'Comma path mint',
      tags: [
        ['proof', V6_PROOF_TAG],
        ['unit', 'sat'],
        ['u', commaMint],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, senderSk);

    mocks.fetchVideoZaps.mockResolvedValueOnce({
      status: 'ok',
      data: [commaNutzap],
      pagination: { next_cursor: null, has_more: false },
    });
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(
      () => useVideoZaps(TARGET, {
        verifyDleq,
        recipientNutzapInfo: {
          mints: [{ url: commaMint, normalized: commaMint, units: ['sat'] }],
          relays: ['wss://relay.divine.video'],
          lockPubkey: `02${WALLET_XONLY_ODD}`,
        },
      }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(verifyDleq).toHaveBeenCalledWith(commaMint, expect.any(Array), expect.any(AbortSignal));
  });

  it('skips fetching recipient 10019 when video has no 9321 nutzaps', async () => {
    mocks.fetchVideoZaps.mockResolvedValueOnce({
      status: 'ok',
      data: [],
      pagination: { next_cursor: null, has_more: false },
    });
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(mocks.fetchVerifiedNutzapInfo).not.toHaveBeenCalled();
    expect(verifyDleq).not.toHaveBeenCalled();
  });
});
