import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getPerformanceRoute } from './performanceRoutes';

describe('performance route grouping', () => {
  it.each([
    ['/u/sample-user?ref=private#secret', '/u/:userId'],
    [`/profile/${'a'.repeat(64)}/lists`, '/profile/:npub/lists'],
    [`/series/${'a'.repeat(64)}`, '/series/:pubkey'],
    [`https://divine.video/video/${'b'.repeat(64)}?q=private`, '/video/:id'],
    ['/discovery/classics', '/discovery/:tab'],
    ['/tag/caf%C3%A9?sort=recent#videos', '/tag/:tag'],
    ['/%74ag/caf%C3%A9?sort=recent#videos', '/tag/:tag'],
    ['/%74ag/caf%C3%A9%2Fmusic', '/tag/:tag'],
    ['/%74ag/invalid%', '/:unmatched'],
    ['/search?q=private', '/search'],
    ['/messages/private-thread', '/messages/:conversationId'],
    ['/unrecognized/private/value', '/:unmatched'],
    ['/privacy', '/privacy'],
    ['/u/:userId', '/u/:userId'],
    ['//', '/'],
    ['//video/synthetic', '/:unmatched'],
  ])('groups %s without identifiers', (input, expected) => {
    expect(getPerformanceRoute(input)).toBe(expected);
  });

  it('gives every AppRouter route its expected performance template', () => {
    const source = readFileSync(resolve('src/AppRouter.tsx'), 'utf8').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
    const paths = [...source.matchAll(/\bpath="([^"]+)"/g)].map(([, path]) => path)
      .filter(path => path !== '*' && path !== '/:nip19');
    expect(paths.length).toBeGreaterThan(50);
    const groupedPaths: Record<string, string> = {
      '/discovery/new': '/discovery/:tab',
      '/family/talking-to-your-teen': '/family/:page',
      '/family/media-plan': '/family/:page',
      '/family/when-something-goes-wrong': '/family/:page',
      '/family/safety-tools': '/family/:page',
    };
    expect(paths.map(getPerformanceRoute)).toEqual(paths.map(path => groupedPaths[path] ?? path));
  });
});
