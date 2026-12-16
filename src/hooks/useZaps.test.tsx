import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { hexToBytes } from '@noble/hashes/utils.js';
import { finalizeEvent } from 'nostr-tools/pure';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebLNProvider } from 'webln';

import {
  MINT_1,
  NOSTR_PRIVKEY,
  NOSTR_PUBKEY,
  V9_NUTZAP,
  V9_NUTZAP_INFO,
  V9_VIDEO_D_TAG,
  WALLET_XONLY_EVEN,
} from '@/lib/cashu/testVectors';
import { NwcPaymentError } from '@/lib/zaps/nwcOutcome';
import { useVideoZaps } from './useVideoZaps';
import { useZaps } from './useZaps';

const CREATOR = NOSTR_PUBKEY;
const TARGET = { pubkey: CREATOR, event: { id: 'cc'.repeat(32), kind: 34236, dTag: 'loop-1' } };

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  wallet: {
    canNutzap: vi.fn(() => false),
    settleEarlierNutzap: vi.fn(async (): Promise<object | null> => null),
    sendNutzap: vi.fn(),
    payInvoice: vi.fn(),
  },
  walletSnapshot: { status: 'ready', total: 1000 },
  hasWallet: true,
  nwcConnection: null as null | { connectionString: string; isConnected: boolean },
  nwcSendPayment: vi.fn(),
  resolveZapEndpoint: vi.fn(async () => 'https://pay.example.com/cb' as string | null),
  fetchZapInvoice: vi.fn(async () => 'lnbc1invoice'),
  signEvent: vi.fn(async (event: object) => ({ ...event, id: 'id', pubkey: 'bb'.repeat(32), sig: 'sig' })),
  t: vi.fn((key: string, _options?: object) => key),
  confirmStanding: vi.fn(async (..._args: unknown[]): Promise<'allowed' | 'restricted' | 'unknown'> => 'allowed'),
  walletHookOptions: [] as Array<{ active?: boolean } | undefined>,
  nutzapsEnabled: false,
  nostrQuery: vi.fn(async (): Promise<unknown[]> => []),
  relayEvents: [] as unknown[],
  relayEndsBeforeEose: false,
  fetchVideoZaps: vi.fn(),
  fetchUserNutzapInfo: vi.fn(async (): Promise<
    { status: 'found'; event: typeof V9_NUTZAP_INFO } | { status: 'not_found' } | { status: 'unavailable' }
  > => ({ status: 'unavailable' })),
  isFunnelcakeAvailable: vi.fn(() => true),
  authorMetadata: { lud16: 'creator@pay.example.com' } as { lud16?: string; lud06?: string },
  authorRefetch: vi.fn(async () => ({})),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.t }),
}));
vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mocks.nostrQuery,
      relay: () => ({
        async *req() {
          mocks.nostrQuery();
          for (const ev of mocks.relayEvents) {
            yield ['EVENT', 'sub-1', ev];
          }
          if (!mocks.relayEndsBeforeEose) {
            yield ['EOSE', 'sub-1'];
          }
        },
      }),
    },
  }),
}));
vi.mock('@/config/wallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/wallet')>()),
  isNutzapSendEnabled: () => mocks.nutzapsEnabled,
}));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/hooks/useAppContext', () => ({ useAppContext: () => ({ config: { relayUrl: 'wss://relay.divine.video' } }) }));
vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({
    data: { metadata: mocks.authorMetadata },
    isLoading: false,
    isFetching: false,
    refetch: mocks.authorRefetch,
  }),
}));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: 'bb'.repeat(32) }, signer: { signEvent: mocks.signEvent } }),
}));
vi.mock('@/hooks/useNWCContext', () => ({
  useNWC: () => ({ sendPayment: mocks.nwcSendPayment, getActiveConnection: () => mocks.nwcConnection }),
}));
vi.mock('@/hooks/useCashuWallet', () => ({
  useCashuWallet: (options?: { active?: boolean }) => {
    mocks.walletHookOptions.push(options);
    return {
      confirmStanding: (...args: unknown[]) => mocks.confirmStanding(...args),
      // The wallet as it is when asked, which is what the zap must use.
      openWallet: async () => (mocks.hasWallet ? { ...mocks.wallet, getSnapshot: () => ({ ...mocks.walletSnapshot, mints: [MINT_1] }) } : null),
      wallet: mocks.hasWallet ? mocks.wallet : null,
      snapshot: { ...mocks.walletSnapshot, mints: [MINT_1] },
      available: mocks.hasWallet,
      load: vi.fn(),
    };
  },
}));
vi.mock('@/lib/funnelcakeClient', () => ({
  fetchVideoZaps: mocks.fetchVideoZaps,
  fetchUserNutzapInfo: mocks.fetchUserNutzapInfo,
}));
vi.mock('@/lib/funnelcakeHealth', () => ({
  isFunnelcakeAvailable: mocks.isFunnelcakeAvailable,
}));
vi.mock('@/lib/zaps/zapRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/zaps/zapRequest')>()),
  resolveZapEndpoint: mocks.resolveZapEndpoint,
  fetchZapInvoice: mocks.fetchZapInvoice,
}));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function setup(webln: WebLNProvider | null = null, enabled = true) {
  const onSuccess = vi.fn();
  const hook = renderHook(
    (props?: { isEnabled?: boolean }) => useZaps(TARGET, webln, onSuccess, { enabled: props?.isEnabled ?? enabled }),
    { wrapper, initialProps: { isEnabled: enabled } as { isEnabled?: boolean } | undefined },
  );
  return { ...hook, onSuccess };
}

const weblnWith = (sendPayment: () => Promise<unknown>) => ({ sendPayment: vi.fn(sendPayment) }) as unknown as WebLNProvider;
const toastTitles = () => mocks.toast.mock.calls.map(([options]) => options.title);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.hasWallet = true;
  mocks.walletSnapshot = { status: 'ready', total: 1000 };
  mocks.nwcConnection = null;
  mocks.resolveZapEndpoint.mockResolvedValue('https://pay.example.com/cb');
  mocks.nutzapsEnabled = false;
  mocks.nostrQuery.mockResolvedValue([]);
  mocks.relayEvents = [];
  mocks.relayEndsBeforeEose = false;
  mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'unavailable' });
  mocks.isFunnelcakeAvailable.mockReturnValue(true);
  mocks.wallet.canNutzap.mockReturnValue(false);
  mocks.wallet.settleEarlierNutzap.mockResolvedValue(null);
  mocks.authorMetadata = { lud16: 'creator@pay.example.com' };
  mocks.authorRefetch.mockResolvedValue({});
  mocks.confirmStanding.mockResolvedValue('allowed');
  mocks.walletHookOptions.length = 0;
});

describe('useZaps', () => {
  it('pays the zap invoice from the Divine wallet and uses no other wallet', async () => {
    mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
    mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
    const webln = weblnWith(async () => ({}));
    const { result, onSuccess } = setup(webln);

    await act(() => result.current.zap(21, 'Nice one'));

    expect(mocks.fetchZapInvoice).toHaveBeenCalledWith(
      'https://pay.example.com/cb',
      21000,
      expect.objectContaining({ kind: 9734, content: 'Nice one' }),
      expect.anything(),
    );
    // The wallet is told the most it may pay: the amount the user chose.
    expect(mocks.wallet.payInvoice).toHaveBeenCalledWith('lnbc1invoice', { maxAmount: 21 });
    expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
    expect(webln.sendPayment).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(toastTitles()).toEqual(['zapDialog.zappedTitle']);
    expect(result.current.invoice).toBeNull();
  });

  it('stops, and tries no other wallet, when the Divine wallet cannot tell whether it paid', async () => {
    mocks.wallet.payInvoice.mockResolvedValue({ status: 'unknown', reason: 'payment-pending' });
    mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
    const webln = weblnWith(async () => ({}));
    const { result } = setup(webln);

    await act(() => result.current.zap(21, ''));

    expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
    expect(webln.sendPayment).not.toHaveBeenCalled();
    expect(result.current.invoice).toBeNull();
    expect(toastTitles()).toEqual(['zapDialog.pendingTitle']);
  });

  it('falls back to NWC after the Divine wallet fails before committing anything', async () => {
    mocks.wallet.payInvoice.mockResolvedValue({ status: 'failed', reason: 'insufficient-balance' });
    mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
    mocks.nwcSendPayment.mockResolvedValue({ preimage: '00' });
    const { result, onSuccess } = setup();

    await act(() => result.current.zap(21, ''));

    expect(mocks.nwcSendPayment).toHaveBeenCalledWith(mocks.nwcConnection, 'lnbc1invoice');
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('skips the Divine wallet when its balance cannot cover the zap', async () => {
    mocks.walletSnapshot = { status: 'ready', total: 21 };
    const { result } = setup();

    await act(() => result.current.zap(21, ''));

    expect(mocks.wallet.payInvoice).not.toHaveBeenCalled();
    expect(result.current.invoice).toBe('lnbc1invoice');
  });

  it('does not pay again through WebLN after an NWC payment times out', async () => {
    mocks.hasWallet = false;
    mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
    mocks.nwcSendPayment.mockRejectedValue(new NwcPaymentError('Payment timed out. Please try again.', 'unknown'));
    const webln = weblnWith(async () => ({}));
    const { result } = setup(webln);

    await act(() => result.current.zap(21, ''));

    expect(webln.sendPayment).not.toHaveBeenCalled();
    expect(result.current.invoice).toBeNull();
    expect(toastTitles()).toEqual(['zapDialog.pendingTitle']);
  });

  it('does not pay again through WebLN after an NWC error that leaves the outcome open', async () => {
    mocks.hasWallet = false;
    mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
    // Not an error the payment hook classified, and worded like a refusal: still not proof.
    mocks.nwcSendPayment.mockRejectedValue(new Error('Insufficient balance in connected wallet.'));
    const webln = weblnWith(async () => ({}));
    const { result } = setup(webln);

    await act(() => result.current.zap(21, ''));

    expect(webln.sendPayment).not.toHaveBeenCalled();
    expect(result.current.invoice).toBeNull();
    expect(toastTitles()).toEqual(['zapDialog.pendingTitle']);
  });

  it('moves on to WebLN after NWC definitely fails, then shows the invoice if that fails too', async () => {
    mocks.hasWallet = false;
    mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
    mocks.nwcSendPayment.mockRejectedValue(new NwcPaymentError('Insufficient balance in connected wallet.', 'failed', 'INSUFFICIENT_BALANCE'));
    const webln = weblnWith(async () => {
      throw new Error('User rejected');
    });
    const { result, onSuccess } = setup(webln);

    await act(() => result.current.zap(21, ''));

    expect(webln.sendPayment).toHaveBeenCalledWith('lnbc1invoice');
    expect(result.current.invoice).toBe('lnbc1invoice');
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual(['zapDialog.nwcFailedTitle', 'zapDialog.weblnFailedTitle']);
  });

  it('says so when the creator has no way to receive a zap', async () => {
    mocks.resolveZapEndpoint.mockResolvedValue(null);
    const { result } = setup();

    await act(() => result.current.zap(21, ''));

    expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
    expect(mocks.wallet.payInvoice).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual(['zapDialog.cannotReceiveTitle']);
  });

  it('reports the creator as able to receive and exposes the wallet balance', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));
    expect(result.current.canReceive).toBe(true);
    expect(result.current.walletBalance).toBe(1000);
  });

  it('ignores a zero or fractional amount', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));
    mocks.resolveZapEndpoint.mockClear();
    await act(() => result.current.zap(0, ''));
    await act(() => result.current.zap(1.5, ''));
    expect(mocks.resolveZapEndpoint).not.toHaveBeenCalled();
    expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
  });

  it('pays nothing while an earlier nutzap to the target is unresolved, even with nutzaps off and no wallet balance', async () => {
    // The check does not depend on whether a nutzap could be sent now.
    mocks.walletSnapshot = { status: 'idle', total: 0 };
    mocks.wallet.settleEarlierNutzap.mockResolvedValue({ status: 'unknown', reason: 'delivery-pending', delivered: 21 });
    mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
    const webln = weblnWith(async () => ({}));
    const { result } = setup(webln);

    await act(() => result.current.zap(21, ''));

    expect(mocks.wallet.settleEarlierNutzap).toHaveBeenCalledWith(TARGET);
    expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
    expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
    expect(webln.sendPayment).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual(['zapDialog.pendingTitle']);
  });

  describe('when the creator can take a nutzap', () => {
    /** A hook whose creator has published where to send nutzaps, and a wallet that can send one. */
    async function setupWithNutzaps(sent: object) {
      mocks.nutzapsEnabled = true;
      mocks.relayEvents = [V9_NUTZAP_INFO];
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.sendNutzap.mockResolvedValue(sent);
      const webln = weblnWith(async () => ({}));
      const rendered = setup(webln);
      // The creator's nutzap details are read once; wait until the hook has them.
      await waitFor(() => expect(mocks.nostrQuery).toHaveBeenCalled());
      await waitFor(() => expect(rendered.result.current.isResolvingRecipient).toBe(false));
      return { ...rendered, webln };
    }

    it('sends the nutzap and asks for no invoice', async () => {
      const { result, onSuccess } = await setupWithNutzaps({ status: 'paid', spent: 21 });
      await act(() => result.current.zap(21, 'Nice loop!'));

      expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);
      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
      expect(onSuccess).toHaveBeenCalled();
      expect(toastTitles()).toEqual(['zapDialog.zappedTitle']);
    });

    it('does not pay over Lightning as well while the nutzap may still go through', async () => {
      const { result, webln } = await setupWithNutzaps({ status: 'unknown', reason: 'payment-pending' });
      await act(() => result.current.zap(21, ''));

      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
      expect(mocks.wallet.payInvoice).not.toHaveBeenCalled();
      expect(webln.sendPayment).not.toHaveBeenCalled();
      expect(result.current.invoice).toBeNull();
      expect(toastTitles()).toEqual(['zapDialog.pendingTitle']);
    });

    it('pays nothing while an earlier nutzap to the same target is unresolved, even when the wallet can no longer afford one', async () => {
      const { result, webln } = await setupWithNutzaps({ status: 'paid', spent: 21 });
      // The earlier nutzap took its ecash with it, so the balance no longer covers another.
      mocks.wallet.canNutzap.mockReturnValue(false);
      mocks.wallet.settleEarlierNutzap.mockResolvedValue({ status: 'unknown', reason: 'payment-pending' });
      await act(() => result.current.zap(60, ''));

      expect(mocks.wallet.settleEarlierNutzap).toHaveBeenCalledWith(TARGET);
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
      expect(mocks.wallet.payInvoice).not.toHaveBeenCalled();
      expect(webln.sendPayment).not.toHaveBeenCalled();
      expect(toastTitles()).toEqual(['zapDialog.pendingTitle']);
    });

    it('reports an earlier nutzap that turned out to have gone through, for the amount that was sent', async () => {
      const { result } = await setupWithNutzaps({ status: 'paid', spent: 50 });
      mocks.wallet.settleEarlierNutzap.mockResolvedValue({ status: 'paid', delivered: 21 });
      await act(() => result.current.zap(50, ''));

      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith({ title: 'zapDialog.zappedTitle', description: 'zapDialog.zappedFromWalletDescription' });
      expect(mocks.t).toHaveBeenCalledWith('zapDialog.zappedFromWalletDescription', { amount: 21 });
    });

    it('shows the amount an earlier nutzap carried when the wallet delivers that one instead', async () => {
      const { result } = await setupWithNutzaps({ status: 'paid', delivered: 21 });
      await act(() => result.current.zap(50, ''));

      expect(mocks.t).toHaveBeenCalledWith('zapDialog.zappedFromWalletDescription', { amount: 21 });
      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
    });

    it('pays over Lightning when the nutzap definitely did not go out', async () => {
      const { result } = await setupWithNutzaps({ status: 'failed', reason: 'mint-rejected' });
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
      await act(() => result.current.zap(21, ''));

      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);
      expect(mocks.wallet.payInvoice).toHaveBeenCalledTimes(1);
      expect(toastTitles()).toEqual(['zapDialog.zappedTitle']);
    });

    it('reads recipient 10019 from Funnelcake REST without touching WebSocket when available', async () => {
      mocks.nutzapsEnabled = true;
      mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'found', event: V9_NUTZAP_INFO });
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.sendNutzap.mockResolvedValue({ status: 'paid', spent: 21 });

      const { result } = setup();
      await waitFor(() => expect(result.current.nutzapInfo).not.toBeNull());
      expect(mocks.nostrQuery).not.toHaveBeenCalled();

      await act(() => result.current.zap(21, 'From REST'));
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledWith(
        expect.any(Object),
        21,
        TARGET,
        'From REST',
        expect.objectContaining({ refreshRouting: expect.any(Function) }),
      );
    });

    it('refreshes kind 10019 right before locking ecash and refuses stale cached routing after withdrawal or failure', async () => {
      mocks.nutzapsEnabled = true;
      mocks.fetchUserNutzapInfo
        .mockResolvedValueOnce({ status: 'found', event: V9_NUTZAP_INFO })
        .mockResolvedValueOnce({ status: 'not_found' });
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });

      const { result } = setup();
      await waitFor(() => expect(result.current.nutzapInfo).not.toBeNull());

      // Recipient withdrew 10019 between dialog open and pressing Zap: never lock ecash to cached routing.
      await act(() => result.current.zap(21, 'After withdraw'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);

      // Failed refresh on send also refuses stale cached routing.
      mocks.fetchUserNutzapInfo.mockRejectedValueOnce(new Error('network down'));
      mocks.fetchZapInvoice.mockClear();
      await act(() => result.current.zap(21, 'After refresh error'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);

      // Incomplete WS fallback (event yielded but stream ends before EOSE) must never lock ecash.
      mocks.fetchUserNutzapInfo.mockResolvedValueOnce({ status: 'unavailable' });
      mocks.relayEvents = [V9_NUTZAP_INFO];
      mocks.relayEndsBeforeEose = true;
      mocks.fetchZapInvoice.mockClear();
      await act(() => result.current.zap(21, 'Incomplete WS read'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);

      // An authentically signed expired REST winner must stop nutzap send routing without
      // falling back to an older active relay event.
      const { finalizeEvent } = await import('nostr-tools/pure');
      const { hexToBytes } = await import('@noble/hashes/utils.js');
      const { NOSTR_PRIVKEY } = await import('@/lib/cashu/testVectors');
      const expiredSignedWinner = finalizeEvent({
        kind: 10019,
        created_at: V9_NUTZAP_INFO.created_at + 10,
        content: '',
        tags: [
          ...V9_NUTZAP_INFO.tags,
          ['expiration', '1'],
        ],
      }, hexToBytes(NOSTR_PRIVKEY));
      mocks.fetchUserNutzapInfo.mockResolvedValueOnce({ status: 'found', event: expiredSignedWinner });
      mocks.relayEvents = [V9_NUTZAP_INFO];
      mocks.relayEndsBeforeEose = false;
      mocks.fetchZapInvoice.mockClear();
      await act(() => result.current.zap(21, 'Expired REST winner'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);
    });

    it('rejects a lagging relay kind-10019 rollback after observing a newer signed revision', async () => {
      const { finalizeEvent } = await import('nostr-tools/pure');
      const { hexToBytes } = await import('@noble/hashes/utils.js');
      const { MINT_1, NOSTR_PRIVKEY, WALLET_XONLY_EVEN } = await import('@/lib/cashu/testVectors');
      const rotatedEventB = finalizeEvent({
        kind: 10019,
        created_at: V9_NUTZAP_INFO.created_at + 60,
        content: '',
        tags: [
          ['relay', 'wss://relay.divine.video'],
          ['mint', MINT_1, 'sat'],
          ['pubkey', WALLET_XONLY_EVEN],
        ],
      }, hexToBytes(NOSTR_PRIVKEY));

      // 1. Dialog open sees newer rotated kind-10019 B from REST; at submit time REST is
      // unavailable and the lagging relay serves older V9_NUTZAP_INFO A. Never call sendNutzap with A.
      mocks.nutzapsEnabled = true;
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
      mocks.relayEvents = [V9_NUTZAP_INFO];
      mocks.relayEndsBeforeEose = false;
      mocks.fetchUserNutzapInfo
        .mockResolvedValueOnce({ status: 'found', event: rotatedEventB })
        .mockResolvedValueOnce({ status: 'unavailable' });

      const first = setup();
      await waitFor(() => expect(first.result.current.nutzapInfo?.lockPubkey).toBe(`02${WALLET_XONLY_EVEN}`));

      await act(() => first.result.current.zap(21, 'Dialog B then relay A'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);

      // 2. Dialog open sees A, submit's initial refresh sees B from REST, then the wallet's
      // inner refreshRouting hits unavailable REST and lagging relay A: inner refreshRouting
      // returns null instead of rolling back to A.
      mocks.wallet.sendNutzap.mockClear();
      mocks.fetchZapInvoice.mockClear();
      mocks.fetchUserNutzapInfo
        .mockResolvedValueOnce({ status: 'found', event: V9_NUTZAP_INFO })
        .mockResolvedValueOnce({ status: 'found', event: rotatedEventB })
        .mockResolvedValueOnce({ status: 'unavailable' });
      let innerRefreshResult: unknown = 'unset';
      mocks.wallet.sendNutzap.mockImplementationOnce(async (_info, _amt, _target, _comment, opts) => {
        innerRefreshResult = await opts?.refreshRouting?.();
        return { status: 'failed', reason: 'routing-unavailable' };
      });

      const second = setup();
      await waitFor(() => expect(second.result.current.nutzapInfo?.eventId).toBe(V9_NUTZAP_INFO.id));

      await act(() => second.result.current.zap(21, 'Submit B then inner relay A'));
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledWith(
        expect.objectContaining({
          lockPubkey: `02${WALLET_XONLY_EVEN}`,
          eventId: rotatedEventB.id,
          createdAt: rotatedEventB.created_at,
        }),
        21,
        TARGET,
        'Submit B then inner relay A',
        expect.objectContaining({ refreshRouting: expect.any(Function) }),
      );
      expect(innerRefreshResult).toBeNull();

      // 3. Dialog open sees a newer signed withdrawal (empty kind-10019) from REST; at submit
      // time REST is unavailable and the lagging relay serves older active V9_NUTZAP_INFO A:
      // must NOT roll back and send a nutzap to the withdrawn key.
      const withdrawnEventC = finalizeEvent({
        kind: 10019,
        created_at: V9_NUTZAP_INFO.created_at + 120,
        content: '',
        tags: [],
      }, hexToBytes(NOSTR_PRIVKEY));
      mocks.wallet.sendNutzap.mockClear();
      mocks.fetchZapInvoice.mockClear();
      mocks.fetchUserNutzapInfo
        .mockResolvedValueOnce({ status: 'found', event: withdrawnEventC })
        .mockResolvedValueOnce({ status: 'unavailable' });

      const third = setup();
      await waitFor(() => expect(third.result.current.isResolvingRecipient).toBe(false));
      expect(third.result.current.nutzapInfo).toBeNull();

      await act(() => third.result.current.zap(21, 'Withdrawn C then relay A'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);
    });

    it('shares the kind-10019 revision floor across videos and dialogs for the same creator on a shared QueryClient', async () => {
      const { finalizeEvent } = await import('nostr-tools/pure');
      const { hexToBytes } = await import('@noble/hashes/utils.js');
      const { MINT_1, NOSTR_PRIVKEY, WALLET_XONLY_EVEN } = await import('@/lib/cashu/testVectors');
      const rotatedEventB = finalizeEvent({
        kind: 10019,
        created_at: V9_NUTZAP_INFO.created_at + 60,
        content: '',
        tags: [
          ['relay', 'wss://relay.divine.video'],
          ['mint', MINT_1, 'sat'],
          ['pubkey', WALLET_XONLY_EVEN],
        ],
      }, hexToBytes(NOSTR_PRIVKEY));

      const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const sharedWrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={sharedClient}>{children}</QueryClientProvider>
      );
      const targetVideo2 = { pubkey: CREATOR, event: { id: 'dd'.repeat(32), kind: 34236, dTag: 'loop-2' } };

      mocks.nutzapsEnabled = true;
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
      mocks.relayEvents = [V9_NUTZAP_INFO];
      mocks.relayEndsBeforeEose = false;

      // 1. Video 1 dialog observes rotated B from REST, then unmounts; Video 2 dialog for
      // the same creator opens while REST is unavailable and relay returns older A.
      mocks.fetchUserNutzapInfo
        .mockResolvedValueOnce({ status: 'found', event: rotatedEventB })
        .mockResolvedValueOnce({ status: 'unavailable' })
        .mockResolvedValueOnce({ status: 'unavailable' });

      const video1 = renderHook(
        () => useZaps(TARGET, null, vi.fn(), { enabled: true }),
        { wrapper: sharedWrapper },
      );
      await waitFor(() => expect(video1.result.current.nutzapInfo?.eventId).toBe(rotatedEventB.id));
      video1.unmount();

      const video2 = renderHook(
        () => useZaps(targetVideo2, null, vi.fn(), { enabled: true }),
        { wrapper: sharedWrapper },
      );
      await waitFor(() => expect(video2.result.current.isResolvingRecipient).toBe(false));
      expect(video2.result.current.nutzapInfo).toBeNull();

      await act(() => video2.result.current.zap(21, 'Video 2 after Video 1 saw B'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);
      video2.unmount();

      // 2. Two concurrent hooks sharing the same QueryClient deduplicate the initial query
      // that returned B; when REST later becomes unavailable and relay serves A, the second
      // hook's zap() still enforces B's revision floor and refuses A.
      const concurrentClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const concurrentWrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={concurrentClient}>{children}</QueryClientProvider>
      );
      mocks.wallet.sendNutzap.mockClear();
      mocks.fetchZapInvoice.mockClear();
      mocks.fetchUserNutzapInfo
        .mockResolvedValueOnce({ status: 'found', event: rotatedEventB })
        .mockResolvedValueOnce({ status: 'unavailable' });

      const both = renderHook(
        () => ({
          first: useZaps(TARGET, null, vi.fn(), { enabled: true }),
          second: useZaps(targetVideo2, null, vi.fn(), { enabled: true }),
        }),
        { wrapper: concurrentWrapper },
      );
      await waitFor(() => expect(both.result.current.second.nutzapInfo?.eventId).toBe(rotatedEventB.id));

      await act(() => both.result.current.second.zap(21, 'Concurrent second dialog'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);
    });

    it('preserves authoritative REST not_found across later REST outages until REST serves a verified active route', async () => {
      const { finalizeEvent } = await import('nostr-tools/pure');
      const { hexToBytes } = await import('@noble/hashes/utils.js');
      const { MINT_1, NOSTR_PRIVKEY, WALLET_XONLY_EVEN } = await import('@/lib/cashu/testVectors');
      const reactivatedEvent = finalizeEvent({
        kind: 10019,
        created_at: V9_NUTZAP_INFO.created_at + 180,
        content: '',
        tags: [
          ['relay', 'wss://relay.divine.video'],
          ['mint', MINT_1, 'sat'],
          ['pubkey', WALLET_XONLY_EVEN],
        ],
      }, hexToBytes(NOSTR_PRIVKEY));

      const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const sharedWrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={sharedClient}>{children}</QueryClientProvider>
      );

      mocks.nutzapsEnabled = true;
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
      mocks.wallet.sendNutzap.mockResolvedValue({ status: 'paid', spent: 21 });
      mocks.relayEvents = [V9_NUTZAP_INFO];
      mocks.relayEndsBeforeEose = false;

      // Dialog open gets authoritative REST not_found (404 withdrawal or 403 denial);
      // on submit REST is unavailable and lagging relay returns old active V9_NUTZAP_INFO.
      mocks.fetchUserNutzapInfo
        .mockResolvedValueOnce({ status: 'not_found' })
        .mockResolvedValueOnce({ status: 'unavailable' });

      const first = renderHook(
        () => useZaps(TARGET, null, vi.fn(), { enabled: true }),
        { wrapper: sharedWrapper },
      );
      await waitFor(() => expect(first.result.current.isResolvingRecipient).toBe(false));
      expect(first.result.current.nutzapInfo).toBeNull();
      expect(first.result.current.canReceive).toBe(true); // Lightning still available

      await act(() => first.result.current.zap(21, 'After REST 404 then outage'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);
      first.unmount();

      // Reopening for another video by the same creator while REST is still down must
      // still refuse the relay's stale active route.
      mocks.fetchZapInvoice.mockClear();
      mocks.fetchUserNutzapInfo
        .mockResolvedValueOnce({ status: 'unavailable' })
        .mockResolvedValueOnce({ status: 'unavailable' });
      const targetVideo2 = { pubkey: CREATOR, event: { id: 'ee'.repeat(32), kind: 34236, dTag: 'loop-3' } };
      const second = renderHook(
        () => useZaps(targetVideo2, null, vi.fn(), { enabled: true }),
        { wrapper: sharedWrapper },
      );
      await waitFor(() => expect(second.result.current.isResolvingRecipient).toBe(false));
      expect(second.result.current.nutzapInfo).toBeNull();

      await act(() => second.result.current.zap(21, 'Second dialog still blocked'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);

      // Once Funnelcake REST recovers with a verified active kind-10019, Cashu sends work again.
      mocks.fetchZapInvoice.mockClear();
      mocks.fetchUserNutzapInfo.mockResolvedValueOnce({ status: 'found', event: reactivatedEvent });
      await act(() => second.result.current.zap(21, 'REST recovered active route'));
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledWith(
        expect.objectContaining({
          lockPubkey: `02${WALLET_XONLY_EVEN}`,
          eventId: reactivatedEvent.id,
          createdAt: reactivatedEvent.created_at,
        }),
        21,
        targetVideo2,
        'REST recovered active route',
        expect.objectContaining({ refreshRouting: expect.any(Function) }),
      );
      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
    });

    it('keeps a newer REST denial active when an earlier in-flight REST response settles and advances the revision floor on verified WS events during denial', async () => {
      const { finalizeEvent } = await import('nostr-tools/pure');
      const { hexToBytes } = await import('@noble/hashes/utils.js');
      const { MINT_1, NOSTR_PRIVKEY, WALLET_XONLY_EVEN } = await import('@/lib/cashu/testVectors');
      const newerEventB = finalizeEvent({
        kind: 10019,
        created_at: V9_NUTZAP_INFO.created_at + 240,
        content: '',
        tags: [
          ['relay', 'wss://relay.divine.video'],
          ['mint', MINT_1, 'sat'],
          ['pubkey', WALLET_XONLY_EVEN],
        ],
      }, hexToBytes(NOSTR_PRIVKEY));

      // 1. In-flight REST response started BEFORE a newer REST not_found denial must NOT
      // clear the denial when it settles afterwards.
      const raceClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const raceWrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={raceClient}>{children}</QueryClientProvider>
      );
      mocks.nutzapsEnabled = true;
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
      mocks.wallet.sendNutzap.mockResolvedValue({ status: 'paid', spent: 21 });
      mocks.relayEvents = [V9_NUTZAP_INFO];
      mocks.relayEndsBeforeEose = false;

      let resolveSlowRestA!: (value: { status: 'found'; event: typeof V9_NUTZAP_INFO }) => void;
      const slowRestAPromise = new Promise<{ status: 'found'; event: typeof V9_NUTZAP_INFO }>((resolve) => {
        resolveSlowRestA = resolve;
      });
      // Dialog 1 starts on open (slow A); Dialog 2 hits immediate not_found; then REST goes unavailable.
      mocks.fetchUserNutzapInfo
        .mockReturnValueOnce(slowRestAPromise)
        .mockResolvedValueOnce({ status: 'not_found' })
        .mockResolvedValueOnce({ status: 'unavailable' });

      const dialog1 = renderHook(
        () => useZaps(TARGET, null, vi.fn(), { enabled: true }),
        { wrapper: raceWrapper },
      );
      await waitFor(() => expect(mocks.fetchUserNutzapInfo).toHaveBeenCalledTimes(1));

      // While Dialog 1's REST request for A is still in flight, Dialog 2 calls zap() and gets
      // an authoritative REST not_found denial.
      const targetVideo2 = { pubkey: CREATOR, event: { id: 'f1'.repeat(32), kind: 34236, dTag: 'loop-4' } };
      const dialog2 = renderHook(
        () => useZaps(targetVideo2, null, vi.fn(), { enabled: false }),
        { wrapper: raceWrapper },
      );
      await act(() => dialog2.result.current.zap(21, 'Triggers denial while slow A is in flight'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();

      // Now Dialog 1's pre-denial REST response A finally resolves: it must NOT clear the denial.
      await act(async () => {
        resolveSlowRestA({ status: 'found', event: V9_NUTZAP_INFO });
        await slowRestAPromise;
      });
      await waitFor(() => expect(dialog1.result.current.isResolvingRecipient).toBe(false));
      expect(dialog1.result.current.nutzapInfo).toBeNull();

      // Subsequent submit during a REST outage still refuses relay A.
      mocks.fetchZapInvoice.mockClear();
      await act(() => dialog2.result.current.zap(21, 'After slow pre-denial A settled'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);
      dialog1.unmount();
      dialog2.unmount();

      // 2. While a REST denial is active, a verified newer signed WS event B advances the
      // revision floor so a later REST response carrying older A cannot clear the denial
      // and lock ecash to superseded key A; only REST returning >= B re-enables sends.
      const floorClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const floorWrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={floorClient}>{children}</QueryClientProvider>
      );
      mocks.wallet.sendNutzap.mockClear();
      mocks.fetchZapInvoice.mockClear();
      mocks.relayEvents = [newerEventB];
      mocks.fetchUserNutzapInfo
        .mockResolvedValueOnce({ status: 'not_found' }) // open: records denial
        .mockResolvedValueOnce({ status: 'unavailable' }) // submit 1: WS returns newer B (still blocked, advances floor to B)
        .mockResolvedValueOnce({ status: 'found', event: V9_NUTZAP_INFO }) // submit 2: REST returns stale A < B (rejected!)
        .mockResolvedValueOnce({ status: 'found', event: newerEventB }); // submit 3: REST returns B >= B (re-enables!)

      const hook = renderHook(
        () => useZaps(TARGET, null, vi.fn(), { enabled: true }),
        { wrapper: floorWrapper },
      );
      await waitFor(() => expect(hook.result.current.isResolvingRecipient).toBe(false));
      expect(hook.result.current.nutzapInfo).toBeNull();

      await act(() => hook.result.current.zap(21, 'WS sees newer B during denial'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();

      mocks.fetchZapInvoice.mockClear();
      await act(() => hook.result.current.zap(21, 'Stale REST A must not beat WS B floor'));
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);

      mocks.fetchZapInvoice.mockClear();
      await act(() => hook.result.current.zap(21, 'REST B clears denial at >= floor'));
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledWith(
        expect.objectContaining({
          lockPubkey: `02${WALLET_XONLY_EVEN}`,
          eventId: newerEventB.id,
          createdAt: newerEventB.created_at,
        }),
        21,
        TARGET,
        'REST B clears denial at >= floor',
        expect.objectContaining({ refreshRouting: expect.any(Function) }),
      );
      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
    });

    describe('with video zap history in the same dialog', () => {
      const target = { ...TARGET, event: { ...TARGET.event, dTag: V9_VIDEO_D_TAG } };
      const rotatedRoute = finalizeEvent({
        kind: V9_NUTZAP_INFO.kind,
        created_at: V9_NUTZAP_INFO.created_at + 1,
        content: '',
        tags: [['mint', MINT_1, 'sat'], ['pubkey', WALLET_XONLY_EVEN]],
      }, hexToBytes(NOSTR_PRIVKEY));
      const observerKey = ['nutzap-info-observer', CREATOR];

      function setupWithHistory() {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const wrapper = ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        );
        mocks.nutzapsEnabled = true;
        mocks.wallet.canNutzap.mockReturnValue(true);
        mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
        mocks.wallet.sendNutzap.mockResolvedValue({ status: 'paid', spent: 21 });
        mocks.fetchVideoZaps.mockResolvedValue({
          status: 'ok',
          data: [V9_NUTZAP],
          pagination: { next_cursor: null, has_more: false },
        });
        const hook = renderHook(({ historyEnabled }) => {
          const send = useZaps(target, null);
          const history = useVideoZaps(target, { enabled: historyEnabled, verifyDleq: async () => true });
          return { send, history };
        }, { wrapper, initialProps: { historyEnabled: false } });
        return { ...hook, client };
      }

      it.each(['rotation', 'REST miss'] as const)(
        'blocks stale relay routing after history observes a %s',
        async (observation) => {
          mocks.fetchUserNutzapInfo.mockResolvedValueOnce({ status: 'found', event: V9_NUTZAP_INFO });
          const { result, rerender, client } = setupWithHistory();
          await waitFor(() => expect(result.current.send.nutzapInfo?.eventId).toBe(V9_NUTZAP_INFO.id));

          mocks.fetchUserNutzapInfo.mockResolvedValueOnce(observation === 'rotation'
            ? { status: 'found', event: rotatedRoute }
            : { status: 'not_found' });
          rerender({ historyEnabled: true });
          await waitFor(() => expect(client.getQueryState(observerKey)?.status).toBe('success'));

          mocks.relayEvents = [V9_NUTZAP_INFO];
          await act(() => result.current.send.zap(21, ''));
          expect(mocks.nostrQuery).toHaveBeenCalledTimes(1);
          expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
          expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);
        },
      );

      it('keeps expired routing for history and requires active REST recovery before sending', async () => {
        const expiration = V9_NUTZAP.created_at + 1;
        const expiredRoute = finalizeEvent({
          kind: V9_NUTZAP_INFO.kind,
          created_at: V9_NUTZAP_INFO.created_at,
          content: '',
          tags: [...V9_NUTZAP_INFO.tags, ['expiration', String(expiration)]],
        }, hexToBytes(NOSTR_PRIVKEY));
        mocks.fetchUserNutzapInfo.mockResolvedValueOnce({ status: 'not_found' });
        const { result, rerender, client } = setupWithHistory();
        await waitFor(() => expect(result.current.send.canReceive).toBe(true));
        expect(result.current.send.nutzapInfo).toBeNull();

        mocks.fetchUserNutzapInfo.mockResolvedValueOnce({ status: 'found', event: expiredRoute });
        rerender({ historyEnabled: true });
        await waitFor(() => expect(result.current.history.entries.map(({ id }) => id)).toEqual([V9_NUTZAP.id]));

        mocks.relayEvents = [rotatedRoute];
        await act(() => result.current.send.zap(21, ''));
        expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();

        mocks.fetchUserNutzapInfo.mockResolvedValueOnce({ status: 'found', event: rotatedRoute });
        await act(() => client.refetchQueries({ queryKey: observerKey }));
        await act(() => result.current.send.zap(21, ''));
        expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);
        expect(mocks.wallet.sendNutzap).toHaveBeenCalledWith(
          expect.objectContaining({ eventId: rotatedRoute.id }),
          21,
          target,
          '',
          expect.objectContaining({ refreshRouting: expect.any(Function) }),
        );
      });
    });

    it('keeps canReceive false when lud16 does not accept zaps and kind 10019 lacks sat mint support', async () => {
      mocks.nutzapsEnabled = true;
      mocks.resolveZapEndpoint.mockResolvedValue(null);

      const { finalizeEvent } = await import('nostr-tools/pure');
      const { hexToBytes } = await import('@noble/hashes/utils.js');
      const { NOSTR_PRIVKEY, WALLET_XONLY_ODD, MINT_1 } = await import('@/lib/cashu/testVectors');
      const usdOnlyNutzapInfo = finalizeEvent({
        kind: 10019,
        created_at: V9_NUTZAP_INFO.created_at + 20,
        content: '',
        tags: [
          ['mint', MINT_1, 'usd'],
          ['pubkey', WALLET_XONLY_ODD],
        ],
      }, hexToBytes(NOSTR_PRIVKEY));
      mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'found', event: usdOnlyNutzapInfo });

      const { result } = setup();
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));

      expect(result.current.nutzapInfo).not.toBeNull();
      expect(result.current.canReceive).toBe(false);
    });

    it('pays an already-issued invoice directly via WebLN even after the creator removes their Lightning address', async () => {
      mocks.hasWallet = false;
      const rejectionError = Object.assign(new Error('Prompt dismissed'), { name: 'RejectionError' });
      const sendPayment = vi.fn()
        .mockRejectedValueOnce(new Error('user declined'))
        .mockRejectedValueOnce(rejectionError)
        .mockResolvedValueOnce({ preimage: 'ok' });
      const webln = { sendPayment } as unknown as WebLNProvider;
      const { result, rerender, onSuccess } = setup(webln);
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));

      // First zap issues an invoice and leaves it displayed after WebLN declines.
      await act(() => result.current.zap(21, 'Initial'));
      expect(result.current.invoice).toBe('lnbc1invoice');
      expect(result.current.issuedInvoice?.amount).toBe(21);
      expect(sendPayment).toHaveBeenCalledTimes(1);

      // Creator removes their Lightning address while the invoice is displayed.
      mocks.authorMetadata = {};
      mocks.resolveZapEndpoint.mockResolvedValue(null);
      mocks.resolveZapEndpoint.mockClear();
      mocks.fetchZapInvoice.mockClear();
      mocks.toast.mockClear();
      rerender();

      // A definite failure during direct WebLN retry tells the user the invoice
      // remains ready below (not that another payment rail is being tried).
      await act(() => result.current.payInvoiceWithWebLN());
      expect(sendPayment).toHaveBeenCalledTimes(2);
      expect(sendPayment).toHaveBeenLastCalledWith('lnbc1invoice');
      expect(result.current.invoice).toBe('lnbc1invoice');
      expect(result.current.issuedInvoice?.amount).toBe(21);
      expect(mocks.toast).toHaveBeenLastCalledWith(expect.objectContaining({
        title: 'zapDialog.weblnFailedTitle',
        description: 'zapDialog.weblnRetryFailedDescription',
        variant: 'destructive',
      }));

      // Clicking "Pay with WebLN" again pays the already-issued invoice directly
      // without re-resolving LNURL or fetching a new invoice.
      await act(() => result.current.payInvoiceWithWebLN());
      expect(sendPayment).toHaveBeenCalledTimes(3);
      expect(sendPayment).toHaveBeenLastCalledWith('lnbc1invoice');
      expect(mocks.resolveZapEndpoint).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
      expect(result.current.invoice).toBeNull();
      expect(result.current.issuedInvoice).toBeNull();
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(toastTitles()).toContain('zapDialog.zappedTitle');
    });

    it('surfaces the wallet storage failure toast for Cashu-only recipients instead of saying the creator cannot receive zaps', async () => {
      mocks.nutzapsEnabled = true;
      mocks.authorMetadata = {};
      mocks.resolveZapEndpoint.mockResolvedValue(null);
      mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'found', event: V9_NUTZAP_INFO });
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.sendNutzap.mockResolvedValue({
        status: 'failed',
        reason: 'storage-error',
        message: 'disk full',
      });

      const { result } = setup();
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));
      mocks.toast.mockClear();

      await act(() => result.current.zap(21, 'Storage test'));
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);
      expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
        title: 'zapDialog.walletStorageFailedTitle',
        description: 'zapDialog.walletStorageFailedDescription',
        variant: 'destructive',
      }));
      expect(toastTitles()).not.toContain('zapDialog.cannotReceiveTitle');
    });

    it('rechecks Lightning eligibility when the zap dialog reopens and supports explicit retry after a transient LNURL outage', async () => {
      // First open hits a transient LNURL failure (resolved as null).
      mocks.resolveZapEndpoint.mockResolvedValueOnce(null);
      const { result, rerender } = setup(null, true);
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));
      expect(result.current.canReceive).toBe(false);
      expect(result.current.canRetryEligibility).toBe(true);

      // Closing and reopening the mounted dialog rechecks eligibility and recovers.
      mocks.resolveZapEndpoint.mockResolvedValueOnce('https://pay.example.com/cb');
      rerender({ isEnabled: false });
      rerender({ isEnabled: true });
      await waitFor(() => expect(result.current.canReceive).toBe(true));

      // Explicit retry also rechecks after another transient failure while open.
      mocks.resolveZapEndpoint.mockResolvedValueOnce(null);
      act(() => result.current.retryEligibility());
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));
      expect(result.current.canReceive).toBe(false);

      mocks.resolveZapEndpoint.mockResolvedValueOnce('https://pay.example.com/cb');
      act(() => result.current.retryEligibility());
      await waitFor(() => expect(result.current.canReceive).toBe(true));
    });

    it('skips Divine wallet melt and continues Lightning fallback to NWC after a pre-dispatch Cashu storage-error', async () => {
      mocks.nutzapsEnabled = true;
      mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
      mocks.nwcSendPayment.mockResolvedValue({ preimage: '00' });
      mocks.fetchUserNutzapInfo.mockResolvedValue({ status: 'found', event: V9_NUTZAP_INFO });
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.sendNutzap.mockResolvedValue({
        status: 'failed',
        reason: 'storage-error',
        message: 'disk full',
      });
      mocks.wallet.payInvoice.mockRejectedValue(new Error('disk full'));

      const { result, onSuccess } = setup();
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));

      await act(() => result.current.zap(21, 'Fallback after storage failure'));

      expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);
      expect(mocks.wallet.payInvoice).not.toHaveBeenCalled();
      expect(mocks.nwcSendPayment).toHaveBeenCalledWith(mocks.nwcConnection, 'lnbc1invoice');
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(toastTitles()).toContain('zapDialog.zappedTitle');
    });

    it('refreshes the creator profile on dialog reopen and explicit retry so a newly added Lightning address becomes usable even with nutzaps off', async () => {
      mocks.nutzapsEnabled = false;
      mocks.authorMetadata = {};
      mocks.resolveZapEndpoint.mockResolvedValue('https://pay.example.com/cb');

      const { result, rerender } = setup(null, true);
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));
      expect(result.current.canReceive).toBe(false);
      // Even with no cached Lightning address and nutzaps disabled, retry stays available.
      expect(result.current.canRetryEligibility).toBe(true);
      expect(mocks.authorRefetch).toHaveBeenCalledTimes(1);

      // Creator adds their first Lightning address; closing and reopening triggers a profile refresh.
      mocks.authorRefetch.mockImplementationOnce(async () => {
        mocks.authorMetadata = { lud16: 'new@pay.example.com' };
        return {};
      });
      rerender({ isEnabled: false });
      rerender({ isEnabled: true });
      await waitFor(() => expect(mocks.authorRefetch).toHaveBeenCalledTimes(2));
      rerender({ isEnabled: true });
      await waitFor(() => expect(result.current.canReceive).toBe(true));

      // Explicit retry also refreshes the profile.
      act(() => result.current.retryEligibility());
      expect(mocks.authorRefetch).toHaveBeenCalledTimes(3);
    });

    it('keeps an interrupted WebLN payment pending on both initial send and direct retry instead of offering double payment', async () => {
      mocks.hasWallet = false;

      // 1. Initial zap() hits an indeterminate transport error (TypeError: Failed to fetch):
      // must stop as pending and not display the invoice for double payment.
      const interruptedInitial = weblnWith(async () => {
        throw new TypeError('Failed to fetch');
      });
      const first = setup(interruptedInitial);
      await waitFor(() => expect(first.result.current.isResolvingRecipient).toBe(false));
      await act(() => first.result.current.zap(21, 'Interrupted initial'));
      expect(first.result.current.invoice).toBeNull();
      expect(toastTitles()).toEqual(['zapDialog.pendingTitle']);

      // 2. Direct payInvoiceWithWebLN() retry hits an indeterminate transport error:
      // must clear the invoice and report pending (never weblnRetryFailedDescription).
      mocks.toast.mockClear();
      const sendPayment = vi.fn()
        .mockRejectedValueOnce(new Error('User rejected'))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));
      const retryWebln = { sendPayment } as unknown as WebLNProvider;
      const second = setup(retryWebln);
      await waitFor(() => expect(second.result.current.isResolvingRecipient).toBe(false));

      await act(() => second.result.current.zap(21, 'Initial decline'));
      expect(second.result.current.invoice).toBe('lnbc1invoice');
      mocks.toast.mockClear();

      await act(() => second.result.current.payInvoiceWithWebLN());
      expect(second.result.current.invoice).toBeNull();
      expect(second.result.current.issuedInvoice).toBeNull();
      expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
        title: 'zapDialog.pendingTitle',
        description: 'zapDialog.pendingDescription',
      }));
      expect(toastTitles()).not.toContain('zapDialog.weblnFailedTitle');

      // 3. Ambiguous TimeoutError mentioning rejection phrases must also stay
      // pending on both initial send and direct WebLN retry.
      mocks.toast.mockClear();
      const ambiguousTimeout = Object.assign(
        new Error('Timed out checking whether the user rejected the payment.'),
        { name: 'TimeoutError' },
      );
      const third = setup(weblnWith(async () => {
        throw ambiguousTimeout;
      }));
      await waitFor(() => expect(third.result.current.isResolvingRecipient).toBe(false));
      await act(() => third.result.current.zap(21, 'Ambiguous timeout initial'));
      expect(third.result.current.invoice).toBeNull();
      expect(toastTitles()).toEqual(['zapDialog.pendingTitle']);

      mocks.toast.mockClear();
      const retryTimeoutSendPayment = vi.fn()
        .mockRejectedValueOnce(new Error('User rejected'))
        .mockRejectedValueOnce(ambiguousTimeout);
      const fourth = setup({ sendPayment: retryTimeoutSendPayment } as unknown as WebLNProvider);
      await waitFor(() => expect(fourth.result.current.isResolvingRecipient).toBe(false));
      await act(() => fourth.result.current.zap(21, 'Initial decline before timeout'));
      expect(fourth.result.current.invoice).toBe('lnbc1invoice');
      mocks.toast.mockClear();

      await act(() => fourth.result.current.payInvoiceWithWebLN());
      expect(fourth.result.current.invoice).toBeNull();
      expect(fourth.result.current.issuedInvoice).toBeNull();
      expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
        title: 'zapDialog.pendingTitle',
        description: 'zapDialog.pendingDescription',
      }));
      expect(toastTitles()).not.toContain('zapDialog.weblnFailedTitle');
    });
  });

  describe('an account that may not send zaps', () => {
    const everyWayOfPaying = () => {
      mocks.nutzapsEnabled = true;
      mocks.nostrQuery.mockResolvedValue([V9_NUTZAP_INFO]);
      mocks.wallet.canNutzap.mockReturnValue(true);
      mocks.wallet.sendNutzap.mockResolvedValue({ status: 'paid', spent: 21 });
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
      mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
      mocks.nwcSendPayment.mockResolvedValue({ preimage: '00' });
      return weblnWith(async () => ({}));
    };

    it.each([
      ['restricted', 'zapDialog.pausedTitle', 'zapDialog.pausedDescription'],
      ['unknown', 'zapDialog.checkFailedTitle', 'zapDialog.checkFailedDescription'],
    ] as const)('pays nothing, by any way of paying, while its standing is %s', async (standing, title, description) => {
      mocks.confirmStanding.mockResolvedValue(standing);
      const webln = everyWayOfPaying();
      const { result, onSuccess } = setup(webln);
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));

      await act(() => result.current.zap(21, ''));

      expect(mocks.wallet.settleEarlierNutzap).not.toHaveBeenCalled();
      expect(mocks.wallet.sendNutzap).not.toHaveBeenCalled();
      expect(mocks.signEvent).not.toHaveBeenCalled();
      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
      expect(mocks.wallet.payInvoice).not.toHaveBeenCalled();
      expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
      expect(webln.sendPayment).not.toHaveBeenCalled();
      expect(result.current.invoice).toBeNull();
      expect(onSuccess).not.toHaveBeenCalled();
      // A failed check is not called a pause: that would read as a restriction.
      expect(mocks.toast).toHaveBeenCalledWith({ title, description, variant: 'destructive' });
      // The button is free again for another try.
      expect(result.current.isZapping).toBe(false);
    });

    it('checks the account\'s standing afresh for each zap', async () => {
      const { result } = setup(everyWayOfPaying());
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));
      await act(() => result.current.zap(21, ''));
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);

      mocks.confirmStanding.mockResolvedValue('restricted');
      await act(() => result.current.zap(21, ''));
      expect(mocks.confirmStanding).toHaveBeenCalledTimes(2);
      expect(mocks.wallet.sendNutzap).toHaveBeenCalledTimes(1);
    });

    it('does not itself keep the standing check switched on, so a closed dialog asks a prompting signer for nothing', () => {
      setup();
      expect(mocks.walletHookOptions.every((options) => !options?.active)).toBe(true);
    });

    it('pays once when the button is tapped again while the account is still being checked', async () => {
      let release!: (standing: 'allowed') => void;
      mocks.confirmStanding.mockReturnValue(new Promise((resolve) => {
        release = resolve;
      }));
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
      const { result } = setup();

      let first!: Promise<void>;
      let second!: Promise<void>;
      act(() => {
        first = result.current.zap(21, '');
        second = result.current.zap(21, '');
      });
      // Shown as busy from the first tap, before the check has answered.
      await waitFor(() => expect(result.current.isZapping).toBe(true));
      await act(async () => {
        release('allowed');
        await Promise.all([first, second]);
      });

      expect(mocks.confirmStanding).toHaveBeenCalledTimes(1);
      expect(mocks.fetchZapInvoice).toHaveBeenCalledTimes(1);
      expect(mocks.wallet.payInvoice).toHaveBeenCalledTimes(1);
      expect(result.current.isZapping).toBe(false);
    });

    it('stops, and pays by no other wallet, when the built-in wallet refuses a nutzap because the account was restricted mid-zap', async () => {
      const webln = everyWayOfPaying();
      mocks.wallet.sendNutzap.mockResolvedValue({ status: 'failed', reason: 'paused' });
      // Clear when the zap began, restricted by the time the wallet was asked to pay.
      mocks.confirmStanding.mockResolvedValueOnce('allowed').mockResolvedValue('restricted');
      const { result, onSuccess } = setup(webln);
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));

      await act(() => result.current.zap(21, ''));

      expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
      expect(mocks.wallet.payInvoice).not.toHaveBeenCalled();
      expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
      expect(webln.sendPayment).not.toHaveBeenCalled();
      expect(result.current.invoice).toBeNull();
      expect(onSuccess).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith({ title: 'zapDialog.pausedTitle', description: 'zapDialog.pausedDescription', variant: 'destructive' });
    });

    it('stops, and pays by no other wallet, when the built-in wallet refuses the invoice because the account was restricted mid-zap', async () => {
      const webln = everyWayOfPaying();
      mocks.wallet.canNutzap.mockReturnValue(false);
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'failed', reason: 'paused' });
      mocks.confirmStanding.mockResolvedValueOnce('allowed').mockResolvedValue('restricted');
      const { result } = setup(webln);
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));

      await act(() => result.current.zap(21, ''));

      expect(mocks.wallet.payInvoice).toHaveBeenCalledTimes(1);
      expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
      expect(webln.sendPayment).not.toHaveBeenCalled();
      // No invoice is left on screen to pay by hand either.
      expect(result.current.invoice).toBeNull();
      expect(mocks.toast).toHaveBeenCalledWith({ title: 'zapDialog.pausedTitle', description: 'zapDialog.pausedDescription', variant: 'destructive' });
    });

    it('says the account could not be checked, not that it is restricted, when the wallet paused because a check failed', async () => {
      const webln = everyWayOfPaying();
      mocks.wallet.sendNutzap.mockResolvedValue({ status: 'failed', reason: 'paused' });
      mocks.confirmStanding.mockResolvedValueOnce('allowed').mockResolvedValue('unknown');
      const { result } = setup(webln);
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));

      await act(() => result.current.zap(21, ''));

      expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
      expect(webln.sendPayment).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'zapDialog.checkFailedTitle',
        description: 'zapDialog.checkFailedDescription',
        variant: 'destructive',
      });
    });

    it.each(['restricted', 'unknown'] as const)(
      'asks once more before an outside wallet pays, and stops if the account is %s by then',
      async (later) => {
        // No built-in wallet is tried here (it holds too little), so nothing else would notice.
        const webln = everyWayOfPaying();
        mocks.wallet.canNutzap.mockReturnValue(false);
        mocks.walletSnapshot = { status: 'ready', total: 0 };
        mocks.confirmStanding.mockResolvedValueOnce('allowed').mockResolvedValue(later);
        const { result } = setup(webln);
        await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));

        await act(() => result.current.zap(21, ''));

        expect(mocks.wallet.payInvoice).not.toHaveBeenCalled();
        expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
        expect(webln.sendPayment).not.toHaveBeenCalled();
        // And no invoice is left on screen to pay by hand.
        expect(result.current.invoice).toBeNull();
      },
    );

    it('still moves on to another wallet when the built-in wallet fails for any other reason', async () => {
      const webln = everyWayOfPaying();
      mocks.wallet.canNutzap.mockReturnValue(false);
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'failed', reason: 'insufficient-balance' });
      const { result } = setup(webln);
      await waitFor(() => expect(result.current.isResolvingRecipient).toBe(false));

      await act(() => result.current.zap(21, ''));
      expect(mocks.nwcSendPayment).toHaveBeenCalledTimes(1);
    });

    it('uses the wallet as it is after the check, not the one it was rendered with', async () => {
      // Rendered before the account's standing was known, so there was no wallet then.
      mocks.hasWallet = false;
      mocks.wallet.payInvoice.mockResolvedValue({ status: 'paid', spent: 22 });
      mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
      const { result } = setup();
      // The check confirms the account, and with that the wallet opens.
      mocks.confirmStanding.mockImplementation(async () => {
        mocks.hasWallet = true;
        return 'allowed';
      });

      await act(() => result.current.zap(21, ''));

      expect(mocks.wallet.payInvoice).toHaveBeenCalledTimes(1);
      expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
    });
  });
});
