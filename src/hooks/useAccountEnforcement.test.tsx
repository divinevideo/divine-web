import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resetAccountEnforcementMemory, useAccountEnforcement } from './useAccountEnforcement';

const mocks = vi.hoisted(() => ({
  pubkey: 'aa'.repeat(32) as string | null,
  signer: {} as object | null,
  fetch: vi.fn(async (..._args: unknown[]): Promise<'clear' | 'enforced'> => 'clear'),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: mocks.pubkey ? { pubkey: mocks.pubkey } : undefined, signer: mocks.signer }),
}));
vi.mock('@/config/api', () => ({ API_CONFIG: { funnelcake: { baseUrl: 'https://api.example.com' } } }));
vi.mock('@/lib/accountStatus', () => ({ fetchAccountEnforcement: (...args: unknown[]) => mocks.fetch(...args) }));

function setup(options?: { enabled?: boolean }) {
  // No retry delay, so a failed check settles at once.
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { ...renderHook(() => useAccountEnforcement(options), { wrapper }), client };
}

beforeEach(() => {
  resetAccountEnforcementMemory();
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
