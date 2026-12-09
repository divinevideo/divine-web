// ABOUTME: Fetches lazily loaded chunks once the page has settled, off the first-video critical path
// ABOUTME: A first open is then instant, and a later deploy can't remove a chunk the tab still needs

type ChunkLoader = () => Promise<unknown>;

const SETTLE_DELAY_MS = 3000;
const IDLE_TIMEOUT_MS = 5000;

const scheduledLoaders = new WeakSet<ChunkLoader>();

/** The browser's Save-Data hint: the person asked to keep speculative downloads off. */
function wantsToSaveData(): boolean {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return connection?.saveData === true;
}

/**
 * Run each loader once per page, after the page has settled and the main thread is idle.
 * Loaders already scheduled are skipped, so every card can ask without piling up work.
 * Nothing is prefetched under Save-Data; chunks then load when first opened, as without this.
 * Failures are ignored: the component's own lazy import runs again when it first renders.
 */
export function prefetchWhenIdle(loaders: readonly ChunkLoader[]): void {
  if (typeof window === 'undefined' || wantsToSaveData()) return;

  const pending = loaders.filter((load) => !scheduledLoaders.has(load));
  if (pending.length === 0) return;
  pending.forEach((load) => scheduledLoaders.add(load));

  const run = () => {
    pending.forEach((load) => {
      load().catch(() => {});
    });
  };

  window.setTimeout(() => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    } else {
      run();
    }
  }, SETTLE_DELAY_MS);
}
