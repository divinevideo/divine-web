// ABOUTME: Tests for useRelayCapabilities and useResolvedRelayCapabilities hooks
// ABOUTME: Verifies optional enabled gating skips NIP-11 network probes while preserving optimistic defaults

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useRelayCapabilities, useResolvedRelayCapabilities } from './useRelayCapabilities';
import { getOptimisticRelayCapabilities } from '@/lib/relayCapabilities';

const mockDetectRelayCapabilities = vi.fn();

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: { relayUrl: 'wss://relay.divine.video' },
  }),
}));

vi.mock('@/lib/relayCapabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/relayCapabilities')>();
  return {
    ...actual,
    detectRelayCapabilities: (...args: unknown[]) => mockDetectRelayCapabilities(...args),
  };
});

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

describe('useRelayCapabilities', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDetectRelayCapabilities.mockResolvedValue({
      ...getOptimisticRelayCapabilities('wss://relay.divine.video'),
      source: 'nip11',
    });
  });

  it('skips NIP-11 detection when enabled is false and still returns optimistic capabilities', async () => {
    const { result } = renderHook(
      () => useResolvedRelayCapabilities('wss://relay.divine.video', { enabled: false }),
      { wrapper: createWrapper() },
    );

    expect(result.current.url).toBe('wss://relay.divine.video');
    expect(result.current.source).toBe('optimistic');

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(mockDetectRelayCapabilities).not.toHaveBeenCalled();
  });

  it('runs NIP-11 detection by default when enabled is omitted', async () => {
    const { result } = renderHook(
      () => useRelayCapabilities('wss://relay.divine.video'),
      { wrapper: createWrapper() },
    );

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockDetectRelayCapabilities).toHaveBeenCalledWith('wss://relay.divine.video');
    expect(result.current.data?.source).toBe('nip11');
  });
});
