// ABOUTME: Tests for public/robots.txt
// ABOUTME: Guards that robots stays permissive and points at the generated sitemap (see src/seo/pageFiles.test.ts)

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

describe('public robots.txt', () => {
  const robots = readFileSync(join(process.cwd(), 'public/robots.txt'), 'utf8');
  const groups = robots.split(/\r?\n\s*\r?\n/).map(group => group.split(/\r?\n/));

  function rulesFor(agent: string) {
    return groups
      .filter(group => group.includes(`User-agent: ${agent}`))
      .flatMap(group => group.filter(line => /^(Allow|Disallow):/.test(line)));
  }

  it('allows default crawling outside the restricted paths', () => {
    expect(rulesFor('*')).toEqual([
      'Allow: /',
      'Disallow: /t/',
      'Disallow: /hashtag/',
      'Disallow: /search',
    ]);
    expect(rulesFor('*')).not.toContain('Disallow: /hashtags');
  });

  it.each([
    'GPTBot',
    'ClaudeBot',
    'anthropic-ai',
    'Google-Extended',
    'GoogleOther-Image',
    'GoogleOther-Video',
    'FacebookBot',
    'Meta-ExternalAgent',
    'Bytespider',
    'Amazonbot',
    'CCBot',
    'Applebot-Extended',
    'cohere-ai',
    'cohere-training-data-crawler',
    'AI2Bot',
    'Ai2Bot-Dolma',
    'Timpibot',
    'Omgilibot',
    'Webzio-Extended',
    'DeepSeekBot',
    'PanguBot',
  ])('disallows AI training and scraping crawler %s', agent => {
    expect(rulesFor(agent)).toEqual(['Disallow: /']);
  });

  const publicInfoPages = [
    '/safety',
    '/terms',
    '/privacy',
    '/dmca',
    '/delete-account',
    '/about',
    '/press',
    '/news',
    '/media-resources',
    '/news/vine-revisited',
    '/faq',
    '/services',
    '/support',
    '/archive',
    '/authenticity',
    '/human-created',
    '/proofmode',
    '/open-source',
    '/kids',
    '/age-review',
    '/download',
    '/exit',
    '/account-portability',
    '/get-embed',
    '/merch',
    '/supporters',
    '/family',
    '/family/talking-to-your-teen',
    '/family/media-plan',
    '/family/when-something-goes-wrong',
    '/family/safety-tools',
  ];
  const publicInfoRules = publicInfoPages.flatMap(page => [`Allow: ${page}$`, `Allow: ${page}/$`]);

  it('allows GoogleOther to crawl only the exact legal, about, and informational URLs with or without a trailing slash', () => {
    expect(rulesFor('GoogleOther').sort()).toEqual([...publicInfoRules, 'Disallow: /'].sort());
  });

  it.each([
    'ChatGPT-User',
    'OAI-SearchBot',
    'Claude-Web',
    'Claude-User',
    'Claude-SearchBot',
    'Meta-ExternalFetcher',
    'PerplexityBot',
  ])(
    'allows %s to read the assistant guide and static public informational pages only',
    agent => {
      expect(rulesFor(agent).sort()).toEqual(['Allow: /llms.txt$', ...publicInfoRules, 'Disallow: /'].sort());
    },
  );

  it.each(['facebookexternalhit', 'Twitterbot', 'Slackbot', 'LinkedInBot', 'Pinterest', 'Pinterestbot'])(
    'allows %s to fetch shared links',
    agent => {
      expect(rulesFor(agent)).toEqual(['Allow: /']);
    },
  );

  it('points at the sitemap', () => {
    expect(robots).toContain('Sitemap: https://divine.video/sitemap.xml');
  });
});
