import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  componentPatternMatchesPath,
  declaredComponentsClaimExit,
  missingRequiredAasaPaths,
} from './verify-well-known.mjs';

const servedAasa = JSON.parse(
  readFileSync(resolve('public/.well-known/apple-app-site-association'), 'utf8'),
);

describe('verify-well-known universal link guard', () => {
  it('matches Apple AASA wildcard paths', () => {
    expect(componentPatternMatchesPath('/profile/*', '/profile/npub1example')).toBe(true);
    expect(componentPatternMatchesPath('/profile/*', '/video/abc')).toBe(false);
  });

  it('rejects broad patterns that claim the exit route', () => {
    expect(declaredComponentsClaimExit(new Set(['/video/*', '/profile/*', '/invite/*', '/list/*']))).toBe(false);
    expect(declaredComponentsClaimExit(new Set(['/video/*', '/*']))).toBe(true);
    expect(declaredComponentsClaimExit(new Set(['/video/*', '/e*']))).toBe(true);
    expect(declaredComponentsClaimExit(new Set(['/video/*', '/exit/*']))).toBe(true);
  });

  it('respects ordered exclusions', () => {
    expect(declaredComponentsClaimExit([
      { '/': '/exit*', exclude: true },
      { '/': '/*' },
    ])).toBe(false);
    expect(declaredComponentsClaimExit([
      { '/': '/*' },
      { '/': '/exit*', exclude: true },
    ])).toBe(true);
  });

  it('claims every path the app opens from a link', () => {
    expect(missingRequiredAasaPaths(servedAasa)).toEqual([]);
  });

  it('opens a creator series link in the app', () => {
    const series = servedAasa.applinks.details[0].components.find(
      (component) => component['/'] === '/series/*',
    );
    expect(series).toBeDefined();
    expect(componentPatternMatchesPath(series['/'], `/series/${'a'.repeat(64)}`)).toBe(true);
  });

  it('reports a required path the association leaves out or excludes', () => {
    expect(missingRequiredAasaPaths({
      applinks: {
        details: [{
          components: [
            { '/': '/video/*' },
            { '/': '/list/*' },
            { '/': '/series/*', exclude: true },
          ],
        }],
      },
    })).toEqual(['/profile/*', '/invite/*', '/people-lists/*', '/series/*']);
  });
});
