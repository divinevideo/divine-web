import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetAccountEnforcementMemory, useAccountEnforcement } from './useAccountEnforcement';

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32) as string | null,
  method: 'nsec' as string,
  signer: {} as object | null,
  fetch: vi.fn(async (..._args: unknown[]): Promise<'clear' | 'enforced'> => 'clear'),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: mocks.pubkey ? { pubkey: mocks.pubkey, method: mocks.method } : undefined, signer: mocks.signer }),
}));
vi.mock('@/config/api', () => ({ API_CONFIG: { funnelcake: { baseUrl: 'https://api.example.com' } } }));
vi.mock('@/lib/accountStatus', () => ({ fetchAccountEnforcement: (...args: unknown[]) => mocks.fetch(...args) }));

function setup(options?: { enabled?: boolean }, client = newClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { ...renderHook(() => useAccountEnforcement(options), { wrapper }), client };
}

// No retry delay, so a failed check settles at once.
function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
}

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

beforeEach(() => {
  resetAccountEnforcementMemory();
  mocks.method = 'nsec';
  mocks.pubkey = 'aa'.repeat(32);
  mocks.signer = {};
  mocks.fetch.mockReset();
  mocks.fetch.mockResolvedValue('clear');
});

describe('useAccountEnforcement', () => {
  it('is unknown until the server answers, then says what it answered', async () => {
    const { result } = setup();
    expect(result.current.state).toBe('unknown');
    await waitFor(() => expect(result.current.state).toBe('clear'));
    expect(mocks.fetch).toHaveBeenCalledWith('https://api.example.com', mocks.pubkey, mocks.signer, expect.anything());
  });

  it('reports a restriction', async () => {
    mocks.fetch.mockResolvedValue('enforced');
    const { result } = setup();
    await waitFor(() => expect(result.current.state).toBe('enforced'));
  });

  it('is unknown, not clear, when the check fails', async () => {
    mocks.fetch.mockRejectedValue(new Error('Account status is unavailable (503)'));
    const { result } = setup();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2)); // one retry
    await waitFor(() => expect(result.current.state).toBe('unknown'));
  });

  it('does not ask again within a minute of an answer', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.state).toBe('clear'));
    let confirmed: string | undefined;
    await act(async () => {
      confirmed = await result.current.confirm();
    });
    expect(confirmed).toBe('clear');
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it('drops an earlier "clear" when a later check fails', async () => {
    const { result, client } = setup();
    await waitFor(() => expect(result.current.state).toBe('clear'));

    // The answer goes stale and the next check cannot reach the server.
    mocks.fetch.mockRejectedValue(new Error('Failed to fetch'));
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['account-enforcement'] });
    });
    await waitFor(() => expect(result.current.state).toBe('unknown'));
  });

  it('keeps a confirmed restriction in force when a later check fails', async () => {
    mocks.fetch.mockResolvedValue('enforced');
    const first = setup();
    await waitFor(() => expect(first.result.current.state).toBe('enforced'));
    first.unmount();

    // A new page view of the same session, where the check now fails.
    mocks.fetch.mockRejectedValue(new Error('Failed to fetch'));
    const second = setup();
    expect(second.result.current.state).toBe('enforced');
    await waitFor(() => expect(mocks.fetch.mock.calls.length).toBeGreaterThanOrEqual(3));
    // Let the failed check and its retry finish.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(second.result.current.state).toBe('enforced');

    // Only the server saying so lifts it.
    mocks.fetch.mockResolvedValue('clear');
    let confirmed: string | undefined;
    await act(async () => {
      confirmed = await second.result.current.confirm();
    });
    expect(confirmed).toBe('clear');
    await waitFor(() => expect(second.result.current.state).toBe('clear'));
  });

  it('forgets a restriction once the server has confirmed it is lifted, so a later failed check reads as unknown', async () => {
    mocks.fetch.mockResolvedValue('enforced');
    const first = setup();
    await waitFor(() => expect(first.result.current.state).toBe('enforced'));
    first.unmount();

    mocks.fetch.mockResolvedValue('clear');
    const second = setup();
    await waitFor(() => expect(second.result.current.state).toBe('clear'));
    second.unmount();

    mocks.fetch.mockRejectedValue(new Error('Failed to fetch'));
    const third = setup();
    await waitFor(() => expect(mocks.fetch.mock.calls.length).toBeGreaterThanOrEqual(4));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(third.result.current.state).toBe('unknown');
  });

  it('does not carry one account\'s restriction over to another', async () => {
    mocks.fetch.mockResolvedValue('enforced');
    const first = setup();
    await waitFor(() => expect(first.result.current.state).toBe('enforced'));
    first.unmount();

    mocks.pubkey = 'bb'.repeat(32);
    mocks.fetch.mockRejectedValue(new Error('Failed to fetch'));
    const second = setup();
    expect(second.result.current.state).toBe('unknown');
  });

  it('makes no request while switched off, and none without an account', async () => {
    const off = setup({ enabled: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(off.result.current.state).toBe('unknown');
    off.unmount();

    mocks.pubkey = null;
    const signedOut = setup();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(await signedOut.result.current.confirm()).toBe('unknown');
  });

  it('checks on request even while switched off, which is how a prompting signer is asked', async () => {
    mocks.fetch.mockResolvedValue('enforced');
    const { result } = setup({ enabled: false });
    let confirmed: string | undefined;
    await act(async () => {
      confirmed = await result.current.confirm();
    });
    expect(confirmed).toBe('enforced');
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it('answers "unknown" from a check on request that fails', async () => {
    mocks.fetch.mockRejectedValue(new Error('Failed to fetch'));
    const { result } = setup({ enabled: false });
    let confirmed: string | undefined;
    await act(async () => {
      confirmed = await result.current.confirm();
    });
    expect(confirmed).toBe('unknown');
  });
});

describe('how long an answer is trusted', () => {
  /** Move the clock on without faking timers, which the query library needs running. */
  const later = (ms: number) => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + ms);
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asks again before an action once the answer is a minute old, and so catches a restriction placed since', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.state).toBe('clear'));

    mocks.fetch.mockResolvedValue('enforced');
    later(59_000);
    expect(await result.current.confirm()).toBe('clear');
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    later(61_000);
    let confirmed: string | undefined;
    await act(async () => {
      confirmed = await result.current.confirm();
    });
    expect(confirmed).toBe('enforced');
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it('asks again from an instance that is switched off, which never hears that its answer has gone stale', async () => {
    const client = newClient();
    const root = setup(undefined, client);
    await waitFor(() => expect(root.result.current.state).toBe('clear'));
    const reader = setup({ enabled: false }, client);
    expect(reader.result.current.state).toBe('clear');

    mocks.fetch.mockResolvedValue('enforced');
    later(30 * 60_000);
    let confirmed: string | undefined;
    await act(async () => {
      confirmed = await reader.result.current.confirm();
    });
    expect(confirmed).toBe('enforced');
  });

  it('asks again when the tab comes back into focus with an answer over a minute old', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.state).toBe('clear'));

    mocks.fetch.mockResolvedValue('enforced');
    later(61_000);
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(result.current.state).toBe('enforced'));
  });

  it('does not ask on focus from an instance that is switched off', async () => {
    const client = newClient();
    const { result } = setup({ enabled: false }, client);
    await act(async () => {
      await result.current.confirm();
    });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    later(61_000);
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it('does not ask again just because another instance appears, however old the answer', async () => {
    const client = newClient();
    const first = setup(undefined, client);
    await waitFor(() => expect(first.result.current.state).toBe('clear'));

    later(10 * 60_000);
    setup(undefined, client);
    setup(undefined, client);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('how often the signer is asked', () => {
  it('joins a check already under way instead of starting a second', async () => {
    let answer!: (value: 'clear') => void;
    mocks.fetch.mockReturnValue(new Promise((resolve) => {
      answer = resolve;
    }));
    const { result } = setup();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(1));

    const first = result.current.confirm();
    const second = result.current.confirm();
    await act(async () => {
      answer('clear');
      expect(await Promise.all([first, second])).toEqual(['clear', 'clear']);
    });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['extension', 'bunker'])('does not ask a %s signer a second time for a check the person just declined', async (method) => {
    mocks.method = method;
    mocks.fetch.mockRejectedValue(new Error('Account status request could not be signed'));
    const { result } = setup();
    await waitFor(() => expect(result.current.failed).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it('says when the last check failed, as distinct from not having asked yet', async () => {
    const waiting = setup({ enabled: false });
    expect(waiting.result.current).toMatchObject({ state: 'unknown', failed: false });
    waiting.unmount();

    mocks.fetch.mockRejectedValue(new Error('Failed to fetch'));
    const { result } = setup();
    await waitFor(() => expect(result.current).toMatchObject({ state: 'unknown', failed: true }));
  });
});

describe('checks that cannot get through', () => {
  const later = (ms: number) => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + ms);
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers "unknown" from a re-check that fails, though the answer before it was clear', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.state).toBe('clear'));

    mocks.fetch.mockRejectedValue(new Error('Account status is unavailable (503)'));
    later(61_000);
    let confirmed: string | undefined;
    await act(async () => {
      confirmed = await result.current.confirm();
    });
    // An account cleared a while ago may have been restricted since.
    expect(confirmed).toBe('unknown');
  });

  it('fails at once when the browser is offline, so that nothing waits and then acts when the network returns', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.state).toBe('clear'));

    onlineManager.setOnline(false);
    mocks.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    later(61_000);
    const outcome = await Promise.race([
      result.current.confirm(),
      new Promise((resolve) => setTimeout(() => resolve('still waiting'), 500)),
    ]);
    expect(outcome).toBe('unknown');
  });

  it('joins a re-check already under way when there is an earlier answer too', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.state).toBe('clear'));

    let answer!: (value: 'clear') => void;
    mocks.fetch.mockReturnValue(new Promise((resolve) => {
      answer = resolve;
    }));
    later(61_000);
    // The tab comes back into focus and starts a re-check; a zap is tapped before it answers.
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
    const confirming = result.current.confirm();
    await act(async () => {
      answer('clear');
      expect(await confirming).toBe('clear');
    });
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it.each(['extension', 'bunker'])('does not ask a %s signer again each time the tab comes back into focus', async (method) => {
    mocks.method = method;
    const { result } = setup();
    await waitFor(() => expect(result.current.state).toBe('clear'));

    later(61_000);
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it('tries again by itself a minute after a failed check, so an outage ends for the person when it ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.fetch.mockRejectedValue(new Error('Account status is unavailable (503)'));
    const { result } = setup();
    await vi.waitFor(() => expect(result.current.failed).toBe(true));
    const attempts = mocks.fetch.mock.calls.length;

    mocks.fetch.mockResolvedValue('clear');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    await vi.waitFor(() => expect(result.current.state).toBe('clear'));
    expect(mocks.fetch.mock.calls.length).toBeGreaterThan(attempts);

    // Once it has an answer it stops asking on a timer.
    const settled = mocks.fetch.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 61_000);
    });
    expect(mocks.fetch.mock.calls.length).toBe(settled);
  });

  it.each(['extension', 'bunker'])('never asks a %s signer again on a timer after a failed check', async (method) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.method = method;
    mocks.fetch.mockRejectedValue(new Error('Account status request could not be signed'));
    const { result } = setup();
    await vi.waitFor(() => expect(result.current.failed).toBe(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 61_000);
    });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });
});
