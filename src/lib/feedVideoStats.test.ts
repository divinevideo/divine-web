import { beforeEach, describe, expect, it, vi } from 'vitest';
import { feedVideoStats } from './feedVideoStats';

const { bulk, single, healthy } = vi.hoisted(() => ({
  bulk: vi.fn(), single: vi.fn(), healthy: vi.fn(),
}));
vi.mock('./funnelcakeClient', () => ({ fetchVideoStats: single, fetchBulkVideoStats: bulk }));
vi.mock('./funnelcakeHealth', () => ({ canAttemptFunnelcake: healthy }));

const api = 'https://api.example';
const a = 'a'.repeat(64);
const b = 'b'.repeat(64);
const read = (id: string, origin = api) => feedVideoStats(origin, id, new AbortController().signal);

describe('feed video counters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    healthy.mockReturnValue(true);
    single.mockResolvedValue({ views: 42 });
    bulk.mockResolvedValue({ stats: [{ id: b, views: 2 }, { id: a, loops: 1.5 }] });
  });

  it('joins a burst by ID while keeping single reads and API origins separate', async () => {
    const result = await Promise.all([read(a), read(b), read(a), read(b, 'https://other.example')]);
    expect(result.map(s => [s.views, s.loops])).toEqual([
      [undefined, 1.5], [2, undefined], [undefined, 1.5], [42, undefined],
    ]);
    expect(bulk).toHaveBeenCalledTimes(1);
    expect(bulk).toHaveBeenCalledWith(api, [a,b], expect.any(AbortSignal), { healthReadOnly: true });
    expect(single).toHaveBeenCalledTimes(1);
  });

  it('discards canceled readers and respects a circuit opening before dispatch', async () => {
    const controller = new AbortController();
    const aborted = feedVideoStats(api, a, controller.signal);
    const live = read(b);
    controller.abort();
    await expect(aborted).rejects.toMatchObject({name: 'AbortError'});
    expect(await live).toEqual({ views: 42 });
    healthy.mockReturnValue(false);
    expect(await Promise.all([read(a),read(b)])).toEqual([{},{}]);
    expect(single).toHaveBeenCalledTimes(1);
    expect(bulk).not.toHaveBeenCalled();
  });

  it('splits at the API limit and does not request absent IDs again', async () => {
    const reads = Array.from({length: 102}, (_, i) => read(i.toString(16).padStart(64, '0')));
    const result = await Promise.all(reads);
    expect(bulk.mock.calls.map(call => call[1].length)).toEqual([100, 2]);
    expect(result.every(item => item.views === undefined)).toBe(true);
    expect(single).not.toHaveBeenCalled();
  });
});
