// ABOUTME: Tests for useViewEventQueueOwner
// ABOUTME: A session still loading must not disturb the queue; a real account change drops waiting views

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { useViewEventQueueOwner } from './useViewEventQueueOwner';
import { resetViewEventPublishQueue, viewEventPublishQueue } from '@/lib/viewEventQueue';

vi.mock('@/lib/debug', () => ({ debugLog: vi.fn() }));

interface Session { pubkey?: string; pending: boolean }

describe('useViewEventQueueOwner', () => {
  beforeEach(() => resetViewEventPublishQueue());
  afterEach(() => {
    resetViewEventPublishQueue();
    vi.useRealTimers();
  });

  function renderOwner(initialProps: Session) {
    return renderHook(({ pubkey, pending }: Session) => useViewEventQueueOwner(pubkey, pending), { initialProps });
  }

  it('keeps waiting views while a hosted session renews its token', async () => {
    vi.useFakeTimers();
    const { rerender } = renderOwner({ pubkey: 'alice', pending: false });
    await viewEventPublishQueue.enqueue(async () => {}, 'alice');
    const waiting = viewEventPublishQueue.enqueue(async () => {}, 'alice');

    rerender({ pubkey: undefined, pending: true });
    rerender({ pubkey: 'alice', pending: false });

    await vi.advanceTimersByTimeAsync(2_000);
    await expect(waiting).resolves.toBe(true);
  });

  it.each([
    ['signing out', undefined],
    ['switching account', 'bob'],
  ])('drops waiting views on %s', async (_name, pubkey) => {
    const { rerender } = renderOwner({ pubkey: 'alice', pending: false });
    await viewEventPublishQueue.enqueue(async () => {}, 'alice');
    const publish = vi.fn().mockResolvedValue(undefined);
    const waiting = viewEventPublishQueue.enqueue(publish, 'alice');

    rerender({ pubkey, pending: false });

    await expect(waiting).resolves.toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });
});
