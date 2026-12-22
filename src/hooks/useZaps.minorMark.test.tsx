// ABOUTME: A zap under way when the account is marked as a minor, with the real useCashuWallet standing checks
// ABOUTME: No wallet, built-in or outside, may pay once the mark has arrived, however late in the zap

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

const ACCOUNT = 'bb'.repeat(32);

const mocks = vi.hoisted(() => ({
  minor: { isKnown: true, state: 'not_protected' } as { isKnown: boolean; state: string },
  account: '',
  signer: {} as object,
  toast: vi.fn(),
  // Stands for useNWC's sendPayment: it loads the wallet tools, asks `mayPay`
  // if given, and only then sends the request (`nwcPay`). See useNWC.test.ts.
  nwcSendPayment: vi.fn<(
    connection: unknown,
    invoice: string,
    options?: { mayPay?: () => Promise<boolean> },
  ) => Promise<{ preimage: string }>>(),
  nwcToolsLoad: vi.fn(async () => {}),
  nwcPay: vi.fn(async (_invoice: string) => ({ preimage: '00' })),
  nwcConnection: { connectionString: 'nostr+walletconnect://x', isConnected: true } as
    null | { connectionString: string; isConnected: boolean },
  fetchZapInvoice: vi.fn(async () => 'lnbc1invoice'),
  settleEarlierNutzap: vi.fn(async (): Promise<object | null> => null),
  // The built-in wallet: empty unless a test funds it, and nutzaps off unless a test turns them on.
  walletTotal: 0,
  nutzapSend: false,
  payInvoice: vi.fn<(...args: unknown[]) => Promise<object>>(async () => ({ status: 'paid' })),
  canNutzap: vi.fn(() => true),
  sendNutzap: vi.fn<(...args: unknown[]) => Promise<object>>(async () => ({ status: 'paid', delivered: 21 })),
  fetchRouting: vi.fn(async (): Promise<object | null> => ({ mints: [] })),
  // Hooks hand back the same objects on every render, as the real ones do.
  nostr: {},
  enforcement: { state: 'clear', failed: false, confirm: vi.fn(async (): Promise<string> => 'clear') },
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: mocks.nostr }) }));
vi.mock('@/config/wallet', () => ({
  getDefaultCashuMints: () => [],
  getLightningAddressApiUrl: () => null,
  isCashuWalletEnabled: () => true,
  isNutzapSendEnabled: () => mocks.nutzapSend,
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
    user: { pubkey: mocks.account },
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
vi.mock('@/lib/zaps/nutzapInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/zaps/nutzapInfo')>()),
  fetchVerifiedNutzapInfo: mocks.fetchRouting,
}));
// A built-in wallet holding `walletTotal`. Empty, the zap goes on to an outside wallet.
// Like the real one, it refuses to pay while the app has paused it.
vi.mock('@/lib/cashu/wallet', () => ({
  CashuWallet: class {
    constructor(private readonly deps: { paused: () => boolean }) {}
    private snapshot = { status: 'ready', total: mocks.walletTotal, mints: [] };
    subscribe = () => () => {};
    getSnapshot = () => this.snapshot;
    load = async () => {};
    resume = async () => {};
    refresh = async () => {};
    claimNutzaps = async () => 0;
    syncLightningAddress = async () => 0;
    settleEarlierNutzap = mocks.settleEarlierNutzap;
    payInvoice = (...args: unknown[]) => (this.deps.paused()
      ? Promise.resolve({ status: 'failed', reason: 'paused' })
      : mocks.payInvoice(...args));
    canNutzap = mocks.canNutzap;
    sendNutzap = (...args: unknown[]) => (this.deps.paused()
      ? Promise.resolve({ status: 'failed', reason: 'paused' })
      : mocks.sendNutzap(...args));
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

/** What changes while a zap waits on a slow step. */
type MidZapChange = 'mark' | 'unmount' | 'renew' | 'switch';

function changeMidZap(change: MidZapChange, { rerender, unmount }: { rerender: () => void; unmount: () => void }) {
  if (change === 'unmount') return unmount();
  if (change === 'mark') mocks.minor = { isKnown: true, state: 'protected' };
  // Same account, new signer: the account's verdict has to be read again.
  if (change === 'renew') mocks.signer = { signEvent: async (event: object) => event };
  if (change === 'switch') {
    mocks.account = 'ee'.repeat(32);
    mocks.signer = { signEvent: async (event: object) => event };
  }
  rerender();
}

// The mark is refused as such. Every other change leaves no verdict for the
// account the zap was for, so it is refused as a check that could not be made.
const MID_ZAP_CHANGES = [
  ['the mark arrives', 'mark', 'zapDialog.pausedTitle'],
  ['the zap button goes away', 'unmount', 'zapDialog.checkFailedTitle'],
  ['the hosted session is renewed', 'renew', 'zapDialog.checkFailedTitle'],
  ['another account signs in', 'switch', 'zapDialog.checkFailedTitle'],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  resetCashuWallets();
  mocks.minor = { isKnown: true, state: 'not_protected' };
  mocks.account = ACCOUNT;
  mocks.signer = { signEvent: async (event: object) => ({ ...event, id: 'id', pubkey: ACCOUNT, sig: 'sig' }) };
  mocks.nwcConnection = { connectionString: 'nostr+walletconnect://x', isConnected: true };
  mocks.nwcToolsLoad.mockResolvedValue(undefined);
  mocks.nwcPay.mockResolvedValue({ preimage: '00' });
  mocks.nwcSendPayment.mockImplementation(async (_connection, invoice, options) => {
    await mocks.nwcToolsLoad();
    if (options?.mayPay && !(await options.mayPay().catch(() => false))) {
      throw new NwcPaymentError('Payment stopped before it was sent', 'failed');
    }
    return mocks.nwcPay(invoice);
  });
  mocks.fetchZapInvoice.mockResolvedValue('lnbc1invoice');
  mocks.settleEarlierNutzap.mockResolvedValue(null);
  // A test may make one check fail; that must not carry over to the next test.
  mocks.enforcement.confirm.mockReset();
  mocks.enforcement.confirm.mockResolvedValue('clear');
  mocks.walletTotal = 0;
  mocks.nutzapSend = false;
  mocks.payInvoice.mockResolvedValue({ status: 'paid' });
  mocks.canNutzap.mockReturnValue(true);
  mocks.sendNutzap.mockResolvedValue({ status: 'paid', delivered: 21 });
  mocks.fetchRouting.mockResolvedValue({ mints: [] });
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

    expect(mocks.nwcSendPayment).toHaveBeenCalledWith(mocks.nwcConnection, 'lnbc1invoice', expect.anything());
    expect(mocks.nwcPay).toHaveBeenCalledWith('lnbc1invoice');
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
    mocks.nwcPay.mockImplementation(async () => {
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
    mocks.nwcPay.mockRejectedValue(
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

describe('a zap paid through NWC while its wallet tools load', () => {
  // The first NWC payment after a page load fetches the wallet tools, which can take seconds.
  async function zapHeldAtNwcTools({ withWebln = true } = {}) {
    const tools = hold(undefined);
    mocks.nwcToolsLoad.mockImplementationOnce(tools.step);
    const webln = { sendPayment: vi.fn(async () => ({ preimage: 'pre' })) } as unknown as WebLNProvider;
    const rendered = setup(withWebln ? webln : null);
    let zapping!: Promise<void>;
    act(() => {
      zapping = rendered.result.current.zap(21, '');
    });
    await waitFor(() => expect(tools.reached).toHaveBeenCalled());
    const finish = () => act(async () => {
      tools.release();
      await zapping;
    });
    return { ...rendered, webln, finish };
  }

  it('pays once they have loaded when nothing changes', async () => {
    const { finish, webln, onSuccess } = await zapHeldAtNwcTools();
    await finish();

    expect(mocks.nwcPay).toHaveBeenCalledWith('lnbc1invoice');
    expect(webln.sendPayment).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalled();
  });

  it.each(MID_ZAP_CHANGES)('sends nothing, and leaves WebLN alone, when %s while they load', async (_label, change, title) => {
    const { finish, rerender, unmount, webln, onSuccess } = await zapHeldAtNwcTools();
    changeMidZap(change, { rerender, unmount });
    await finish();

    expect(mocks.nwcPay).not.toHaveBeenCalled();
    expect(webln.sendPayment).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual([title]);
  });

  it.each([
    ['with WebLN to fall back on', true],
    ['with no other wallet', false],
  ] as const)('refuses when the check made once they have loaded cannot answer, %s', async (_label, withWebln) => {
    const { finish, result, webln, onSuccess } = await zapHeldAtNwcTools({ withWebln });
    // The check right before NWC sends fails, this once. Asked again, it would say clear.
    mocks.enforcement.confirm.mockRejectedValueOnce(new Error('check failed'));
    await finish();

    expect(mocks.nwcPay).not.toHaveBeenCalled();
    expect(webln.sendPayment).not.toHaveBeenCalled();
    // Nor is the invoice left to pay by hand.
    expect(result.current.invoice).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual(['zapDialog.checkFailedTitle']);
  });
});

describe('a zap left with only the invoice after an outside wallet fails', () => {
  // Trying a wallet can take seconds before it fails outright. The invoice to
  // pay by hand is the last way of paying, so it too needs the account's leave.

  /** Starts a zap whose NWC request is held, then fails outright. There is no WebLN. */
  async function zapHeldInFailingNwc() {
    const request = hold(undefined);
    mocks.nwcPay.mockImplementation(async () => {
      await request.step();
      throw new NwcPaymentError('Insufficient balance in connected wallet.', 'failed', 'INSUFFICIENT_BALANCE');
    });
    const rendered = setup();
    let zapping!: Promise<void>;
    act(() => {
      zapping = rendered.result.current.zap(21, '');
    });
    await waitFor(() => expect(request.reached).toHaveBeenCalled());
    const finish = () => act(async () => {
      request.release();
      await zapping;
    });
    return { ...rendered, finish };
  }

  /** Starts a zap with no NWC whose WebLN prompt is held, then refused. */
  async function zapHeldInRefusedWebln() {
    mocks.nwcConnection = null;
    const prompt = hold(undefined);
    const webln = {
      sendPayment: vi.fn(async () => {
        await prompt.step();
        throw new Error('User rejected');
      }),
    } as unknown as WebLNProvider;
    const rendered = setup(webln);
    let zapping!: Promise<void>;
    act(() => {
      zapping = rendered.result.current.zap(21, '');
    });
    await waitFor(() => expect(prompt.reached).toHaveBeenCalled());
    const finish = () => act(async () => {
      prompt.release();
      await zapping;
    });
    return { ...rendered, finish };
  }

  it.each([
    ['NWC fails', zapHeldInFailingNwc, 'zapDialog.nwcFailedTitle'],
    ['WebLN is refused', zapHeldInRefusedWebln, 'zapDialog.weblnFailedTitle'],
  ] as const)('shows the invoice when nothing changes while %s', async (_label, start, failedTitle) => {
    const { finish, result } = await start();
    await finish();

    expect(result.current.invoice).toBe('lnbc1invoice');
    expect(toastTitles()).toEqual([failedTitle]);
  });

  it.each(MID_ZAP_CHANGES)('shows no invoice when %s while NWC fails', async (_label, change, title) => {
    const { finish, rerender, unmount, result, onSuccess } = await zapHeldInFailingNwc();
    changeMidZap(change, { rerender, unmount });
    await finish();

    expect(result.current.invoice).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual(['zapDialog.nwcFailedTitle', title]);
  });

  it.each(MID_ZAP_CHANGES)('shows no invoice when %s while WebLN asks and is refused', async (_label, change, title) => {
    const { finish, rerender, unmount, result, onSuccess } = await zapHeldInRefusedWebln();
    changeMidZap(change, { rerender, unmount });
    await finish();

    expect(result.current.invoice).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual(['zapDialog.weblnFailedTitle', title]);
  });
});

describe('a zap under way with a funded built-in wallet', () => {
  beforeEach(() => {
    mocks.walletTotal = 1000;
  });

  it('pays from the built-in wallet when nothing changes while the invoice is fetched', async () => {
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

    expect(mocks.payInvoice).toHaveBeenCalledWith('lnbc1invoice', { maxAmount: 21 });
    expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalled();
  });

  it.each(MID_ZAP_CHANGES)('pays nothing from it when %s while the invoice is fetched', async (_label, change, title) => {
    const invoice = hold('lnbc1invoice');
    mocks.fetchZapInvoice.mockImplementation(invoice.step);
    const { result, rerender, unmount, onSuccess } = setup();

    let zapping!: Promise<void>;
    act(() => {
      zapping = result.current.zap(21, '');
    });
    await waitFor(() => expect(invoice.reached).toHaveBeenCalled());
    changeMidZap(change, { rerender, unmount });
    await act(async () => {
      invoice.release();
      await zapping;
    });

    expect(mocks.payInvoice).not.toHaveBeenCalled();
    expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual([title]);
  });

  /** Starts a zap with nutzaps on, held while it refreshes the recipient's routing. */
  async function zapHeldAtRouting() {
    mocks.nutzapSend = true;
    const rendered = setup();
    // The dialog reads the routing once when it opens; the zap reads it again.
    await waitFor(() => expect(mocks.fetchRouting).toHaveBeenCalledTimes(1));
    const routing = hold({ mints: [] });
    mocks.fetchRouting.mockImplementationOnce(routing.step);
    let zapping!: Promise<void>;
    act(() => {
      zapping = rendered.result.current.zap(21, '');
    });
    await waitFor(() => expect(routing.reached).toHaveBeenCalled());
    const finish = () => act(async () => {
      routing.release();
      await zapping;
    });
    return { ...rendered, finish };
  }

  it('sends a nutzap when nothing changes while the routing is refreshed', async () => {
    const { finish, onSuccess } = await zapHeldAtRouting();
    await finish();

    expect(mocks.sendNutzap).toHaveBeenCalledTimes(1);
    expect(mocks.fetchZapInvoice).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalled();
  });

  it.each(MID_ZAP_CHANGES)('sends no nutzap when %s while the routing is refreshed', async (_label, change, title) => {
    const { finish, rerender, unmount, onSuccess } = await zapHeldAtRouting();
    changeMidZap(change, { rerender, unmount });
    await finish();

    expect(mocks.sendNutzap).not.toHaveBeenCalled();
    expect(mocks.payInvoice).not.toHaveBeenCalled();
    expect(mocks.nwcSendPayment).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toastTitles()).toEqual([title]);
  });
});
