import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useCashuWallet } from '@/hooks/useCashuWallet';

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32),
  signer: {},
  nostr: {},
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
