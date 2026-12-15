import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { API_CONFIG } from '@/config/api';
import { parseNutzapInfo, type NutzapInfo } from '@/lib/cashu/nip61';
import {
  isFunnelcakeAvailable,
  recordFunnelcakeFailure,
  resetFunnelcakeCircuit,
} from '@/lib/funnelcakeHealth';
import {
  MINT_1,
  NOSTR_PRIVKEY,
  NOSTR_PUBKEY,
  V6_PROOF_TAG,
  V9_NUTZAP,
  V9_NUTZAP_INFO,
  V9_VIDEO_D_TAG,
  V9_VIDEO_ID,
  WALLET_XONLY_EVEN,
  WALLET_XONLY_ODD,
} from '@/lib/cashu/testVectors';
import { fetchTrackedNutzapInfo } from '@/lib/zaps/nutzapRoutingFloor';
import { createConcurrencyLimiter, useVideoZaps } from './useVideoZaps';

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
  bolt11ByToken: new Map<string, Array<{ name: string; value?: unknown }>>(),
}));

vi.mock('light-bolt11-decoder', () => ({
  decode: (invoice: string) => {
    const sections = mocks.bolt11ByToken.get(invoice);
    if (!sections) throw new Error('Invalid invoice');
    return { sections };
  },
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

beforeEach(() => {
  vi.resetAllMocks();
  resetFunnelcakeCircuit(API_CONFIG.funnelcake.baseUrl);
  mocks.walletMints = [MINT_1];
  mocks.defaultMints = [];
  mocks.authorMetadata = {};
  mocks.bolt11ByToken.clear();
  mocks.nostrQuery.mockResolvedValue([]);
  mocks.nostrRelay = undefined;
  mocks.fetchEventById.mockResolvedValue(null);
  mocks.fetchVerifiedNutzapInfo.mockResolvedValue(parseNutzapInfo(V9_NUTZAP_INFO));
  mocks.resolveZapReceiptAuthorizer.mockResolvedValue(null);
});

describe('useVideoZaps', () => {
  it('keeps verified Cashu rows when a later relay poll serves a revision the shared floor rejects as regressed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.fetchVideoZaps.mockResolvedValue({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: null, has_more: false },
      });
      const verifyDleq = vi.fn(async () => true);
      const current = parseNutzapInfo(V9_NUTZAP_INFO)!;
      const older = { ...current, lockPubkey: '02' + WALLET_XONLY_EVEN };
      mocks.fetchVerifiedNutzapInfo
        .mockImplementationOnce(async (params: { onSource?: (s: 'rest' | 'ws') => void; onOutcome?: (o: unknown) => void }) => {
          params.onOutcome?.({ source: 'ws', kind: 'event', revision: { createdAt: 2000, eventId: 'b'.repeat(64) }, active: true });
          params.onSource?.('ws');
          return current;
        })
        .mockImplementation(async (params: { onSource?: (s: 'rest' | 'ws') => void; onOutcome?: (o: unknown) => void }) => {
          // lagging relay node serves the superseded revision (older created_at)
          params.onOutcome?.({ source: 'ws', kind: 'event', revision: { createdAt: 1000, eventId: 'a'.repeat(64) }, active: true });
          params.onSource?.('ws');
          return older;
        });
      const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });
      await waitFor(() => expect(result.current.cashuTotalSats).toBe(8));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(result.current.cashuTotalSats).toBe(8), { timeout: 3000 });
      // Give a re-verification against the downgraded routing time to land.
      await new Promise((r) => setTimeout(r, 500));
      expect(result.current.cashuTotalSats).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps verified Cashu rows when a later relay poll returns an empty EOSE below the revision floor', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.fetchVideoZaps.mockResolvedValue({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: null, has_more: false },
      });
      const verifyDleq = vi.fn(async () => true);
      const current = parseNutzapInfo(V9_NUTZAP_INFO)!;
      mocks.fetchVerifiedNutzapInfo
        .mockImplementationOnce(async (params: { onSource?: (s: 'rest' | 'ws') => void; onOutcome?: (o: unknown) => void }) => {
          params.onOutcome?.({ source: 'ws', kind: 'event', revision: { createdAt: 2000, eventId: 'b'.repeat(64) }, active: true });
          params.onSource?.('ws');
          return current;
        })
        .mockImplementation(async (params: { onSource?: (s: 'rest' | 'ws') => void; onOutcome?: (o: unknown) => void }) => {
          // lagging relay node answers EOSE without the verified revision
          params.onOutcome?.({ source: 'ws', kind: 'empty' });
          params.onSource?.('ws');
          return null;
        });
      const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });
      await waitFor(() => expect(result.current.cashuTotalSats).toBe(8));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(result.current.cashuTotalSats).toBe(8), { timeout: 3000 });
      // Give a re-verification against the downgraded routing time to land.
      await new Promise((r) => setTimeout(r, 500));
      expect(result.current.cashuTotalSats).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps polling after a REST answer behind the floor until REST serves the verified revision', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.fetchVideoZaps.mockResolvedValue({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: null, has_more: false },
      });
      const verifyDleq = vi.fn(async () => true);
      const current = parseNutzapInfo(V9_NUTZAP_INFO)!;
      const older = { ...current, lockPubkey: '02' + WALLET_XONLY_EVEN };
      type LookupParams = { onSource?: (s: 'rest' | 'ws') => void; onOutcome?: (o: unknown) => void };
      const restRevision = (createdAt: number, eventId: string, info: typeof current) => async (params: LookupParams) => {
        params.onOutcome?.({ source: 'rest', kind: 'event', revision: { createdAt, eventId }, active: true });
        params.onSource?.('rest');
        return info;
      };
      mocks.fetchVerifiedNutzapInfo
        // The send path verifies revision B first and sets the shared floor.
        .mockImplementationOnce(restRevision(2000, 'b'.repeat(64), current))
        // History opens while REST is down and the relay answers EOSE without it.
        .mockImplementationOnce(async (params: LookupParams) => {
          params.onOutcome?.({ source: 'ws', kind: 'empty' });
          params.onSource?.('ws');
          return null;
        })
        // A lagging REST answer serves the older revision A.
        .mockImplementationOnce(restRevision(1000, 'a'.repeat(64), older))
        // REST catches up to B.
        .mockImplementation(restRevision(2000, 'b'.repeat(64), current));

      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      await fetchTrackedNutzapInfo(client, { apiUrl: API_CONFIG.funnelcake.baseUrl, nostr: {} as never, pubkey: TARGET.pubkey });
      const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper(client) });
      await waitFor(() => expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(2));
      expect(result.current.cashuTotalSats).toBe(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(3));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(4));
      await waitFor(() => expect(result.current.cashuTotalSats).toBe(8));
    } finally {
      vi.useRealTimers();
    }
  });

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

    expect(result.current.cashuTotalSats).toBe(8);
    expect(result.current.lightningTotalSats).toBe(0);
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

  it('resolves and cryptographically confirms superseded historical video revisions via single-ID relay lookup when /api/event/{id} misses', async () => {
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
    // Funnelcake's GET /api/event/{id} reads events_deduped and drops superseded revisions;
    // single-ID relay REQ reads relay_events_by_id and returns the signed historical revision.
    mocks.fetchEventById.mockResolvedValue(null);
    mocks.nostrQuery.mockResolvedValueOnce([oldRevision]);
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(mocks.nostrQuery).toHaveBeenCalledWith(
      [{ ids: [oldRevision.id], limit: 1 }],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(mocks.fetchEventById).not.toHaveBeenCalled();
    expect(result.current.cashuTotalSats).toBe(8);
    expect(result.current.lightningTotalSats).toBe(0);
  });

  it('does not cache false on a transient relay failure for historical revision confirmation, retries while open, and preserves confirmed revisions across later relay failures', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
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

      mocks.fetchVideoZaps.mockResolvedValue({
        status: 'ok',
        data: [eOnlyHistoricalNutzap],
        pagination: { next_cursor: null, has_more: false },
      });
      // Funnelcake's /api/event/{id} consistently returns 404/null for superseded revisions.
      mocks.fetchEventById.mockResolvedValue(null);
      mocks.nostrQuery
        .mockRejectedValueOnce(new Error('Relay timeout'))
        .mockResolvedValueOnce([oldRevision])
        .mockRejectedValue(new Error('Relay timeout after confirmation'));

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      );
      const verifyDleq = vi.fn(async () => true);

      const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper });

      await waitFor(() => expect(mocks.nostrQuery).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.cashuTotalSats).toBe(0);

      // Must retry while history remains open instead of caching false for 5 minutes.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });

      await waitFor(() => expect(result.current.cashuTotalSats).toBe(8));
      expect(mocks.nostrQuery).toHaveBeenCalledTimes(2);
      expect(result.current.count).toBe(1);

      // A later transient relay failure on refetch must preserve the confirmed revision and totals.
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['video-zap-revision'] });
      });
      await waitFor(() => expect(mocks.nostrQuery).toHaveBeenCalledTimes(3));
      expect(result.current.cashuTotalSats).toBe(8);
      expect(result.current.count).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses EOSE-aware relay().req() for historical revision confirmation so CLOSED or timeout before EOSE retries and preserves confirmed revisions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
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
        content: 'Old revision zap via relay stream',
        tags: [
          ['proof', V6_PROOF_TAG],
          ['unit', 'sat'],
          ['u', MINT_1],
          ['e', oldRevision.id],
          ['p', NOSTR_PUBKEY],
        ],
      }, senderSk);

      mocks.fetchVideoZaps.mockResolvedValue({
        status: 'ok',
        data: [eOnlyHistoricalNutzap],
        pagination: { next_cursor: null, has_more: false },
      });
      mocks.fetchEventById.mockResolvedValue(null);

      let attempt = 0;
      const relayReq = vi.fn(async function* (_filters: unknown, options?: { signal?: AbortSignal }) {
        attempt += 1;
        if (attempt === 1) {
          // Relay closes before EOSE — NPool.query() would resolve [] instead of rejecting.
          yield ['CLOSED', 'sub-1', 'error'] as ['CLOSED', string, string];
          return;
        }
        if (attempt === 2) {
          // Silent timeout before EOSE — stream stops once the WS timeout aborts.
          await new Promise<void>((resolve) => {
            if (options?.signal?.aborted) {
              resolve();
              return;
            }
            options?.signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          return;
        }
        if (attempt === 3) {
          yield ['EVENT', 'sub-1', oldRevision] as ['EVENT', string, typeof oldRevision];
          yield ['EOSE', 'sub-1'] as ['EOSE', string];
          return;
        }
        // Post-confirmation refetch hits CLOSED before EOSE.
        yield ['CLOSED', 'sub-1', 'timeout'] as ['CLOSED', string, string];
      });
      mocks.nostrRelay = () => ({ req: relayReq });

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      );
      const verifyDleq = vi.fn(async () => true);

      const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper });

      // Attempt 1: CLOSED before EOSE must not cache false.
      await waitFor(() => expect(relayReq).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.cashuTotalSats).toBe(0);
      expect(mocks.nostrQuery).not.toHaveBeenCalled();

      // Attempt 2 (after 30s): silent timeout before EOSE must also error and keep retrying.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(relayReq).toHaveBeenCalledTimes(2));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_500);
      });
      expect(result.current.cashuTotalSats).toBe(0);

      // Attempt 3 (after next 30s retry): relay reaches EOSE with oldRevision and confirms the zap.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(result.current.cashuTotalSats).toBe(8));
      expect(relayReq).toHaveBeenCalledTimes(3);
      expect(result.current.count).toBe(1);

      // Attempt 4: a subsequent CLOSED before EOSE on refetch preserves the confirmed revision.
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['video-zap-revision'] });
      });
      await waitFor(() => expect(relayReq).toHaveBeenCalledTimes(4));
      expect(result.current.cashuTotalSats).toBe(8);
      expect(result.current.count).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries and preserves confirmed revisions across transient REST 503 failures when the relay reaches EOSE without the event', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const oldRevision = finalizeEvent({
        kind: 34236,
        created_at: 1765490000,
        content: 'REST-only historical revision',
        tags: [['d', V9_VIDEO_D_TAG]],
      }, hexToBytes(NOSTR_PRIVKEY));

      const senderSk = generateSecretKey();
      const eOnlyHistoricalNutzap = finalizeEvent({
        kind: 9321,
        created_at: 1765495000,
        content: 'Historical zap confirmed via REST',
        tags: [
          ['proof', V6_PROOF_TAG],
          ['unit', 'sat'],
          ['u', MINT_1],
          ['e', oldRevision.id],
          ['p', NOSTR_PUBKEY],
        ],
      }, senderSk);

      mocks.fetchVideoZaps.mockResolvedValue({
        status: 'ok',
        data: [eOnlyHistoricalNutzap],
        pagination: { next_cursor: null, has_more: false },
      });

      const relayReq = vi.fn(async function* () {
        yield ['EOSE', 'sub-1'] as ['EOSE', string];
      });
      mocks.nostrRelay = () => ({ req: relayReq });

      // Attempt 1: REST returns 503 (transient outage) -> must NOT cache false, must retry.
      // Attempt 2: REST returns oldRevision -> confirmed.
      // Attempt 3 (forced refetch): REST returns 503 -> must preserve confirmed true and receipts.
      mocks.fetchEventById
        .mockRejectedValueOnce(new Error('Funnelcake event error: 503 Service Unavailable'))
        .mockResolvedValueOnce(oldRevision)
        .mockRejectedValueOnce(new Error('Funnelcake event error: 503 Service Unavailable'));

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      );
      const verifyDleq = vi.fn(async () => true);

      const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper });

      await waitFor(() => expect(mocks.fetchEventById).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.cashuTotalSats).toBe(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(result.current.cashuTotalSats).toBe(8));
      expect(mocks.fetchEventById).toHaveBeenCalledTimes(2);
      expect(result.current.count).toBe(1);

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['video-zap-revision'] });
      });
      await waitFor(() => expect(mocks.fetchEventById).toHaveBeenCalledTimes(3));
      expect(result.current.cashuTotalSats).toBe(8);
      expect(result.current.count).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a confirmed historical revision when the history reopens after five minutes and the relay no longer serves it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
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

      mocks.fetchVideoZaps.mockResolvedValue({
        status: 'ok',
        data: [eOnlyHistoricalNutzap],
        pagination: { next_cursor: null, has_more: false },
      });
      // REST drops superseded revisions (404), and after the first lookup the relay
      // reaches EOSE without the old revision.
      mocks.fetchEventById.mockResolvedValue(null);
      mocks.nostrQuery.mockResolvedValueOnce([oldRevision]);

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      );
      const verifyDleq = vi.fn(async () => true);
      const revisionLookups = () => mocks.nostrQuery.mock.calls.filter(
        ([filters]) => filters?.[0]?.ids?.includes(oldRevision.id),
      ).length;

      const first = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper });
      await waitFor(() => expect(first.result.current.cashuTotalSats).toBe(8));
      expect(revisionLookups()).toBe(1);
      first.unmount();

      // Reopen after the old 5-minute revision staleTime but inside its 10-minute gcTime.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6 * 60_000);
      });

      const reopened = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper });
      await waitFor(() => expect(reopened.result.current.cashuTotalSats).toBe(8));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(revisionLookups()).toBe(1);
      expect(reopened.result.current.cashuTotalSats).toBe(8);
      expect(reopened.result.current.count).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still queries REST for authoritative visibility denials, Load more pagination, and historical revisions when the shared Funnelcake breaker is open', async () => {
    const apiUrl = API_CONFIG.funnelcake.baseUrl;
    for (let i = 0; i < 3; i += 1) {
      recordFunnelcakeFailure(apiUrl, 'unrelated core feed outage');
    }
    expect(isFunnelcakeAvailable(apiUrl)).toBe(false);

    // 1. Initial load must still ask REST so an authoritative denial blocks unfiltered relay receipts.
    mocks.fetchVideoZaps.mockResolvedValueOnce({ status: 'not_found' });
    mocks.nostrQuery.mockResolvedValue([V9_NUTZAP]);
    const verifyDleq = vi.fn(async () => true);

    const deniedHook = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });
    await waitFor(() => expect(deniedHook.result.current.isLoading).toBe(false));
    expect(mocks.fetchVideoZaps).toHaveBeenCalledTimes(1);
    expect(mocks.nostrQuery).not.toHaveBeenCalled();
    expect(deniedHook.result.current.count).toBe(0);
    deniedHook.unmount();

    // 2. Cursor pagination (Load more) and historical revision REST fallback still work while the shared breaker is open.
    const oldRevision = finalizeEvent({
      kind: 34236,
      created_at: 1765490000,
      content: 'Revision confirmed via REST while breaker open',
      tags: [['d', V9_VIDEO_D_TAG]],
    }, hexToBytes(NOSTR_PRIVKEY));
    const historicalNutzap = finalizeEvent({
      kind: 9321,
      created_at: 1765495000,
      content: 'Page 2 historical zap',
      tags: [
        ['proof', JSON.stringify({
          ...JSON.parse(V6_PROOF_TAG),
          amount: 16,
          secret: JSON.stringify(['P2PK', { nonce: 'open-breaker-page2', data: `02${WALLET_XONLY_ODD}` }]),
        })],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', oldRevision.id],
        ['p', NOSTR_PUBKEY],
      ],
    }, generateSecretKey());

    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [historicalNutzap],
        pagination: { next_cursor: null, has_more: false },
      });
    mocks.fetchEventById.mockResolvedValueOnce(oldRevision);
    mocks.nostrRelay = () => ({
      req: vi.fn(async function* () {
        yield ['EOSE', 'sub-rev'] as ['EOSE', string];
      }),
    });

    const pageHook = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });
    await waitFor(() => expect(pageHook.result.current.count).toBe(1));
    expect(pageHook.result.current.hasMore).toBe(true);

    act(() => pageHook.result.current.loadMore());
    await waitFor(() => expect(pageHook.result.current.count).toBe(2));
    expect(pageHook.result.current.cashuTotalSats).toBe(24);
    expect(pageHook.result.current.hasMore).toBe(false);
    expect(mocks.fetchEventById).toHaveBeenCalledTimes(1);
    pageHook.unmount();
  });

  it('uses EOSE-aware relay().req() for the first WebSocket fallback page and retries incomplete reads while open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.fetchVideoZaps.mockResolvedValue({ status: 'unavailable' });

      let attempt = 0;
      const relayReq = vi.fn(async function* () {
        attempt += 1;
        if (attempt === 1) {
          // Incomplete read before EOSE must throw and retry rather than caching empty history.
          yield ['CLOSED', 'sub-1', 'error'] as ['CLOSED', string, string];
          return;
        }
        yield ['EVENT', 'sub-1', V9_NUTZAP] as ['EVENT', string, typeof V9_NUTZAP];
        yield ['EOSE', 'sub-1'] as ['EOSE', string];
      });
      mocks.nostrRelay = () => ({ req: relayReq });

      const verifyDleq = vi.fn(async () => true);
      const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

      await waitFor(() => expect(relayReq).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.count).toBe(0);
      expect(mocks.nostrQuery).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });

      await waitFor(() => expect(result.current.count).toBe(1));
      expect(relayReq).toHaveBeenCalledTimes(2);
      expect(result.current.cashuTotalSats).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks REST while open on a WebSocket fallback page to restore pagination or apply an authoritative denial', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const verifyDleq = vi.fn(async () => true);

      // Case 1: initial REST outage falls back to WS (no cursor); 30s recheck restores REST pagination.
      mocks.fetchVideoZaps
        .mockResolvedValueOnce({ status: 'unavailable' })
        .mockResolvedValueOnce({
          status: 'ok',
          data: [V9_NUTZAP],
          pagination: { next_cursor: 'z:recovered-page2', has_more: true },
        });
      mocks.nostrRelay = () => ({
        req: vi.fn(async function* () {
          yield ['EVENT', 'sub-1', V9_NUTZAP] as ['EVENT', string, typeof V9_NUTZAP];
          yield ['EOSE', 'sub-1'] as ['EOSE', string];
        }),
      });

      const recovered = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });
      await waitFor(() => expect(recovered.result.current.count).toBe(1));
      expect(recovered.result.current.hasMore).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(recovered.result.current.hasMore).toBe(true));
      expect(mocks.fetchVideoZaps).toHaveBeenCalledTimes(2);
      recovered.unmount();

      // Case 2: initial REST outage falls back to WS; 30s recheck applies authoritative denial.
      mocks.fetchVideoZaps.mockReset();
      mocks.fetchVideoZaps
        .mockResolvedValueOnce({ status: 'unavailable' })
        .mockResolvedValueOnce({ status: 'not_found' });

      const denied = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });
      await waitFor(() => expect(denied.result.current.count).toBe(1));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(denied.result.current.count).toBe(0));
      expect(denied.result.current.cashuTotalSats).toBe(0);
      expect(mocks.fetchVideoZaps).toHaveBeenCalledTimes(2);
      denied.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears previously loaded rows and stops pagination on an authoritative cursor denial (403 / Video not found)', async () => {
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockResolvedValueOnce({
        status: 'not_found',
      });
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.hasMore).toBe(true);

    act(() => result.current.loadMore());

    await waitFor(() => expect(result.current.count).toBe(0));
    expect(result.current.entries).toEqual([]);
    expect(result.current.cashuTotalSats).toBe(0);
    expect(result.current.lightningTotalSats).toBe(0);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.isLoadMoreError).toBe(false);
  });

  it('displays verified Lightning zaps immediately while Cashu mint DLEQ verification is stalled', async () => {
    const senderSk = generateSecretKey();
    const providerSk = generateSecretKey();
    const providerPk = getPublicKey(providerSk);

    const zapRequest = finalizeEvent({
      kind: 9734,
      created_at: 1765500200,
      content: 'Fast Lightning zap',
      tags: [
        ['p', NOSTR_PUBKEY],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['amount', '21000'],
      ],
    }, senderSk);
    const description = JSON.stringify(zapRequest);
    const descriptionHash = bytesToHex(sha256(new TextEncoder().encode(description)));
    const bolt11 = 'lnbc210n1stalledminttest';
    mocks.bolt11ByToken.set(bolt11, [
      { name: 'amount', value: '21000' },
      { name: 'description_hash', value: descriptionHash },
      { name: 'payment_hash', value: 'ab'.repeat(32) },
    ]);
    const lightningReceipt = finalizeEvent({
      kind: 9735,
      created_at: 1765500201,
      content: '',
      tags: [
        ['p', NOSTR_PUBKEY],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['bolt11', bolt11],
        ['description', description],
      ],
    }, providerSk);

    mocks.fetchVideoZaps.mockResolvedValueOnce({
      status: 'ok',
      data: [V9_NUTZAP, lightningReceipt],
      pagination: { next_cursor: null, has_more: false },
    });
    // Cashu mint verification hangs indefinitely, while Lightning provider is ready.
    const stalledVerifyDleq = vi.fn(() => new Promise<boolean>(() => {}));

    const { result } = renderHook(
      () => useVideoZaps(TARGET, {
        verifyDleq: stalledVerifyDleq,
        recipientLightningPubkey: providerPk,
      }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.entries[0].kind).toBe(9735);
    expect(result.current.lightningTotalSats).toBe(21);
    expect(result.current.cashuTotalSats).toBe(0);
    expect(result.current.isLoading).toBe(false);
    expect(stalledVerifyDleq).toHaveBeenCalledTimes(1);
  });

  it('preserves confirmed historical Lightning receipts while page 2 looks up a different Cashu revision', async () => {
    const rev1 = finalizeEvent({
      kind: 34236,
      created_at: 1765480000,
      content: 'Edit 1',
      tags: [['d', V9_VIDEO_D_TAG]],
    }, hexToBytes(NOSTR_PRIVKEY));
    const rev2 = finalizeEvent({
      kind: 34236,
      created_at: 1765490000,
      content: 'Edit 2',
      tags: [['d', V9_VIDEO_D_TAG]],
    }, hexToBytes(NOSTR_PRIVKEY));

    const senderSk = generateSecretKey();
    const providerSk = generateSecretKey();
    const providerPk = getPublicKey(providerSk);

    const zapRequest = finalizeEvent({
      kind: 9734,
      created_at: 1765480100,
      content: 'Rev 1 zap',
      tags: [
        ['p', NOSTR_PUBKEY],
        ['e', rev1.id],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['amount', '21000'],
      ],
    }, senderSk);
    const description = JSON.stringify(zapRequest);
    const descriptionHash = bytesToHex(sha256(new TextEncoder().encode(description)));
    const bolt11 = 'lnbc210n1rev1preserved';
    mocks.bolt11ByToken.set(bolt11, [
      { name: 'amount', value: '21000' },
      { name: 'description_hash', value: descriptionHash },
      { name: 'payment_hash', value: 'cd'.repeat(32) },
    ]);
    const rev1Lightning = finalizeEvent({
      kind: 9735,
      created_at: 1765480101,
      content: '',
      tags: [
        ['p', NOSTR_PUBKEY],
        ['e', rev1.id],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['bolt11', bolt11],
        ['description', description],
      ],
    }, providerSk);

    const rev2Cashu = finalizeEvent({
      kind: 9321,
      created_at: 1765490100,
      content: 'Rev 2 nutzap',
      tags: [
        ['proof', V6_PROOF_TAG],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', rev2.id],
        ['p', NOSTR_PUBKEY],
      ],
    }, senderSk);

    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [rev1Lightning],
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [rev2Cashu],
        pagination: { next_cursor: null, has_more: false },
      });

    let resolveRev2Lookup!: (events: unknown[]) => void;
    mocks.nostrQuery.mockImplementation((filters: Array<{ ids?: string[] }>) => {
      const requestedId = filters[0]?.ids?.[0];
      if (requestedId === rev1.id) return Promise.resolve([rev1]);
      if (requestedId === rev2.id) {
        return new Promise<unknown[]>((resolve) => {
          resolveRev2Lookup = resolve;
        });
      }
      return Promise.resolve([]);
    });

    const verifyDleq = vi.fn(async () => true);
    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq, recipientLightningPubkey: providerPk }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.entries[0].id).toBe(rev1Lightning.id);

    // Load page 2 with a pending revision lookup for rev2; rev1's verified
    // Lightning receipt must remain visible without disappearing.
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    expect(result.current.entries.map((entry) => entry.id)).toContain(rev1Lightning.id);
    expect(result.current.lightningTotalSats).toBe(21);
    expect(result.current.cashuTotalSats).toBe(0);

    // Once rev2 confirms, both receipts are visible.
    act(() => resolveRev2Lookup([rev2]));
    await waitFor(() => expect(result.current.count).toBe(2));
    expect(result.current.lightningTotalSats).toBe(21);
    expect(result.current.cashuTotalSats).toBe(8);
  });

  it('preserves verified page-1 Cashu rows on the same rail when page 2 confirms a new revision while page-2 DLEQ is still pending', async () => {
    const rev2 = finalizeEvent({
      kind: 34236,
      created_at: 1765490000,
      content: 'Earlier edit',
      tags: [['d', V9_VIDEO_D_TAG]],
    }, hexToBytes(NOSTR_PRIVKEY));

    const senderSk = generateSecretKey();
    const page2Proof = JSON.stringify({
      ...JSON.parse(V6_PROOF_TAG),
      amount: 16,
      secret: JSON.stringify(['P2PK', { nonce: 'same-rail-page2', data: `02${WALLET_XONLY_ODD}` }]),
    });
    const page2Cashu = finalizeEvent({
      kind: 9321,
      created_at: 1765490100,
      content: 'Page 2 rev2 nutzap',
      tags: [
        ['proof', page2Proof],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', rev2.id],
        ['p', NOSTR_PUBKEY],
      ],
    }, senderSk);

    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [page2Cashu],
        pagination: { next_cursor: null, has_more: false },
      });
    mocks.nostrQuery.mockResolvedValue([rev2]);

    let releasePage2Dleq!: (ok: boolean) => void;
    const verifyDleq = vi.fn((_mint: string, proofs: Array<{ secret: string }>) => {
      if (proofs.some((p) => p.secret.includes('same-rail-page2'))) {
        return new Promise<boolean>((resolve) => {
          releasePage2Dleq = resolve;
        });
      }
      return Promise.resolve(true);
    });

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.cashuTotalSats).toBe(8);
    expect(result.current.lightningTotalSats).toBe(0);

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    await waitFor(() => expect(mocks.nostrQuery).toHaveBeenCalled());

    // Even after rev2 confirms (expanding cashuConfirmedRevisionsKey) while page 2's
    // proof DLEQ check is still pending, page 1's verified Cashu row stays visible.
    expect(result.current.count).toBe(1);
    expect(result.current.entries[0].id).toBe(V9_NUTZAP.id);
    expect(result.current.cashuTotalSats).toBe(8);
    expect(result.current.lightningTotalSats).toBe(0);

    act(() => releasePage2Dleq(true));
    await waitFor(() => expect(result.current.count).toBe(2));
    expect(result.current.cashuTotalSats).toBe(24);
    expect(result.current.lightningTotalSats).toBe(0);
  });

  it('still checks and confirms valid historical revisions on page 2 even after 10 unconfirmable IDs on page 1', async () => {
    const validRev = finalizeEvent({
      kind: 34236,
      created_at: 1765490000,
      content: 'Earlier valid edit',
      tags: [['d', V9_VIDEO_D_TAG]],
    }, hexToBytes(NOSTR_PRIVKEY));

    const senderSk = generateSecretKey();
    const bogusPage1Events = Array.from({ length: 10 }, (_, idx) => {
      const bogusRevId = `${idx.toString(16).padStart(2, '0')}${'99'.repeat(31)}`;
      return finalizeEvent({
        kind: 9321,
        created_at: 1765495000 + idx,
        content: '',
        tags: [
          ['proof', V6_PROOF_TAG],
          ['unit', 'sat'],
          ['u', MINT_1],
          ['e', bogusRevId],
          ['p', NOSTR_PUBKEY],
        ],
      }, senderSk);
    });

    const validPage2Event = finalizeEvent({
      kind: 9321,
      created_at: 1765494000,
      content: '',
      tags: [
        ['proof', V6_PROOF_TAG],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', validRev.id],
        ['p', NOSTR_PUBKEY],
      ],
    }, senderSk);

    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: bogusPage1Events,
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [validPage2Event],
        pagination: { next_cursor: null, has_more: false },
      });

    mocks.nostrQuery.mockImplementation(async (filters?: Array<{ ids?: string[] }>) => {
      const requestedId = filters?.[0]?.ids?.[0];
      return requestedId === validRev.id ? [validRev] : [];
    });

    const verifyDleq = vi.fn(async () => true);
    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.hasMore).toBe(true));
    expect(result.current.count).toBe(0);

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.entries[0].id).toBe(validPage2Event.id);
    expect(result.current.cashuTotalSats).toBe(8);
  });

  it('retains already-verified Cashu rows when an older page receipt triggers a mint transport failure', async () => {
    const senderSk = generateSecretKey();
    const olderProof = JSON.stringify({
      ...JSON.parse(V6_PROOF_TAG),
      id: '00deadbeef999999',
      amount: 16,
      secret: JSON.stringify(['P2PK', { nonce: 'older-page-failing-keyset', data: `02${WALLET_XONLY_ODD}` }]),
    });
    const olderFailingNutzap = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at - 100,
      content: '',
      tags: [
        ['proof', olderProof],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, senderSk);

    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [olderFailingNutzap],
        pagination: { next_cursor: null, has_more: false },
      });

    const verifyDleq = vi.fn(async (_mint: string, proofs: Array<{ id: string }>) => {
      if (proofs.some((p) => p.id === '00deadbeef999999')) {
        throw new Error('keyset fetch timed out');
      }
      return true;
    });

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.cashuTotalSats).toBe(8);

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    await waitFor(() => expect(verifyDleq).toHaveBeenCalledTimes(2));

    // Page 1's verified 8-sat row must remain even after page 2's older receipt
    // trips a transport failure for the same mint during oldest-first verification.
    expect(result.current.count).toBe(1);
    expect(result.current.entries[0].id).toBe(V9_NUTZAP.id);
    expect(result.current.cashuTotalSats).toBe(8);
  });

  it('retries incomplete Cashu verification when the history reopens', async () => {
    mocks.fetchVideoZaps.mockResolvedValue({
      status: 'ok',
      data: [V9_NUTZAP],
      pagination: { next_cursor: null, has_more: false },
    });
    const verifyDleq = vi.fn()
      .mockRejectedValueOnce(new Error('Mint temporarily unavailable'))
      .mockResolvedValue(true);
    const { result, rerender } = renderHook(
      ({ enabled }) => useVideoZaps(TARGET, { enabled, verifyDleq }),
      { initialProps: { enabled: true }, wrapper: createWrapper() },
    );

    await waitFor(() => expect(verifyDleq).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.entries).toEqual([]);

    rerender({ enabled: false });
    rerender({ enabled: true });

    await waitFor(() => expect(result.current.cashuTotalSats).toBe(8));
  });

  it('retries a failed recipient routing lookup while the history stays open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.fetchVideoZaps.mockResolvedValue({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: null, has_more: false },
      });
      mocks.fetchVerifiedNutzapInfo
        .mockRejectedValueOnce(new Error('Relay read ended before EOSE'))
        .mockResolvedValue(parseNutzapInfo(V9_NUTZAP_INFO));
      const verifyDleq = vi.fn(async () => true);
      const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });

      await waitFor(() => expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.cashuTotalSats).toBe(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });

      await waitFor(() => expect(result.current.cashuTotalSats).toBe(8));
      expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries kind-10019 REST while open after an empty WebSocket fallback and stops polling once REST takes over or returns an authoritative miss', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.fetchVideoZaps.mockResolvedValue({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: null, has_more: false },
      });
      const verifyDleq = vi.fn(async () => true);

      // Case 1: REST unavailable + empty relay EOSE -> returns null with source 'ws';
      // 30s retry hits recovered REST and restores Cashu receipts, then stops polling.
      mocks.fetchVerifiedNutzapInfo
        .mockImplementationOnce(async (params: { onSource?: (s: 'rest' | 'ws') => void }) => {
          params.onSource?.('ws');
          return null;
        })
        .mockImplementationOnce(async (params: { onSource?: (s: 'rest' | 'ws') => void }) => {
          params.onSource?.('rest');
          return parseNutzapInfo(V9_NUTZAP_INFO);
        });

      const recovered = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });
      await waitFor(() => expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(recovered.result.current.isLoading).toBe(false));
      expect(recovered.result.current.cashuTotalSats).toBe(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await waitFor(() => expect(recovered.result.current.cashuTotalSats).toBe(8));
      expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(2);

      // Once REST responded, polling stops.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(2);
      recovered.unmount();

      // Case 2: Authoritative REST miss (source 'rest', null) stays terminal with zero retries.
      mocks.fetchVerifiedNutzapInfo.mockReset();
      mocks.fetchVerifiedNutzapInfo.mockImplementation(async (params: { onSource?: (s: 'rest' | 'ws') => void }) => {
        params.onSource?.('rest');
        return null;
      });
      const terminalMiss = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper: createWrapper() });
      await waitFor(() => expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(terminalMiss.result.current.isLoading).toBe(false));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(90_000);
      });
      expect(mocks.fetchVerifiedNutzapInfo).toHaveBeenCalledTimes(1);
      terminalMiss.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('createConcurrencyLimiter never exceeds the configured limit during slot handoff', async () => {
    const runLimited = createConcurrencyLimiter(4);
    const signal = new AbortController().signal;
    let active = 0;
    let maxActive = 0;
    const resolvers: Array<() => void> = [];

    const startTask = () => runLimited(signal, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      active -= 1;
    });

    const tasks = [startTask(), startTask(), startTask(), startTask(), startTask()];
    await Promise.resolve();
    expect(maxActive).toBe(4);
    expect(resolvers).toHaveLength(4);

    // Release one active slot while synchronously starting a 6th task before
    // the queued 5th task resumes: active count must stay <= 4.
    resolvers.shift()!();
    tasks.push(startTask());
    await Promise.resolve();
    await Promise.resolve();
    expect(maxActive).toBe(4);

    while (resolvers.length > 0) {
      resolvers.shift()!();
      await Promise.resolve();
      await Promise.resolve();
    }
    await Promise.all(tasks);
    expect(maxActive).toBe(4);
    expect(active).toBe(0);
  });

  it('preserves loaded REST pages and cursor when a background refresh hits a transient REST outage', async () => {
    const senderSk = generateSecretKey();
    const page2Proof = JSON.stringify({
      ...JSON.parse(V6_PROOF_TAG),
      amount: 16,
      secret: JSON.stringify(['P2PK', { nonce: 'refresh-preserve-page2', data: `02${WALLET_XONLY_ODD}` }]),
    });
    const page2Nutzap = finalizeEvent({
      kind: 9321,
      created_at: V9_NUTZAP.created_at - 50,
      content: '',
      tags: [
        ['proof', page2Proof],
        ['unit', 'sat'],
        ['u', MINT_1],
        ['e', V9_VIDEO_ID],
        ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
        ['p', NOSTR_PUBKEY],
      ],
    }, senderSk);

    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [page2Nutzap],
        pagination: { next_cursor: 'z:page3', has_more: true },
      })
      .mockResolvedValueOnce({ status: 'unavailable' });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper });

    await waitFor(() => expect(result.current.count).toBe(1));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.count).toBe(2));
    expect(result.current.cashuTotalSats).toBe(24);
    expect(result.current.hasMore).toBe(true);

    // Background refetch hits a transient REST outage: must preserve both loaded
    // REST pages and the cursor rather than falling back to an unpaginated WS page.
    await act(async () => {
      await client.refetchQueries({ queryKey: ['video-zaps', V9_VIDEO_ID] });
    });

    expect(mocks.nostrQuery).not.toHaveBeenCalled();
    expect(result.current.count).toBe(2);
    expect(result.current.cashuTotalSats).toBe(24);
    expect(result.current.hasMore).toBe(true);
  });

  it('lets a history refresh finish when the viewer asks for the next page', async () => {
    let finishRefresh!: (page: { status: 'not_found' }) => void;
    const refresh = new Promise<{ status: 'not_found' }>((resolve) => {
      finishRefresh = resolve;
    });
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: 'z:page2', has_more: true },
      })
      .mockReturnValueOnce(refresh);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const verifyDleq = vi.fn(async () => true);
    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper });
    await waitFor(() => expect(result.current.count).toBe(1));

    act(() => { void client.refetchQueries({ queryKey: ['video-zaps', V9_VIDEO_ID] }); });
    await waitFor(() => expect(mocks.fetchVideoZaps).toHaveBeenCalledTimes(2));
    act(() => result.current.loadMore());

    expect(mocks.fetchVideoZaps).toHaveBeenCalledTimes(2);
    await act(async () => finishRefresh({ status: 'not_found' }));
    await waitFor(() => expect(result.current.count).toBe(0));
    expect(result.current.hasMore).toBe(false);
  });

  it('preserves an authoritative REST denial through a transient refresh outage and clears it once REST succeeds', async () => {
    mocks.fetchVideoZaps
      .mockResolvedValueOnce({ status: 'not_found' })
      .mockResolvedValueOnce({ status: 'unavailable' })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [V9_NUTZAP],
        pagination: { next_cursor: null, has_more: false },
      });
    mocks.nostrQuery.mockResolvedValue([V9_NUTZAP]);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const verifyDleq = vi.fn(async () => true);

    const { result } = renderHook(() => useVideoZaps(TARGET, { verifyDleq }), { wrapper });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.count).toBe(0);
    expect(mocks.nostrQuery).not.toHaveBeenCalled();

    // Transient REST outage on refresh must retain the authoritative denial
    // and never fall back to WebSocket.
    await act(async () => {
      await client.refetchQueries({ queryKey: ['video-zaps', V9_VIDEO_ID] });
    });
    expect(result.current.count).toBe(0);
    expect(mocks.nostrQuery).not.toHaveBeenCalled();

    // Once REST succeeds again, the denial clears and verified rows appear.
    await act(async () => {
      await client.refetchQueries({ queryKey: ['video-zaps', V9_VIDEO_ID] });
    });
    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.cashuTotalSats).toBe(8);
    expect(mocks.nostrQuery).not.toHaveBeenCalled();
  });

  it('verifies all 11 historical video revisions represented on a single loaded page under the concurrency limit', async () => {
    const senderSk = generateSecretKey();
    const providerSk = generateSecretKey();
    const providerPk = getPublicKey(providerSk);

    const revisions = Array.from({ length: 11 }, (_, idx) => finalizeEvent({
      kind: 34236,
      created_at: 1765400000 + idx * 10,
      content: `Edit ${idx + 1}`,
      tags: [['d', V9_VIDEO_D_TAG]],
    }, hexToBytes(NOSTR_PRIVKEY)));

    const receipts = revisions.map((rev, idx) => {
      const zapRequest = finalizeEvent({
        kind: 9734,
        created_at: 1765450000 + idx * 10,
        content: `Zap ${idx + 1}`,
        tags: [
          ['p', NOSTR_PUBKEY],
          ['e', rev.id],
          ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
          ['amount', '1000'],
        ],
      }, senderSk);
      const description = JSON.stringify(zapRequest);
      const descriptionHash = bytesToHex(sha256(new TextEncoder().encode(description)));
      const bolt11 = `lnbc10n1rev11test${idx}`;
      mocks.bolt11ByToken.set(bolt11, [
        { name: 'amount', value: '1000' },
        { name: 'description_hash', value: descriptionHash },
        { name: 'payment_hash', value: `${idx.toString(16).padStart(2, '0')}${'ee'.repeat(31)}` },
      ]);
      return finalizeEvent({
        kind: 9735,
        created_at: 1765450001 + idx * 10,
        content: '',
        tags: [
          ['p', NOSTR_PUBKEY],
          ['e', rev.id],
          ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`],
          ['bolt11', bolt11],
          ['description', description],
        ],
      }, providerSk);
    });

    const revById = new Map(revisions.map((rev) => [rev.id, rev]));
    mocks.fetchVideoZaps.mockResolvedValueOnce({
      status: 'ok',
      data: receipts,
      pagination: { next_cursor: null, has_more: false },
    });
    mocks.nostrQuery.mockImplementation(async (filters?: Array<{ ids?: string[] }>) => {
      const requestedId = filters?.[0]?.ids?.[0];
      const found = requestedId ? revById.get(requestedId) : undefined;
      return found ? [found] : [];
    });

    const { result } = renderHook(
      () => useVideoZaps(TARGET, { verifyDleq: vi.fn(async () => false), recipientLightningPubkey: providerPk }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.count).toBe(11));
    expect(result.current.lightningTotalMsat).toBe(11000);
    expect(result.current.lightningTotalSats).toBe(11);
  });

  it('uses a structured recipient mint authorization key so removing sat support invalidates cached Cashu rows even with delimiter characters', async () => {
    const wrapper = createWrapper();
    mocks.fetchVideoZaps.mockResolvedValueOnce({
      status: 'ok',
      data: [V9_NUTZAP],
      pagination: { next_cursor: null, has_more: false },
    });
    const verifyDleq = vi.fn(async () => true);

    const satSupported: NutzapInfo = {
      mints: [{ url: MINT_1, normalized: MINT_1, units: ['sat', 'usd'] }],
      relays: ['wss://relay.divine.video'],
      lockPubkey: `02${WALLET_XONLY_ODD}`,
    };
    const satRemovedDelimiterCollision: NutzapInfo = {
      mints: [{ url: MINT_1, normalized: MINT_1, units: ['sat|usd'] }],
      relays: ['wss://relay.divine.video'],
      lockPubkey: `02${WALLET_XONLY_ODD}`,
    };

    const { result, rerender } = renderHook(
      ({ info }: { info: NutzapInfo }) => useVideoZaps(TARGET, { verifyDleq, recipientNutzapInfo: info }),
      { initialProps: { info: satSupported }, wrapper },
    );

    await waitFor(() => expect(result.current.count).toBe(1));
    expect(result.current.cashuTotalSats).toBe(8);
    expect(result.current.lightningTotalSats).toBe(0);

    rerender({ info: satRemovedDelimiterCollision });

    await waitFor(() => expect(result.current.count).toBe(0));
    expect(result.current.entries).toEqual([]);
    expect(result.current.cashuTotalSats).toBe(0);
    expect(result.current.lightningTotalSats).toBe(0);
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
    expect(result.current.cashuTotalSats).toBe(8);
    expect(result.current.lightningTotalSats).toBe(0);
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
