import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { MarketingHeader } from './MarketingHeader';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

describe('MarketingHeader', () => {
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
});
