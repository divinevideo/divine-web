import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetCashuWallets, useCashuWallet } from '@/hooks/useCashuWallet';

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32),
  method: 'nsec' as string,
  signer: {},
  nostr: {},
  lightningAddressApiUrl: null as string | null,
  createLightningAddressApi: vi.fn((_options: { baseUrl: string }) => ({})),
  walletDeps: [] as Array<{ locks?: unknown; lightningAddress?: unknown }>,
  syncLightningAddress: vi.fn(async () => 0),
  minor: { isKnown: true, state: 'not_protected' } as { isKnown: boolean; state: string },
}));

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: mocks.nostr }) }));
vi.mock('@/config/wallet', () => ({
  getDefaultCashuMints: () => [],
  getLightningAddressApiUrl: () => mocks.lightningAddressApiUrl,
  isCashuWalletEnabled: () => true,
  isNutzapSendEnabled: () => false,
}));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: mocks.pubkey, method: mocks.method }, signer: mocks.signer }),
}));
vi.mock('@/hooks/useProtectedMinorStatus', () => ({
  useProtectedMinorStatus: () => mocks.minor,
}));
vi.mock('@/lib/cashu/wallet', () => ({
  CashuWallet: class {
    constructor(deps: { locks?: unknown; lightningAddress?: unknown }) {
      mocks.walletDeps.push(deps);
    }
    private snapshot = { status: 'ready' };
    subscribe = () => () => {};
    getSnapshot = () => this.snapshot;
    load = async () => {};
    refresh = async () => {};
    claimNutzaps = async () => 0;
    syncLightningAddress = mocks.syncLightningAddress;
  },
}));
vi.mock('@/lib/cashu/lightningAddress', () => ({ createLightningAddressApi: mocks.createLightningAddressApi }));
vi.mock('@/lib/cashu/mint', () => ({ createMintOps: vi.fn() }));
vi.mock('@/lib/cashu/walletStore', () => ({ createIndexedDbWalletStore: vi.fn() }));

beforeEach(() => {
  resetCashuWallets();
  mocks.pubkey = 'aa'.repeat(32);
  mocks.method = 'nsec';
  mocks.lightningAddressApiUrl = null;
  mocks.walletDeps.length = 0;
  mocks.createLightningAddressApi.mockClear();
  mocks.syncLightningAddress.mockClear();
  mocks.minor = { isKnown: true, state: 'not_protected' };
});

// A test that stubs a global and then fails must not hand the stub to the tests after it.
afterEach(() => {
  vi.unstubAllGlobals();
});

it('never exposes the previous wallet while the next account loads', async () => {
  const { result, rerender } = renderHook(() => useCashuWallet());
  await waitFor(() => expect(result.current.wallet).not.toBeNull());
  const previousWallet = result.current.wallet;

  mocks.pubkey = 'bb'.repeat(32);
  rerender();
  expect(result.current.wallet).toBeNull();
  expect(result.current.snapshot.status).toBe('idle');

  await waitFor(() => expect(result.current.wallet).not.toBeNull());
  expect(result.current.wallet).not.toBe(previousWallet);
});

it('tells the wallet whether this browser can take wallet operations one at a time across tabs', async () => {
  // jsdom has no Web Locks, like a browser too old for them: the wallet must be told so, not left to assume.
  mocks.pubkey = 'cc'.repeat(32);
  mocks.walletDeps.length = 0;
  const { result, unmount } = renderHook(() => useCashuWallet());
  await waitFor(() => expect(result.current.wallet).not.toBeNull());
  expect(mocks.walletDeps.at(-1)).toHaveProperty('locks', null);
  unmount();

  const locks = { request: vi.fn() };
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks }));
  mocks.pubkey = 'dd'.repeat(32);
  const second = renderHook(() => useCashuWallet());
  await waitFor(() => expect(second.result.current.wallet).not.toBeNull());
  expect(mocks.walletDeps.at(-1)).toHaveProperty('locks', locks);
});

describe('Lightning address', () => {
  async function loadWallet() {
    const { result } = renderHook(() => useCashuWallet());
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    await result.current.load();
  }

  it('gives the wallet no Lightning address server unless one is configured', async () => {
    await loadWallet();

    expect(mocks.createLightningAddressApi).not.toHaveBeenCalled();
    expect(mocks.walletDeps[0].lightningAddress).toBeUndefined();
  });

  it('gives the wallet the configured server and syncs the address when the wallet loads', async () => {
    mocks.lightningAddressApiUrl = 'https://names.example';

    await loadWallet();

    expect(mocks.createLightningAddressApi.mock.calls[0][0]).toMatchObject({ baseUrl: 'https://names.example' });
    expect(mocks.walletDeps[0].lightningAddress).toBeDefined();
    expect(mocks.syncLightningAddress).toHaveBeenCalledTimes(1);
  });

  it.each(['extension', 'bunker'])('does not sync for a %s signer, which would ask the user to approve each request', async (method) => {
    mocks.lightningAddressApiUrl = 'https://names.example';
    mocks.method = method;

    await loadWallet();

    expect(mocks.syncLightningAddress).not.toHaveBeenCalled();
  });

  it.each([
    ['a protected minor', { isKnown: true, state: 'protected' }],
    ['an account whose minor status is not known yet', { isKnown: false, state: 'unknown' }],
  ])('registers nothing for %s, which gets no wallet', async (_label, minor) => {
    mocks.lightningAddressApiUrl = 'https://names.example';
    mocks.minor = minor;

    const { result } = renderHook(() => useCashuWallet({ autoLoad: true }));
    await result.current.load();
    // Give the effects a turn to load a wallet if they were going to.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(result.current.available).toBe(false);
    expect(result.current.wallet).toBeNull();
    expect(mocks.walletDeps).toHaveLength(0);
    expect(mocks.createLightningAddressApi).not.toHaveBeenCalled();
    expect(mocks.syncLightningAddress).not.toHaveBeenCalled();
  });
});
