// ABOUTME: Tests for useViewEventQueueOwner
// ABOUTME: A renewal must not disturb the queue; a real account change drops waiting views

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { useViewEventQueueOwner } from './useViewEventQueueOwner';
import { resetViewEventPublishQueue, viewEventPublishQueue } from '@/lib/viewEventQueue';

vi.mock('@/hooks/useNostrPublish', () => ({ useNostrPublishEvent: () => vi.fn() }));

vi.mock('@/lib/debug', () => ({ debugLog: vi.fn() }));

interface Session { pubkey?: string; renewing?: boolean }

describe('useViewEventQueueOwner', () => {
  beforeEach(() => resetViewEventPublishQueue());
  afterEach(() => {
    resetViewEventPublishQueue();
    vi.useRealTimers();
  });

  function renderOwner(initialProps: Session) {
    return renderHook(({ pubkey, renewing }: Session) => useViewEventQueueOwner({ user: pubkey ? { pubkey } : undefined, signer: undefined, isRenewingSession: !!renewing }), { initialProps });
  }

  it.each([false, true])('pauses waiting views during renewal with page hidden: %s', async (hidden) => {
    vi.useFakeTimers();
    const { rerender } = renderOwner({ pubkey: 'alice' });
    await viewEventPublishQueue.enqueue(async () => {}, 'alice');
    const publish = vi.fn().mockResolvedValue(undefined);
    const waiting = viewEventPublishQueue.enqueue(publish, 'alice');

    rerender({ pubkey: undefined, renewing: true });
    if (hidden) viewEventPublishQueue.setPageHidden(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(publish).not.toHaveBeenCalled();

    rerender({ pubkey: 'alice' });

    await vi.advanceTimersByTimeAsync(2_000);
    await expect(waiting).resolves.toBe(true);
  });

  it('cancels a signature and drops waiting views while a new identity is unresolved', async () => {
    const { rerender } = renderOwner({ pubkey: 'alice' });
    const send = vi.fn();
    let finishSigning!: () => void;
    const signing = new Promise<void>((resolve) => { finishSigning = resolve; });
    const active = viewEventPublishQueue.enqueue(async (signal) => {
      await signing;
      signal.throwIfAborted();
      send();
    }, 'alice');
    const waiting = viewEventPublishQueue.enqueue(send, 'alice');

    rerender({ pubkey: undefined, renewing: false });
    finishSigning();

    await expect(active).resolves.toBe(false);
    await expect(waiting).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['signing out', undefined],
    ['switching account', 'bob'],
  ])('drops waiting views on %s', async (_name, pubkey) => {
    const { rerender } = renderOwner({ pubkey: 'alice' });
    await viewEventPublishQueue.enqueue(async () => {}, 'alice');
    const publish = vi.fn().mockResolvedValue(undefined);
    const waiting = viewEventPublishQueue.enqueue(publish, 'alice');

    rerender({ pubkey });

    await expect(waiting).resolves.toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });
});
