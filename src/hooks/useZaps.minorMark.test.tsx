// ABOUTME: A zap under way when the account is marked as a minor, with the real useCashuWallet standing checks
// ABOUTME: An outside wallet (NWC or WebLN) must not pay once the mark has arrived, however late in the zap

import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebLNProvider } from 'webln';

import { resetCashuWallets } from '@/hooks/useCashuWallet';
import { NwcPaymentError } from '@/lib/zaps/nwcOutcome';
import { useZaps } from './useZaps';

const CREATOR = 'cc'.repeat(32);
const TARGET = { pubkey: CREATOR, event: { id: 'dd'.repeat(32), kind: 34236, dTag: 'loop-1' } };

const mocks = vi.hoisted(() => ({
  minor: { isKnown: true, state: 'not_protected' } as { isKnown: boolean; state: string },
  signer: {} as object,
  toast: vi.fn(),
  nwcSendPayment: vi.fn(async () => ({ preimage: '00' })),
  nwcConnection: { connectionString: 'nostr+walletconnect://x', isConnected: true } as
    null | { connectionString: string; isConnected: boolean },
  fetchZapInvoice: vi.fn(async () => 'lnbc1invoice'),
  settleEarlierNutzap: vi.fn(async (): Promise<object | null> => null),
  // Hooks hand back the same objects on every render, as the real ones do.
  nostr: {},
  enforcement: { state: 'clear', failed: false, confirm: async () => 'clear' },
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: mocks.nostr }) }));
vi.mock('@/config/wallet', () => ({
  getDefaultCashuMints: () => [],
  getLightningAddressApiUrl: () => null,
  isCashuWalletEnabled: () => true,
  isNutzapSendEnabled: () => false,
}));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/hooks/useAppContext', () => ({ useAppContext: () => ({ config: { relayUrl: 'wss://relay.divine.video' } }) }));
vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({
    data: { metadata: { lud16: 'creator@pay.example.com' } },
    isLoading: false,
    isFetching: false,
    refetch: async () => ({}),
  }),
}));
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: { pubkey: 'bb'.repeat(32) },
    signer: mocks.signer,
    isHostedAccount: true,
    isAuthPending: false,
  }),
}));
vi.mock('@/hooks/useNWCContext', () => ({
  useNWC: () => ({ sendPayment: mocks.nwcSendPayment, getActiveConnection: () => mocks.nwcConnection }),
}));
// The verdict the app holds for the signed-in account; the tests change it mid-zap.
vi.mock('@/hooks/useProtectedMinorStatus', () => ({ useProtectedMinorStatus: () => mocks.minor }));
vi.mock('@/hooks/useAccountEnforcement', () => ({ useAccountEnforcement: () => mocks.enforcement }));
vi.mock('@/lib/zaps/zapRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/zaps/zapRequest')>()),
  resolveZapEndpoint: async () => 'https://pay.example.com/cb',
  fetchZapInvoice: mocks.fetchZapInvoice,
}));
// A built-in wallet that holds nothing, so the zap goes on to an outside wallet.
vi.mock('@/lib/cashu/wallet', () => ({
  CashuWallet: class {
    private snapshot = { status: 'ready', total: 0, mints: [] };
    subscribe = () => () => {};
    getSnapshot = () => this.snapshot;
    load = async () => {};
    resume = async () => {};
    refresh = async () => {};
    claimNutzaps = async () => 0;
    syncLightningAddress = async () => 0;
    settleEarlierNutzap = mocks.settleEarlierNutzap;
    payInvoice = vi.fn();
  },
}));
vi.mock('@/lib/cashu/mint', () => ({ createMintOps: vi.fn() }));
vi.mock('@/lib/cashu/walletStore', () => ({ createIndexedDbWalletStore: vi.fn() }));
vi.mock('@/lib/cashu/lightningAddress', () => ({ createLightningAddressApi: vi.fn() }));
vi.mock('@/lib/zaps/blockedSenders', () => ({
  loadBlockedSenders: async () => new Set<string>(),
  rememberedMuteListOf: () => undefined,
}));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function setup(webln: WebLNProvider | null = null) {
  const onSuccess = vi.fn();
  return { ...renderHook(() => useZaps(TARGET, webln, onSuccess), { wrapper }), onSuccess };
}

/** A step of the zap that waits until the test lets it go on. */
function hold<T>(value: T) {
  let release!: () => void;
  const reached = vi.fn();
  const step = () => {
    reached();
    return new Promise<T>((resolve) => {
      release = () => resolve(value);
    });
  };
  return { step, reached, release: () => release() };
}

const toastTitles = () => mocks.toast.mock.calls.map(([options]) => options.title);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  resetCashuWallets();
  mocks.minor = { isKnown: true, state: 'not_protected' };
  mocks.signer = { signEvent: async (event: object) => ({ ...event, id: 'id', pubkey: 'bb'.repeat(32), sig: 'sig' }) };
  mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
  mocks.nwcSendPayment.mockResolvedValue({ preimage: '00' });
  mocks.fetchZapInvoice.mockResolvedValue('lnbc1invoice');
  mocks.settleEarlierNutzap.mockResolvedValue(null);
});

describe('a zap under way when the account is marked as a minor', () => {
  it('pays through NWC when nothing changes while the invoice is fetched', async () => {
    const invoice = hold('lnbc1invoice');
    mocks.fetchZapInvoice.mockImplementation(invoice.step);
    const { result, onSuccess } = setup();

    let zapping!: Promise<void>;
    act(() => {
      zapping = result.current.zap(21, '');
    });
    await waitFor(() => expect(invoice.reached).toHaveBeenCalled());
    await act(async () => {
      invoice.release();
      await zapping;
    });

    expect(mocks.nwcSendPayment).toHaveBeenCalledWith(mocks.nwcConnection, 'lnbc1invoice');
    expect(onSuccess).toHaveBeenCalled();
  });

  it('pays nothing through NWC when the mark arrives while the invoice is fetched', async () => {
    const invoice = hold('lnbc1invoice');
    mocks.fetchZapInvoice.mockImplementation(invoice.step);
    const { result, rerender, onSuccess } = setup();

    let zapping!: Promise<void>;
    act(() => {
      zapping = result.current.zap(21, '');
    });
    await waitFor(() => expect(invoice.reached).toHaveBeenCalled());
    mocks.minor = { isKnown: true, state: 'protected' };
    rerender();
    await act(async () => {
      invoice.release();
      await zapping;
    });

    expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(result.current.invoice).toBeNull();
    expect(toastTitles()).toEqual(['zapDialog.pausedTitle']);
  });

  it.each([
    ['the zap button goes away, as it does for a marked account', 'unmount'],
    ['the hosted session is renewed', 'renew'],
  ] as const)('pays nothing through NWC when %s while the invoice is fetched', async (_label, change) => {
    const invoice = hold('lnbc1invoice');
    mocks.fetchZapInvoice.mockImplementation(invoice.step);
    const { result, rerender, unmount, onSuccess } = setup();

    let zapping!: Promise<void>;
    act(() => {
      zapping = result.current.zap(21, '');
    });
    await waitFor(() => expect(invoice.reached).toHaveBeenCalled());
    if (change === 'unmount') {
      unmount();
    } else {
      // Same account, new signer: the account's verdict has to be read again.
      mocks.signer = { signEvent: async (event: object) => event };
      rerender();
    }
    await act(async () => {
      invoice.release();
      await zapping;
    });

    expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    // Refused as a check that could not be made: the verdict was not readable.
    expect(toastTitles()).toEqual(['zapDialog.checkFailedTitle']);
  });

  it('pays nothing through WebLN when the mark arrives while NWC tries and fails', async () => {
    const nwc = hold(undefined);
    mocks.nwcSendPayment.mockImplementation(async () => {
      await nwc.step();
      throw new NwcPaymentError('Insufficient balance in connected wallet.', 'failed', 'INSUFFICIENT_BALANCE');
    });
    const webln = { sendPayment: vi.fn(async () => ({ preimage: 'pre' })) } as unknown as WebLNProvider;
    const { result, rerender, onSuccess } = setup(webln);

    let zapping!: Promise<void>;
    act(() => {
      zapping = result.current.zap(21, '');
    });
    await waitFor(() => expect(nwc.reached).toHaveBeenCalled());
    mocks.minor = { isKnown: true, state: 'protected' };
    rerender();
    await act(async () => {
      nwc.release();
      await zapping;
    });

    expect(webln.sendPayment).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(result.current.invoice).toBeNull();
    expect(toastTitles()).toEqual(['zapDialog.nwcFailedTitle', 'zapDialog.pausedTitle']);
  });

  it('still moves on to WebLN after NWC fails when nothing has changed', async () => {
    mocks.nwcSendPayment.mockRejectedValue(
      new NwcPaymentError('Insufficient balance in connected wallet.', 'failed', 'INSUFFICIENT_BALANCE'),
    );
    const webln = { sendPayment: vi.fn(async () => ({ preimage: 'pre' })) } as unknown as WebLNProvider;
    const { result, onSuccess } = setup(webln);

    await act(() => result.current.zap(21, ''));

    expect(webln.sendPayment).toHaveBeenCalledWith('lnbc1invoice');
    expect(onSuccess).toHaveBeenCalled();
  });

  it('pays nothing through WebLN on a retry when the mark arrives between its two checks', async () => {
    // No NWC, and WebLN refuses the first time, so the invoice is left on screen.
    mocks.nwcConnection = null;
    const sendPayment = vi.fn()
      .mockRejectedValueOnce(new Error('User rejected'))
      .mockResolvedValue({ preimage: 'pre' });
    const { result, rerender, onSuccess } = setup({ sendPayment } as unknown as WebLNProvider);
    await act(() => result.current.zap(21, ''));
    expect(result.current.invoice).toBe('lnbc1invoice');
    sendPayment.mockClear();
    mocks.toast.mockClear();

    const earlier = hold(null);
    mocks.settleEarlierNutzap.mockImplementation(earlier.step);
    let retrying!: Promise<void>;
    act(() => {
      retrying = result.current.payInvoiceWithWebLN();
    });
    await waitFor(() => expect(earlier.reached).toHaveBeenCalled());
    mocks.minor = { isKnown: true, state: 'protected' };
    rerender();
    await act(async () => {
      earlier.release();
      await retrying;
    });

    expect(sendPayment).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual(['zapDialog.pausedTitle']);
  });
});
