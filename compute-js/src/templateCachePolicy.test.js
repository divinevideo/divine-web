import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

import {
  acceptsGzip,
  compressHtmlResponse,
  createEdgeTemplateHeaders,
  getClientClass,
} from './templateCachePolicy.js';

describe('edge template cache policy', () => {
  it('separates crawler responses from browser responses by default', () => {
    const headers = createEdgeTemplateHeaders({ cacheControl: 'public, max-age=60' });

    expect(headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host, X-Divine-Client-Class, User-Agent');
    expect(headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(headers.get('X-Divine-Edge')).toBe('template');
  });

  it.each(['browser', 'search', 'social', 'unknown-bot'])('only recognizes supported router classes (%s)', (clientClass) => {
    const request = new Request('https://divine.video/', {
      headers: { 'X-Divine-Client-Class': clientClass },
    });
    expect(getClientClass(request)).toBe(clientClass === 'unknown-bot' ? null : clientClass);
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
    expect(response.headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host, X-Divine-Client-Class, User-Agent, Accept-Encoding');
    expect(compressedBytes.length).toBeLessThan(Buffer.byteLength(html));
    expect(gunzipSync(compressedBytes).toString('utf8')).toBe(html);
  });

  it('serves uncompressed UTF-8 HTML when client does not accept gzip', async () => {
    const html = '<!DOCTYPE html><html><body>Plain HTML</body></html>';
    const request = new Request('https://divine.video/');
    const headers = createEdgeTemplateHeaders({ cacheControl: 'public, max-age=60' });

    const response = compressHtmlResponse(html, request, headers);

    expect(response.headers.get('Content-Encoding')).toBeNull();
    expect(response.headers.get('Vary')).toBe('X-Original-Host, X-Forwarded-Host, X-Divine-Client-Class, User-Agent, Accept-Encoding');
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
