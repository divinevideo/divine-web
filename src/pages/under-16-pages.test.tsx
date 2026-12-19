// ABOUTME: Pins the 16+ account policy on the public /kids and /age-review pages
// ABOUTME: Divine Greenlight is retired, approved families keep their accounts, and no page asks for consent

import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { AgeReviewPage } from '@/pages/AgeReviewPage';
import { KidsPolicyPage } from '@/pages/KidsPolicyPage';

vi.mock('@/components/MarketingLayout', () => ({
  MarketingLayout: ({ children }: { children: ReactNode }) => children,
}));

vi.mock('@/components/ZendeskWidget', () => ({
  ZendeskWidget: () => null,
}));

const GRANDFATHERED =
  'If your family was approved through Divine Greenlight on or before December 15, 2026, nothing changes. Your account stays open with the same protections. When your teen turns 16, a parent or guardian can email support@divine.video to ask for those protections to be lifted.';

/** The rendered page, plus its visible text with whitespace and quotes normalized. */
function renderPage(page: ReactNode) {
  const { container } = render(<MemoryRouter>{page}</MemoryRouter>);
  const text = (container.textContent ?? '').replace(/’/g, "'").replace(/\s+/g, ' ');
  const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '');
  return { container, text, hrefs };
}

/** Phrases only the retired parental-consent route used. */
const CONSENT_ROUTE_PHRASES = [
  'What the video should show',
  'A parent or guardian, also on camera, speaking.',
  'teens 13-15 can use Divine',
  'Divine Greenlight: a guided start',
  'teen-held accounts need a parent or guardian video',
  "from a parent or guardian's email address",
  'Attach the video',
  'complete the Divine Greenlight process',
];

describe('16+ account policy pages', () => {
  describe('/kids', () => {
    it('states that Divine does not offer accounts to people under 16', () => {
      const { text } = renderPage(<KidsPolicyPage />);

      expect(text).toContain("Divine doesn't offer accounts to people under 16.");
    });

    it('keeps families approved through Divine Greenlight open, with a way to lift protections', () => {
      const { text, hrefs } = renderPage(<KidsPolicyPage />);

      expect(text).toContain(GRANDFATHERED);
      expect(hrefs).toContain('mailto:support@divine.video');
    });

    it('no longer describes or invites a parental-consent video', () => {
      const { text, hrefs } = renderPage(<KidsPolicyPage />);

      for (const phrase of CONSENT_ROUTE_PHRASES) expect(text).not.toContain(phrase);
      expect(hrefs.some((href) => /greenlight/i.test(decodeURIComponent(href)))).toBe(false);
    });

    it('sends people under 16 to a new account at 16, not 13', () => {
      const { text } = renderPage(<KidsPolicyPage />);

      expect(text).toContain("When they're 16 or older, the same person can create a new account from scratch.");
      expect(text).not.toContain("When they're 13 or older");
    });

    it('keeps the anchor the mobile app links to, now describing the retired program', () => {
      const { container } = renderPage(<KidsPolicyPage />);

      const section = container.querySelector('[id="13-15"]');
      expect(section).not.toBeNull();
      expect(section?.textContent).toContain('Divine Greenlight has ended');
      expect(container.querySelector('a[href="#13-15"]')?.textContent).toBe('Divine Greenlight accounts');
    });

    it('makes the prior-approval exception when saying who cannot hold an account', () => {
      const { text } = renderPage(<KidsPolicyPage />);

      expect(text).toContain(
        "What Divine won't host is an account held by someone under 16, unless it was approved through Divine Greenlight on or before December 15, 2026.",
      );
    });

    it('keeps the links to family resources and the action page', () => {
      const { hrefs } = renderPage(<KidsPolicyPage />);

      expect(hrefs).toContain('/family');
      expect(hrefs).toContain('/family/talking-to-your-teen');
      expect(hrefs).toContain('/age-review');
    });
  });

  describe('/age-review', () => {
    it('closes only under-16 accounts that were not approved through Divine Greenlight', () => {
      const { text } = renderPage(<AgeReviewPage />);

      expect(text).toContain(
        "If the review finds this account belongs to someone under 16 and wasn't approved through Divine Greenlight on or before December 15, 2026, we close it.",
      );
      expect(text).not.toContain('If the review finds this account belongs to someone under 16, we close it.');
    });

    it('tells a previously approved family what to do, without promising the clock stops', () => {
      const { text } = renderPage(<AgeReviewPage />);

      expect(text).toContain(
        "If you're 16 or older, or your family was approved through Divine Greenlight on or before December 15, 2026, tell us within 15 days of the in-app notice.",
      );
      expect(text).toContain(
        'If your family was approved on or before December 15, 2026 and you got this notice anyway, a parent or guardian should email support@divine.video and say the account was approved through Divine Greenlight. Support will check the approval.',
      );
      expect(text).toContain(
        'For accounts approved through Divine Greenlight on or before December 15, 2026, a parent or guardian should email support@divine.video and say the account was approved through Divine Greenlight; support will check the approval.',
      );
      expect(text).not.toMatch(/approved through Divine Greenlight[^.]*stops the clock/);
    });

    it('states that Divine does not offer accounts to people under 16', () => {
      const { text } = renderPage(<AgeReviewPage />);

      expect(text).toContain("Divine doesn't offer accounts to people under 16.");
    });

    it('keeps families approved through Divine Greenlight open', () => {
      const { text } = renderPage(<AgeReviewPage />);

      expect(text).toContain(GRANDFATHERED);
    });

    it('no longer invites a parental-consent video or email', () => {
      const { container, text, hrefs } = renderPage(<AgeReviewPage />);

      for (const phrase of CONSENT_ROUTE_PHRASES) expect(text).not.toContain(phrase);
      expect(hrefs.some((href) => /greenlight/i.test(decodeURIComponent(href)))).toBe(false);
      expect(hrefs.some((href) => href.includes('path-13-15'))).toBe(false);
      expect(container.querySelector('[id="path-13-15"]')).toBeNull();
    });

    it('keeps the 16+ mistake-flag email and promises a person reviews before closure', () => {
      const { text, hrefs } = renderPage(<AgeReviewPage />);

      expect(
        hrefs.some((href) =>
          decodeURIComponent(href).includes('I am 16 or older and think this account was flagged by mistake'),
        ),
      ).toBe(true);
      expect(text).toContain(
        "For accounts flagged in error as belonging to someone under 16, an email from the account holder stating that they are 16 or older goes to Divine's team. Unless we believe the account belongs to someone under 13, it is not closed without a person reviewing it.",
      );
      expect(text).toContain(
        "If you're 16 or older and think your account was flagged as under 13, email as soon as you can so support can review it before the deadline. An email alone doesn't pause the deadline.",
      );
      expect(text).not.toContain('and the account is not closed without a person reviewing it');
      expect(text).not.toContain('stops the clock');
    });

    it('says an unanswered notice leads to a review by the team, not an automatic closure', () => {
      const { text } = renderPage(<AgeReviewPage />);

      expect(text).toContain(
        "If we don't hear from you within 15 days, Divine's team reviews your account and decides what happens to it. If we believe the account belongs to someone under 13, it can close at the deadline instead, as described below.",
      );
      expect(text).not.toContain(
        'Accounts that belong to someone under 13 are handled differently',
      );
      expect(text).toContain('If the team closes the account:');
      expect(text).toContain(
        "After 15 days with no reply, Divine's team reviews your account, unless we believe it belongs to someone under 13 (see the note above).",
      );
      expect(text).toContain(
        "If the team finds it belongs to someone under 16 and it wasn't approved through Divine Greenlight on or before December 15, 2026, we close it and delete what we hold about you, and it doesn't come back.",
      );
      expect(text).not.toMatch(/Divine's team reviews your account\. If the team finds it belongs to someone under 16, we close it/);
      expect(text).not.toContain('we close your account permanently');
      expect(text).not.toContain('we close your account and delete what we hold about you. It doesn');
      expect(text).not.toMatch(/Greenlight \(13-15\) accounts, an email/);
      expect(text).not.toContain("A \"we're working on it\" reply counts.");
    });

    it('tells people with an open case that support will follow up by email', () => {
      const { text } = renderPage(<AgeReviewPage />);

      expect(text).toContain(
        'If you already emailed support about this account, the team will reply in that email thread.',
      );
    });

    it('points under-16s to a new account at 16 and keeps the link to the kids policy', () => {
      const { text, hrefs } = renderPage(<AgeReviewPage />);

      expect(text).toContain("you can come back and create a new account when you're 16 or older");
      expect(text).not.toContain("when you're 13 or older");
      expect(hrefs).toContain('/kids');
    });
  });
});
