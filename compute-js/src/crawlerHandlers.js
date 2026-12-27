// ABOUTME: Crawler-OG handlers for /@username, /t, /search, /discovery, and /
// ABOUTME: Each returns a Response with full OG/Twitter Card HTML or null

import { KVStore } from 'fastly:kv-store';
import { getDiscoveryMeta } from '../../src/lib/discoveryMeta.ts';
import { buildCrawlerHtml, cleanText, truncateText } from './ogTags.js';
import { hexToNpub } from './bech32.js';
import { HOME_DESCRIPTION, HOME_TITLE } from './siteCopy.js';
import { CRAWLER_VARY_HEADERS } from './templateCachePolicy.js';

const DEFAULT_OG_IMAGE = 'https://divine.video/og.png';
const STATIC_OG_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=3600';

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
  // `<tab>/play` plays the same feed, so it shares that tab's preview.
  const normalized = (feedType || '').trim().replace(/^\/+|\/+$/g, '').toLowerCase().replace(/\/play$/, '');
  const current = RETIRED_DISCOVERY_SLUGS.get(normalized) ?? normalized;
  const slug = SUPPORTED_DISCOVERY_SLUGS.has(current) ? current : '';
  const pathname = slug ? `/discovery/${slug}` : '/discovery';
  const { title, description } = getDiscoveryMeta(pathname);

  const html = buildCrawlerHtml({
    title,
    description,
    image: DEFAULT_OG_IMAGE,
    url: `https://divine.video${pathname}`,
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
}

export async function handleApexOgTags() {
  const html = buildCrawlerHtml({
    title: HOME_TITLE,
    description: HOME_DESCRIPTION,
    image: DEFAULT_OG_IMAGE,
    url: 'https://divine.video/',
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
}

/**
 * True when Funnelcake marks an account as currently vanished.
 * `has_vanish_request` is permanent history and stays true if the pubkey later
 * returns and publishes a new profile; while vanished, `profile` is null.
 */
export function isVanishedProfile(profileMeta) {
  return profileMeta?.has_vanish_request === true && profileMeta?.profile == null;
}

export async function handleAtUsernameOg(username, url) {
  try {
    const namesStore = new KVStore('divine-names');
    const entry = await namesStore.get(`user:${username}`);
    if (!entry) return null;
    const userData = JSON.parse(await entry.text());
    if (userData.status !== 'active' || !userData.pubkey) return null;

    const npub = hexToNpub(userData.pubkey);
    let isVanished = false;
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
        isVanished = isVanishedProfile(data);
        if (!isVanished) {
          profile = data.profile || {};
          stats = data.stats || {};
        }
      }
    } catch (e) {
      console.error('handleAtUsernameOg funnelcake error:', e.message);
    }

    const displayName = cleanText(profile.display_name)
      || cleanText(profile.name)
      || (isVanished ? 'Profile' : username);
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
        ...(isVanished ? { 'X-Robots-Tag': 'noindex' } : {}),
      },
    });
  } catch (err) {
    console.error('handleAtUsernameOg error:', err.message);
    return null;
  }
}
