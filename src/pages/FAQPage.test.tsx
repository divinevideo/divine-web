import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { FAQPage } from './FAQPage';

vi.mock('@/components/MarketingLayout', () => ({
  MarketingLayout: ({ children }: { children: React.ReactNode }) => <div data-testid="marketing-layout">{children}</div>,
}));

vi.mock('@/components/ZendeskWidget', () => ({
  ZendeskWidget: () => null,
}));

function readLines(element: Element) {
  return [...element.querySelectorAll('p, li')].map((line) =>
    line.textContent?.replace(/\s+/g, ' ').trim(),
  );
}

function readLinks(element: Element) {
  return [...element.querySelectorAll('a')].map((link) => ({
    text: link.textContent?.replace(/\s+/g, ' ').trim(),
    href: link.getAttribute('href'),
  }));
}

// Visitors are served the prerendered file, so it has to say the same thing as
// the page and link to the same places.
function expectPrerenderedAnswerToMatch(id: string, question: string, answer: HTMLElement) {
  const prerendered = new DOMParser().parseFromString(
    readFileSync(join(process.cwd(), 'scripts/prerender-content/faq-content.html'), 'utf8'),
    'text/html',
  );
  const prerenderedAnswer = prerendered.getElementById(id);
  if (!prerenderedAnswer) throw new Error(`No prerendered FAQ answer with the id "${id}"`);

  expect(prerenderedAnswer.querySelector('summary')?.textContent).toBe(question);
  expect(readLines(answer).length).toBeGreaterThan(0);
  expect(readLines(prerenderedAnswer)).toEqual(readLines(answer));
  expect(readLinks(prerenderedAnswer)).toEqual(readLinks(answer));

  return prerenderedAnswer;
}

describe('FAQPage', () => {
  it('keeps the DMCA policy link pointing to /dmca', () => {
    render(
      <MemoryRouter>
        <FAQPage />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /how do i report inappropriate content\?/i }));

    expect(screen.getByRole('link', { name: 'DMCA policy' })).toHaveAttribute('href', '/dmca');
  });

  it('scopes the private messaging answer to each surface', () => {
    render(
      <MemoryRouter>
        <FAQPage />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /can i block users\?/i }));

    expect(screen.getByText('Private messages')).toBeInTheDocument();
    expect(screen.getByText(/on Divine Web, the current private messaging channel is for contacting Divine Support/i))
      .toBeInTheDocument();
    expect(screen.getByText(/in the Divine mobile app you can also message people directly/i))
      .toBeInTheDocument();
    // Guard the privacy sentence on the SPA surface too, not just its first clause,
    // so it can't silently diverge from the prerendered mirror.
    expect(screen.getByText(/those messages are end-to-end encrypted and don't reach Divine Support/i))
      .toBeInTheDocument();
    expect(screen.queryByText(/direct messages between users/i))
      .not.toBeInTheDocument();
  });

  it('answers TestFlight -> App Store account resolution without a silent merge', () => {
    render(
      <MemoryRouter>
        <FAQPage />
      </MemoryRouter>,
    );

    fireEvent.click(
      screen.getByRole('button', { name: /which account will i sign into/i }),
    );

    expect(document.getElementById('app-store-account')).toBeInTheDocument();
    // Same app/sign-in across TestFlight and App Store.
    expect(
      screen.getByText(/it's the same app with the same sign-in/i),
    ).toBeInTheDocument();
    // Core reassurance: no silent merge/overwrite/delete of an existing account.
    expect(
      screen.getByText(/never merges, replaces, or deletes any other account/i),
    ).toBeInTheDocument();
  });

  it('explains follower/following counts and what a block does to each of them', () => {
    render(
      <MemoryRouter>
        <FAQPage />
      </MemoryRouter>,
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: /how does divine count followers and following\?/i,
      }),
    );

    // Stable anchor the mobile Creator Analytics explanation deep-links to.
    expect(document.getElementById('follower-counts')).toBeInTheDocument();
    expect(
      screen.getByText(/number of accounts that currently follow you/i),
    ).toBeInTheDocument();
    // Accurate to shipped behavior, both directions. useBlockUser republishes
    // kind 3 without the blocked pubkey (src/hooks/useBlockList.ts, asserted by
    // "republishes kind 3 once without the blocked pubkey when target is
    // followed"), so a block unfollows them and both counts move. It cannot
    // retract their follow of you, which lives on their account.
    expect(
      screen.getByText(/blocking unfollows them too/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/your own follower count stays the same/i),
    ).toBeInTheDocument();
  });

  it('reports 125 million restored classic Vines and completed archive imports in both SPA and prerendered FAQ', () => {
    render(
      <MemoryRouter>
        <FAQPage />
      </MemoryRouter>,
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: /how many archived videos have been restored\?/i,
      }),
    );

    expect(screen.getByText(/125 million classic Vines/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /the Vine archive page/i })).toHaveAttribute('href', '/archive');

    fireEvent.click(
      screen.getByRole('button', {
        name: /where is a specific video i'm looking for\?/i,
      }),
    );

    expect(screen.getByText(/finished restoring 125 million classic Vines/i)).toBeInTheDocument();
    expect(screen.queryByText(/actively working to load more archived videos/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/continue to search for and import recovered videos/i)).not.toBeInTheDocument();

    const prerenderedFaq = readFileSync(
      join(process.cwd(), 'scripts/prerender-content/faq-content.html'),
      'utf8',
    );
    expect(prerenderedFaq).toContain('125 million classic Vines');
    const staticFaq = new DOMParser().parseFromString(prerenderedFaq, 'text/html');
    for (const topic of ['classic-vines', 'missing-vine']) {
      expect(staticFaq.querySelector(`#${topic} a.text-foreground.underline[href="/archive"]`)).not.toBeNull();
    }
    expect(prerenderedFaq).not.toMatch(/Hundreds of thousands of archived videos/i);
    expect(prerenderedFaq).not.toContain('98,572');
    expect(prerenderedFaq).not.toMatch(/recovery effort is ongoing/i);
    expect(prerenderedFaq).not.toMatch(/actively working to load more archived videos/i);
  });

  it('does not present ArchiveTeam or the Internet Archive as the source of the restored Vines in the SPA or prerendered FAQ', () => {
    const sourceClaims = [
      /from the preservation work of ArchiveTeam/i,
      /they're from the Internet Archive/i,
      /imported these\s+archived videos/i,
      /rescued a huge share of Vine/i,
      /could only save what was reachable/i,
      /importing our preserved\s+Vine archive/i,
      /never\s+preserved in the public archives/i,
    ];

    render(
      <MemoryRouter>
        <FAQPage />
      </MemoryRouter>,
    );

    fireEvent.click(
      screen.getByRole('button', { name: /what happened to videos from the original vine platform\?/i }),
    );
    expect(screen.getByText(/permanent home on the decentralized web/i)).toBeInTheDocument();
    expect(document.body.textContent ?? '').toMatch(/preserved part of Vine through Internet Archive efforts/i);
    for (const claim of sourceClaims) {
      expect(document.body.textContent ?? '').not.toMatch(claim);
    }

    fireEvent.click(
      screen.getByRole('button', { name: /how many archived videos have been restored\?/i }),
    );
    expect(screen.getByText(/125 million classic Vines/i)).toBeInTheDocument();
    for (const claim of sourceClaims) {
      expect(document.body.textContent ?? '').not.toMatch(claim);
    }

    fireEvent.click(
      screen.getByRole('button', { name: /where is a specific video i'm looking for\?/i }),
    );
    expect(screen.getByText(/finished restoring 125 million classic Vines/i)).toBeInTheDocument();
    // Divine's set is not known to hold every Vine that survived, so a missing one may simply
    // not be part of it.
    expect(document.body.textContent ?? '').toMatch(/may not be part of\s+what we restored/i);
    for (const claim of sourceClaims) {
      expect(document.body.textContent ?? '').not.toMatch(claim);
    }

    const prerenderedFaq = readFileSync(
      join(process.cwd(), 'scripts/prerender-content/faq-content.html'),
      'utf8',
    );
    for (const claim of sourceClaims) {
      expect(prerenderedFaq).not.toMatch(claim);
    }
    expect(prerenderedFaq).toMatch(/preserved part of Vine through Internet Archive efforts/i);
    expect(prerenderedFaq).toMatch(/may not be part of\s+what we restored/i);
  });

  it('gives the same Divine Confirmation answer on the page and in the prerendered copy', () => {
    render(
      <MemoryRouter>
        <FAQPage />
      </MemoryRouter>,
    );

    fireEvent.click(
      screen.getByRole('button', { name: /is divine confirmation included if i'm a divine supporter\?/i }),
    );

    const answer = screen.getByRole('region', { name: /is divine confirmation included/i });
    expect(answer).toHaveTextContent(/comes with your supporter membership/i);
    // Linking stays possible without paying.
    expect(answer).toHaveTextContent(/anyone can link an account for free with a proof post/i);

    expectPrerenderedAnswerToMatch(
      'divine-confirmation',
      "Is Divine Confirmation included if I'm a Divine Supporter?",
      answer,
    );
  });

  it('gives the live support@divine.video Vine reclaim flow on the page and in the prerendered copy', () => {
    render(
      <MemoryRouter>
        <FAQPage />
      </MemoryRouter>,
    );

    fireEvent.click(
      screen.getByRole('button', { name: /how do i claim my archived creator account\?/i }),
    );

    const answer = screen.getByRole('region', { name: /how do i claim my archived creator account\?/i });
    expect(answer).toHaveTextContent(/support@divine\.video/i);
    expect(answer).toHaveTextContent(/Quick bio code/i);
    expect(answer).toHaveTextContent(/Short video clip/i);
    expect(answer).toHaveTextContent(/you have 14 days to use it and finish your claim/i);
    // The login service refuses an address that another Divine account already
    // uses. It finishes a claim only when the emailed confirmation is submitted,
    // within 24 hours and before the 14-day claim link expires.
    expect(answer).toHaveTextContent(/an email address that isn't already on a Divine account/i);
    expect(answer).toHaveTextContent(/open the link we send to that address and confirm within 24 hours/i);
    expect(answer).not.toHaveTextContent(/feature isn't ready yet/i);
    expect(readLinks(answer)).toEqual([
      { text: 'support@divine.video', href: 'mailto:support@divine.video' },
      { text: 'support@divine.video', href: 'mailto:support@divine.video' },
      { text: 'support@divine.video', href: 'mailto:support@divine.video' },
      { text: 'DMCA takedown request', href: '/dmca' },
    ]);
    // The brand green alone is about 2:1 on the light page, so these links use
    // the readable ink. The prerender shell applies it through text-foreground.
    for (const link of answer.querySelectorAll('a')) {
      expect(link).toHaveClass('text-brand-dark-green', 'dark:text-brand-green', 'underline');
    }

    const prerenderedAnswer = expectPrerenderedAnswerToMatch(
      'vine-account-recovery',
      'How do I claim my archived creator account?',
      answer,
    );
    for (const link of prerenderedAnswer.querySelectorAll('a')) {
      expect([...link.classList]).toEqual(expect.arrayContaining(['text-foreground', 'underline']));
    }
  });
});
