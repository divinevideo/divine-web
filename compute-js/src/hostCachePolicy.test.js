import { describe, expect, it } from 'vitest';

import {
  mergeVary,
  profileNotFoundResponse,
  uncacheableHostResponse,
  withHostVary,
  withNoStoreOnError,
} from './hostCachePolicy.js';
import { createEdgeTemplateHeaders } from './templateCachePolicy.js';

function varyTokens(response) {
  return (response.headers.get('Vary') || '').split(',').map((token) => token.trim());
}

describe('host cache policy', () => {
  describe('subdomain misses', () => {
    it('serves "Profile not found" as a 404 no cache may store', async () => {
      const response = profileNotFoundResponse();

      expect(response.status).toBe(404);
      expect(await response.text()).toBe('Profile not found');
      expect(response.headers.get('Cache-Control')).toContain('no-store');
      expect(response.headers.get('Cache-Control')).toContain('private');
      expect(varyTokens(response)).toEqual(
        expect.arrayContaining(['X-Original-Host', 'X-Forwarded-Host']),
      );
    });

    it('keeps the caller headers on other uncacheable errors', () => {
      const response = uncacheableHostResponse('{}', 500, {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300',
      });

      expect(response.status).toBe(500);
      expect(response.headers.get('Content-Type')).toBe('application/json');
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(varyTokens(response)).toEqual(
        expect.arrayContaining(['X-Original-Host', 'X-Forwarded-Host']),
      );
    });
  });

  describe('cacheable responses', () => {
    it('adds the host headers to an apex feed page without dropping User-Agent', () => {
      const response = withHostVary(new Response('<html></html>', {
        status: 200,
        headers: createEdgeTemplateHeaders({
          cacheControl: 'public, s-maxage=60, stale-while-revalidate=300',
        }),
      }));

      expect(response.headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host, X-Divine-Client-Class, User-Agent');
      expect(response.headers.get('Cache-Control')).toBe('public, s-maxage=60, stale-while-revalidate=300');
    });

    it('adds the host headers to an active subdomain profile page', () => {
      const response = withHostVary(new Response('<html></html>', {
        status: 200,
        headers: createEdgeTemplateHeaders({
          cacheControl: 'public, s-maxage=60, stale-while-revalidate=300',
          subdomain: 'alice',
          varyByUserAgent: false,
        }),
      }));

      expect(response.headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host');
      expect(response.headers.get('X-Divine-Subdomain')).toBe('alice');
    });

    it('keeps existing Vary tokens such as Accept-Encoding and User-Agent', async () => {
      const response = withHostVary(new Response('ok', {
        status: 200,
        headers: { 'Vary': 'Accept-Encoding, User-Agent', 'Cache-Control': 'public, max-age=300' },
      }));

      expect(response.headers.get('Vary')).toBe(
        'Accept-Encoding, User-Agent, X-Original-Host, X-Forwarded-Host',
      );
      expect(response.headers.get('Cache-Control')).toBe('public, max-age=300');
      expect(await response.text()).toBe('ok');
    });

    it('preserves the status and Location of redirects', () => {
      const response = withHostVary(Response.redirect('https://about.divine.video/', 301));

      expect(response.status).toBe(301);
      expect(response.headers.get('Location')).toBe('https://about.divine.video/');
      expect(varyTokens(response)).toEqual(
        expect.arrayContaining(['X-Original-Host', 'X-Forwarded-Host']),
      );
    });
  });

  describe('withNoStoreOnError', () => {
    it('leaves successful responses untouched', () => {
      const ok = new Response('ok', { status: 200, headers: { 'Cache-Control': 'public, max-age=60' } });

      expect(withNoStoreOnError(ok)).toBe(ok);
    });

    it('makes error responses uncacheable and drops Surrogate-Control', () => {
      const response = withNoStoreOnError(new Response('nope', {
        status: 500,
        headers: { 'Cache-Control': 'public, max-age=3600', 'Surrogate-Control': 'max-age=3600' },
      }));

      expect(response.status).toBe(500);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(response.headers.get('Surrogate-Control')).toBeNull();
    });
  });

  describe('mergeVary', () => {
    it('does not duplicate tokens already present in any case', () => {
      const headers = mergeVary(new Headers({ Vary: 'x-original-host' }));

      expect(headers.get('Vary')).toBe('x-original-host, X-Forwarded-Host');
    });

    it('leaves Vary: * alone', () => {
      const headers = mergeVary(new Headers({ Vary: '*' }));

      expect(headers.get('Vary')).toBe('*');
    });
  });
});
