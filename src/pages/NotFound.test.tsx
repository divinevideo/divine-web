import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NotFound from './NotFound';

vi.mock('@unhead/react', () => ({
  useSeoMeta: vi.fn(),
}));

describe('NotFound', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Sentry captures console.error and console.warn as issues
  // (src/lib/sentry.ts), so a page miss must log at neither level.
  it('renders the way home without sending a page miss to Sentry', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // NotFound always renders inside a router in the app.
    render(<MemoryRouter><NotFound /></MemoryRouter>);

    expect(screen.getByRole('heading', { name: '404' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get Me Outta Here!' })).toHaveAttribute('href', '/');
    expect(consoleError).not.toHaveBeenCalled();
    // MemoryRouter logs its one-time v7 future-flag notices in development only.
    const warnings = consoleWarn.mock.calls.filter(
      ([message]) => !String(message).includes('React Router Future Flag Warning'),
    );
    expect(warnings).toEqual([]);
  });
});
