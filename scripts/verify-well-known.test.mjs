import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  componentPatternMatchesPath,
  componentsClaimPath,
  declaredComponentsClaimExit,
  declaredComponentsClaimUnsupportedUsernamePaths,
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

  it('claims short links but leaves Series links on the web', () => {
    const claimsPath = (path) => servedAasa.applinks.details.some(({ components }) =>
      componentsClaimPath(components, path),
    );

    expect(claimsPath('/l/Abc12345')).toBe(true);
    expect(claimsPath(`/series/${'0'.repeat(64)}`)).toBe(false);
  });

  it('claims Divine username /u/* links while leaving empty, subpath, encoded, and third-party NIP-05 paths on the web', () => {
    const claimsPath = (path) => servedAasa.applinks.details.some(({ components }) =>
      componentsClaimPath(components, path),
    );

    expect(claimsPath('/u/alice')).toBe(true);
    expect(claimsPath('/u/alice/')).toBe(true);
    expect(claimsPath('/u/npub1example')).toBe(true);
    expect(claimsPath('/u/')).toBe(false);
    expect(claimsPath('/u//')).toBe(false);
    expect(claimsPath('/u/alice/play')).toBe(false);
    expect(claimsPath('/u/alice/videos')).toBe(false);
    expect(claimsPath('/u/alice.primal.net')).toBe(false);
    expect(claimsPath('/u/jacky.dvine.video')).toBe(false);
    expect(claimsPath('/u/@alice')).toBe(false);
    expect(claimsPath('/u/alice@primal.net')).toBe(false);
    expect(claimsPath('/u/%40alice')).toBe(false);
    expect(claimsPath('/u/alice%2Eprimal')).toBe(false);
    expect(
      servedAasa.applinks.details.some(({ components }) =>
        declaredComponentsClaimUnsupportedUsernamePaths(components),
      ),
    ).toBe(false);
  });

  it('flags /u/* associations that omit or misorder exclusions for empty, subpath, encoded, or third-party NIP-05 paths', () => {
    expect(declaredComponentsClaimUnsupportedUsernamePaths([
      { '/': '/u/*' },
    ])).toBe(true);
    expect(declaredComponentsClaimUnsupportedUsernamePaths([
      { '/': '/u/*' },
      { '/': '/u/', exclude: true },
      { '/': '/u//*', exclude: true },
      { '/': '/u/*/?*', exclude: true },
      { '/': '/u/*.*', exclude: true },
      { '/': '/u/*@*', exclude: true },
      { '/': '/u/*%*', exclude: true },
    ])).toBe(true);
    expect(declaredComponentsClaimUnsupportedUsernamePaths([
      { '/': '/u/', exclude: true },
      { '/': '/u//*', exclude: true },
      { '/': '/u/*/?*', exclude: true },
      { '/': '/u/*.*', exclude: true },
      { '/': '/u/*@*', exclude: true },
      { '/': '/u/*%*', exclude: true },
      { '/': '/u/*' },
    ])).toBe(false);
  });

  it('reports a required path the association leaves out or excludes', () => {
    expect(missingRequiredAasaPaths({
      applinks: {
        details: [{
          components: [
            { '/': '/video/*' },
            { '/': '/list/*' },
            { '/': '/people-lists/*', exclude: true },
          ],
        }],
      },
    })).toEqual(['/l/*', '/profile/*', '/u/*', '/invite/*', '/people-lists/*']);
  });
});
