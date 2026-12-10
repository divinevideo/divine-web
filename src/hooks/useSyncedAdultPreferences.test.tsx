import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';

import {
  ACCOUNT_PREFERENCES_KIND,
  ACCOUNT_PREFERENCES_NAMESPACE,
  ADULT_VERIFIED_KEY,
  NUDITY_FILTER_KEY,
} from '@/lib/accountPreferences';
import type { ProtectedMinorStatus } from '@/lib/protectedMinor';
import { useSyncedAdultPreferences } from './useSyncedAdultPreferences';

const PUBKEY = 'f'.repeat(64);

const mockNostrQuery = vi.fn();
const mockNostrEvent = vi.fn();
const mockConfirmAdult = vi.fn(() => true);
const mockRevokeVerification = vi.fn();

let mockPubkey = PUBKEY;
let mockMinorStatus: ProtectedMinorStatus;
let mockSigner: NostrSigner;

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockNostrQuery,
      event: mockNostrEvent,
    },
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: { pubkey: mockPubkey },
    signer: mockSigner,
  }),
}));

vi.mock('@/hooks/useAdultVerification', () => ({
  useAdultVerification: () => ({
    confirmAdult: mockConfirmAdult,
    revokeVerification: mockRevokeVerification,
  }),
}));

vi.mock('@/hooks/useProtectedMinorStatus', () => ({
  useProtectedMinorStatus: () => mockMinorStatus,
}));

function makeStoredEvent(entries: Record<string, { value: unknown; updated_at: number }>): NostrEvent {
  return {
    id: '1'.repeat(64),
    pubkey: PUBKEY,
    kind: ACCOUNT_PREFERENCES_KIND,
    created_at: 1700000000,
    tags: [['d', ACCOUNT_PREFERENCES_NAMESPACE]],
    content: `enc:${JSON.stringify({ version: 1, entries })}`,
    sig: '2'.repeat(128),
  };
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe('useSyncedAdultPreferences', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPubkey = PUBKEY;
    mockMinorStatus = { state: 'not_protected', isKnown: true, verifiedMinorAt: null };
    mockSigner = {
      getPublicKey: vi.fn(async () => PUBKEY),
      signEvent: vi.fn(async (template) => ({
        ...template,
        id: 'a'.repeat(64),
        pubkey: PUBKEY,
        sig: 'b'.repeat(128),
      })),
      nip44: {
        encrypt: vi.fn(async (_pk: string, plaintext: string) => `enc:${plaintext}`),
        decrypt: vi.fn(async (_pk: string, ciphertext: string) =>
          ciphertext.startsWith('enc:') ? ciphertext.slice(4) : ciphertext,
        ),
      },
    };
    mockNostrQuery.mockResolvedValue([]);
    mockNostrEvent.mockResolvedValue(undefined);
  });

  it('locks read and refuses publishing for protected minor accounts', async () => {
    mockMinorStatus = {
      state: 'protected',
      isKnown: true,
      verifiedMinorAt: new Date(1700000000 * 1000),
    };
    mockNostrQuery.mockResolvedValue([
      makeStoredEvent({
        [ADULT_VERIFIED_KEY]: { value: true, updated_at: 1000 },
        [NUDITY_FILTER_KEY]: { value: 'show', updated_at: 1000 },
      }),
    ]);

    const { result } = renderHook(() => useSyncedAdultPreferences(), { wrapper: createWrapper() });

    expect(result.current.isProtectedMinor).toBe(true);
    expect(result.current.isAdultVerified).toBe(false);
    expect(result.current.nudity).toBe('hide');
    expect(mockNostrQuery).not.toHaveBeenCalled();

    await expect(result.current.setAdultVerified(true)).rejects.toThrow();
    await expect(result.current.setCategoryPreference('nudity', 'show')).rejects.toThrow();
    expect(mockNostrEvent).not.toHaveBeenCalled();
  });

  it('exposes isMinorUnknown and refuses publishing when minor check settles unknown', async () => {
    mockMinorStatus = {
      state: 'unknown',
      isKnown: false,
      isChecking: false,
      verifiedMinorAt: null,
    };

    const { result } = renderHook(() => useSyncedAdultPreferences(), { wrapper: createWrapper() });

    expect(result.current.isMinorUnknown).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(mockNostrQuery).not.toHaveBeenCalled();

    await expect(result.current.setAdultVerified(true)).rejects.toThrow();
    await expect(result.current.setCategoryPreference('nudity', 'warn')).rejects.toThrow();
    expect(mockNostrEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['protected', { state: 'protected', isKnown: true, verifiedMinorAt: null }],
    ['unknown', { state: 'unknown', isKnown: false, isChecking: false, verifiedMinorAt: null }],
  ] as const)('locks loaded preferences when the minor status becomes %s', async (_name, nextStatus) => {
    mockNostrQuery.mockResolvedValue([
      makeStoredEvent({
        [ADULT_VERIFIED_KEY]: { value: true, updated_at: 1000 },
        [NUDITY_FILTER_KEY]: { value: 'show', updated_at: 1000 },
      }),
    ]);
    const { result, rerender } = renderHook(() => useSyncedAdultPreferences(), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.nudity).toBe('show'));

    mockMinorStatus = nextStatus;
    rerender();

    expect(result.current.isAdultVerified).toBe(false);
    expect(result.current.nudity).toBe('hide');
    await expect(result.current.setAdultVerified(true)).rejects.toThrow();
    await expect(result.current.setCategoryPreference('nudity', 'hide')).rejects.toThrow();
    expect(mockNostrEvent).not.toHaveBeenCalled();
  });

  it('does not show a finished save on the account switched to mid-save', async () => {
    let finishPublish!: () => void;
    mockNostrEvent.mockReturnValue(new Promise<void>((resolve) => { finishPublish = resolve; }));
    const { result, rerender } = renderHook(() => useSyncedAdultPreferences(), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let save!: Promise<void>;
    act(() => { save = result.current.setAdultVerified(true); });
    await waitFor(() => expect(mockNostrEvent).toHaveBeenCalled());
    mockPubkey = 'e'.repeat(64);
    rerender();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      finishPublish();
      await save;
      // React Query notifies observers on the next tick.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(result.current.isAdultVerified).toBe(false);
  });

  it('refuses Show and Warn before 18+ is confirmed', async () => {
    const { result } = renderHook(() => useSyncedAdultPreferences(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await expect(result.current.setCategoryPreference('nudity', 'show')).rejects.toThrow();
    await expect(result.current.setCategoryPreference('sexual', 'warn')).rejects.toThrow();
    expect(mockNostrEvent).not.toHaveBeenCalled();
  });

  it('surfaces isError and refuses writes when initial snapshot fetch fails', async () => {
    mockNostrQuery.mockRejectedValue(new Error('relay down'));

    const { result } = renderHook(() => useSyncedAdultPreferences(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true));

    await expect(result.current.setAdultVerified(true)).rejects.toThrow();
    expect(mockNostrEvent).not.toHaveBeenCalled();
  });

  it('revokes local browser verification immediately when turning 18+ off even if publish fails', async () => {
    mockNostrQuery
      .mockResolvedValueOnce([
        makeStoredEvent({ [ADULT_VERIFIED_KEY]: { value: true, updated_at: 1000 } }),
      ])
      .mockRejectedValueOnce(new Error('network error'));

    const { result } = renderHook(() => useSyncedAdultPreferences(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.isAdultVerified).toBe(true));

    await expect(act(() => result.current.setAdultVerified(false))).rejects.toThrow('network error');
    expect(mockRevokeVerification).toHaveBeenCalledTimes(1);
  });

  it('does not confirm local verification when enabling 18+ fails to publish', async () => {
    mockNostrQuery
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('network error'));

    const { result } = renderHook(() => useSyncedAdultPreferences(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await expect(act(() => result.current.setAdultVerified(true))).rejects.toThrow('network error');
    expect(mockConfirmAdult).not.toHaveBeenCalled();
  });
});
