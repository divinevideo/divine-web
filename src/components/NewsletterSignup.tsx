// ABOUTME: First-party Divine email newsletter signup form (posts to newsletter.divine.video)
// ABOUTME: Collects email signups with direct double opt-in and zero third-party embeds

import { useId, useState, type FormEvent } from 'react';

export const NEWSLETTER_SUBSCRIBE_URL = 'https://newsletter.divine.video/api/public-subscribe';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface NewsletterSignupProps {
  onDark?: boolean;
  source?: string;
}

export function NewsletterSignup({ onDark = false, source = 'divine_web' }: NewsletterSignupProps) {
  const inputId = useId();
  const errorId = useId();
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [status, setStatus] = useState<'idle' | 'submitting' | 'submitted' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (status === 'submitting') return;
    const trimmed = email.trim();
    if (!EMAIL_RE.test(trimmed)) {
      setStatus('error');
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    setStatus('submitting');
    setErrorMessage(null);

    try {
      const response = await fetch(NEWSLETTER_SUBSCRIBE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: trimmed,
          topics: ['weekly', 'announcements'],
          source,
          ...(website ? { website } : {}),
        }),
      });

      if (!response.ok) {
        let message = 'Could not subscribe right now. Please try again.';
        try {
          const data = (await response.json()) as { error?: string };
          if (typeof data.error === 'string' && data.error.trim()) {
            message = data.error;
          }
        } catch {
          // Keep generic fallback message
        }
        setStatus('error');
        setErrorMessage(message);
        return;
      }

      setStatus('submitted');
      setEmail('');
    } catch {
      setStatus('error');
      setErrorMessage('Could not reach the newsletter service. Please try again.');
    }
  };

  if (status === 'submitted') {
    return (
      <p
        role="status"
        aria-live="polite"
        className={`text-sm font-medium ${onDark ? 'text-brand-light-green' : 'text-brand-dark-green dark:text-brand-light-green'}`}
      >
        Check your inbox to confirm your subscription.
      </p>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="w-full" aria-label="Email newsletter signup">
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <label htmlFor={inputId} className="sr-only">
          Email address
        </label>
        <input
          id={inputId}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (status === 'error') {
              setStatus('idle');
              setErrorMessage(null);
            }
          }}
          placeholder="you@example.com"
          disabled={status === 'submitting'}
          aria-invalid={status === 'error'}
          aria-describedby={status === 'error' && errorMessage ? errorId : undefined}
          className={`h-9 flex-1 rounded-md border px-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green ${
            onDark
              ? 'border-brand-green/40 bg-brand-dark-green/80 text-brand-off-white placeholder:text-brand-off-white/60'
              : 'border-border bg-background text-foreground placeholder:text-muted-foreground'
          }`}
        />
        {/* Honeypot field for automated bots */}
        <input
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
          className="hidden"
        />
        <button
          type="submit"
          disabled={status === 'submitting'}
          className={`h-9 shrink-0 rounded-full px-4 text-sm font-bold transition-opacity disabled:opacity-60 ${
            onDark
              ? 'bg-brand-green text-brand-dark-green hover:opacity-90'
              : 'bg-brand-dark-green text-brand-off-white dark:bg-brand-green dark:text-brand-dark-green hover:opacity-90'
          }`}
        >
          {status === 'submitting' ? 'Sending…' : 'Subscribe'}
        </button>
      </div>
      {status === 'error' && errorMessage && (
        <p
          id={errorId}
          role="alert"
          className={`mt-1.5 text-xs ${onDark ? 'text-brand-yellow' : 'text-destructive'}`}
        >
          {errorMessage}
        </p>
      )}
    </form>
  );
}
