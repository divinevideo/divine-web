import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebLNProvider } from 'webln';

import { V9_NUTZAP_INFO } from '@/lib/cashu/testVectors';
import { NwcPaymentError } from '@/lib/zaps/nwcOutcome';
import { useZaps } from './useZaps';

const CREATOR = 'aa'.repeat(32);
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
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.t }),
}));
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: { query: mocks.nostrQuery } }) }));
vi.mock('@/config/wallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/wallet')>()),
  isNutzapSendEnabled: () => mocks.nutzapsEnabled,
}));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/hooks/useAppContext', () => ({ useAppContext: () => ({ config: { relayUrl: 'wss://relay.divine.video' } }) }));
vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({ data: { metadata: { lud16: 'creator@pay.example.com' } }, isLoading: false }),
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
      openWallet: async () => (mocks.hasWallet ? { ...mocks.wallet, getSnapshot: () => mocks.walletSnapshot } : null),
      wallet: null,
      snapshot: mocks.walletSnapshot,
      available: mocks.hasWallet,
      load: vi.fn(),
    };
  },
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

function setup(webln: WebLNProvider | null = null) {
  const onSuccess = vi.fn();
  const hook = renderHook(() => useZaps(TARGET, webln, onSuccess), { wrapper });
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
  mocks.wallet.canNutzap.mockReturnValue(false);
  mocks.wallet.settleEarlierNutzap.mockResolvedValue(null);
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
    await act(() => result.current.zap(0, ''));
    await act(() => result.current.zap(1.5, ''));
    expect(mocks.resolveZapEndpoint).not.toHaveBeenCalled();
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
      mocks.nostrQuery.mockResolvedValue([V9_NUTZAP_INFO]);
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
