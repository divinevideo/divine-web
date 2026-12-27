// ABOUTME: Full page composer functions for edge-templated HTML
// ABOUTME: Combines shell, components, and data to produce complete HTML documents

import {
  escapeHtml,
  escapeJsonForScript,
  renderShell,
  serializeJsonForScript,
} from './shell.js';
import {
  navbar,
  discoveryTabs,
  classicVinersRow,
  videoFeed,
  videoGrid,
  videoDetail,
  profileHeader,
  categoryLinks,
  footer,
  canPreviewFeedVideo,
} from './components.js';
import { getCategoryMeta } from '../../../src/lib/constants/categoryLabels.ts';
import { getDiscoveryMeta } from '../../../src/lib/discoveryMeta.ts';
import { profilePath } from '../bech32.js';
import { HOME_DESCRIPTION, HOME_TITLE } from '../siteCopy.js';
import { hasAgeRestrictedContentWarning, hasAnyContentWarning, needsVideoPageCheck, videoPageCanonicalUrl } from '../videoMetadata.js';

// Strict allowlist of non-media tags permitted in public hydration JSON for
// age-restricted videos. Excludes d (which is the blob SHA-256 on native
// uploads), imeta, url, thumb, image, preview, x, ox, fallback, streaming,
// hls, r, and any unknown tags that could expose gated blobs.
const AGE_RESTRICTED_SAFE_TAGS = new Set([
  'title',
  'summary',
  'alt',
  't',
  'platform',
  'content-warning',
  'l',
  'loops',
  'loop_count',
  'series',
  'author',
]);

function sanitizeAgeRestrictedTags(tags) {
  if (!Array.isArray(tags)) return undefined;
  return tags.filter((tag) => {
    if (!Array.isArray(tag) || !AGE_RESTRICTED_SAFE_TAGS.has(tag[0])) return false;
    if (tag[0] === 'l') return tag[2] === 'content-warning';
    return true;
  });
}

const DEFAULT_OG_IMAGE_URL = 'https://divine.video/og.png';

function buildHydrationSingleVideo(video, { isAgeRestricted, hasContentWarning }) {
  if (isAgeRestricted) {
    return buildAgeRestrictedPublicVideo(video);
  }
  const hasRealThumbnail = video.rawThumbnail !== undefined
    ? Boolean(video.rawThumbnail)
    : Boolean(video.thumbnail && video.thumbnail !== DEFAULT_OG_IMAGE_URL);
  const realThumbnail = video.rawThumbnail !== undefined
    ? (video.rawThumbnail || undefined)
    : (hasRealThumbnail ? video.thumbnail : undefined);
  const realTitle = video.rawTitle !== undefined
    ? (video.rawTitle || undefined)
    : video.title;
  const { rawTitle: _rawTitle, rawThumbnail: _rawThumbnail, ...rest } = video;
  return {
    ...rest,
    title: realTitle,
    thumbnail: realThumbnail,
    ...(hasContentWarning ? { has_content_warning: true } : {}),
  };
}
function buildAgeRestrictedPublicVideo(video) {
  return {
    id: video.id,
    pubkey: video.pubkey,
    kind: video.kind,
    title: video.title,
    content: video.content,
    description: video.description,
    authorName: video.authorName,
    authorAvatar: video.authorAvatar,
    author_name: video.author_name,
    author_avatar: video.author_avatar,
    reactions: video.reactions,
    comments: video.comments,
    reposts: video.reposts,
    embedded_likes: video.embedded_likes,
    embedded_comments: video.embedded_comments,
    embedded_reposts: video.embedded_reposts,
    views: video.views,
    loops: video.loops,
    platform: video.platform,
    classic: video.classic,
    created_at: video.created_at,
    age_restricted: true,
    moderation_status: video.moderation_status,
    has_content_warning: video.has_content_warning,
    tags: sanitizeAgeRestrictedTags(video.tags),
  };
}

/**
 * The path a feed page is rendered and cached under. `/index.html` is the
 * homepage, so it shares `/`'s HTML rather than keeping a copy of its own.
 *
 * @param {string} pathname - Request path
 * @returns {string}
 */
export function feedPagePath(pathname) {
  return pathname === '/index.html' ? '/' : pathname;
}

/**
 * Render a feed/discovery page (home, trending, new, classics, top).
 *
 * @param {Object} options
 * @param {Array} options.videos - Array of video objects from Funnelcake API
 * @param {string} options.feedType - Feed type (trending, recent, classics)
 * @param {string} options.pathname - Request path; it alone decides whether this is the homepage
 * @param {string} options.feedJson - Stringified feed data for window.__DIVINE_FEED__
 * @param {string} [options.feedApiBaseUrl] - API used to render a Classics feed
 * @param {Object} [options.staticAssets] - Build manifest asset paths
 */
export function renderFeedPage({ videos, feedType = 'trending', pathname, feedJson = '', staticAssets = null, feedApiBaseUrl }) {
  // No default: a discovery feed rendered without its path would silently get
  // the homepage's title, description and canonical.
  if (typeof pathname !== 'string') {
    throw new TypeError('renderFeedPage needs the request pathname');
  }
  const tabMap = { trending: 'hot', recent: 'new', classics: 'classics', top: 'top' };
  const activeTab = tabMap[feedType] || 'hot';

  const isHome = feedPagePath(pathname) === '/';
  const { title, description } = isHome
    ? { title: HOME_TITLE, description: HOME_DESCRIPTION }
    : getDiscoveryMeta(pathname);
  const currentPath = isHome ? '/' : pathname;
  const isClassics = activeTab === 'classics';

  const accent = activeTab === 'hot' ? 'pink' : activeTab === 'classics' ? 'violet' : 'green';

  const body = `<div class="divine-shell">
  ${navbar({ currentPath })}
  <div class="divine-content">
    <main class="divine-main">
      <div class="divine-feed-column">
        <header class="divine-page-header">
          <div>
            <h1 class="divine-page-title">Discover</h1>
            <p class="divine-page-subtitle">Explore videos from the network</p>
          </div>
          <div class="divine-page-filters" aria-hidden="true">
            <div class="divine-filter-row">
              <div class="divine-filter-item">
                <span class="divine-switch"><span class="divine-switch-thumb"></span></span>
                <span>Verified Only</span>
              </div>
              ${isClassics ? `<div class="divine-filter-item">
                <span class="divine-switch"><span class="divine-switch-thumb"></span></span>
                <span>Unwatched only</span>
              </div>` : ''}
            </div>
            ${isClassics ? '<p class="divine-filter-hint">Skip Classics you\'ve already watched</p>' : ''}
          </div>
        </header>
        ${discoveryTabs({ activeTab })}
        ${isClassics ? classicVinersRow() : ''}
        ${videoFeed(videos || [], { accent, feedType, skipWhenLoggedIn: true })}
      </div>
    </main>
    ${footer()}
  </div>
</div>`;

  let preloadLinks = '';
  const firstPublicVideo = (videos || []).find((video) => canPreviewFeedVideo(video) && video.thumbnail);
  if (firstPublicVideo?.thumbnail) {
    preloadLinks = `<link rel="preload" href="${escapeHtml(firstPublicVideo.thumbnail)}" as="image" fetchpriority="high">`;
  }

  // Inject a compact version of feed data for React (strip bulky Nostr event tags)
  const apiInjection = feedApiBaseUrl ? `window.__DIVINE_FEED_API__=${serializeJsonForScript(feedApiBaseUrl)};` : '';
  const jsonInjection = feedJson
    ? `<script>window.__DIVINE_FEED__=${escapeJsonForScript(feedJson)};window.__DIVINE_FEED_TYPE__=${serializeJsonForScript(feedType)};${apiInjection}</script>`
    : '';

  return renderShell({
    title,
    description,
    ogUrl: `https://divine.video${isHome ? '/' : pathname}`,
    body,
    jsonInjection,
    preloadLinks,
    staticAssets,
  });
}

/**
 * Render a single video page.
 *
 * @param {Object} options
 * @param {Object} options.video - Video data (merged event + stats)
 * @param {string} options.videoId - Video identifier
 * @param {boolean} [options.isLegacyAlias] - Request uses the original Vine path
 * @param {string|null} [options.author] - Author named by ?author=, kept in the page's links
 * @param {Object} [options.staticAssets] - Build manifest asset paths
 */
export function renderVideoPage({ video, videoId, isLegacyAlias = false, author = null, staticAssets = null }) {
  const title = video.title || 'Video on Divine';
  const description = video.description || video.content || 'Watch this short video on Divine';
  const isAgeRestricted =
    video.age_restricted === true
    || video.moderation_status === 'age_restricted'
    || video.stats?.age_restricted === true
    || video.stats?.moderation_status === 'age_restricted'
    || hasAgeRestrictedContentWarning(video.tags || video.event?.tags);
  const hasContentWarning =
    isAgeRestricted
    || video.has_content_warning === true
    || hasAnyContentWarning(video.tags || video.event?.tags);
  const publicVideo = buildHydrationSingleVideo(video, { isAgeRestricted, hasContentWarning });
  // Warn-only content warnings keep public crawler metadata, while omitting
  // inline video and unblurred poster media from the browser body until the
  // app renders the viewer reveal step.
  // Bare-ID HTML can outlive the clip. Keep the public metadata but
  // defer both the poster and the player until the client rechecks it.
  const detailVideo = hasContentWarning || needsVideoPageCheck(videoId, isLegacyAlias, author)
    ? { ...publicVideo, thumbnail: undefined, video_url: undefined, videoUrl: undefined }
    : publicVideo;
  const thumbnail = (!isAgeRestricted && video.thumbnail) || DEFAULT_OG_IMAGE_URL;
  // renderShell escapes ogUrl once when writing meta/canonical attributes.
  // The plain ID can open another account's video, so a link naming the author keeps it.
  const authorQuery = author ? `?author=${author}` : '';
  const ogUrl = `${videoPageCanonicalUrl(videoId, isLegacyAlias)}${authorQuery}`;

  const body = `<div class="divine-shell">
  ${navbar({ currentPath: '/video' })}
  <div class="divine-content">
    <main class="divine-main">
      ${videoDetail(detailVideo, { videoId, isLegacyAlias })}
    </main>
    ${footer()}
  </div>
</div>`;

  // Preload the poster only when it is rendered in the browser body.
  let preloadLinks = '';
  if (detailVideo.thumbnail) {
    preloadLinks = `<link rel="preload" href="${escapeHtml(detailVideo.thumbnail)}" as="image" fetchpriority="high">`;
  }

  // Rich results include an embeddable player, so they follow the media policy.
  let headExtra = '';
  const authorPath = profilePath(video.pubkey);
  if (!isAgeRestricted) {
    const videoUrl = video.video_url || video.videoUrl || '';
    const videoLd = {
      '@context': 'https://schema.org',
      '@type': 'VideoObject',
      name: title,
      description,
      thumbnailUrl: [thumbnail],
      embedUrl: `https://divine.video/embed/${videoId}${authorQuery}`,
      ...(videoUrl ? { contentUrl: videoUrl } : {}),
      ...(video.created_at ? { uploadDate: new Date(video.created_at * 1000).toISOString() } : {}),
      ...(video.authorName || video.author_name ? {
        author: {
          '@type': 'Person',
          name: video.authorName || video.author_name,
          ...(authorPath ? { url: `https://divine.video${authorPath}` } : {}),
        },
      } : {}),
    };
    headExtra = `<script type="application/ld+json">${serializeJsonForScript(videoLd)}</script>`;
  }

  // Inject feed data for hydration (single video). The feed type must be set:
  // useInfiniteVideosFunnelcake treats an undefined __DIVINE_FEED_TYPE__ as a
  // trending match and would consume this single-video payload as a feed page.
  const feedJson = serializeJsonForScript({
    videos: [publicVideo],
    type: 'single',
  });
  const jsonInjection = `<script>window.__DIVINE_FEED__=${feedJson};window.__DIVINE_FEED_TYPE__="single";</script>`;

  return renderShell({
    title: `${title} - Divine`,
    description,
    ogImage: thumbnail,
    ogUrl,
    ogType: 'video.other',
    body,
    headExtra,
    jsonInjection,
    preloadLinks,
    staticAssets,
  });
}

/**
 * Render a user profile page.
 *
 * @param {Object} options
 * @param {Object} options.profile - User profile data (from __DIVINE_USER__ shape)
 * @param {Array} options.videos - User's videos
 * @param {Object} [options.staticAssets] - Build manifest asset paths
 * @param {string|null} [options.canonicalUrl] - Canonical URL when it isn't the vanity subdomain
 * @param {boolean} [options.injectUser] - Set window.__DIVINE_USER__, which makes the app
 *   treat the page as the creator's own site; off for `/profile/` pages on the apex
 */
export function renderProfilePage({ profile, videos = [], staticAssets = null, canonicalUrl = null, injectUser = true }) {
  const name = profile.displayName || profile.username || 'Unknown';
  const ogTitle = `${name} on Divine`;
  const ogDescription = profile.about || `Watch ${name}'s videos on Divine`;
  const ogImage = profile.picture || 'https://divine.video/og.png';
  // renderShell escapes ogUrl once when writing meta/canonical attributes.
  const ogUrl = canonicalUrl || `https://${profile.subdomain}.${profile.apexDomain || 'divine.video'}/`;

  const apexDomain = profile.apexDomain || 'divine.video';
  const isVanitySubdomain = !canonicalUrl || canonicalUrl.startsWith(`https://${profile.subdomain}.${apexDomain}/`);

  const body = `<div class="divine-shell">
  ${navbar({ currentPath: '/profile', apexDomain, isSubdomain: isVanitySubdomain })}
  <div class="divine-content">
    <main class="divine-main">
      ${profileHeader(profile)}
      <h2 style="font-family:'Bricolage Grotesque',sans-serif;font-size:18px;font-weight:700;padding:24px 16px 8px;">Videos</h2>
      ${videoGrid(videos)}
    </main>
    ${footer()}
  </div>
</div>`;

  // Inject profile data for hydration
  const jsonInjection = injectUser
    ? `<script>window.__DIVINE_USER__=${serializeJsonForScript(profile)};</script>`
    : '';

  return renderShell({
    title: ogTitle,
    description: ogDescription,
    ogImage,
    ogUrl,
    ogType: 'profile',
    body,
    jsonInjection,
    staticAssets,
  });
}

/**
 * Render a category page, or the category index when no category is given.
 *
 * @param {Object} options
 * @param {Object|null} [options.category] - Entry from /api/categories
 * @param {Array} options.categories - Every entry from /api/categories
 * @param {Array} [options.videos] - The category's videos
 * @param {Object} [options.staticAssets] - Build manifest asset paths
 */
export function renderCategoryPage({ category = null, categories, videos = [], staticAssets = null }) {
  const label = category ? getCategoryMeta(category.name).label : '';
  const heading = category ? `${label} videos` : 'Browse categories';
  const intro = category
    ? `Watch six-second ${label.toLowerCase()} loops, from the original Vine archive to what people are posting now.`
    : 'Pick a category and start watching.';
  const path = category ? `/category/${encodeURIComponent(category.name)}` : '/category';

  const body = `<div class="divine-shell">
  ${navbar({ currentPath: path })}
  <div class="divine-content">
    <main class="divine-main">
      <h1 class="divine-page-title">${escapeHtml(heading)}</h1>
      <p class="divine-page-subtitle">${escapeHtml(intro)}</p>
      ${category ? videoGrid(videos) : ''}
      ${categoryLinks(categories, { activeName: category?.name })}
    </main>
    ${footer()}
  </div>
</div>`;

  return renderShell({
    title: category ? `${label} Videos - Divine` : 'Browse Categories - Divine',
    description: category
      ? intro
      : 'Explore video categories on Divine - comedy, music, dance, animals, sports, food, and more.',
    ogUrl: `https://divine.video${path}`,
    body,
    staticAssets,
  });
}

/**
 * Render a search results page.
 *
 * @param {Object} options
 * @param {string} options.query - Search query
 * @param {Array} options.results - Search result videos
 * @param {Object} [options.staticAssets] - Build manifest asset paths
 */
export function renderSearchPage({ query = '', results = [], staticAssets = null }) {
  const safeQuery = escapeHtml(query);

  const body = `<div class="divine-shell">
  ${navbar({ currentPath: '/search' })}
  <div class="divine-content">
    <main class="divine-main">
      <div style="padding:0 0 8px;">
        <h1 class="divine-page-title">
          ${query ? `Results for "${safeQuery}"` : 'Search'}
        </h1>
      </div>
      ${videoGrid(results)}
    </main>
    ${footer()}
  </div>
</div>`;

  return renderShell({
    title: query ? `"${query}" - Divine Search` : 'Search - Divine',
    description: query ? `Search results for "${query}" on Divine` : 'Search videos on Divine',
    body,
    staticAssets,
  });
}
