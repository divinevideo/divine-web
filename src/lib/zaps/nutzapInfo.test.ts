import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MINT_1, NOSTR_PUBKEY, V9_NUTZAP_INFO, WALLET_XONLY_ODD } from '@/lib/cashu/testVectors';
import { fetchVerifiedNutzapInfo, isRegressedNutzapInfo, verifyNutzapInfoEvent } from './nutzapInfo';

const mocks = vi.hoisted(() => ({
  fetchUserNutzapInfo: vi.fn(),
}));

vi.mock('@/lib/funnelcakeClient', () => ({
  fetchUserNutzapInfo: mocks.fetchUserNutzapInfo,
}));

const API_URL = 'https://api.divine.video';

function signNutzapInfo(secretKey: Uint8Array, extraTags: string[][] = [], createdAt = 1765500000) {
  return finalizeEvent({
    kind: 10019,
    created_at: createdAt,
    content: '',
    tags: [
      ['relay', 'wss://relay.divine.video'],
      ['mint', MINT_1, 'sat'],
      ['pubkey', WALLET_XONLY_ODD],
      ...extraTags,
    ],
  }, secretKey);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('verifyNutzapInfoEvent', () => {
  it('accepts a valid signed kind 10019 event for the expected pubkey', () => {
    const result = verifyNutzapInfoEvent(V9_NUTZAP_INFO, NOSTR_PUBKEY);
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.info?.mints[0].normalized).toBe(MINT_1);
      expect(result.info?.lockPubkey).toBe(`02${WALLET_XONLY_ODD}`);
      expect(result.info?.eventId).toBe(V9_NUTZAP_INFO.id);
      expect(result.info?.createdAt).toBe(V9_NUTZAP_INFO.created_at);
    }
  });

  it('rejects wrong pubkey and invalid signature, and flags signed expired NIP-40 events as terminal', () => {
    expect(verifyNutzapInfoEvent(V9_NUTZAP_INFO, 'ff'.repeat(32))).toEqual({ valid: false, expired: false, expiresAt: null, info: null });
    expect(verifyNutzapInfoEvent({ ...V9_NUTZAP_INFO, sig: '00'.repeat(64) }, NOSTR_PUBKEY)).toEqual({ valid: false, expired: false, expiresAt: null, info: null });

    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const expired = signNutzapInfo(sk, [['expiration', '1700000000']]);
    expect(verifyNutzapInfoEvent(expired, pk, { nowSec: 1700000001 })).toMatchObject({
      valid: true,
      expired: true,
      expiresAt: 1700000000,
      info: null,
      historicalInfo: expect.objectContaining({
        eventId: expired.id,
        createdAt: expired.created_at,
        expiresAt: 1700000000,
      }),
    });
    expect(verifyNutzapInfoEvent(expired, pk, { nowSec: 1699999999 })).toMatchObject({
      valid: true,
      expired: false,
      expiresAt: 1700000000,
    });
  });
});

describe('isRegressedNutzapInfo', () => {
  it('enforces NIP-01 replaceable-event ordering and fails closed when revision metadata is dropped', () => {
    const revA = { createdAt: 100, eventId: 'aa'.repeat(32) };
    const revB = { createdAt: 200, eventId: 'bb'.repeat(32) };
    expect(isRegressedNutzapInfo(revA, revB)).toBe(true);
    expect(isRegressedNutzapInfo(revB, revA)).toBe(false);
    expect(isRegressedNutzapInfo(revB, revB)).toBe(false);

    // Equal created_at tie-breaker: lexicographically lower eventId wins per NIP-01.
    const tieWinner = { createdAt: 200, eventId: '11'.repeat(32) };
    const tieLoser = { createdAt: 200, eventId: '99'.repeat(32) };
    expect(isRegressedNutzapInfo(tieLoser, tieWinner)).toBe(true);
    expect(isRegressedNutzapInfo(tieWinner, tieLoser)).toBe(false);

    // Versioned baseline rejects unversioned candidate; unversioned baseline permits fixtures.
    expect(isRegressedNutzapInfo({}, revB)).toBe(true);
    expect(isRegressedNutzapInfo({ createdAt: 200 }, revB)).toBe(true);
    expect(isRegressedNutzapInfo(revA, {})).toBe(false);
  });
});

describe('fetchVerifiedNutzapInfo', () => {
  it('returns verified REST kind 10019 without querying WebSocket', async () => {
    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'found', event: V9_NUTZAP_INFO });
    const nostr = { query: vi.fn(async () => []) };

    const onOutcome = vi.fn();
    const info = await fetchVerifiedNutzapInfo({ apiUrl: API_URL, nostr, pubkey: NOSTR_PUBKEY, onOutcome });

    expect(info?.mints[0].normalized).toBe(MINT_1);
    expect(info?.eventId).toBe(V9_NUTZAP_INFO.id);
    expect(info?.createdAt).toBe(V9_NUTZAP_INFO.created_at);
    expect(onOutcome).toHaveBeenCalledWith({
      source: 'rest',
      kind: 'event',
      revision: { createdAt: V9_NUTZAP_INFO.created_at, eventId: V9_NUTZAP_INFO.id },
      active: true,
    });
    expect(nostr.query).not.toHaveBeenCalled();

    // onVerifiedRevision and onOutcome fire even for signed withdrawn/empty winners so callers
    // can reject lagging relay rollbacks to older active events.
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const withdrawn = finalizeEvent({ kind: 10019, created_at: 1765500500, content: '', tags: [] }, sk);
    mocks.fetchUserNutzapInfo.mockResolvedValueOnce({ status: 'found', event: withdrawn });
    const onVerifiedRevision = vi.fn();
    const onWithdrawnOutcome = vi.fn();
    const withdrawnInfo = await fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr,
      pubkey: pk,
      onVerifiedRevision,
      onOutcome: onWithdrawnOutcome,
    });
    expect(withdrawnInfo).toBeNull();
    expect(onVerifiedRevision).toHaveBeenCalledWith({
      createdAt: withdrawn.created_at,
      eventId: withdrawn.id,
    });
    expect(onWithdrawnOutcome).toHaveBeenCalledWith({
      source: 'rest',
      kind: 'event',
      revision: { createdAt: withdrawn.created_at, eventId: withdrawn.id },
      active: false,
    });
  });

  it('returns null on REST not_found without falling back to WebSocket and reports rest source', async () => {
    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'not_found' });
    const nostr = { query: vi.fn(async () => [V9_NUTZAP_INFO]) };
    const onSource = vi.fn();
    const onOutcome = vi.fn();

    const info = await fetchVerifiedNutzapInfo({ apiUrl: API_URL, nostr, pubkey: NOSTR_PUBKEY, onSource, onOutcome });

    expect(info).toBeNull();
    expect(nostr.query).not.toHaveBeenCalled();
    expect(onSource).toHaveBeenCalledWith('rest');
    expect(onOutcome).toHaveBeenCalledWith({ source: 'rest', kind: 'not_found' });
  });

  it('falls back to WebSocket when REST is unavailable and reports ws source even on an empty EOSE', async () => {
    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'unavailable' });
    const nostr = { query: vi.fn(async () => [V9_NUTZAP_INFO]) };
    const onSource = vi.fn();

    const info = await fetchVerifiedNutzapInfo({ apiUrl: API_URL, nostr, pubkey: NOSTR_PUBKEY, onSource });

    expect(info?.mints[0].normalized).toBe(MINT_1);
    expect(nostr.query).toHaveBeenCalledTimes(1);
    expect(onSource).toHaveBeenCalledWith('ws');

    const emptyRelay = {
      query: vi.fn(async () => []),
      relay: () => ({
        async *req() {
          yield ['EOSE', 'sub-empty'] as ['EOSE', string];
        },
      }),
    };
    const onEmptySource = vi.fn();
    const emptyInfo = await fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr: emptyRelay,
      pubkey: NOSTR_PUBKEY,
      onSource: onEmptySource,
    });
    expect(emptyInfo).toBeNull();
    expect(onEmptySource).toHaveBeenCalledWith('ws');
  });

  it('falls back to WebSocket when REST returns a forged signature', async () => {
    mocks.fetchUserNutzapInfo.mockResolvedValue({
      status: 'found',
      event: { ...V9_NUTZAP_INFO, sig: '00'.repeat(64) },
    });
    const nostr = { query: vi.fn(async () => [V9_NUTZAP_INFO]) };

    const info = await fetchVerifiedNutzapInfo({ apiUrl: API_URL, nostr, pubkey: NOSTR_PUBKEY });

    expect(info?.mints[0].normalized).toBe(MINT_1);
    expect(nostr.query).toHaveBeenCalledTimes(1);
  });

  it('selects the newest replaceable winner from WebSocket and does not resurrect an older revision if the newest is expired', async () => {
    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'unavailable' });
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const older = signNutzapInfo(sk, [], 1765500000);
    const newerExpired = signNutzapInfo(sk, [['expiration', '1765500050']], 1765500010);
    const nostr = { query: vi.fn(async () => [older, newerExpired]) };

    const info = await fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr,
      pubkey: pk,
      nowSec: 1765500100,
    });

    expect(info).toBeNull();
  });

  it('throws when requireComplete is true and a relay stream yields an event then ends before EOSE', async () => {
    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'unavailable' });
    const incompleteNostr = {
      query: vi.fn(async () => [V9_NUTZAP_INFO]),
      relay: () => ({
        async *req() {
          yield ['EVENT', 'sub-1', V9_NUTZAP_INFO] as ['EVENT', string, typeof V9_NUTZAP_INFO];
          yield ['CLOSED', 'sub-1', 'timeout'] as ['CLOSED', string, string];
        },
      }),
    };

    await expect(fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr: incompleteNostr,
      pubkey: NOSTR_PUBKEY,
      requireComplete: true,
    })).rejects.toThrow('before sending all stored events');

    const completeNostr = {
      query: vi.fn(async () => []),
      relay: () => ({
        async *req() {
          yield ['EVENT', 'sub-1', V9_NUTZAP_INFO] as ['EVENT', string, typeof V9_NUTZAP_INFO];
          yield ['EOSE', 'sub-1'] as ['EOSE', string];
        },
      }),
    };

    const complete = await fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr: completeNostr,
      pubkey: NOSTR_PUBKEY,
      requireComplete: true,
    });
    expect(complete?.mints[0].normalized).toBe(MINT_1);
  });

  it('treats an authentically signed expired REST winner as terminal and does not fall back to an older relay revision', async () => {
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const olderActive = signNutzapInfo(sk, [], 1765500000);
    const newerExpired = signNutzapInfo(sk, [['expiration', '1765500050']], 1765500010);

    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'found', event: newerExpired });
    const relayReq = vi.fn(async function* () {
      yield ['EVENT', 'sub-1', olderActive] as ['EVENT', string, typeof olderActive];
      yield ['EOSE', 'sub-1'] as ['EOSE', string];
    });
    const nostr = {
      query: vi.fn(async () => [olderActive]),
      relay: () => ({ req: relayReq }),
    };

    const info = await fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr,
      pubkey: pk,
      nowSec: 1765500100,
      requireComplete: true,
    });

    expect(info).toBeNull();
    expect(relayReq).not.toHaveBeenCalled();
    expect(nostr.query).not.toHaveBeenCalled();
  });

  it('fails closed when Funnelcake returns 404 Event not found for an expired or deleted 10019, and supports observer expiresAt only when a relay fallback returns a signed expired event', async () => {
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const expiredWinner = signNutzapInfo(sk, [['expiration', '1765500050']], 1765500010);

    // Actual Funnelcake contract: GET /api/users/{pubkey}/events/10019 returns
    // 404 Event not found for deleted or NIP-40 expired events.
    mocks.fetchUserNutzapInfo.mockResolvedValueOnce({ status: 'not_found' });
    const relayReq = vi.fn(async function* () {
      yield ['EVENT', 'sub-1', expiredWinner] as ['EVENT', string, typeof expiredWinner];
      yield ['EOSE', 'sub-1'] as ['EOSE', string];
    });
    const nostr = {
      query: vi.fn(async () => [expiredWinner]),
      relay: () => ({ req: relayReq }),
    };

    const funnelcakeExpired = await fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr,
      pubkey: pk,
      nowSec: 1765500100,
      includeExpired: true,
    });
    expect(funnelcakeExpired).toBeNull();
    expect(relayReq).not.toHaveBeenCalled();

    // If REST is unavailable and a relay fallback still returns the signed expired event,
    // send mode returns null while observer mode retains expiresAt for pre-expiry receipts.
    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'unavailable' });
    expect(await fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr,
      pubkey: pk,
      nowSec: 1765500100,
      requireComplete: true,
    })).toBeNull();

    const relayHistorical = await fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr,
      pubkey: pk,
      nowSec: 1765500100,
      includeExpired: true,
    });
    expect(relayHistorical?.expiresAt).toBe(1765500050);
    expect(relayHistorical?.mints[0].normalized).toBe(MINT_1);
  });

  it('aborts a stalled REST request early so the EOSE relay fallback still receives a live signal', async () => {
    mocks.fetchUserNutzapInfo.mockImplementation(
      (_apiUrl: string, _pubkey: string, restSignal?: AbortSignal) => new Promise((resolve) => {
        if (restSignal?.aborted) {
          resolve({ status: 'unavailable' });
          return;
        }
        restSignal?.addEventListener('abort', () => resolve({ status: 'unavailable' }), { once: true });
      }),
    );

    let sawLiveWsSignal = false;
    const nostr = {
      query: vi.fn(async () => []),
      relay: () => ({
        async *req(_filters: unknown, options?: { signal?: AbortSignal }) {
          sawLiveWsSignal = Boolean(options?.signal && !options.signal.aborted);
          yield ['EVENT', 'sub-1', V9_NUTZAP_INFO] as ['EVENT', string, typeof V9_NUTZAP_INFO];
          yield ['EOSE', 'sub-1'] as ['EOSE', string];
        },
      }),
    };

    const outerSignal = AbortSignal.timeout(3000);
    const info = await fetchVerifiedNutzapInfo({
      apiUrl: API_URL,
      nostr,
      pubkey: NOSTR_PUBKEY,
      signal: outerSignal,
      restTimeoutMs: 30,
      requireComplete: true,
    });

    expect(outerSignal.aborted).toBe(false);
    expect(sawLiveWsSignal).toBe(true);
    expect(info?.mints[0].normalized).toBe(MINT_1);
    expect(mocks.fetchUserNutzapInfo).toHaveBeenCalledWith(
      API_URL,
      NOSTR_PUBKEY,
      expect.any(AbortSignal),
      { recordHealth: false },
    );
  });

  it('leaves the shared Funnelcake circuit breaker healthy for unrelated REST reads across repeated slow or failing kind-10019 fallbacks', async () => {
    vi.resetModules();
    vi.doUnmock('@/lib/funnelcakeClient');

    const { fetchVerifiedNutzapInfo: realFetchVerifiedNutzapInfo } = await import('./nutzapInfo');
    const { fetchEventById } = await import('@/lib/funnelcakeClient');
    const {
      getFunnelcakeStatus,
      isFunnelcakeAvailable,
      recordFunnelcakeFailure,
      resetFunnelcakeCircuit,
    } = await import('@/lib/funnelcakeHealth');

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    resetFunnelcakeCircuit(API_URL);

    try {
      // Simulate 3 slow kind-10019 lookups (exceeding the zap early-fallback budget)
      // plus a 503 on the kind-10019 route — more than the 3-failure shared breaker threshold.
      let callCount = 0;
      fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        if (url.includes('/events/10019')) {
          callCount += 1;
          if (callCount <= 3) {
            return new Promise((_resolve, reject) => {
              const signal = init?.signal;
              if (signal?.aborted) {
                reject(signal.reason);
                return;
              }
              signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
          }
          return Promise.resolve({ ok: false, status: 503 } as Response);
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => V9_NUTZAP_INFO,
        } as Response);
      });

      const nostr = {
        query: vi.fn(async () => []),
        relay: () => ({
          async *req() {
            yield ['EVENT', 'sub-1', V9_NUTZAP_INFO] as ['EVENT', string, typeof V9_NUTZAP_INFO];
            yield ['EOSE', 'sub-1'] as ['EOSE', string];
          },
        }),
      };

      for (let i = 0; i < 4; i += 1) {
        const info = await realFetchVerifiedNutzapInfo({
          apiUrl: API_URL,
          nostr,
          pubkey: NOSTR_PUBKEY,
          restTimeoutMs: 25,
          requireComplete: true,
        });
        expect(info?.mints[0].normalized).toBe(MINT_1);
      }

      // Shared Funnelcake host breaker must stay closed so core feeds and other REST reads keep working.
      expect(getFunnelcakeStatus(API_URL).errorCount).toBe(0);
      expect(isFunnelcakeAvailable(API_URL)).toBe(true);
      const unrelatedEvent = await fetchEventById(API_URL, V9_NUTZAP_INFO.id);
      expect(unrelatedEvent?.id).toBe(V9_NUTZAP_INFO.id);

      // Even when an unrelated core feed trips the shared breaker, kind-10019 still
      // attempts REST with no-store and honors a terminal 404 withdrawal instead of
      // falling back to a lagging relay's older signed routing.
      for (let i = 0; i < 3; i += 1) {
        recordFunnelcakeFailure(API_URL, 'unrelated feed outage');
      }
      expect(isFunnelcakeAvailable(API_URL)).toBe(false);
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Event not found' }),
      } as Response);
      const relayReq = vi.fn(async function* () {
        yield ['EVENT', 'sub-1', V9_NUTZAP_INFO] as ['EVENT', string, typeof V9_NUTZAP_INFO];
        yield ['EOSE', 'sub-1'] as ['EOSE', string];
      });
      const withdrawn = await realFetchVerifiedNutzapInfo({
        apiUrl: API_URL,
        nostr: { query: vi.fn(async () => [V9_NUTZAP_INFO]), relay: () => ({ req: relayReq }) },
        pubkey: NOSTR_PUBKEY,
        requireComplete: true,
      });
      expect(withdrawn).toBeNull();
      expect(relayReq).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      resetFunnelcakeCircuit(API_URL);
      vi.doMock('@/lib/funnelcakeClient', () => ({
        fetchUserNutzapInfo: mocks.fetchUserNutzapInfo,
      }));
    }
  });
});
