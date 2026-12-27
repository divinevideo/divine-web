import { Component, ErrorInfo, ReactNode } from 'react';
import { trackError } from '@/lib/analytics';
import { beginRecoveryReport, canReachApp, MAX_MANIFEST_FAILURES, reloadAfterModuleLoadFailure } from '@/lib/moduleLoadRecovery';
import { captureException } from '@/lib/sentry';
import { releaseSsrVideoHandoff } from '@/lib/ssrVideoHandoff';

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
  waiting?: boolean;
}

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

// React.lazy caches a failed import and rethrows the same rejection whenever the lazy
// component renders again, so each reopen of a dialog whose chunk failed reaches a fresh
// boundary with the same error. Report each error object once.
const reportedErrors = new WeakSet<object>();
const trackedErrors = new WeakSet<object>();
// A cached rejection can reappear on Forward even after its report was sent.
// Remember whether that error still needs a probe or is manual-only.
const offlinePages = new WeakMap<Error, { failures: number }>();

/** Primitive throws can't go in a WeakSet, so they always count as unreported. */
function wasReported(error: unknown): boolean {
  return typeof error === 'object' && error !== null && reportedErrors.has(error);
}

function markReported(error: unknown): void {
  if (typeof error === 'object' && error !== null) reportedErrors.add(error);
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  private moduleFailed = false;
  private stopWatching?: () => void;
  private finishReport?: (outcome: string) => void;
  private readonly leftPages = new Map<Error, { finish: (outcome: string) => void; info: ErrorInfo }>();

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      waiting: false,
      error: null,
      errorInfo: null,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      error,
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    releaseSsrVideoHandoff();
    const attempts = this.props.fallback === undefined ? offlinePages.get(error) : undefined;
    const cached = attempts && (attempts.failures >= MAX_MANIFEST_FAILURES ? 'unreachable' : 'offline');
    const moduleRecovery = cached ?? reloadAfterModuleLoadFailure(error, window);
    this.moduleFailed = Boolean(moduleRecovery);
    // React.lazy rethrows the same error when Forward reopens a failed page.
    // Reuse the decision the original Sentry capture is already waiting for.
    if (moduleRecovery) {
      this.finishReport = this.leftPages.get(error)?.finish ?? beginRecoveryReport(error);
      this.leftPages.delete(error);
      if (!this.leftPages.size) window.removeEventListener('online', this.reportLeftPages);
    }
    const fullPage = moduleRecovery && this.props.fallback === undefined;
    const pending = Boolean(fullPage && moduleRecovery === 'offline');
    if (pending && !attempts) offlinePages.set(error, { failures: 0 });
    const waiting = pending || (cached === 'unreachable' && !window.navigator.onLine);
    // Only Sentry needs the eventual recovery outcome. Analytics must use
    // the account and consent active at the time of the failure.
    if (!trackedErrors.has(error)) {
      if (typeof error === 'object' && error !== null) trackedErrors.add(error);
      trackError(error, {
        source: 'ErrorBoundary',
        componentStack: errorInfo.componentStack,
      });
    }
    if (fullPage) this.watchFailedPage(error, errorInfo, pending, cached === 'offline');
    if (!pending) this.reportError(error, errorInfo, moduleRecovery);
    this.setState({ error, errorInfo, waiting });
  }

  private watchFailedPage(error: Error, errorInfo: ErrorInfo, pending: boolean, revisiting: boolean) {
    const failedPage = window.location.href;
    const attempts = offlinePages.get(error);
    const leavePage = () => {
      if (window.location.href === failedPage) return false;
      this.stopWatching?.();
      if (pending && this.finishReport) {
        this.leftPages.set(error, { finish: this.finishReport, info: errorInfo });
        this.finishReport = undefined;
        window.addEventListener('online', this.reportLeftPages);
        this.reportLeftPages();
      }
      this.moduleFailed = false;
      this.handleReset();
      return true;
    };
    let probe: AbortController | undefined;
    const offline = () => {
      probe?.abort();
      probe = undefined;
      this.setState({ waiting: true });
    };
    const online = async () => {
      if (leavePage() || !window.navigator.onLine || probe) return;
      if (pending && attempts && this.props.fallback === undefined) {
        const controller = new AbortController();
        probe = controller;
        const ready = await canReachApp(controller.signal, attempts);
        if (controller.signal.aborted) return;
        probe = undefined;
        if (leavePage() || !window.navigator.onLine) return;
        const outcome = ready ? reloadAfterModuleLoadFailure(error, window) : 'unreachable';
        if (outcome === 'offline') return;
        if (ready) offlinePages.delete(error);
        pending = false;
        this.reportError(error, errorInfo, outcome);
      }
      this.setState({ waiting: false });
    };
    window.addEventListener('popstate', leavePage);
    window.addEventListener('hashchange', leavePage);
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    this.stopWatching = () => {
      probe?.abort();
      window.removeEventListener('popstate', leavePage);
      window.removeEventListener('hashchange', leavePage);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      this.stopWatching = undefined;
    };
    if (revisiting) void online();
  }

  private reportLeftPages = () => {
    if (!window.navigator.onLine) return;
    window.removeEventListener('online', this.reportLeftPages);
    for (const [error, { finish, info }] of this.leftPages) {
      this.reportError(error, info, 'navigated', finish);
    }
    this.leftPages.clear();
  };

  private reportError(error: Error, errorInfo: ErrorInfo, moduleRecovery?: string, finish = this.finishReport) {
    if (moduleRecovery) finish?.(moduleRecovery);
    console.error('Error caught by ErrorBoundary:', error, errorInfo);

    if (!wasReported(error)) {
      // Report to Sentry (primary crash reporting)
      captureException(error, {
        source: 'ErrorBoundary',
        moduleRecovery,
        componentStack: errorInfo.componentStack,
      });

      markReported(error);
    }
  }

  componentWillUnmount() {
    this.stopWatching?.();
    window.removeEventListener('online', this.reportLeftPages);
    for (const { finish } of this.leftPages.values()) finish('unmounted');
    this.leftPages.clear();
    this.finishReport?.('unmounted');
  }

  private reloadPage = () => {
    if (this.moduleFailed && !window.navigator.onLine) {
      this.setState({ waiting: true });
      return;
    }
    window.location.reload();
  };

  handleReset = () => {
    if (this.moduleFailed) {
      this.reloadPage();
      return;
    }
    this.setState({
      hasError: false,
      waiting: false,
      error: null,
      errorInfo: null,
    });
  };

  render() {
    if (this.state.hasError) {
      // `fallback={null}` is a real choice: render nothing in place of a broken
      // lazy dialog instead of the full-page error screen.
      if (this.props.fallback !== undefined) {
        return this.props.fallback;
      }

      return (
        <div className="min-h-screen bg-background flex items-center justify-center p-4">
          <div className="max-w-md w-full space-y-4">
            <div className="text-center">
              <h2 className="text-2xl font-bold text-foreground mb-2">
                Something went wrong
              </h2>
              <p className="text-muted-foreground">
                {this.state.waiting ? 'Waiting for a connection.' : 'An unexpected error occurred. The error has been reported.'}
              </p>
            </div>

            <div className="bg-muted p-4 rounded-lg">
              <details className="text-sm">
                <summary className="cursor-pointer font-medium text-foreground">
                  Error details
                </summary>
                <div className="mt-2 space-y-2">
                  <div>
                    <strong className="text-foreground">Message:</strong>
                    <p className="text-muted-foreground mt-1">
                      {this.state.error?.message}
                    </p>
                  </div>
                  {this.state.error?.stack && (
                    <div>
                      <strong className="text-foreground">Stack trace:</strong>
                      <pre className="text-xs text-muted-foreground mt-1 overflow-auto max-h-32">
                        {this.state.error.stack}
                      </pre>
                    </div>
                  )}
                </div>
              </details>
            </div>

            <div className="flex gap-2">
              <button
                disabled={this.state.waiting}
                onClick={this.handleReset}
                className="flex-1 px-4 py-2 bg-primary text-primary-foreground rounded-md hover:brightness-110 transition-colors disabled:pointer-events-none disabled:opacity-50"
              >
                Try again
              </button>
              <button
                disabled={this.state.waiting}
                onClick={this.reloadPage}
                className="flex-1 px-4 py-2 bg-secondary text-secondary-foreground rounded-md hover:bg-secondary/90 transition-colors disabled:pointer-events-none disabled:opacity-50"
              >
                Reload page
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}