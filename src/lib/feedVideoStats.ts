// ABOUTME: Coalesce video counters requested by neighboring feed cards.
// ABOUTME: Keep single reads cacheable and isolate requests by API origin.

import { fetchBulkVideoStats, fetchVideoStats } from '@/lib/funnelcakeClient';
import { canAttemptFunnelcake } from '@/lib/funnelcakeHealth';

interface Counts {
  views?: number;
  loops?: number;
}

interface Reader {
  id: string;
  signal: AbortSignal;
  resolve: (counts: Counts) => void;
  reject: (reason: unknown) => void;
}

const queues = new Map<string, Reader[]>();
const MAX_BATCH = 100;

export function feedVideoStats(apiUrl: string, id: string, signal: AbortSignal): Promise<Counts> {
  if (signal.aborted) return Promise.reject(signal.reason);
  // Only batch canonical event IDs. A malformed ID must not fail the entire page.
  if (!/^[0-9a-f]{64}$/.test(id)) return fetchVideoStats(apiUrl, id, signal);
  return new Promise((resolve, reject) => {
    let queue = queues.get(apiUrl);
    if (!queue) {
      queue = [];
      queues.set(apiUrl, queue);
      setTimeout(() => {
        const pending = queues.get(apiUrl)!;
        queues.delete(apiUrl);
        for (let i = 0; i < pending.length; i += MAX_BATCH) {
          void load(apiUrl, pending.slice(i, i + MAX_BATCH));
        }
      }, 12);
    }
    queue.push({ id, signal, resolve, reject });
  });
}

async function load(apiUrl: string, readers: Reader[]) {
  const controller = new AbortController();
  const active = readers.filter(reader => {
    if (!reader.signal.aborted) return true;
    reader.reject(reader.signal.reason);
    return false;
  });
  if (!active.length) return;

  let remaining = active.length;
  const listeners = active.map(reader => {
    const cancel = () => {
      reader.reject(reader.signal.reason);
      if (--remaining === 0) controller.abort();
    };
    reader.signal.addEventListener('abort', cancel, { once: true });
    return cancel;
  });
  try {
    const ids = [...new Set(active.map(r => r.id))];
    if (!canAttemptFunnelcake(apiUrl, 'videos')) {
      active.forEach(r => r.resolve({}));
    } else if (ids.length === 1) {
      const stats = await fetchVideoStats(apiUrl, ids[0], controller.signal);
      active.forEach(r => r.resolve(stats));
    } else {
      const result = await fetchBulkVideoStats(apiUrl, ids, controller.signal, { healthReadOnly: true });
      const byId = new Map(result.stats.map(s => [s.id, s]));
      active.forEach(r => r.resolve(byId.get(r.id) ?? {}));
    }
  } catch (error) {
    active.forEach(r => r.reject(error));
  } finally {
    active.forEach((reader, i) => reader.signal.removeEventListener('abort', listeners[i]));
  }
}
