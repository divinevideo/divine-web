import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MarketingHeader } from './MarketingHeader';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

describe('MarketingHeader', () => {
  afterEach(() => {
    delete window.__DIVINE_USER__;
  });

  it('renders a Divine TV link alongside About and marketing links', () => {
    render(
      <MemoryRouter>
        <MarketingHeader />
      </MemoryRouter>,
    );

    const tvLink = screen.getByRole('link', { name: 'Divine TV' });
    expect(tvLink).toHaveAttribute('href', 'https://tv.divine.video');
    expect(tvLink).toHaveAttribute('target', '_blank');
    expect(tvLink).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(tvLink).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
  });

  it('links to the FAQ page in the app', () => {
    render(
      <MemoryRouter>
        <MarketingHeader />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'FAQ' })).toHaveAttribute('href', '/faq');
  });

  it('sends the FAQ link to the main site from a creator subdomain', () => {
    window.__DIVINE_USER__ = {
      subdomain: 'alice', pubkey: 'a'.repeat(64), npub: 'npub1alice', username: 'alice', displayName: 'Alice',
      picture: null, banner: null, about: null, nip05: '_@alice.divine.video',
      followersCount: 0, followingCount: 0, videoCount: 0, apexDomain: 'divine.video',
    };

    render(
      <MemoryRouter>
        <MarketingHeader />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'FAQ' })).toHaveAttribute('href', 'https://divine.video/faq');
  });
});
