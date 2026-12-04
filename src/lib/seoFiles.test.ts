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

  // Google's robots.txt matching: rules are path prefixes, `*` matches any run of characters,
  // a trailing `$` anchors the end, the longest matching rule wins, and Allow wins a tie.
  function isAllowed(agent: string, path: string) {
    let best: { allow: boolean; length: number } | undefined;
    for (const rule of rulesFor(agent)) {
      const [directive, pattern] = rule.split(/:\s*/, 2);
      const anchored = pattern.endsWith('$');
      const body = anchored ? pattern.slice(0, -1) : pattern;
      const source = body.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
      if (!new RegExp(`^${source}${anchored ? '$' : ''}`).test(path)) continue;
      const allow = directive === 'Allow';
      if (!best || pattern.length > best.length || (pattern.length === best.length && allow)) {
        best = { allow, length: pattern.length };
      }
    }
    return best?.allow ?? true;
  }

  const LEGAL_PAGES = ['/safety', '/terms', '/privacy', '/dmca', '/delete-account'];

  it.each(LEGAL_PAGES)('lets GoogleOther fetch %s with or without a trailing slash', page => {
    // Google Play checks the published child safety standards at /safety; the edge exempts
    // the same legal pages from its GoogleOther block (divine-router#45).
    expect(isAllowed('GoogleOther', page)).toBe(true);
    expect(isAllowed('GoogleOther', `${page}/`)).toBe(true);
  });

  it.each(['/', '/discovery', '/video/abc', '/safety-check', '/safety/extra', '/terms.json', '/privacy/x/y'])(
    'keeps GoogleOther out of %s',
    path => {
      expect(isAllowed('GoogleOther', path)).toBe(false);
    },
  );

  it.each(['Claude-Web', 'Claude-User', 'Claude-SearchBot', 'OAI-SearchBot', 'PerplexityBot'])(
    'asks %s to crawl only the assistant guide',
    agent => {
      expect(rulesFor(agent)).toEqual(['Allow: /llms.txt$', 'Disallow: /']);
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
