import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrSigner } from '@nostrify/nostrify';
import { useLayoutEffect } from 'react';

import { resetCashuWallets, useCashuWallet } from '@/hooks/useCashuWallet';
import { onLightningRegistrationSettled } from '@/lib/cashu/lightningRegistrationSignal';

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32) as string | undefined,
  hosted: false,
  authPending: false,
  method: 'nsec' as string,
  signer: {},
  nostr: {},
  lightningAddressApiUrl: null as string | null,
  createLightningAddressApi: vi.fn((_options: { baseUrl: string }) => ({})),
  walletDeps: [] as Array<{ locks?: unknown; lightningAddress?: unknown; autoCreate?: boolean }>,
  syncLightningAddress: vi.fn(async (_options?: { afterCurrent?: boolean }) => 0),
  minor: { isKnown: true, state: 'not_protected' } as { isKnown: boolean; state: string },
  enforcement: 'clear' as 'clear' | 'enforced' | 'unknown',
  enforcementFailed: false,
  confirm: vi.fn(async (): Promise<'clear' | 'enforced' | 'unknown'> => 'clear'),
  claims: 0,
  walletLoads: 0,
  walletResumes: 0,
  walletStatus: 'ready' as string,
  walletLoad: null as null | (() => Promise<void>),
  failWalletCode: false,
  enforcementEnabled: [] as boolean[],
  walletDeps2: [] as Array<{
    signer?: NostrSigner;
    paused?: () => boolean;
    released?: () => boolean;
    lightningSyncAllowed?: () => boolean;
    lightningRegistrationSettled?: () => void;
    blockedSenders?: () => Promise<ReadonlySet<string>>;
  }>,
  loadBlockedSenders: vi.fn(async (_deps: { pubkey: string; relayUrl: string }) => new Set<string>(['11'.repeat(32)])),
}));

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: mocks.nostr }) }));
vi.mock('@/config/wallet', () => ({
  getDefaultCashuMints: () => [],
  getLightningAddressApiUrl: () => mocks.lightningAddressApiUrl,
  isCashuWalletEnabled: () => true,
  isNutzapSendEnabled: () => false,
}));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: mocks.pubkey ? { pubkey: mocks.pubkey, method: mocks.method } : undefined,
    signer: mocks.signer,
    isHostedAccount: mocks.hosted,
    isAuthPending: mocks.authPending,
  }),
}));
vi.mock('@/hooks/useProtectedMinorStatus', () => ({
  useProtectedMinorStatus: () => mocks.minor,
}));
vi.mock('@/hooks/useAccountEnforcement', () => ({
  useAccountEnforcement: (options: { enabled?: boolean } = {}) => {
    mocks.enforcementEnabled.push(options.enabled ?? true);
    return { state: mocks.enforcement, failed: mocks.enforcementFailed, confirm: mocks.confirm };
  },
}));
vi.mock('@/lib/cashu/wallet', () => ({
  CashuWallet: class {
    constructor(deps: { locks?: unknown; lightningAddress?: unknown; paused?: () => boolean; autoCreate?: boolean }) {
      mocks.walletDeps.push(deps);
      mocks.walletDeps2.push(deps);
    }
    constructorCheck = (() => {
      if (mocks.failWalletCode) throw new Error('Wallet code failed to load');
    })();
    // useSyncExternalStore requires a stable reference until the value changes.
    private cachedSnapshot = { status: mocks.walletStatus };
    private get snapshot() {
      if (this.cachedSnapshot.status !== mocks.walletStatus) {
        this.cachedSnapshot = { status: mocks.walletStatus };
      }
      return this.cachedSnapshot;
    }
    subscribe = () => () => {};
    getSnapshot = () => this.snapshot;
    load = async () => {
      mocks.walletLoads += 1;
      await mocks.walletLoad?.();
    };
    resume = async () => {
      mocks.walletResumes += 1;
    };
    refresh = async () => {};
    claimNutzaps = async () => {
      mocks.claims += 1;
      return 0;
    };
    syncLightningAddress = mocks.syncLightningAddress;
  },
}));
vi.mock('@/lib/cashu/lightningAddress', () => ({ createLightningAddressApi: mocks.createLightningAddressApi }));
vi.mock('@/lib/cashu/mint', () => ({ createMintOps: vi.fn() }));
vi.mock('@/lib/zaps/blockedSenders', () => ({
  loadBlockedSenders: (deps: { pubkey: string; relayUrl: string }) => mocks.loadBlockedSenders(deps),
  rememberedMuteListOf: (pubkey: string) => ({ forPubkey: pubkey }),
}));
vi.mock('@/lib/cashu/walletStore', () => ({ createIndexedDbWalletStore: vi.fn() }));

beforeEach(() => {
  resetCashuWallets();
  mocks.pubkey = 'aa'.repeat(32);
  mocks.hosted = false;
  mocks.authPending = false;
  mocks.method = 'nsec';
  mocks.signer = {};
  mocks.lightningAddressApiUrl = null;
  mocks.walletDeps.length = 0;
  mocks.createLightningAddressApi.mockClear();
  mocks.syncLightningAddress.mockReset();
  mocks.minor = { isKnown: true, state: 'not_protected' };
  mocks.enforcement = 'clear';
  mocks.enforcementFailed = false;
  mocks.confirm.mockReset();
  mocks.confirm.mockImplementation(async () => mocks.enforcement);
  mocks.claims = 0;
  mocks.walletLoads = 0;
  mocks.walletResumes = 0;
  mocks.walletStatus = 'ready';
  mocks.walletLoad = null;
  mocks.failWalletCode = false;
  mocks.enforcementEnabled.length = 0;
  mocks.walletDeps2.length = 0;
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

  it('queues registration again when a hosted wallet resumes during quote collection', async () => {
    mocks.hosted = true;
    mocks.lightningAddressApiUrl = 'https://names.example';
    let finishQuoteCollection = () => {};
    const collectingQuotes = new Promise<number>((resolve) => {
      finishQuoteCollection = () => resolve(0);
    });
    const registerAgain = vi.fn();
    mocks.syncLightningAddress.mockImplementation((options) => options?.afterCurrent
      ? collectingQuotes.then(() => {
        registerAgain();
        return 0;
      })
      : collectingQuotes);

    const { result, rerender } = renderHook(() => useCashuWallet({ autoLoad: true }));
    await waitFor(() => expect(mocks.syncLightningAddress).toHaveBeenCalledTimes(1));
    const wallet = result.current.wallet;

    mocks.minor = { isKnown: true, state: 'protected' };
    rerender();
    expect(result.current.wallet).toBeNull();
    expect(mocks.syncLightningAddress).toHaveBeenCalledTimes(1);

    mocks.minor = { isKnown: true, state: 'not_protected' };
    rerender();
    await waitFor(() => expect(result.current.wallet).toBe(wallet));
    expect(registerAgain).not.toHaveBeenCalled();

    finishQuoteCollection();
    await waitFor(() => expect(registerAgain).toHaveBeenCalledTimes(1));
  });

  it.each(['extension', 'bunker'])('does not sync for a %s signer, which would ask the user to approve each request', async (method) => {
    mocks.lightningAddressApiUrl = 'https://names.example';
    mocks.method = method;

    await loadWallet();

    expect(mocks.syncLightningAddress).not.toHaveBeenCalled();
  });

  it('keeps an in-flight Lightning sync from switching to a prompting signer', async () => {
    mocks.hosted = true;
    mocks.lightningAddressApiUrl = 'https://names.example';
    const hostedDecrypt = vi.fn(async () => 'wallet');
    mocks.signer = { nip44: { decrypt: hostedDecrypt } };
    const { result, rerender } = renderHook(() => useCashuWallet({ autoLoad: true }));
    await waitFor(() => expect(mocks.syncLightningAddress).toHaveBeenCalledTimes(1));
    const wallet = result.current.wallet;
    const [deps] = mocks.walletDeps2;
    expect(deps.lightningSyncAllowed?.()).toBe(true);

    mocks.hosted = false;
    mocks.method = 'extension';
    const extensionDecrypt = vi.fn(async () => 'wallet');
    mocks.signer = { nip44: { decrypt: extensionDecrypt } };
    rerender();

    expect(result.current.wallet).toBeNull();
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    expect(result.current.wallet).not.toBe(wallet);
    expect(deps.released?.()).toBe(true);
    expect(deps.lightningSyncAllowed?.()).toBe(false);
    await deps.signer?.nip44?.decrypt(mocks.pubkey!, 'ciphertext');
    expect(hostedDecrypt).toHaveBeenCalledTimes(1);
    expect(extensionDecrypt).not.toHaveBeenCalled();
  });

  it.each(['hosted', 'extension', 'other hosted account'])('waits for an eligible wallet before restoring (%s)', async (next) => {
    mocks.hosted = true;
    mocks.lightningAddressApiUrl = 'https://names.example';
    mocks.enforcement = 'unknown';
    const pubkey = mocks.pubkey!;
    const { result, rerender } = renderHook(() => useCashuWallet());
    act(() => result.current.recoverLightningAddress(pubkey));
    expect(result.current.wallet).toBeNull();
    expect(mocks.syncLightningAddress).not.toHaveBeenCalled();

    mocks.pubkey = undefined;
    mocks.authPending = true;
    rerender();
    mocks.pubkey = next === 'other hosted account' ? 'bb'.repeat(32) : pubkey;
    mocks.authPending = false;
    mocks.enforcement = 'clear';
    mocks.hosted = next !== 'extension';
    mocks.method = next === 'extension' ? 'extension' : 'nsec';
    rerender();

    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    if (next === 'hosted') expect(mocks.syncLightningAddress).toHaveBeenCalledWith({ afterCurrent: true });
    else expect(mocks.syncLightningAddress).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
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

describe('an account that may not send or receive', () => {
  it.each(['enforced', 'unknown'] as const)('gets no wallet while its standing is %s', async (enforcement) => {
    mocks.enforcement = enforcement;
    const { result } = renderHook(() => useCashuWallet({ autoLoad: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.available).toBe(false);
    expect(result.current.wallet).toBeNull();
    expect(mocks.walletDeps).toHaveLength(0);
    // Only a confirmed restriction withdraws the receive record; "could not check" does not.
    expect(result.current.restricted).toBe(enforcement === 'enforced');
    expect(await result.current.confirmStanding()).toBe(enforcement === 'enforced' ? 'restricted' : 'unknown');
  });

  it('counts a protected minor as restricted, and an unknown minor status as neither', async () => {
    mocks.minor = { isKnown: true, state: 'protected' };
    const minor = renderHook(() => useCashuWallet());
    expect(minor.result.current).toMatchObject({ available: false, restricted: true });
    expect(await minor.result.current.confirmStanding()).toBe('restricted');
    minor.unmount();

    mocks.minor = { isKnown: false, state: 'unknown' };
    const unknown = renderHook(() => useCashuWallet());
    expect(unknown.result.current).toMatchObject({ available: false, restricted: false });
    expect(await unknown.result.current.confirmStanding()).toBe('unknown');
  });

  it('pauses a wallet that is already open the moment the account is restricted, and resumes it when that is lifted', async () => {
    const { result, rerender } = renderHook(() => useCashuWallet());
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    const [deps] = mocks.walletDeps2;
    expect(deps.paused!()).toBe(false);

    mocks.enforcement = 'enforced';
    rerender();
    expect(result.current.wallet).toBeNull();
    expect(deps.paused!()).toBe(true);

    mocks.enforcement = 'clear';
    rerender();
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    expect(deps.paused!()).toBe(false);
    // The wallet stayed loaded through the pause, so it is told to put its receive record back.
    await waitFor(() => expect(mocks.walletResumes).toBe(1));
    expect(mocks.walletDeps2).toHaveLength(1);
  });

  it('does not tell a wallet to resume that was never paused', async () => {
    const { result, rerender } = renderHook(() => useCashuWallet());
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    rerender();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.walletResumes).toBe(0);
  });

  it.each(['extension', 'bunker'])('does not check a %s account\'s standing until the person opens something that uses the wallet', (method) => {
    mocks.method = method;
    mocks.enforcement = 'unknown';
    const idle = renderHook(() => useCashuWallet({ autoLoad: true }));
    expect(mocks.enforcementEnabled.every((enabled) => enabled === false)).toBe(true);
    expect(idle.result.current.restricted).toBe(false);
    idle.unmount();

    mocks.enforcementEnabled.length = 0;
    renderHook(() => useCashuWallet({ active: true }));
    expect(mocks.enforcementEnabled.every((enabled) => enabled === true)).toBe(true);
  });

  it('checks the standing of an account whose signer does not prompt as soon as it is signed in, from the app root', () => {
    renderHook(() => useCashuWallet({ autoLoad: true }));
    expect(mocks.enforcementEnabled.every((enabled) => enabled === true)).toBe(true);
  });

  it('only reads the standing from anywhere else, so components that come and go sign nothing', () => {
    renderHook(() => useCashuWallet());
    renderHook(() => useCashuWallet({ active: false }));
    expect(mocks.enforcementEnabled.length).toBeGreaterThan(0);
    expect(mocks.enforcementEnabled.every((enabled) => enabled === false)).toBe(true);
  });

  it('says the check failed only when it did, and not for a restriction or a check still to come', () => {
    mocks.enforcement = 'unknown';
    const waiting = renderHook(() => useCashuWallet());
    expect(waiting.result.current.checkFailed).toBe(false);
    waiting.unmount();

    mocks.enforcementFailed = true;
    const failed = renderHook(() => useCashuWallet());
    expect(failed.result.current).toMatchObject({ checkFailed: true, available: false, restricted: false });
    failed.unmount();

    // A restriction confirmed earlier stands through a failed check; that is a restriction, not a failed check.
    mocks.enforcement = 'enforced';
    const restricted = renderHook(() => useCashuWallet());
    expect(restricted.result.current).toMatchObject({ checkFailed: false, restricted: true });
  });

  it('opens the wallet as it is now, loaded, for code that has waited on something since it rendered', async () => {
    // Rendered while the standing was unknown: no wallet then.
    mocks.enforcement = 'unknown';
    const { result } = renderHook(() => useCashuWallet());
    expect(result.current.wallet).toBeNull();

    mocks.enforcement = 'clear';
    mocks.walletStatus = 'idle';
    const opened = await result.current.openWallet();
    expect(opened).not.toBeNull();
    expect(mocks.walletLoads).toBe(1);
  });

  it.each(['ready', 'needs-mint', 'error', 'unavailable'])('does not look for the wallet again when opening one already found %s', async (status) => {
    // Looking is several relay reads, and a zap paid some other way waits on this.
    mocks.walletStatus = status;
    const { result } = renderHook(() => useCashuWallet());
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    mocks.walletLoads = 0;

    expect(await result.current.openWallet()).not.toBeNull();
    expect(await result.current.openWallet()).not.toBeNull();
    expect(mocks.walletLoads).toBe(0);
  });

  it('does not keep a caller waiting on a first load that is slow, and hands over the wallet as it is', async () => {
    vi.useFakeTimers();
    try {
      mocks.walletStatus = 'loading';
      mocks.walletLoad = () => new Promise(() => {}); // a relay or signer that never answers
      const { result } = renderHook(() => useCashuWallet());
      let opened: unknown = 'waiting';
      void result.current.openWallet().then((value) => {
        opened = value;
      });
      await vi.advanceTimersByTimeAsync(3_900);
      expect(opened).toBe('waiting');
      await vi.advanceTimersByTimeAsync(200);
      expect(opened).not.toBe('waiting');
      expect(opened).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers with no wallet, without throwing, when the wallet cannot be opened', async () => {
    mocks.failWalletCode = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useCashuWallet());
    await expect(result.current.openWallet()).resolves.toBeNull();
  });

  it.each(['enforced', 'unknown'] as const)('opens no wallet while the standing is %s', async (enforcement) => {
    mocks.enforcement = enforcement;
    const { result } = renderHook(() => useCashuWallet());
    expect(await result.current.openWallet()).toBeNull();
    expect(mocks.walletDeps).toHaveLength(0);
  });

  it('opens no wallet, and leaves it paused, for an account marked as a minor while its standing was being checked', async () => {
    const committedPause = vi.fn();
    const { result, rerender } = renderHook(() => {
      const cashu = useCashuWallet();
      useLayoutEffect(() => committedPause(mocks.walletDeps2[0]?.paused?.()), [cashu.restricted]);
      return cashu;
    });
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    const [deps] = mocks.walletDeps2;
    // The standing check is still on its way when the mark arrives.
    let answer = (_state: 'clear') => {};
    mocks.confirm.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const opening = result.current.openWallet();

    mocks.minor = { isKnown: true, state: 'protected' };
    rerender();
    expect(committedPause).toHaveBeenLastCalledWith(true);
    expect(deps.paused!()).toBe(true);
    answer('clear');

    expect(await opening).toBe('account-changed');
    expect(deps.paused!()).toBe(true);
  });

  it.each(['a minor mark', 'an account switch'])('does not reopen a wallet after the caller unmounts during %s', async (change) => {
    const root = renderHook(() => useCashuWallet({ autoLoad: true }));
    await waitFor(() => expect(root.result.current.wallet).not.toBeNull());
    const caller = renderHook(() => useCashuWallet());
    await waitFor(() => expect(caller.result.current.wallet).not.toBeNull());
    let answer = (_state: 'clear') => {};
    mocks.confirm.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const opening = caller.result.current.openWallet();
    caller.unmount();

    const [previous] = mocks.walletDeps2;
    if (change === 'a minor mark') {
      mocks.minor = { isKnown: true, state: 'protected' };
      root.rerender();
      expect(previous.paused?.()).toBe(true);
    } else {
      mocks.pubkey = 'bb'.repeat(32);
      root.rerender();
      await waitFor(() => expect(root.result.current.wallet).not.toBeNull());
    }
    answer('clear');

    await expect(opening).resolves.toBe('account-changed');
    if (change === 'a minor mark') {
      expect(previous.paused?.()).toBe(true);
    } else {
      expect(mocks.walletDeps2).toHaveLength(2);
      expect(mocks.walletDeps2[1].released?.()).toBe(false);
    }
  });

  it('does not reopen the previous account after it switches during a standing check', async () => {
    const { result, rerender } = renderHook(() => useCashuWallet());
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    let answer = (_state: 'clear') => {};
    mocks.confirm.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const opening = result.current.openWallet();

    mocks.pubkey = 'bb'.repeat(32);
    rerender();
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    answer('clear');

    expect(await opening).toBe('account-changed');
  });

  it('does not reopen the wallet for a signer that was replaced during a standing check', async () => {
    const { result, rerender } = renderHook(() => useCashuWallet());
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    let answer = (_state: 'clear') => {};
    mocks.confirm.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const opening = result.current.openWallet();

    // The session was renewed: same account, new signer. Opening with the old
    // one would hand the wallet a signer that is no longer the current one.
    mocks.signer = {};
    rerender();
    answer('clear');

    expect(await opening).toBe('account-changed');
  });

  it('keeps the wallet paused when the minor verdict becomes unknown during a standing check', async () => {
    const { result, rerender } = renderHook(() => useCashuWallet());
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    const [deps] = mocks.walletDeps2;
    let answer = (_state: 'clear') => {};
    mocks.confirm.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const opening = result.current.openWallet();

    mocks.minor = { isKnown: false, state: 'unknown' };
    rerender();
    expect(deps.paused!()).toBe(true);
    answer('clear');

    expect(await opening).toBe('account-changed');
    expect(deps.paused!()).toBe(true);
  });

  describe('a wallet the app has let go of', () => {
    it('is told so when the account signs out, and is not paused', async () => {
      const { result, rerender } = renderHook(() => useCashuWallet());
      await waitFor(() => expect(result.current.wallet).not.toBeNull());
      const [deps] = mocks.walletDeps2;
      expect(deps.released!()).toBe(false);

      mocks.pubkey = undefined;
      rerender();

      expect(deps.released!()).toBe(true);
      // Not paused: a payment it is in the middle of must not fail as restricted.
      expect(deps.paused!()).toBe(false);

      // Signing in again gives the account a wallet of its own.
      mocks.pubkey = 'aa'.repeat(32);
      rerender();
      await waitFor(() => expect(mocks.walletDeps2).toHaveLength(2));
      expect(deps.released!()).toBe(true);
      expect(mocks.walletDeps2[1].released!()).toBe(false);
    });

    it.each([
      { from: 'manual', to: 'hosted', wasHosted: false, isHosted: true },
      { from: 'hosted', to: 'manual', wasHosted: true, isHosted: false },
    ])('replaces the same key’s wallet on a $from to $to sign-in', async ({ wasHosted, isHosted }) => {
      const pubkey = mocks.pubkey;
      mocks.hosted = wasHosted;
      const { result, rerender } = renderHook(() => useCashuWallet({ autoLoad: true }));
      await waitFor(() => expect(result.current.wallet).not.toBeNull());
      const previousWallet = result.current.wallet;
      const [previous] = mocks.walletDeps2;
      expect(mocks.walletDeps[0].autoCreate).toBe(wasHosted);

      mocks.pubkey = undefined;
      mocks.hosted = false;
      mocks.authPending = true;
      rerender();
      expect(previous.released?.()).toBe(false);

      mocks.pubkey = pubkey;
      mocks.hosted = isHosted;
      mocks.authPending = false;
      mocks.signer = {};
      rerender();
      await waitFor(() => expect(result.current.wallet).not.toBeNull());

      expect(result.current.wallet).not.toBe(previousWallet);
      expect(previous.released?.()).toBe(true);
      expect(mocks.walletDeps[1].autoCreate).toBe(isHosted);
      await waitFor(() => expect(mocks.walletLoads).toBe(2));
    });

    it('is not one whose hosted session is being renewed', async () => {
      mocks.hosted = true;
      const { result, rerender } = renderHook(() => useCashuWallet());
      await waitFor(() => expect(result.current.wallet).not.toBeNull());
      const held = result.current.wallet;
      const [deps] = mocks.walletDeps2;

      // While a renewed session's signer answers there is no current account,
      // but the sign-in is pending, not gone.
      mocks.pubkey = undefined;
      mocks.hosted = false;
      mocks.authPending = true;
      rerender();
      expect(result.current.wallet).toBeNull();
      expect(deps.released!()).toBe(false);

      mocks.pubkey = 'aa'.repeat(32);
      mocks.hosted = true;
      mocks.authPending = false;
      mocks.signer = {};
      rerender();
      await waitFor(() => expect(result.current.wallet).not.toBeNull());

      // The same wallet, so a restriction that came with the renewal reaches it.
      expect(result.current.wallet).toBe(held);
      expect(mocks.walletDeps2).toHaveLength(1);
      expect(deps.released!()).toBe(false);
    });

    it.each([
      { from: 'hosted', to: 'manual', wasHosted: true, isHosted: false },
      { from: 'manual', to: 'hosted', wasHosted: false, isHosted: true },
    ])('pauses and releases the previous wallet when $from to $to sign-in resolves before standing', async ({ wasHosted, isHosted }) => {
      mocks.hosted = wasHosted;
      const { result, rerender } = renderHook(() => useCashuWallet());
      await waitFor(() => expect(result.current.wallet).not.toBeNull());
      const [previous] = mocks.walletDeps2;
      const pubkey = mocks.pubkey;

      mocks.pubkey = undefined;
      mocks.hosted = false;
      mocks.authPending = true;
      rerender();
      expect(previous.released?.()).toBe(false);

      mocks.pubkey = pubkey;
      mocks.hosted = isHosted;
      mocks.authPending = false;
      mocks.enforcement = 'unknown';
      rerender();

      expect(result.current.wallet).toBeNull();
      expect(previous.paused?.()).toBe(true);
      expect(previous.released?.()).toBe(true);
      expect(mocks.walletDeps).toHaveLength(1);
    });

    it('is paused, having been kept, when the renewed session says the account is a minor', async () => {
      mocks.hosted = true;
      const { result, rerender } = renderHook(() => useCashuWallet());
      await waitFor(() => expect(result.current.wallet).not.toBeNull());
      const [deps] = mocks.walletDeps2;

      mocks.pubkey = undefined;
      mocks.hosted = false;
      mocks.authPending = true;
      rerender();
      // Still as it was: a payment in progress is not refused by a renewal alone.
      expect(deps.paused!()).toBe(false);

      mocks.pubkey = 'aa'.repeat(32);
      mocks.hosted = true;
      mocks.authPending = false;
      mocks.minor = { isKnown: true, state: 'protected' };
      rerender();

      // The wallet that may be holding a signed registration is the one told.
      expect(deps.paused!()).toBe(true);
      expect(deps.released!()).toBe(false);
      expect(mocks.walletDeps2).toHaveLength(1);
    });

    it('is one whose pending sign-in ends with nobody signed in', async () => {
      const { result, rerender } = renderHook(() => useCashuWallet());
      await waitFor(() => expect(result.current.wallet).not.toBeNull());
      const [deps] = mocks.walletDeps2;

      mocks.pubkey = undefined;
      mocks.authPending = true;
      rerender();
      mocks.authPending = false;
      rerender();

      expect(deps.released!()).toBe(true);
    });

    it('is told so when another account signs in', async () => {
      const { result, rerender } = renderHook(() => useCashuWallet());
      await waitFor(() => expect(result.current.wallet).not.toBeNull());
      const [deps] = mocks.walletDeps2;

      mocks.pubkey = 'bb'.repeat(32);
      rerender();
      await waitFor(() => expect(mocks.walletDeps2).toHaveLength(2));

      expect(deps.released!()).toBe(true);
    });

    it('keeps the wallet of an account that is only restricted', async () => {
      const { result, rerender } = renderHook(() => useCashuWallet());
      await waitFor(() => expect(result.current.wallet).not.toBeNull());
      const [deps] = mocks.walletDeps2;

      mocks.enforcement = 'enforced';
      rerender();

      expect(deps.paused!()).toBe(true);
      expect(deps.released!()).toBe(false);
    });

    // Under a hosted session every component that uses the hook renders once
    // with its sign-in still being looked up. A zap dialog or wallet panel
    // does this each time it opens.
    it('is not one that a newly mounted component has simply not seen yet', async () => {
      const root = renderHook(() => useCashuWallet({ autoLoad: true }));
      await waitFor(() => expect(root.result.current.wallet).not.toBeNull());
      const [deps] = mocks.walletDeps2;

      mocks.pubkey = undefined;
      mocks.authPending = true;
      const late = renderHook(() => useCashuWallet());
      expect(deps.released!()).toBe(false);

      mocks.pubkey = 'aa'.repeat(32);
      mocks.authPending = false;
      late.rerender();
      await waitFor(() => expect(late.result.current.wallet).not.toBeNull());

      // The component is given the wallet the app root already holds.
      expect(late.result.current.wallet).toBe(root.result.current.wallet);
      expect(mocks.walletDeps2).toHaveLength(1);
      expect(deps.released!()).toBe(false);
    });

    it('is one that a component saw signed in and then saw signed out', async () => {
      const root = renderHook(() => useCashuWallet({ autoLoad: true }));
      const late = renderHook(() => useCashuWallet());
      await waitFor(() => expect(late.result.current.wallet).not.toBeNull());
      const [deps] = mocks.walletDeps2;

      // Only the later component renders again; the app root has not yet.
      mocks.pubkey = undefined;
      late.rerender();

      expect(deps.released!()).toBe(true);
      root.unmount();
    });
  });

  it('passes on, with the account, that a registration request was answered', async () => {
    const { result } = renderHook(() => useCashuWallet());
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    const heard: string[] = [];
    const stop = onLightningRegistrationSettled((pubkey) => heard.push(pubkey));

    mocks.walletDeps2[0].lightningRegistrationSettled!();
    stop();
    mocks.walletDeps2[0].lightningRegistrationSettled!();

    expect(heard).toEqual(['aa'.repeat(32)]);
  });

  it('opens no wallet for a protected minor', async () => {
    mocks.minor = { isKnown: true, state: 'protected' };
    const { result } = renderHook(() => useCashuWallet());
    expect(await result.current.openWallet()).toBeNull();
    expect(mocks.walletDeps).toHaveLength(0);
  });
});

it('gives the wallet the account\'s own block list, read from the account\'s relay', async () => {
  const { result } = renderHook(() => useCashuWallet());
  await waitFor(() => expect(result.current.wallet).not.toBeNull());

  const blocked = await mocks.walletDeps2[0].blockedSenders!();
  expect([...blocked]).toEqual(['11'.repeat(32)]);
  expect(mocks.loadBlockedSenders).toHaveBeenCalledWith(expect.objectContaining({
    pubkey: mocks.pubkey,
    relayUrl: 'wss://relay.divine.video',
    rememberedMuteList: { forPubkey: mocks.pubkey },
  }));
});

// A zap keeps the `confirmStanding` from the render in which the person tapped,
// and asks it again just before an outside wallet pays, seconds later.
describe('a standing check made after its caller rendered', () => {
  it.each([
    ['restricted', { isKnown: true, state: 'protected' }],
    ['unknown', { isKnown: false, state: 'unknown' }],
  ] as const)('answers %s once the minor verdict has changed to that since', async (expected, minor) => {
    const { result, rerender } = renderHook(() => useCashuWallet());
    const { confirmStanding } = result.current;
    expect(await confirmStanding()).toBe('allowed');

    mocks.minor = { ...minor };
    rerender();

    expect(await confirmStanding()).toBe(expected);
  });

  it('sees a mark that arrives while it waits on the enforcement check', async () => {
    const { result, rerender } = renderHook(() => useCashuWallet());
    let answer = (_state: 'clear') => {};
    mocks.confirm.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const checking = result.current.confirmStanding();

    mocks.minor = { isKnown: true, state: 'protected' };
    rerender();
    answer('clear');

    expect(await checking).toBe('restricted');
  });

  it('answers unknown, and signs nothing, once its caller has unmounted', async () => {
    // The zap button goes away for an account marked as a minor, so its last
    // verdict is not one to trust.
    const { result, unmount } = renderHook(() => useCashuWallet());
    const { confirmStanding } = result.current;
    unmount();
    mocks.confirm.mockClear();

    expect(await confirmStanding()).toBe('unknown');
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it.each(['another account signs in', 'the hosted session is renewed', 'the same key signs in as a hosted account'])(
    'answers unknown when %s after the caller rendered',
    async (change) => {
      const { result, rerender } = renderHook(() => useCashuWallet());
      const { confirmStanding } = result.current;

      if (change === 'another account signs in') mocks.pubkey = 'bb'.repeat(32);
      else if (change === 'the hosted session is renewed') mocks.signer = {};
      // Kept apart from a signer change, so the kind of sign-in is compared on its own.
      else mocks.hosted = true;
      rerender();

      expect(await confirmStanding()).toBe('unknown');
      // The latest render answers for the account it has.
      expect(await result.current.confirmStanding()).toBe('allowed');
    },
  );
});

describe('an answer about the account that may be out of date', () => {
  it.each(['enforced', 'unknown'] as const)(
    'settles the account\'s standing before loading, and collects nothing when it is %s by now',
    async (now) => {
      // Clear when last asked, which may be a long while ago in a tab that stayed open.
      const { result } = renderHook(() => useCashuWallet());
      await waitFor(() => expect(result.current.wallet).not.toBeNull());
      mocks.walletLoads = 0;
      mocks.confirm.mockResolvedValue(now);

      await result.current.load();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(mocks.walletLoads).toBe(0);
      expect(mocks.claims).toBe(0);
      expect(mocks.syncLightningAddress).not.toHaveBeenCalled();
    },
  );

  it('loads and collects as before when the account is still clear', async () => {
    const { result } = renderHook(() => useCashuWallet());
    await waitFor(() => expect(result.current.wallet).not.toBeNull());
    await result.current.load();
    await waitFor(() => expect(mocks.claims).toBe(1));
  });

  it('brings the answer up to date when the person opens something that uses the wallet, and not otherwise', async () => {
    // While enforced (wallet is null) or using a prompting signer (autoLoad does
    // not run), idle and root mounts stay quiet; opening an active surface asks.
    mocks.enforcement = 'enforced';
    const idle = renderHook(() => useCashuWallet());
    const root = renderHook(() => useCashuWallet({ autoLoad: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.confirm).not.toHaveBeenCalled();
    idle.unmount();
    root.unmount();

    const { rerender, unmount } = renderHook(({ active }) => useCashuWallet({ active }), {
      initialProps: { active: false },
    });
    expect(mocks.confirm).not.toHaveBeenCalled();
    rerender({ active: true });
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    unmount();

    // When clear with a non-prompting signer, an idle observer still stays quiet
    // until a surface becomes active.
    mocks.enforcement = 'clear';
    mocks.confirm.mockClear();
    const idleClear = renderHook(() => useCashuWallet());
    await waitFor(() => expect(idleClear.result.current.wallet).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.confirm).not.toHaveBeenCalled();
    idleClear.unmount();
  });
});
