// ABOUTME: Unit tests for divine-router routing and identity rules shared by the Cloudflare Worker.
// ABOUTME: Covers host classification, retired subdomains, LUD-16 traversal guards, WebFinger, and ATProto DID.

import { describe, expect, it } from 'vitest';
import {
  buildAtprotoDidResponse,
  buildWebFingerJrd,
  classifyClientClass,
  classifyHost,
  isActivityPubPath,
  isLnurlpPath,
  isLnurlpRoute,
  isOwnedApexDomain,
  isRetiredSystemSubdomain,
  isShortLinkRoute,
  normalizeHostname,
  parseWebFingerResource,
  percentDecodePath,
  retiredSystemResponse,
} from '../../compute-js/src/routerRules.js';

describe('normalizeHostname & classifyHost', () => {
  it('normalizes case, port, and trailing dot', () => {
    expect(normalizeHostname('Divine.Video.:443')).toBe('divine.video');
    expect(normalizeHostname('Alice.DVINES.ORG.')).toBe('alice.dvines.org');
  });

  it('recognizes all owned apex domains', () => {
    expect(isOwnedApexDomain('divine.video')).toBe(true);
    expect(isOwnedApexDomain('dvines.org')).toBe(true);
    expect(isOwnedApexDomain('dvine.video')).toBe(true);
    expect(isOwnedApexDomain('www.divine.video')).toBe(false);
    expect(isOwnedApexDomain('example.com')).toBe(false);
  });

  it('classifies apex, system, username, and multi-level hosts across all three domains', () => {
    expect(classifyHost('divine.video')).toEqual({ kind: 'Apex', apexDomain: 'divine.video' });
    expect(classifyHost('dvines.org')).toEqual({ kind: 'Apex', apexDomain: 'dvines.org' });
    expect(classifyHost('dvine.video')).toEqual({ kind: 'Apex', apexDomain: 'dvine.video' });

    expect(classifyHost('www.divine.video')).toEqual({ kind: 'System', subdomain: 'www', apexDomain: 'divine.video' });
    expect(classifyHost('invite.divine.video')).toEqual({ kind: 'System', subdomain: 'invite', apexDomain: 'divine.video' });
    expect(classifyHost('api.dvines.org')).toEqual({ kind: 'System', subdomain: 'api', apexDomain: 'dvines.org' });

    expect(classifyHost('rabble.divine.video')).toEqual({ kind: 'Username', username: 'rabble', apexDomain: 'divine.video' });
    expect(classifyHost('rabble.dvines.org')).toEqual({ kind: 'Username', username: 'rabble', apexDomain: 'dvines.org' });
    expect(classifyHost('rabble.dvine.video')).toEqual({ kind: 'Username', username: 'rabble', apexDomain: 'dvine.video' });

    expect(classifyHost('a.b.divine.video')).toEqual({ kind: 'MultiLevel', apexDomain: 'divine.video' });
  });

  it('identifies retired system subdomains and builds uncacheable 410 Gone', async () => {
    expect(isRetiredSystemSubdomain('invite')).toBe(true);
    expect(isRetiredSystemSubdomain('stream')).toBe(true);
    expect(isRetiredSystemSubdomain('www')).toBe(false);

    const resp = retiredSystemResponse();
    expect(resp.status).toBe(410);
    expect(resp.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(resp.headers.get('Cache-Control')).toContain('no-store');
    expect(await resp.text()).toBe('Gone\n');
  });
});

describe('isLnurlpPath & isLnurlpRoute (divine-router PR #52 traversal guard)', () => {
  it('accepts valid single-segment LUD-16 names on divine.video apex for GET and HEAD', () => {
    expect(isLnurlpRoute('divine.video', 'GET', '/.well-known/lnurlp/rabble')).toBe(true);
    expect(isLnurlpRoute('divine.video', 'HEAD', '/.well-known/lnurlp/alice.smith')).toBe(true);
    expect(isLnurlpRoute('Divine.Video:443', 'GET', '/.well-known/lnurlp/user_1-2')).toBe(true);
  });

  it('rejects non-divine.video hosts and non-GET/HEAD methods', () => {
    expect(isLnurlpRoute('dvines.org', 'GET', '/.well-known/lnurlp/rabble')).toBe(false);
    expect(isLnurlpRoute('dvine.video', 'GET', '/.well-known/lnurlp/rabble')).toBe(false);
    expect(isLnurlpRoute('www.divine.video', 'GET', '/.well-known/lnurlp/rabble')).toBe(false);
    expect(isLnurlpRoute('rabble.divine.video', 'GET', '/.well-known/lnurlp/rabble')).toBe(false);
    expect(isLnurlpRoute('divine.video', 'POST', '/.well-known/lnurlp/rabble')).toBe(false);
  });

  it('blocks empty, multi-segment, dot-segment, backslash, encoded traversal, and control chars', () => {
    const blocked = [
      '/.well-known/lnurlp/',
      '/.well-known/lnurlp/.',
      '/.well-known/lnurlp/..',
      '/.well-known/lnurlp/a/b',
      '/.well-known/lnurlp/%2e',
      '/.well-known/lnurlp/%2e%2e',
      '/.well-known/lnurlp/..%2fetc',
      '/.well-known/lnurlp/foo%2fbar',
      '/.well-known/lnurlp/foo%5cbar',
      '/.well-known/lnurlp/foo%00bar',
      '/.well-known/lnurlp/foo%0abar',
      '/.well-known/lnurlp/foo%7fbar',
    ];
    for (const path of blocked) {
      expect(isLnurlpPath(path), `expected ${path} to be blocked`).toBe(false);
      expect(isLnurlpRoute('divine.video', 'GET', path)).toBe(false);
    }
  });

  it('percentDecodePath handles malformed percent escapes without throwing', () => {
    expect(percentDecodePath('%ZZ%2f')).toBe('%ZZ/');
  });
});

describe('WebFinger, ATProto DID, Short links, ActivityPub, and Client Class', () => {
  it('parses apex and subdomain WebFinger resources', () => {
    expect(parseWebFingerResource('')).toEqual({ kind: 'BadRequest' });
    expect(parseWebFingerResource('acct:Alice@divine.video')).toEqual({ kind: 'Lookup', user: 'alice' });
    expect(parseWebFingerResource('acct:alice@dvines.org')).toEqual({ kind: 'Lookup', user: 'alice' });
    expect(parseWebFingerResource('acct:alice@evil.example')).toEqual({ kind: 'NotFound' });

    expect(parseWebFingerResource('acct:_@alice.divine.video', 'alice')).toEqual({ kind: 'Lookup', user: 'alice' });
    expect(parseWebFingerResource('acct:alice@alice.divine.video', 'alice')).toEqual({ kind: 'Lookup', user: 'alice' });
    expect(parseWebFingerResource('acct:bob@alice.divine.video', 'alice')).toEqual({ kind: 'NotFound' });
    expect(parseWebFingerResource('acct:bob@divine.video', 'alice')).toEqual({ kind: 'NotFound' });
  });

  it('canonicalizes WebFinger JRD to divine.video', () => {
    expect(buildWebFingerJrd('Rabble')).toEqual({
      subject: 'acct:rabble@divine.video',
      aliases: ['https://rabble.divine.video', 'https://divine.video/ap/users/rabble'],
      links: [
        { rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: 'https://rabble.divine.video' },
        { rel: 'self', type: 'application/activity+json', href: 'https://divine.video/ap/users/rabble' },
      ],
    });
  });

  it('builds ATProto DID responses for ready active users and uncacheable 404 otherwise', async () => {
    const ok = buildAtprotoDidResponse({
      status: 'active',
      atproto_state: 'ready',
      atproto_did: 'did:plc:abc123',
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Content-Type')).toBe('text/plain');
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await ok.text()).toBe('did:plc:abc123');

    const pending = buildAtprotoDidResponse({
      status: 'active',
      atproto_state: 'pending',
      atproto_did: 'did:plc:abc123',
    });
    expect(pending.status).toBe(404);
    expect(pending.headers.get('Cache-Control')).toContain('no-store');
  });

  it('matches short link and ActivityPub paths', () => {
    expect(isShortLinkRoute('divine.video', '/l/abc')).toBe(true);
    expect(isShortLinkRoute('www.divine.video', '/api/links/create')).toBe(true);
    expect(isShortLinkRoute('dvines.org', '/l/abc')).toBe(false);
    expect(isShortLinkRoute('alice.divine.video', '/l/abc')).toBe(false);

    expect(isActivityPubPath('/.well-known/nodeinfo')).toBe(true);
    expect(isActivityPubPath('/nodeinfo/2.0')).toBe(true);
    expect(isActivityPubPath('/ap/users/rabble')).toBe(true);
    expect(isActivityPubPath('/api/videos')).toBe(false);
  });

  it('classifies search, social, and browser user agents with search taking precedence', () => {
    expect(classifyClientClass('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe('search');
    expect(classifyClientClass('Twitterbot/1.0')).toBe('social');
    expect(classifyClientClass('Mozilla/5.0 Chrome/126.0')).toBe('browser');
  });
});
