import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NEWSLETTER_SUBSCRIBE_URL, NewsletterSignup } from './NewsletterSignup';

describe('NewsletterSignup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a first-party email form with zero HubSpot scripts', () => {
    render(<NewsletterSignup />);
    expect(document.querySelector('script[src*="hsforms"]')).toBeNull();
    expect(screen.getByLabelText(/email address/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /subscribe/i })).toBeInTheDocument();
  });

  it('validates email format client-side before posting', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<NewsletterSignup />);

    await userEvent.type(screen.getByLabelText(/email address/i), 'not-an-email');
    await userEvent.click(screen.getByRole('button', { name: /subscribe/i }));

    expect(screen.getByRole('alert')).toHaveTextContent(/valid email/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('submits JSON to newsletter.divine.video and shows check-inbox confirmation', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, status: 'check_inbox' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    render(<NewsletterSignup onDark source="footer" />);
    await userEvent.type(screen.getByLabelText(/email address/i), 'creator@example.test');
    await userEvent.click(screen.getByRole('button', { name: /subscribe/i }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/check your inbox/i);
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      NEWSLETTER_SUBSCRIBE_URL,
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'creator@example.test',
          topics: ['weekly', 'announcements'],
          source: 'footer',
        }),
      }),
    );
  });

  it('shows an accessible error when the newsletter service rejects or fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Please enter a valid email address.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    render(<NewsletterSignup />);
    await userEvent.type(screen.getByLabelText(/email address/i), 'user@example.test');
    await userEvent.click(screen.getByRole('button', { name: /subscribe/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/valid email/i);
    });
  });
});
