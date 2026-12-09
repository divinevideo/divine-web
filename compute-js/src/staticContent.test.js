import { describe, expect, it } from 'vitest';
import {
  extractStaticAssetsFromHtml,
  hasViteEntryScript,
  matchesCachedStaticAssets,
  readPublishedStaticFile,
} from './staticContent.js';

function createStore(entries) {
  return {
    async get(key) {
      const value = entries.get(key);
      return value == null ? null : { text: async () => value };
    },
  };
}

describe('hasViteEntryScript', () => {
  it('detects the Vite index bundle in published HTML', () => {
    expect(hasViteEntryScript('<script type="module" src="/assets/index-abc123.js"></script>')).toBe(true);
  });

  it('rejects empty or scriptless HTML', () => {
    expect(hasViteEntryScript('')).toBe(false);
    expect(hasViteEntryScript('<!doctype html><html></html>')).toBe(false);
  });
});

describe('extractStaticAssetsFromHtml', () => {
  it('selects the Vite app entry instead of the first module script and preserves secondary module scripts', () => {
    const html = `
      <script type="module" src="/assets/stripSignInCode-AbCd.js"></script>
      <link rel="stylesheet" href="/assets/index-EfGh.css">
      <script type="module" src="/assets/index-IjKl.js"></script>
    `;

    expect(extractStaticAssetsFromHtml(html)).toEqual({
      mainJs: '/assets/index-IjKl.js',
      mainCss: '/assets/index-EfGh.css',
      modulePreloads: [],
      extraScripts: ['/assets/stripSignInCode-AbCd.js'],
    });
  });

  it('extracts deduped modulepreload chunk hrefs regardless of attribute order and excludes mainJs', () => {
    const html = `
      <link rel="modulepreload" crossorigin href="/assets/react-vendor-111.js">
      <link href="/assets/nostr-tools-222.js" rel="modulepreload" crossorigin>
      <link rel="modulepreload" href="/assets/react-vendor-111.js" crossorigin>
      <link rel="modulepreload" href="/assets/index-IjKl.js" crossorigin>
      <link rel="stylesheet" crossorigin href="/assets/index-EfGh.css">
      <script type="module" crossorigin src="/assets/stripSignInCode-AbCd.js"></script>
      <script type="module" crossorigin src="/assets/index-IjKl.js"></script>
    `;

    expect(extractStaticAssetsFromHtml(html)).toEqual({
      mainJs: '/assets/index-IjKl.js',
      mainCss: '/assets/index-EfGh.css',
      modulePreloads: ['/assets/react-vendor-111.js', '/assets/nostr-tools-222.js'],
      extraScripts: ['/assets/stripSignInCode-AbCd.js'],
    });
  });

  it('returns null when the app entry script is missing', () => {
    const html = '<script type="module" src="/assets/stripSignInCode-AbCd.js"></script>';

    expect(extractStaticAssetsFromHtml(html)).toBeNull();
  });
});

describe('matchesCachedStaticAssets', () => {
  it('matches when mainJs and modulePreloads match', () => {
    expect(matchesCachedStaticAssets(
      { assetMainJs: '/assets/index-a.js', assetModulePreloads: ['/assets/vendor-1.js'] },
      { mainJs: '/assets/index-a.js', modulePreloads: ['/assets/vendor-1.js'] },
    )).toBe(true);
  });

  it('invalidates when modulePreloads changed or were previously absent for a build that has them', () => {
    expect(matchesCachedStaticAssets(
      { assetMainJs: '/assets/index-a.js' },
      { mainJs: '/assets/index-a.js', modulePreloads: ['/assets/vendor-1.js'] },
    )).toBe(false);

    expect(matchesCachedStaticAssets(
      { assetMainJs: '/assets/index-a.js', assetModulePreloads: ['/assets/vendor-1.js'] },
      { mainJs: '/assets/index-a.js', modulePreloads: ['/assets/vendor-2.js'] },
    )).toBe(false);
  });

  it('stays compatible with legacy KV entries when a build has no modulePreloads', () => {
    expect(matchesCachedStaticAssets(
      { assetMainJs: '/assets/index-a.js' },
      { mainJs: '/assets/index-a.js', modulePreloads: [] },
    )).toBe(true);
  });
});

describe('readPublishedStaticFile', () => {
  it('reads a published static file through the static-publish KV index', async () => {
    const entries = new Map([
      ['default_index_live', JSON.stringify({
        '/index.html': {
          key: 'sha256:abc123',
          size: 49,
          contentType: 'text/html; charset=utf-8',
        },
      })],
      ['default_files_sha256_abc123', '<script type="module" src="/assets/index-abc123.js">'],
    ]);

    const result = await readPublishedStaticFile('/index.html', { store: createStore(entries) });

    expect(result.body).toContain('/assets/index-abc123.js');
    expect(result.contentKey).toBe('default_files_sha256_abc123');
    expect(result.sha256).toBe('abc123');
  });

  it('throws when the requested file is missing from the content index', async () => {
    const entries = new Map([
      ['default_index_live', JSON.stringify({})],
    ]);

    await expect(readPublishedStaticFile('/index.html', { store: createStore(entries) }))
      .rejects.toThrow('/index.html not in content index');
  });
});
