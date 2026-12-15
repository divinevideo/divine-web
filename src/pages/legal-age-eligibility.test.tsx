// ABOUTME: Pins the under-16 account rules in the Terms of Service and Privacy Policy
// ABOUTME: Divine is 16+, earlier parent-approved accounts stay open, and the change dates itself

import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { PrivacyPage } from '@/pages/PrivacyPage';
import { TermsPage } from '@/pages/TermsPage';

vi.mock('@/components/MarketingLayout', () => ({
  MarketingLayout: ({ children }: { children: ReactNode }) => children,
}));

vi.mock('@/components/ZendeskWidget', () => ({
  ZendeskWidget: () => null,
}));

/**
 * Returns a page's visible text with whitespace collapsed. Reading rendered
 * text rather than the .tsx source keeps the check honest if a paragraph stops
 * rendering.
 */
function renderedText(page: ReactNode): string {
  const { container, unmount } = render(<MemoryRouter>{page}</MemoryRouter>);
  const text = (container.textContent ?? '').replace(/’/g, "'").replace(/\s+/g, ' ');
  unmount();
  return text;
}

describe('under-16 account rules', () => {
  describe('Terms of Service', () => {
    it('keeps the 16+ age floor and states both exceptions for use', () => {
      const text = renderedText(<TermsPage />);

      expect(text).toContain('Divine does not offer accounts to people under 16.');
      expect(text).toContain(
        'You must be at least 16 years old to use the Service, except as described below for families and previously approved accounts.',
      );
      expect(text).toContain(
        'A parent or legal guardian may hold their own account and use it with their family.',
      );
    });

    it('removes the general parental-consent pathway', () => {
      const text = renderedText(<TermsPage />);

      expect(text).not.toContain('If you are under 16, you may use the Service only with the involvement and consent');
      expect(text).not.toContain('without verifiable parental consent');
    });

    it('keeps accounts approved on or before December 15, 2026 open', () => {
      const text = renderedText(<TermsPage />);

      expect(text).toContain(
        "Accounts approved through Divine's earlier parental-consent process on or before December 15, 2026 remain open on the terms under which they were approved, including any account protections that apply to them.",
      );
    });

    it('states that the eligibility change takes effect on December 15, 2026', () => {
      const text = renderedText(<TermsPage />);

      expect(text).toContain('The changes to this Section 4 are effective December 15, 2026.');
    });
  });

  describe('Privacy Policy', () => {
    it('states the 16+ account rule and permits parent-led family use', () => {
      const text = renderedText(<PrivacyPage />);

      expect(text).toContain('Divine does not offer accounts to people under 16.');
      expect(text).toContain(
        'A parent or legal guardian may hold their own account and use it with their family.',
      );
      expect(text).not.toContain(
        'Individuals under the age of 16 may use the Service only with the involvement and consent',
      );
    });

    it('keeps accounts approved on or before December 15, 2026 open', () => {
      const text = renderedText(<PrivacyPage />);

      expect(text).toContain(
        "Accounts approved through Divine's earlier parental-consent process on or before December 15, 2026 remain open on the terms under which they were approved, including any account protections that apply to them.",
      );
    });

    it('may still restrict other accounts held by someone under 16', () => {
      const text = renderedText(<PrivacyPage />);

      expect(text).toContain(
        'If Divine becomes aware that any other account is held by someone under 16, Divine may restrict or terminate access and delete associated data as required or permitted by applicable law.',
      );
    });

    it('states that the children section change takes effect on December 15, 2026', () => {
      const text = renderedText(<PrivacyPage />);

      expect(text).toContain('The changes to this Section 14 are effective December 15, 2026.');
    });
  });
});
