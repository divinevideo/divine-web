import { Component, ErrorInfo, ReactNode } from 'react';
import { trackError } from '@/lib/analytics';
import { reloadAfterModuleLoadFailure } from '@/lib/moduleLoadRecovery';
import { captureException } from '@/lib/sentry';
import { releaseSsrVideoHandoff } from '@/lib/ssrVideoHandoff';

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

// React.lazy caches a failed import and rethrows the same rejection whenever the lazy
// component renders again, so each reopen of a dialog whose chunk failed reaches a fresh
// boundary with the same error. Report each error object once.
const reportedErrors = new WeakSet<object>();

/** Primitive throws can't go in a WeakSet, so they always count as unreported. */
function wasReported(error: unknown): boolean {
  return typeof error === 'object' && error !== null && reportedErrors.has(error);
}

function markReported(error: unknown): void {
  if (typeof error === 'object' && error !== null) reportedErrors.add(error);
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  private moduleFailed = false;
  private reconnect?: () => void;

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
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
    const moduleRecovery = reloadAfterModuleLoadFailure(error, window);
    this.moduleFailed = Boolean(moduleRecovery);
    if (moduleRecovery === 'offline' && this.props.fallback === undefined) {
      const failedPage = window.location.href;
      // Defer reporting until the transport is online and we know the outcome.
      this.reconnect = () => {
        const outcome = window.location.href === failedPage && this.props.fallback === undefined
          ? reloadAfterModuleLoadFailure(error, window)
          : 'navigated';
        this.reportError(error, errorInfo, outcome);
      };
      window.addEventListener('online', this.reconnect, { once: true });
    } else {
      this.reportError(error, errorInfo, moduleRecovery);
    }

    this.setState({
      error,
      errorInfo,
    });
  }

  private reportError(error: Error, errorInfo: ErrorInfo, moduleRecovery?: string) {
    console.error('Error caught by ErrorBoundary:', error, errorInfo);

    if (!wasReported(error)) {
      // Report to Sentry (primary crash reporting)
      captureException(error, {
        source: 'ErrorBoundary',
        moduleRecovery,
        componentStack: errorInfo.componentStack,
      });

      // Also track in Firebase Analytics for correlation
      trackError(error, {
        source: 'ErrorBoundary',
        componentStack: errorInfo.componentStack,
      });
      markReported(error);
    }
  }

  componentWillUnmount() {
    if (this.reconnect) window.removeEventListener('online', this.reconnect);
  }

  handleReset = () => {
    if (this.moduleFailed) {
      if (window.navigator.onLine) window.location.reload();
      return;
    }
    this.setState({
      hasError: false,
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
                An unexpected error occurred. The error has been reported.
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
                onClick={this.handleReset}
                className="flex-1 px-4 py-2 bg-primary text-primary-foreground rounded-md hover:brightness-110 transition-colors"
              >
                Try again
              </button>
              <button
                onClick={() => window.location.reload()}
                className="flex-1 px-4 py-2 bg-secondary text-secondary-foreground rounded-md hover:bg-secondary/90 transition-colors"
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