// ABOUTME: Tests metadata and cache headers for crawler previews
import { describe, expect, it, vi, beforeEach } from 'vitest';

// Use a module-level store map that the mock factory closes over.
// IMPORTANT: the factory must not reference any class named 'KVStore' because
// vitest hoists vi.mock() above the imports and that name collides with the
// import alias '__vi_import_0__', producing a TDZ error.
const _kvStore = new Map<string, string>();

vi.mock('fastly:kv-store', () => {
  class MockKVStore {
    constructor(_name: string) {}
    async get(key: string): Promise<{ text(): Promise<string> } | null> {
      const val = _kvStore.get(key);
      if (!val) return null;
      return { text: async () => val };
    }
  }
  return { KVStore: MockKVStore };
});

import * as crawlerHandlers from './crawlerHandlers.js';
import { handleAtUsernameOg, handleHashtagOgTags, handleSearchOgTags, handleDiscoveryOgTags, handleApexOgTags } from './crawlerHandlers.js';

const HEX64 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const STATIC_CARD_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=3600';

describe('handleApexOgTags', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds homepage OG with top trending thumbnail', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ videos: [{ thumbnail: 'https://x/hero.jpg' }] }),
    }));
    const result = await handleApexOgTags();
    expect(result.headers.get('Cache-Control')).toBe('public, max-age=300');
    const html = await result!.text();
    expect(html).toContain('Divine: Watch Classic Vines and New Short Videos');
    expect(html).toContain('Watch classic Vines and new short videos on Divine.');
    expect(html).toContain('https://x/hero.jpg');
    expect(html).toContain('https://divine.video/');
    // When using a fetched thumbnail, dimensions should be omitted
    expect(html).not.toContain('og:image:width');
  });

  it('falls back to brand image with 1200x630 dimensions on API failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const result = await handleApexOgTags();
    const html = await result!.text();
    expect(html).toContain('https://divine.video/og.png');
    expect(html).toContain('og:image:width');
    expect(html).toContain('content="1200"');
  });

  it('falls back gracefully when fetch throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')));
    const result = await handleApexOgTags();
    const html = await result!.text();
    expect(html).toContain('Divine: Watch Classic Vines and New Short Videos');
    expect(html).toContain('https://divine.video/og.png');
  });
});

describe('handleAtUsernameOg', () => {
  beforeEach(() => {
    _kvStore.clear();
    vi.unstubAllGlobals();
  });

  it('returns null when username is not in KV', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const result = await handleAtUsernameOg('nobody', new URL('https://divine.video/@nobody'));
    expect(result).toBeNull();
  });

  it('returns null when KV entry is inactive', async () => {
    _kvStore.set('user:alice', JSON.stringify({ status: 'inactive', pubkey: HEX64 }));
    const result = await handleAtUsernameOg('alice', new URL('https://divine.video/@alice'));
    expect(result).toBeNull();
  });

  it('returns OG HTML when username is active and funnelcake responds', async () => {
    _kvStore.set('user:alice', JSON.stringify({ status: 'active', pubkey: HEX64 }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        profile: { display_name: 'Alice', about: 'Hello', picture: 'https://x/y.jpg' },
        stats: { video_count: 5 },
      }),
    }));
    const result = await handleAtUsernameOg('alice', new URL('https://divine.video/@alice'));
    expect(result).not.toBeNull();
    expect(result!.headers.get('Cache-Control')).toBe('public, max-age=300');
    const html = await result!.text();
    expect(html).toContain('Alice on Divine');
    expect(html).toContain('Hello');
    expect(html).toContain('https://x/y.jpg');
    expect(html).toContain('https://divine.video/@alice');
    // Profile cards should NOT include image dimensions (avatar is square)
    expect(html).not.toContain('og:image:width');
  });

  it('falls back gracefully when funnelcake fails', async () => {
    _kvStore.set('user:alice', JSON.stringify({ status: 'active', pubkey: HEX64 }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const result = await handleAtUsernameOg('alice', new URL('https://divine.video/@alice'));
    const html = await result!.text();
    expect(html).toContain('alice on Divine');
    // The apostrophe is HTML-escaped in the og:description attribute
    expect(html).toContain(`Watch alice&#039;s videos on Divine.`);
  });

  it('falls back gracefully when funnelcake throws', async () => {
    _kvStore.set('user:alice', JSON.stringify({ status: 'active', pubkey: HEX64 }));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')));
    const result = await handleAtUsernameOg('alice', new URL('https://divine.video/@alice'));
    const html = await result!.text();
    expect(html).toContain('alice on Divine');
  });

  it('uses video count in description when no about and count > 0', async () => {
    _kvStore.set('user:bob', JSON.stringify({ status: 'active', pubkey: HEX64 }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ profile: { name: 'Bob' }, stats: { video_count: 7 } }),
    }));
    const result = await handleAtUsernameOg('bob', new URL('https://divine.video/@bob'));
    const html = await result!.text();
    // The apostrophe is HTML-escaped in the og:description attribute
    expect(html).toContain(`Watch Bob&#039;s 7 videos on Divine.`);
  });
});

describe('handleHashtagOgTags', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns null for empty tag', async () => {
    expect(await handleHashtagOgTags('')).toBeNull();
    expect(await handleHashtagOgTags('   ')).toBeNull();
    expect(await handleHashtagOgTags(null as unknown as string)).toBeNull();
  });

  it('strips leading # from tag', async () => {
    const result = await handleHashtagOgTags('#cooking');
    const html = await result!.text();
    expect(html).toContain('#cooking');
    expect(html).toContain('https://divine.video/t/cooking');
  });

  it('builds hashtag OG metadata with default brand image without fetching Funnelcake', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await handleHashtagOgTags('cooking');
    const html = await result!.text();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(html).toContain('#cooking videos on Divine');
    expect(html).toContain('https://divine.video/og.png');
    expect(html).toContain('og:image:width');
    expect(html).toContain('content="1200"');
    expect(html).toContain('og:image:height');
    expect(html).toContain('content="630"');
    expect(result!.headers.get('Cache-Control')).toBe(STATIC_CARD_CACHE_CONTROL);
    expect(result!.headers.get('Vary')).toBe('X-Divine-Client-Class, User-Agent');
  });
});

describe('unused video lookup exports (#771)', () => {
  it('does not export unused fetchVideoMetadata or handleVideoOgTags copies', () => {
    expect('fetchVideoMetadata' in crawlerHandlers).toBe(false);
    expect('handleVideoOgTags' in crawlerHandlers).toBe(false);
  });
});

describe('handleDiscoveryOgTags', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds OG for /discovery by default', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ videos: [{ thumbnail: 'https://x/top.jpg' }] }),
    }));
    const result = await handleDiscoveryOgTags('');
    expect(result.headers.get('Cache-Control')).toBe('public, max-age=300');
    const page = new DOMParser().parseFromString(await result.text(), 'text/html');
    expect(page.title).toBe('Discover Videos - Divine');
    expect(page.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('https://x/top.jpg');
    expect(page.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe('https://divine.video/discovery');
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://divine.video/discovery');
    expect(page.querySelector('meta[property="og:image:width"]')).toBeNull();
  });

  it.each([
    ['hot', 'Trending Videos - Divine', 'https://divine.video/discovery/hot'],
    ['classics', 'Classic Vines - Divine', 'https://divine.video/discovery/classics'],
    ['hashtags', 'Videos by Hashtag - Divine', 'https://divine.video/discovery/hashtags'],
    ['foryou', 'For You Videos - Divine', 'https://divine.video/discovery/foryou'],
    // Retired slugs name the page the app redirects them to.
    ['new', 'Trending Videos - Divine', 'https://divine.video/discovery/hot'],
    ['top', 'Classic Vines - Divine', 'https://divine.video/discovery/classics'],
  ])('emits aligned title, description, and canonical URL for /discovery/%s', async (slug, expectedTitle, expectedUrl) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const result = await handleDiscoveryOgTags(slug);
    const page = new DOMParser().parseFromString(await result.text(), 'text/html');

    expect(page.title).toBe(expectedTitle);
    expect(page.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe(expectedTitle);
    expect(page.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(expectedUrl);
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(expectedUrl);
    expect(page.querySelector('meta[property="og:description"]')?.getAttribute('content')).toBe('Watch classic Vines and new short videos on Divine.');
  });

  it('normalizes casing and trailing slashes in discovery slugs', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const result = await handleDiscoveryOgTags('Classics/');
    const page = new DOMParser().parseFromString(await result.text(), 'text/html');

    expect(page.title).toBe('Classic Vines - Divine');
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://divine.video/discovery/classics');
  });

  it('handles unknown feed type by falling back to /discovery', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const result = await handleDiscoveryOgTags('foobar');
    const page = new DOMParser().parseFromString(await result.text(), 'text/html');
    expect(page.title).toBe('Discover Videos - Divine');
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://divine.video/discovery');
  });

  it('includes og:image dimensions for the default brand image', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const result = await handleDiscoveryOgTags('classics');
    const html = await result.text();
    expect(html).toContain('https://divine.video/og.png');
    expect(html).toContain('og:image:width');
    expect(html).toContain('content="1200"');
  });

  it('falls back gracefully when fetch throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')));
    const result = await handleDiscoveryOgTags('classics');
    const html = await result.text();
    expect(html).toContain('Classic Vines - Divine');
    expect(html).toContain('https://divine.video/og.png');
  });
});

describe('handleSearchOgTags', () => {
  it('echoes the search query in the title and URL with static card caching', async () => {
    const result = handleSearchOgTags('skateboarding');
    expect(result).not.toBeNull();
    const html = await result!.text();
    // Double-quotes are HTML-escaped in title/meta attributes
    expect(html).toContain('&quot;skateboarding&quot; on Divine');
    expect(html).toContain('https://divine.video/search?q=skateboarding');
    expect(result!.headers.get('Cache-Control')).toBe(STATIC_CARD_CACHE_CONTROL);
    expect(result!.headers.get('Vary')).toBe('X-Divine-Client-Class, User-Agent');
  });

  it('escapes HTML in the query', async () => {
    const result = handleSearchOgTags('<script>alert(1)</script>');
    const html = await result!.text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('returns null for empty or whitespace-only query', () => {
    expect(handleSearchOgTags('')).toBeNull();
    expect(handleSearchOgTags('   ')).toBeNull();
    expect(handleSearchOgTags(null as unknown as string)).toBeNull();
  });

  it('truncates very long queries with ellipsis', async () => {
    const result = handleSearchOgTags('x'.repeat(500));
    const html = await result!.text();
    expect(html).toContain('…');
  });

  it('URL-encodes the query in the canonical url', async () => {
    const result = handleSearchOgTags('a b c');
    const html = await result!.text();
    expect(html).toContain('q=a%20b%20c');
  });

  it('emits og:image:width 1200 and og:image:height 630', async () => {
    const result = handleSearchOgTags('foo');
    const html = await result!.text();
    expect(html).toContain('og:image:width');
    expect(html).toContain('content="1200"');
    expect(html).toContain('content="630"');
  });
});
