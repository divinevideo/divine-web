// ABOUTME: Tests for ErrorBoundary fallbacks and its module-load recovery hook
// ABOUTME: A null fallback renders nothing so a broken lazy dialog leaves the page up

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ErrorBoundary } from './ErrorBoundary';

const recovery = vi.hoisted(() => ({ reloadAfterModuleLoadFailure: vi.fn() }));

vi.mock('@/lib/moduleLoadRecovery', () => recovery);
vi.mock('@/lib/sentry', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/analytics', () => ({ trackError: vi.fn() }));

const chunkError = new TypeError(
  'Failed to fetch dynamically imported module: https://divine.video/assets/VideoCommentsModal-abc123.js',
);

function BrokenChunk(): never {
  throw chunkError;
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    recovery.reloadAfterModuleLoadFailure.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

  it('shows the full-page error screen when no fallback is given', () => {
    render(
      <ErrorBoundary>
        <BrokenChunk />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
  });
});
