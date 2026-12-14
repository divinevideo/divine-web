import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MINT_1, NOSTR_PUBKEY, V9_NUTZAP_INFO, WALLET_XONLY_ODD } from '@/lib/cashu/testVectors';
import { fetchVerifiedNutzapInfo, verifyNutzapInfoEvent } from './nutzapInfo';

const mocks = vi.hoisted(() => ({
  fetchUserNutzapInfo: vi.fn(),
  isFunnelcakeAvailable: vi.fn(() => true),
}));

vi.mock('@/lib/funnelcakeClient', () => ({
  fetchUserNutzapInfo: mocks.fetchUserNutzapInfo,
}));

vi.mock('@/lib/funnelcakeHealth', () => ({
  isFunnelcakeAvailable: mocks.isFunnelcakeAvailable,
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
  mocks.isFunnelcakeAvailable.mockReturnValue(true);
});

describe('verifyNutzapInfoEvent', () => {
  it('accepts a valid signed kind 10019 event for the expected pubkey', () => {
    const result = verifyNutzapInfoEvent(V9_NUTZAP_INFO, NOSTR_PUBKEY);
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.info?.mints[0].normalized).toBe(MINT_1);
      expect(result.info?.lockPubkey).toBe(`02${WALLET_XONLY_ODD}`);
    }
  });

  it('rejects wrong pubkey, invalid signature, and expired NIP-40 events', () => {
    expect(verifyNutzapInfoEvent(V9_NUTZAP_INFO, 'ff'.repeat(32))).toEqual({ valid: false });
    expect(verifyNutzapInfoEvent({ ...V9_NUTZAP_INFO, sig: '00'.repeat(64) }, NOSTR_PUBKEY)).toEqual({ valid: false });

    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const expired = signNutzapInfo(sk, [['expiration', '1700000000']]);
    expect(verifyNutzapInfoEvent(expired, pk, { nowSec: 1700000001 })).toEqual({ valid: false });
    expect(verifyNutzapInfoEvent(expired, pk, { nowSec: 1699999999 }).valid).toBe(true);
  });
});

describe('fetchVerifiedNutzapInfo', () => {
  it('returns verified REST kind 10019 without querying WebSocket', async () => {
    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'found', event: V9_NUTZAP_INFO });
    const nostr = { query: vi.fn(async () => []) };

    const info = await fetchVerifiedNutzapInfo({ apiUrl: API_URL, nostr, pubkey: NOSTR_PUBKEY });

    expect(info?.mints[0].normalized).toBe(MINT_1);
    expect(nostr.query).not.toHaveBeenCalled();
  });

  it('returns null on REST not_found without falling back to WebSocket', async () => {
    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'not_found' });
    const nostr = { query: vi.fn(async () => [V9_NUTZAP_INFO]) };

    const info = await fetchVerifiedNutzapInfo({ apiUrl: API_URL, nostr, pubkey: NOSTR_PUBKEY });

    expect(info).toBeNull();
    expect(nostr.query).not.toHaveBeenCalled();
  });

  it('falls back to WebSocket when REST is unavailable or circuit breaker is open', async () => {
    mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'unavailable' });
    const nostr = { query: vi.fn(async () => [V9_NUTZAP_INFO]) };

    const info = await fetchVerifiedNutzapInfo({ apiUrl: API_URL, nostr, pubkey: NOSTR_PUBKEY });

    expect(info?.mints[0].normalized).toBe(MINT_1);
    expect(nostr.query).toHaveBeenCalledTimes(1);

    mocks.isFunnelcakeAvailable.mockReturnValue(false);
    mocks.fetchUserNutzapInfo.mockClear();
    const info2 = await fetchVerifiedNutzapInfo({ apiUrl: API_URL, nostr, pubkey: NOSTR_PUBKEY });
    expect(info2?.mints[0].normalized).toBe(MINT_1);
    expect(mocks.fetchUserNutzapInfo).not.toHaveBeenCalled();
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
    mocks.isFunnelcakeAvailable.mockReturnValue(false);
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
});
