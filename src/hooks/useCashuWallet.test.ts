import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useCashuWallet } from '@/hooks/useCashuWallet';

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32),
  signer: {},
  nostr: {},
  walletDeps: [] as Array<{ locks?: unknown }>,
}));

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: mocks.nostr }) }));
vi.mock('@/config/wallet', () => ({
  getDefaultCashuMints: () => [],
  isCashuWalletEnabled: () => true,
  isNutzapSendEnabled: () => false,
}));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: mocks.pubkey }, signer: mocks.signer }),
}));
vi.mock('@/hooks/useProtectedMinorStatus', () => ({
  useProtectedMinorStatus: () => ({ isKnown: true, state: 'not_protected' }),
}));
vi.mock('@/lib/cashu/wallet', () => ({
  CashuWallet: class {
    constructor(deps: { locks?: unknown }) {
      mocks.walletDeps.push(deps);
    }
    private snapshot = { status: 'ready' };
    subscribe = () => () => {};
    getSnapshot = () => this.snapshot;
  },
}));
vi.mock('@/lib/cashu/mint', () => ({ createMintOps: vi.fn() }));
vi.mock('@/lib/cashu/walletStore', () => ({ createIndexedDbWalletStore: vi.fn() }));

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
  vi.unstubAllGlobals();
});
