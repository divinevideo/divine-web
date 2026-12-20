// ABOUTME: Crawler-OG handlers for /profile, /category, /@username, /t, /search, /discovery, and /
// ABOUTME: Each returns a Response with full OG/Twitter Card HTML or null

import { KVStore } from 'fastly:kv-store';
import { getDiscoveryMeta } from '../../src/lib/discoveryMeta.ts';
import { buildCrawlerHtml, cleanText, truncateText } from './ogTags.js';
import { hexToNpub, decodeNpubToHex } from './bech32.js';
import { HOME_DESCRIPTION, HOME_TITLE } from './siteCopy.js';
import { CRAWLER_VARY_HEADERS } from './templateCachePolicy.js';

const FUNNELCAKE_API_URL = 'https://relay.divine.video';
const DEFAULT_OG_IMAGE = 'https://divine.video/og.png';
const STATIC_OG_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=3600';

async function fetchProfileMetadata(pubkey) {
  try {
    const response = await fetch(`${FUNNELCAKE_API_URL}/api/users/${pubkey}`, {
      backend: 'funnelcake',
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'Host': 'relay.divine.video',
      },
    });

    if (!response.ok) {
      console.log('Profile API returned:', response.status);
      return null;
    }

    return await response.json();
  } catch (err) {
    console.error('Failed to fetch profile metadata:', err.message);
    return null;
  }
}

async function fetchCategoriesMetadata() {
  try {
    const response = await fetch(`${FUNNELCAKE_API_URL}/api/categories`, {
      backend: 'funnelcake',
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'Host': 'relay.divine.video',
      },
    });

    if (!response.ok) {
      console.log('Categories API returned:', response.status);
      return null;
    }

    return await response.json();
  } catch (err) {
    console.error('Failed to fetch category metadata:', err.message);
    return null;
  }
}

function humanizeCategoryName(name) {
  const normalized = cleanText(decodeURIComponent(name || '').toLowerCase());
  if (!normalized) {
    return 'Category';
  }

  if (normalized === 'diy') return 'DIY';
  if (normalized === 'vlog') return 'Vlog';
  if (normalized === 'ai') return 'AI';

  return normalized
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export async function handleProfileOgTags(request, url) {
  try {
    const npub = url.pathname.split('/profile/')[1]?.split('?')[0];
    const pubkey = decodeNpubToHex(npub || '');
    if (!pubkey) {
      return null;
    }

    const profileMeta = await fetchProfileMetadata(pubkey);
    const profile = profileMeta?.profile || {};
    const stats = profileMeta?.stats || {};
    const displayName = cleanText(profile.display_name) || cleanText(profile.name) || 'Profile on Divine';
    const about = cleanText(profile.about);
    const videoCount = typeof stats.video_count === 'number' ? stats.video_count : null;
    const description = about
      || (videoCount && videoCount > 0
        ? `Watch ${displayName}'s ${videoCount} videos on Divine.`
        : `Watch ${displayName}'s videos on Divine.`);
    const image = cleanText(profile.picture) || DEFAULT_OG_IMAGE;
    const profileUrl = `https://divine.video/profile/${npub}`;
    const html = buildCrawlerHtml({
      title: `${displayName} on Divine`,
      description,
      image,
      url: profileUrl,
      ogType: 'profile',
      twitterCard: 'summary',
    });

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Vary': CRAWLER_VARY_HEADERS,
      },
    });
  } catch (err) {
    console.error('handleProfileOgTags error:', err.message, err.stack);
    return null;
  }
}

export async function handleCategoryOgTags(request, url) {
  try {
    const categoryName = url.pathname === '/category'
      ? null
      : decodeURIComponent(url.pathname.split('/category/')[1]?.split('?')[0] || '');

    let title = 'Browse Categories - Divine';
    let description = 'Explore video categories on Divine - comedy, music, dance, animals, sports, food, and more.';
    let categoryUrl = 'https://divine.video/category';

    if (categoryName) {
      const categories = await fetchCategoriesMetadata();
      const matchedCategory = categories?.find(category => category.name.toLowerCase() === categoryName.toLowerCase()) || null;
      const label = humanizeCategoryName(categoryName);
      title = `${label} Videos - Divine`;
      description = typeof matchedCategory?.video_count === 'number'
        ? `Explore ${matchedCategory.video_count} ${categoryName.toLowerCase()} videos on Divine.`
        : `Explore ${categoryName.toLowerCase()} videos on Divine.`;
      categoryUrl = `https://divine.video/category/${encodeURIComponent(categoryName)}`;
    }

    const html = buildCrawlerHtml({
      title,
      description,
      image: DEFAULT_OG_IMAGE,
      url: categoryUrl,
      ogType: 'website',
      twitterCard: 'summary_large_image',
      imageWidth: 1200,
      imageHeight: 630,
    });

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Vary': CRAWLER_VARY_HEADERS,
      },
    });
  } catch (err) {
    console.error('handleCategoryOgTags error:', err.message, err.stack);
    return null;
  }
}

export async function handleHashtagOgTags(tag) {
  try {
    const cleanTag = (tag || '').trim().replace(/^#/, '');
    if (!cleanTag) return null;

    // Serve static brand metadata without issuing a live Funnelcake hashtag query
    // on every crawler hit. Long-tail hashtag crawls across millions of archive
    // tags otherwise miss cache and drive heavy ClickHouse scans solely to fetch
    // one preview thumbnail.
    const html = buildCrawlerHtml({
      title: `#${cleanTag} videos on Divine`,
      description: `Watch the latest #${cleanTag} videos on Divine.`,
      image: DEFAULT_OG_IMAGE,
      url: `https://divine.video/t/${encodeURIComponent(cleanTag)}`,
      ogType: 'website',
      twitterCard: 'summary_large_image',
      imageWidth: 1200,
      imageHeight: 630,
    });

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': STATIC_OG_CACHE_CONTROL,
        'Vary': CRAWLER_VARY_HEADERS,
      },
    });
  } catch (err) {
    console.error('handleHashtagOgTags error:', err.message);
    return null;
  }
}

export function handleSearchOgTags(query) {
  const trimmed = (query || '').trim();
  if (!trimmed) return null;
  const safe = truncateText(trimmed, 80);

  const html = buildCrawlerHtml({
    title: `"${safe}" on Divine`,
    description: `Search Divine for "${safe}" — watch loops, find creators, follow what you love.`,
    image: DEFAULT_OG_IMAGE,
    url: `https://divine.video/search?q=${encodeURIComponent(trimmed)}`,
    ogType: 'website',
    twitterCard: 'summary_large_image',
    imageWidth: 1200,
    imageHeight: 630,
  });

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': STATIC_OG_CACHE_CONTROL,
      'Vary': CRAWLER_VARY_HEADERS,
    },
  });
}

const SUPPORTED_DISCOVERY_SLUGS = new Set(['hot', 'classics', 'hashtags', 'foryou']);
// Retired slugs, and the page the app redirects each one to.
const RETIRED_DISCOVERY_SLUGS = new Map([['new', 'hot'], ['top', 'classics']]);

export async function handleDiscoveryOgTags(feedType) {
  const normalized = (feedType || '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  const current = RETIRED_DISCOVERY_SLUGS.get(normalized) ?? normalized;
  const slug = SUPPORTED_DISCOVERY_SLUGS.has(current) ? current : '';
  const pathname = slug ? `/discovery/${slug}` : '/discovery';
  const { title, description } = getDiscoveryMeta(pathname);

  let topThumbnail = null;
  try {
    const r = await fetch('https://relay.divine.video/api/videos?sort=trending&limit=1', {
      backend: 'funnelcake',
      method: 'GET',
      headers: { 'Accept': 'application/json', 'Host': 'relay.divine.video' },
    });
    if (r.ok) {
      const data = await r.json();
      topThumbnail = data.videos?.[0]?.thumbnail || null;
    }
  } catch (e) {
    console.error('handleDiscoveryOgTags funnelcake error:', e.message);
  }
  const html = buildCrawlerHtml({
    title,
    description,
    image: topThumbnail || DEFAULT_OG_IMAGE,
    url: `https://divine.video${pathname}`,
    ogType: 'website',
    twitterCard: 'summary_large_image',
    imageWidth: topThumbnail ? null : 1200,
    imageHeight: topThumbnail ? null : 630,
  });
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'Vary': CRAWLER_VARY_HEADERS,
    },
  });
}

export async function handleApexOgTags() {
  let topThumbnail = null;
  try {
    const r = await fetch(`https://relay.divine.video/api/videos?sort=trending&limit=1`, {
      backend: 'funnelcake',
      method: 'GET',
      headers: { 'Accept': 'application/json', 'Host': 'relay.divine.video' },
    });
    if (r.ok) {
      const data = await r.json();
      topThumbnail = data.videos?.[0]?.thumbnail || null;
    }
  } catch (e) {
    console.error('handleApexOgTags funnelcake error:', e.message);
  }
  const html = buildCrawlerHtml({
    title: HOME_TITLE,
    description: HOME_DESCRIPTION,
    image: topThumbnail || DEFAULT_OG_IMAGE,
    url: 'https://divine.video/',
    ogType: 'website',
    twitterCard: 'summary_large_image',
    imageWidth: topThumbnail ? null : 1200,
    imageHeight: topThumbnail ? null : 630,
  });
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'Vary': CRAWLER_VARY_HEADERS,
    },
  });
}

export async function handleAtUsernameOg(username, url) {
  try {
    const namesStore = new KVStore('divine-names');
    const entry = await namesStore.get(`user:${username}`);
    if (!entry) return null;
    const userData = JSON.parse(await entry.text());
    if (userData.status !== 'active' || !userData.pubkey) return null;

    const npub = hexToNpub(userData.pubkey);
    let profile = {};
    let stats = {};
    try {
      const r = await fetch(`https://relay.divine.video/api/users/${userData.pubkey}`, {
        backend: 'funnelcake',
        method: 'GET',
        headers: { 'Accept': 'application/json', 'Host': 'relay.divine.video' },
      });
      if (r.ok) {
        const data = await r.json();
        profile = data.profile || {};
        stats = data.stats || {};
      }
    } catch (e) {
      console.error('handleAtUsernameOg funnelcake error:', e.message);
    }

    const displayName = cleanText(profile.display_name) || cleanText(profile.name) || username;
    const about = cleanText(profile.about);
    const videoCount = typeof stats.video_count === 'number' ? stats.video_count : null;
    const description = about
      || (videoCount && videoCount > 0
        ? `Watch ${displayName}'s ${videoCount} videos on Divine.`
        : `Watch ${displayName}'s videos on Divine.`);

    const html = buildCrawlerHtml({
      title: `${displayName} on Divine`,
      description,
      image: cleanText(profile.picture) || DEFAULT_OG_IMAGE,
      url: `https://divine.video/@${username}`,
      ogType: 'profile',
      twitterCard: 'summary',
    });

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Vary': CRAWLER_VARY_HEADERS,
      },
    });
  } catch (err) {
    console.error('handleAtUsernameOg error:', err.message);
    return null;
  }
}
