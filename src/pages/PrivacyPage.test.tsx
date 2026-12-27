// ABOUTME: Pins Privacy Policy statements that describe what the code does
// ABOUTME: Unlinking can leave a sign-in record behind, and page timings carry no public key

import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { PrivacyPage } from '@/pages/PrivacyPage';

vi.mock('@/components/MarketingLayout', () => ({
  MarketingLayout: ({ children }: { children: ReactNode }) => children,
}));

vi.mock('@/components/ZendeskWidget', () => ({
  ZendeskWidget: () => null,
}));

/** The page's visible text, with curly apostrophes and whitespace folded. */
function renderedText(): string {
  const { container, unmount } = render(<MemoryRouter><PrivacyPage /></MemoryRouter>);
  const text = (container.textContent ?? '').replace(/’/g, "'").replace(/\s+/g, ' ');
  unmount();
  return text;
}

describe('Privacy Policy', () => {
  // useRemoveIdentity publishes the new list first and keeps it if the revoke is refused.
  it('does not promise that unlinking always deletes the link record', () => {
    const text = renderedText();

    expect(text).not.toContain("deletes Divine's link record for it");
    expect(text).not.toContain('When you unlink an account, Divine deletes its link record.');
  });

  it('says what happens when the link record cannot be deleted and how to have it removed', () => {
    const text = renderedText();

    expect(text).toContain(
      'The second step can fail, for example if the connection drops. The account is then off your public list, but Divine still holds the link record.',
    );
    expect(text).toContain('you can ask Divine to delete the record as described in Section 13.');
  });

  // sentryPerformanceTransport rebuilds each timing without the user.
  it('does not say page timings are linked to the public key', () => {
    const text = renderedText();

    expect(text).not.toContain('page loads, linked to your public key');
    expect(text).toContain('timing measurements for a sample of page loads. These are sent without your public key');
  });
});
