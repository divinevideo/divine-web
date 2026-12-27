// ABOUTME: Tests for ErrorBoundary fallbacks and its module-load recovery hook
// ABOUTME: A null fallback renders nothing so a broken lazy dialog leaves the page up

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ErrorBoundary } from './ErrorBoundary';

const recovery = vi.hoisted(() => ({ reloadAfterModuleLoadFailure: vi.fn() }));

const reporting = vi.hoisted(() => ({ captureException: vi.fn(), trackError: vi.fn() }));

vi.mock('@/lib/moduleLoadRecovery', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/moduleLoadRecovery')>(),
  ...recovery,
}));
vi.mock('@/lib/sentry', () => ({ captureException: reporting.captureException }));
vi.mock('@/lib/analytics', () => ({ trackError: reporting.trackError }));

// A fresh error per test: the boundary reports each error object once per page.
let chunkError: TypeError;

function BrokenChunk(): never {
  throw chunkError;
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    recovery.reloadAfterModuleLoadFailure.mockReset();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ short_name: 'Divine' })));
    reporting.captureException.mockClear();
    reporting.trackError.mockClear();
    chunkError = new TypeError(
      'Failed to fetch dynamically imported module: https://divine.video/assets/VideoCommentsModal-abc123.js',
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('renders nothing for a null fallback and leaves its siblings alone', () => {
    render(
      <div>
        <p>feed card</p>
        <ErrorBoundary fallback={null}>
          <BrokenChunk />
        </ErrorBoundary>
      </div>,
    );

    expect(screen.getByText('feed card')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
  });

  it('still hands a failed chunk to the reload-once recovery', () => {
    render(
      <ErrorBoundary fallback={null}>
        <BrokenChunk />
      </ErrorBoundary>,
    );

    expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledWith(chunkError, window);
  });

  // React.lazy caches a failed import and rethrows the same rejection each time the
  // lazy component renders, so every reopen of a broken dialog reaches a fresh boundary.
  it('reports an error once even when a reopened lazy dialog throws it again', () => {
    const cachedRejection = new TypeError(
      'Failed to fetch dynamically imported module: https://divine.video/assets/ReportContentDialog-abc123.js',
    );
    function CachedRejection(): never {
      throw cachedRejection;
    }

    render(<ErrorBoundary fallback={null}><CachedRejection /></ErrorBoundary>).unmount();
    render(<ErrorBoundary fallback={null}><CachedRejection /></ErrorBoundary>);

    expect(reporting.captureException).toHaveBeenCalledTimes(1);
    expect(reporting.trackError).toHaveBeenCalledTimes(1);
    expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledTimes(2);
  });

  it('reports each distinct error', () => {
    function Throws({ error }: { error: Error }): never {
      throw error;
    }

    render(<ErrorBoundary fallback={null}><Throws error={new Error('first')} /></ErrorBoundary>);
    render(<ErrorBoundary fallback={null}><Throws error={new Error('second')} /></ErrorBoundary>);

    expect(reporting.captureException).toHaveBeenCalledTimes(2);
  });

  it('still reports a thrown string, every time it is thrown', () => {
    function ThrowsString(): never {
      throw 'chunk failed';
    }

    render(<ErrorBoundary fallback={null}><ThrowsString /></ErrorBoundary>).unmount();
    render(<ErrorBoundary fallback={null}><ThrowsString /></ErrorBoundary>);

    expect(reporting.captureException).toHaveBeenCalledTimes(2);
  });

  it.each(['reloading', 'already-tried'])('reports the reconnect outcome once (%s)', async outcome => {
    recovery.reloadAfterModuleLoadFailure.mockReturnValueOnce('offline').mockReturnValueOnce(outcome);
    render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>);
    expect(reporting.captureException).not.toHaveBeenCalled();
    fireEvent(window, new Event('online'));
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledTimes(2));
    expect(reporting.captureException).toHaveBeenCalledOnce();
    expect(reporting.captureException).toHaveBeenCalledWith(chunkError, expect.objectContaining({
      moduleRecovery: outcome,
    }));
  });

  it('keeps waiting if the browser goes offline again before handling the online event', async () => {
    recovery.reloadAfterModuleLoadFailure.mockReturnValueOnce('offline')
      .mockReturnValueOnce('offline').mockReturnValueOnce('reloading');
    render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>);
    await act(async () => { fireEvent(window, new Event('online')); });
    expect(reporting.captureException).not.toHaveBeenCalled();
    fireEvent(window, new Event('online'));
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledTimes(3));
    expect(reporting.captureException).toHaveBeenCalledOnce();
  });

  it('waits through an unreachable site and a captive portal before spending the reload', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('unreachable'))
      .mockResolvedValueOnce(new Response('<html>Sign in</html>'));
    recovery.reloadAfterModuleLoadFailure.mockReturnValueOnce('offline').mockReturnValueOnce('reloading');
    render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>);
    fireEvent(window, new Event('online'));
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledTimes(2);
  });

  it('counts completed checks across disconnects before enabling manual retry', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockRejectedValue(new TypeError('unreachable'));
    recovery.reloadAfterModuleLoadFailure.mockReturnValue('offline');
    render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>);
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (attempt > 1) fireEvent(window, new Event('offline'));
      fireEvent(window, new Event('online'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(fetch).toHaveBeenCalledTimes(attempt);
    }
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('offers manual recovery without spending the automatic attempt after three failed checks', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockRejectedValue(new TypeError('unreachable'));
    recovery.reloadAfterModuleLoadFailure.mockReturnValue('offline');
    render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>);
    fireEvent(window, new Event('online'));
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(reporting.captureException).toHaveBeenCalledWith(chunkError,
      expect.objectContaining({ moduleRecovery: 'unreachable' }));
  });

  it.each([true, false])('protects a cached offline rejection on Forward after exhausted probes (%s)', async exhausted => {
    vi.useFakeTimers();
    const actual = await vi.importActual<typeof import('@/lib/moduleLoadRecovery')>('@/lib/moduleLoadRecovery');
    recovery.reloadAfterModuleLoadFailure.mockImplementation(actual.reloadAfterModuleLoadFailure);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    vi.mocked(fetch).mockResolvedValue(new Response('<html>Captive portal</html>'));
    const original = window.location.href;
    sessionStorage.clear();
    function Page() {
      if (window.location.href === original) throw chunkError;
      return <p>Previous page</p>;
    }
    const tree = () => <ErrorBoundary><Page /></ErrorBoundary>;
    try {
      const page = render(tree());
      if (exhausted) {
        online.mockReturnValue(true);
        fireEvent(window, new Event('online'));
        await act(async () => vi.advanceTimersByTimeAsync(6000));
      }
      history.replaceState(null, '', '/previous');
      fireEvent(window, new Event('popstate'));
      expect(screen.getByText('Previous page')).toBeInTheDocument();
      online.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      history.replaceState(null, '', original);
      page.rerender(tree());
      if (exhausted) expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
      await act(async () => vi.advanceTimersByTimeAsync(6000));
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(sessionStorage.length).toBe(0);
      expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    } finally {
      history.replaceState(null, '', original);
      sessionStorage.clear();
    }
  });

  it('cancels a pending reachability check when the failed page is left', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    recovery.reloadAfterModuleLoadFailure.mockReturnValue('offline');
    const page = render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>);
    fireEvent(window, new Event('online'));
    expect(fetch).toHaveBeenCalledOnce();
    page.unmount();
    await act(async () => finish(Response.json({ short_name: 'Divine' })));
    expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledOnce();
  });

  it('keeps the offline document until the browser reconnects', async () => {
    const actual = await vi.importActual<typeof import('@/lib/moduleLoadRecovery')>('@/lib/moduleLoadRecovery');
    recovery.reloadAfterModuleLoadFailure.mockImplementation(actual.reloadAfterModuleLoadFailure);
    const original = window.location;
    const reload = vi.fn();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    Object.defineProperty(window, 'location', { configurable: true, value: { href: original.href, reload } });
    try {
      render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>);
      expect(screen.getByText('Waiting for a connection.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
      expect(reload).not.toHaveBeenCalled();
      online.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      fireEvent(window, new Event('online'));
      await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
      sessionStorage.clear();
    }
  });

  it('attributes an offline failure once before Back, an account change and reconnect', () => {
    recovery.reloadAfterModuleLoadFailure.mockReturnValue('offline');
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const original = window.location.href;
    let account = 'first';
    const owners: string[] = [];
    reporting.trackError.mockImplementation(() => { owners.push(account); });
    function Page() {
      if (window.location.href === original) throw chunkError;
      return <p>Previous page</p>;
    }
    try {
      render(<ErrorBoundary><Page /></ErrorBoundary>);
      history.replaceState(null, '', '/other-page');
      fireEvent(window, new Event('popstate'));
      account = 'second';
      expect(reporting.captureException).not.toHaveBeenCalled();
      online.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      expect(owners).toEqual(['first']);
      expect(reporting.captureException).toHaveBeenCalledOnce();
    } finally {
      reporting.trackError.mockReset();
      history.replaceState(null, '', original);
    }
  });

  it.each(['popstate', 'online', 'hashchange'])('returns to the working route on %s without reloading it', event => {
    recovery.reloadAfterModuleLoadFailure.mockReturnValue('offline');
    const original = window.location.href;
    function Page() {
      if (window.location.href === original) throw chunkError;
      return <p>Previous page</p>;
    }
    try {
      render(<ErrorBoundary><Page /></ErrorBoundary>);
      history.replaceState(null, '', '/other-page');
      fireEvent(window, new Event(event));
      expect(screen.getByText('Previous page')).toBeInTheDocument();
      fireEvent(window, new Event('online'));
      expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledOnce();
      expect(fetch).not.toHaveBeenCalled();
      expect(reporting.captureException).toHaveBeenCalledWith(chunkError, expect.objectContaining({
        moduleRecovery: 'navigated',
      }));
    } finally {
      history.replaceState(null, '', original);
    }
  });

  it('guards both manual buttons across later disconnections without retrying automatically', () => {
    recovery.reloadAfterModuleLoadFailure.mockReturnValue('already-tried');
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const original = window.location;
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { href: original.href, reload } });
    try {
      render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>);
      const retry = screen.getByRole('button', { name: 'Try again' });
      const refresh = screen.getByRole('button', { name: 'Reload page' });
      online.mockReturnValue(false);
      fireEvent.click(refresh);
      expect(reload).not.toHaveBeenCalled();
      fireEvent(window, new Event('offline'));
      expect(retry).toBeDisabled();
      expect(refresh).toBeDisabled();
      online.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      expect(retry).toBeEnabled();
      expect(refresh).toBeEnabled();
      expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledOnce();
      fireEvent.click(refresh);
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('resets other render failures in place', () => {
    let broken = true;
    function Child() {
      if (broken) throw new Error('render failed');
      return <p>Recovered</p>;
    }
    render(<ErrorBoundary><Child /></ErrorBoundary>);
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Recovered')).toBeInTheDocument();
  });

  it('never reloads a dismissed page or an offline dialog on reconnect', () => {
    recovery.reloadAfterModuleLoadFailure.mockReturnValue('offline');
    render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>).unmount();
    render(<ErrorBoundary fallback={null}><BrokenChunk /></ErrorBoundary>);
    fireEvent(window, new Event('online'));
    expect(fetch).not.toHaveBeenCalled();
    expect(recovery.reloadAfterModuleLoadFailure).toHaveBeenCalledTimes(2);
  });

  it('loads a fresh page when retrying a cached import rejection', () => {
    const original = window.location;
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, reload } });
    try {
      recovery.reloadAfterModuleLoadFailure.mockReturnValue('already-tried');
      render(<ErrorBoundary><BrokenChunk /></ErrorBoundary>);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('shows the full-page error screen when no fallback is given', () => {
    render(
      <ErrorBoundary>
        <BrokenChunk />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
  });
});
