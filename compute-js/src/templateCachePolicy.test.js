import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

import {
  acceptsGzip,
  compressHtmlResponse,
  createEdgeTemplateHeaders,
  getClientClass,
  getCrawlerVaryHeader,
} from './templateCachePolicy.js';

describe('edge template cache policy', () => {
  it('separates crawler responses from browser responses by default', () => {
    const headers = createEdgeTemplateHeaders({ cacheControl: 'public, max-age=60' });

    expect(headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host, User-Agent');
    expect(headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(headers.get('X-Divine-Edge')).toBe('template');
  });

  it('varies by X-Divine-Client-Class instead of raw User-Agent when router sets it', () => {
    const request = new Request('https://divine.video/', {
      headers: { 'X-Divine-Client-Class': 'browser' },
    });
    const headers = createEdgeTemplateHeaders({ cacheControl: 'public, max-age=60', request });

    expect(headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host, X-Divine-Client-Class');
    expect(getClientClass(request)).toBe('browser');
    expect(getCrawlerVaryHeader(request)).toBe('X-Divine-Client-Class');
  });

  it('falls back to User-Agent when X-Divine-Client-Class is absent or invalid', () => {
    const invalidRequest = new Request('https://divine.video/', {
      headers: { 'X-Divine-Client-Class': 'unknown-bot' },
    });
    const headers = createEdgeTemplateHeaders({ cacheControl: 'public, max-age=60', request: invalidRequest });

    expect(headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host, User-Agent');
    expect(getClientClass(invalidRequest)).toBeNull();
    expect(getCrawlerVaryHeader(invalidRequest)).toBe('User-Agent');
  });

  it('does not vary bare vanity profiles by user agent', () => {
    const headers = createEdgeTemplateHeaders({
      cacheControl: 'public, max-age=60',
      subdomain: 'creator',
      varyByUserAgent: false,
    });

    expect(headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host');
    expect(headers.get('X-Divine-Subdomain')).toBe('creator');
  });
});

describe('acceptsGzip', () => {
  it('recognizes gzip tokens and respects q=0 exclusions', () => {
    expect(acceptsGzip(new Request('https://divine.video/', { headers: { 'Accept-Encoding': 'br, gzip, deflate' } }))).toBe(true);
    expect(acceptsGzip(new Request('https://divine.video/', { headers: { 'Accept-Encoding': 'gzip;q=0.8' } }))).toBe(true);
    expect(acceptsGzip(new Request('https://divine.video/', { headers: { 'Accept-Encoding': 'gzip;q=0' } }))).toBe(false);
    expect(acceptsGzip(new Request('https://divine.video/', { headers: { 'Accept-Encoding': 'br' } }))).toBe(false);
    expect(acceptsGzip(new Request('https://divine.video/'))).toBe(false);
  });
});

describe('compressHtmlResponse', () => {
  it('gzip-compresses HTML and appends Accept-Encoding to Vary when client accepts gzip', async () => {
    const html = '<!DOCTYPE html><html><body>' + 'Divine edge HTML '.repeat(200) + '</body></html>';
    const request = new Request('https://divine.video/', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    });
    const headers = createEdgeTemplateHeaders({ cacheControl: 'public, max-age=60' });

    const response = compressHtmlResponse(html, request, headers);
    const compressedBytes = Buffer.from(await response.arrayBuffer());

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Encoding')).toBe('gzip');
    expect(response.headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host, User-Agent, Accept-Encoding');
    expect(compressedBytes.length).toBeLessThan(Buffer.byteLength(html));
    expect(gunzipSync(compressedBytes).toString('utf8')).toBe(html);
  });

  it('serves uncompressed UTF-8 HTML when client does not accept gzip', async () => {
    const html = '<!DOCTYPE html><html><body>Plain HTML</body></html>';
    const request = new Request('https://divine.video/');
    const headers = createEdgeTemplateHeaders({ cacheControl: 'public, max-age=60' });

    const response = compressHtmlResponse(html, request, headers);

    expect(response.headers.get('Content-Encoding')).toBeNull();
    expect(response.headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host, User-Agent');
    expect(await response.text()).toBe(html);
  });

  it('falls back cleanly to uncompressed HTML when CompressionStream is unavailable', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    try {
      const html = '<!DOCTYPE html><html><body>Fallback HTML</body></html>';
      const request = new Request('https://divine.video/', {
        headers: { 'Accept-Encoding': 'br, gzip' },
      });
      const headers = createEdgeTemplateHeaders({ cacheControl: 'public, max-age=60' });

      const response = compressHtmlResponse(html, request, headers);

      expect(response.headers.get('Content-Encoding')).toBeNull();
      expect(await response.text()).toBe(html);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
